/**
 * Read-only login-shell host & CLI probe (Phase 1, v5.4).
 *
 * Guarantees:
 * - Pi Studio itself performs ZERO remote file writes / mkdir / redirections.
 * - Custom command names are re-validated against `^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$`
 *   (no leading `-`, safe across sh / dash / bash / zsh via `command -v "$cmd"`).
 * - Strict 3-state CLI classification:
 *     - `installed`: `command -v` resolves path AND `--version` exits 0 with readable output
 *     - `missing`: `command -v` does not find command
 *     - `unknown`: timeout (5s), non-zero `--version`, or unparseable output
 * - `hostBootId`: Linux `/proc/sys/kernel/random/boot_id`; macOS `sysctl -n kern.bootsessionuuid`
 *   (NEVER silently falls back to NTP-sensitive `kern.boottime`; missing => null/unknown).
 * - Bounded timeouts: 5s per CLI, 15s overall budget, 64 KB output cap.
 */

const { VALID_COMMAND_NAME_RE } = require('./host-store.cjs');
const { execBounded } = require('./ssh-client.cjs');

const DEFAULT_AGENT_CLIS = [
  // International mainstream AI coding CLIs
  'claude',
  'codex',
  'gemini',
  'copilot',
  'cursor-agent',
  'kiro-cli',
  'droid',
  'opencode',
  'pi',
  'aider',
  'cline',
  'kilo',
  'goose',
  // Domestic mainstream AI coding CLIs (verified official binary names)
  'zcode',
  'codebuddy',
  'mcode',
  'qwen',
  'qodercli',
  'iflow',
  'kimi',
  'trae',
  'zulu',
];
const DEFAULT_LANGUAGE_CLIS = [
  'node',
  'npm',
  'pnpm',
  'bun',
  'deno',
  'python3',
  'pip3',
  'uv',
  'go',
  'rustc',
  'cargo',
  'java',
  'ruby',
];
const DEFAULT_RUNTIME_CLIS = [
  'git',
  'gh',
  'docker',
  'kubectl',
  'tmux',
  'screen',
  'nginx',
  'mysql',
  'psql',
  'redis-cli',
  'jq',
  'rg',
];

/** Tools whose version flag is NOT `--version` (e.g. `tmux -V`, `go version`). */
const VERSION_ARGS_BY_CMD = {
  tmux: '-V',
  go: 'version',
  java: '-version',
  screen: '-v',
  ssh: '-V',
  nginx: '-v',
};

const PER_CMD_TIMEOUT_MS = 5_000;
const TOTAL_PROBE_BUDGET_MS = 15_000;
const MAX_PROBE_BYTES = 64 * 1024;

const PATH_BOOST_SNIPPET = [
  'PATH="$PATH:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/go/bin:$HOME/.bun/bin:$HOME/.deno/bin:$HOME/.volta/bin:$HOME/.npm-global/bin:/usr/local/go/bin:/usr/local/bin:/opt/homebrew/bin"',
  'if ! command -v node >/dev/null 2>&1 && [ -d "$HOME/.nvm/versions/node" ]; then NVM_LAST="$(ls -1t "$HOME/.nvm/versions/node" 2>/dev/null | head -n 1)"; [ -n "$NVM_LAST" ] && PATH="$HOME/.nvm/versions/node/$NVM_LAST/bin:$PATH"; fi',
].join('; ');

function getVersionArg(name) {
  return VERSION_ARGS_BY_CMD[name] || '--version';
}

function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function buildSystemProbeCommand(defaultWorkdir = '') {
  const parts = [
    'printf "SYS_OS=%s\\n" "$(uname -s 2>/dev/null || true)"',
    'printf "SYS_ARCH=%s\\n" "$(uname -m 2>/dev/null || true)"',
    'printf "SYS_KERNEL=%s\\n" "$(uname -r 2>/dev/null || true)"',
    'if [ -r /etc/os-release ]; then printf "SYS_PRETTY=%s\\n" "$(grep -m1 ^PRETTY_NAME= /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d \\")"; elif command -v sw_vers >/dev/null 2>&1; then printf "SYS_PRETTY=macOS %s\\n" "$(sw_vers -productVersion 2>/dev/null || true)"; fi',
    'if [ -r /proc/sys/kernel/random/boot_id ]; then printf "SYS_BOOT=%s\\n" "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)"; elif command -v sysctl >/dev/null 2>&1; then printf "SYS_BOOT=%s\\n" "$(sysctl -n kern.bootsessionuuid 2>/dev/null || true)"; fi',
    'if command -v nproc >/dev/null 2>&1; then printf "SYS_CPU=%s\\n" "$(nproc 2>/dev/null || true)"; elif command -v sysctl >/dev/null 2>&1; then printf "SYS_CPU=%s\\n" "$(sysctl -n hw.ncpu 2>/dev/null || true)"; fi',
    'if [ -r /proc/meminfo ]; then printf "SYS_MEM_KB=%s\\n" "$(awk \'/^MemTotal:/ {print $2; exit}\' /proc/meminfo 2>/dev/null || true)"; elif command -v sysctl >/dev/null 2>&1; then printf "SYS_MEM_BYTES=%s\\n" "$(sysctl -n hw.memsize 2>/dev/null || true)"; fi',
    'if command -v nvidia-smi >/dev/null 2>&1; then printf "SYS_GPU=%s\\n" "$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1 || true)"; fi',
    'printf "SYS_SHELL=%s\\n" "${SHELL:-}"',
  ];
  if (defaultWorkdir) {
    parts.push(`if [ -d ${shellSingleQuote(defaultWorkdir)} ]; then printf "SYS_WORKDIR=1\\n"; else printf "SYS_WORKDIR=0\\n"; fi`);
  }
  return parts.join('; ');
}

function parseSystemProbeOutput(stdout) {
  const kv = new Map();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    kv.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  const rawOs = (kv.get('SYS_OS') || '').toLowerCase();
  const platform = rawOs.includes('linux')
    ? 'linux'
    : rawOs.includes('darwin')
      ? 'darwin'
      : rawOs.includes('mingw') || rawOs.includes('cygwin') || rawOs.includes('msys')
        ? 'windows'
        : 'unknown';

  const bootId = (kv.get('SYS_BOOT') || '').trim();
  const cpuCores = Number(kv.get('SYS_CPU'));
  const memKb = Number(kv.get('SYS_MEM_KB'));
  const memBytes = Number(kv.get('SYS_MEM_BYTES'));
  let memoryGb;
  if (Number.isFinite(memKb) && memKb > 0) {
    memoryGb = Math.round((memKb / (1024 * 1024)) * 10) / 10;
  } else if (Number.isFinite(memBytes) && memBytes > 0) {
    memoryGb = Math.round((memBytes / (1024 * 1024 * 1024)) * 10) / 10;
  }

  const workdirFlag = kv.get('SYS_WORKDIR');
  return {
    platform,
    osPretty: kv.get('SYS_PRETTY') || kv.get('SYS_OS') || undefined,
    arch: kv.get('SYS_ARCH') || undefined,
    kernel: kv.get('SYS_KERNEL') || undefined,
    hostBootId: bootId || null,
    cpuCores: Number.isFinite(cpuCores) && cpuCores > 0 ? cpuCores : undefined,
    memoryGb,
    gpuSummary: kv.get('SYS_GPU') || undefined,
    defaultWorkdirExists: workdirFlag === '1' ? true : workdirFlag === '0' ? false : undefined,
    probedShell: kv.get('SYS_SHELL') || undefined,
  };
}

/**
 * Build a portable POSIX login-shell command that probes one strictly validated CLI name.
 * Works identically under sh/dash, bash, and zsh because `name` matches
 * `^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$` (never starts with `-`, zero metachars).
 */
function buildCliProbeInnerScript(name) {
  if (!VALID_COMMAND_NAME_RE.test(name)) {
    throw new Error(`非法探测命令名：${name}`);
  }
  const verArg = getVersionArg(name);
  return [
    PATH_BOOST_SNIPPET,
    `BIN="$(command -v ${name} 2>/dev/null || true)"`,
    'if [ -z "$BIN" ]; then printf "__PI_MISS__\\n"; exit 0; fi',
    'printf "__PI_PATH__=%s\\n" "$BIN"',
    `VER="$(${name} ${verArg} 2>&1)"`,
    'RC=$?',
    'printf "__PI_RC__=%s\\n" "$RC"',
    'printf "__PI_VER__=%s\\n" "$(printf "%s\\n" "$VER" | awk \'NF{print; exit}\')"',
  ].join('; ');
}

/**
 * Single-round read-only batch probe script for all candidate CLIs.
 * Runs `command -v` for every item in one login shell (~500ms total even over
 * high-latency SSH), and only invokes the version command for installed binaries.
 */
function buildBatchCliProbeInnerScript(probeList) {
  const specs = probeList.map((item) => {
    if (!VALID_COMMAND_NAME_RE.test(item.name)) {
      throw new Error(`非法探测命令名：${item.name}`);
    }
    return `${item.name}:${getVersionArg(item.name)}`;
  });
  const specWords = specs.map((spec) => shellSingleQuote(spec)).join(' ');
  return [
    PATH_BOOST_SNIPPET,
    'printf "__PI_BATCH_OK__\\n"',
    'HAS_TIMEOUT=0; if command -v timeout >/dev/null 2>&1; then HAS_TIMEOUT=1; fi',
    `for SPEC in ${specWords}; do`,
    '  NAME="${SPEC%%:*}"; ARG="${SPEC#*:}"',
    '  BIN="$(command -v "$NAME" 2>/dev/null || true)"',
    '  if [ -z "$BIN" ]; then printf "__PI_ITEM__=%s|MISS||0|\\n" "$NAME"; continue; fi',
    '  if [ "$HAS_TIMEOUT" = "1" ]; then VER="$(timeout 3 "$NAME" "$ARG" 2>&1)"; RC=$?; else VER="$("$NAME" "$ARG" 2>&1)"; RC=$?; fi',
    '  LINE="$(printf "%s\\n" "$VER" | awk \'NF{print; exit}\' | tr \'\\r\\n|\' \'   \')"',
    '  printf "__PI_ITEM__=%s|HIT|%s|%s|%s\\n" "$NAME" "$BIN" "$RC" "$LINE"',
    'done',
  ].join('\n');
}

function parseBatchCliProbeOutput(stdout, probeList) {
  const lines = String(stdout || '').split(/\r?\n/);
  if (!lines.some((line) => line.trim() === '__PI_BATCH_OK__')) {
    return null;
  }
  const byName = new Map();
  for (const line of lines) {
    if (!line.startsWith('__PI_ITEM__=')) continue;
    const payload = line.slice('__PI_ITEM__='.length);
    const parts = payload.split('|');
    if (parts.length < 5) continue;
    const [name, kind, binPath, rcStr, ...verParts] = parts;
    byName.set(name, {
      kind,
      binPath: (binPath || '').trim(),
      rc: Number(rcStr),
      versionLine: verParts.join('|').trim(),
    });
  }

  return probeList.map((item) => {
    const entry = byName.get(item.name);
    if (!entry) {
      return { name: item.name, category: item.category, status: 'unknown', reason: '检测超时或无返回' };
    }
    if (entry.kind === 'MISS') {
      return { name: item.name, category: item.category, status: 'missing' };
    }
    if (!entry.binPath) {
      return { name: item.name, category: item.category, status: 'unknown', reason: '探测输出无法解析' };
    }
    if (entry.rc === 124) {
      return { name: item.name, category: item.category, status: 'unknown', path: entry.binPath, reason: '版本检查超时' };
    }
    if (entry.rc !== 0) {
      const arg = getVersionArg(item.name);
      return { name: item.name, category: item.category, status: 'unknown', path: entry.binPath, reason: `${arg} 返回异常退出码 (${entry.rc})` };
    }
    if (!entry.versionLine) {
      return { name: item.name, category: item.category, status: 'unknown', path: entry.binPath, reason: '版本输出为空' };
    }
    return {
      name: item.name,
      category: item.category,
      status: 'installed',
      path: entry.binPath,
      version: entry.versionLine.slice(0, 96),
    };
  });
}

function wrapInLoginShell(innerScript, remoteShell = '') {
  const base = String(remoteShell || '').split('/').pop() || '';
  const quoted = shellSingleQuote(innerScript);
  if (base === 'zsh') return `zsh -lc ${quoted}`;
  if (base === 'bash') return `bash -lc ${quoted}`;
  return `if command -v bash >/dev/null 2>&1; then bash -lc ${quoted}; elif command -v zsh >/dev/null 2>&1; then zsh -lc ${quoted}; else sh -lc ${quoted}; fi`;
}

function classifyCliProbeResult(name, category, execResult) {
  if (execResult.timedOut) {
    return { name, category, status: 'unknown', reason: '探测超时（5s）' };
  }
  const lines = String(execResult.stdout || '').split(/\r?\n/);
  if (lines.some((line) => line.trim() === '__PI_MISS__')) {
    return { name, category, status: 'missing' };
  }
  let binPath = '';
  let rc = null;
  let versionLine = '';
  for (const line of lines) {
    if (line.startsWith('__PI_PATH__=')) binPath = line.slice('__PI_PATH__='.length).trim();
    else if (line.startsWith('__PI_RC__=')) rc = Number(line.slice('__PI_RC__='.length).trim());
    else if (line.startsWith('__PI_VER__=')) versionLine = line.slice('__PI_VER__='.length).trim();
  }
  if (!binPath) {
    return { name, category, status: 'unknown', reason: '探测输出无法解析' };
  }
  if (rc !== 0) {
    return { name, category, status: 'unknown', path: binPath, reason: `--version 返回非零退出码 (${rc})` };
  }
  if (!versionLine) {
    return { name, category, status: 'unknown', path: binPath, reason: '--version 输出为空' };
  }
  return {
    name,
    category,
    status: 'installed',
    path: binPath,
    version: versionLine.slice(0, 96),
  };
}

async function probeRemoteHost(client, hostRecord, {
  execFn = execBounded,
  perCmdTimeoutMs = PER_CMD_TIMEOUT_MS,
  totalBudgetMs = TOTAL_PROBE_BUDGET_MS,
  maxBytes = MAX_PROBE_BYTES,
} = {}) {
  const deadline = Date.now() + totalBudgetMs;
  const sysResult = await execFn(client, buildSystemProbeCommand(hostRecord.defaultWorkdir || ''), {
    timeoutMs: Math.min(perCmdTimeoutMs, Math.max(500, deadline - Date.now())),
    maxBytes,
  });
  const baseCaps = parseSystemProbeOutput(sysResult.stdout);

  const probeList = [
    ...DEFAULT_AGENT_CLIS.map((name) => ({ name, category: 'agent' })),
    ...DEFAULT_LANGUAGE_CLIS.map((name) => ({ name, category: 'language' })),
    ...DEFAULT_RUNTIME_CLIS.map((name) => ({ name, category: 'runtime' })),
  ];
  const seen = new Set(probeList.map((item) => item.name));
  for (const custom of (hostRecord.customProbeCommands || [])) {
    if (VALID_COMMAND_NAME_RE.test(custom) && !seen.has(custom)) {
      seen.add(custom);
      probeList.push({ name: custom, category: 'custom' });
    }
  }

  let detectedClis = [];
  if (baseCaps.platform !== 'windows') {
    const batchRemaining = deadline - Date.now();
    let batchParsed = null;
    if (batchRemaining > 400) {
      try {
        const batchCmd = wrapInLoginShell(buildBatchCliProbeInnerScript(probeList), baseCaps.probedShell);
        const batchRes = await execFn(client, batchCmd, {
          timeoutMs: Math.min(10_000, batchRemaining),
          maxBytes,
        });
        if (!batchRes.timedOut) {
          batchParsed = parseBatchCliProbeOutput(batchRes.stdout, probeList);
        }
      } catch {
        batchParsed = null;
      }
    }

    if (batchParsed) {
      detectedClis = batchParsed;
    } else {
      for (const item of probeList) {
        const remaining = deadline - Date.now();
        if (remaining <= 200) {
          detectedClis.push({
            name: item.name,
            category: item.category,
            status: 'unknown',
            reason: '超出总探测时间预算（15s）',
          });
          continue;
        }
        const command = wrapInLoginShell(buildCliProbeInnerScript(item.name), baseCaps.probedShell);
        try {
          const res = await execFn(client, command, {
            timeoutMs: Math.min(perCmdTimeoutMs, remaining),
            maxBytes,
          });
          detectedClis.push(classifyCliProbeResult(item.name, item.category, res));
        } catch (err) {
          detectedClis.push({
            name: item.name,
            category: item.category,
            status: 'unknown',
            reason: err instanceof Error ? err.message : '探测执行失败',
          });
        }
      }
    }
  }

  return {
    ...baseCaps,
    detectedClis,
    probedAt: Date.now(),
  };
}

module.exports = {
  DEFAULT_AGENT_CLIS,
  DEFAULT_LANGUAGE_CLIS,
  DEFAULT_RUNTIME_CLIS,
  VERSION_ARGS_BY_CMD,
  PER_CMD_TIMEOUT_MS,
  TOTAL_PROBE_BUDGET_MS,
  MAX_PROBE_BYTES,
  buildSystemProbeCommand,
  parseSystemProbeOutput,
  buildCliProbeInnerScript,
  buildBatchCliProbeInnerScript,
  parseBatchCliProbeOutput,
  wrapInLoginShell,
  classifyCliProbeResult,
  probeRemoteHost,
};
