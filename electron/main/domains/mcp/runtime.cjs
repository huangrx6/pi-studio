/**
 * Studio's MCP integration for Pi Durable.
 *
 * Each enabled server is one native Durable extension. Server definitions live
 * in Studio SQLite; connection state and tool catalogs are ephemeral. Refreshing
 * a server reconnects only that server and replaces its registry entry, so the
 * next model request sees the change without interrupting unrelated clients or
 * an in-flight tool call.
 */

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { normalizeSecureHttpUrl } = require('../../core/external-url.cjs');
const { raceWithAbort } = require('../../core/abortable.cjs');
const { SECRET_REFERENCE, connectionSecretNames, createSecretRedactor, readNamedSecrets } = require('../secrets/index.cjs');
const { runtimeOAuthProvider } = require('./oauth.cjs');

const execFileAsync = promisify(execFile);

const RUNTIME_PREFIX = 'studio-mcp:';
const CATALOG_RUNTIME = 'studio-mcp-catalog';
const CATALOG_SECTION = 'mcp_servers';
const MAX_TOOL_NAME_LENGTH = 64;
const MAX_SERVER_SUMMARY_LENGTH = 250;
const MAX_SERVERS_SECTION_LENGTH = 4_096;
const MAX_MCP_OUTPUT_BYTES = 20 * 1024;
const MAX_MCP_DIAGNOSTIC_BYTES = 8 * 1024;
const MCP_CLOSE_TIMEOUT_MS = 2_000;
const MCP_STDIO_CLOSE_TIMEOUT_MS = 750;
const MCP_RECONNECT_DELAY_MS = 1_000;
const MCP_RECONNECT_MAX_DELAY_MS = 30_000;
const MCP_RECONNECT_MAX_ATTEMPTS = 6;
const EXPOSURES = new Set(['direct', 'deferred', 'hidden']);
const INHERITED_ENV_KEYS = new Set([
  'APPDATA',
  'COMSPEC',
  'COMMONPROGRAMFILES',
  'COMMONPROGRAMFILES(X86)',
  'COMPUTERNAME',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOCALAPPDATA',
  'LOGNAME',
  'PATH',
  'PATHEXT',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'PUBLIC',
  'SHELL',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USER',
  'USERPROFILE',
  'WINDIR',
]);

let state;
let reloadChain = Promise.resolve();
const pendingDisposals = new Set();

function runtimeName(serverName) {
  return `${RUNTIME_PREFIX}${serverName}`;
}

function safeServerPart(value) {
  return String(value || '').replace(/[^A-Za-z0-9_]/g, '_');
}

/**
 * Match Pi's provider-facing MCP names: sanitize to letters, digits and `_`;
 * use a deterministic hash suffix when the name is too long or collides.
 */
function toolName(serverName, name, isTaken = () => false) {
  const candidate = `mcp__${safeServerPart(serverName)}__${safeServerPart(name)}`;
  if (candidate.length <= MAX_TOOL_NAME_LENGTH && !isTaken(candidate)) return candidate;
  const hash = crypto
    .createHash('sha256')
    .update(`${serverName}\0${name}`)
    .digest('hex')
    .slice(0, 8);
  return `${candidate.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toolPatternMatches(pattern, name) {
  if (!pattern.includes('*')) return pattern === name;
  return new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`).test(name);
}

function toolExposureFor(server, name) {
  const overrides = server.toolExposure && typeof server.toolExposure === 'object'
    ? server.toolExposure
    : {};
  if (EXPOSURES.has(overrides[name])) return overrides[name];
  for (const [pattern, exposure] of Object.entries(overrides)) {
    if (pattern.includes('*') && toolPatternMatches(pattern, name) && EXPOSURES.has(exposure)) {
      return exposure;
    }
  }
  return EXPOSURES.has(server.exposure) ? server.exposure : 'deferred';
}

function sortedMap(value) {
  return Object.fromEntries(
    Object.entries(value || {})
      .filter(([, entry]) => typeof entry === 'string')
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function connectionSignature(server) {
  return JSON.stringify({
    transport: server.transport,
    command: server.command,
    args: server.args,
    cwd: server.cwd,
    url: server.url,
    env: sortedMap(server.env),
    headers: sortedMap(server.headers),
    timeoutSeconds: server.timeoutSeconds,
  });
}

function withTimeout(promise, message, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function positiveTimeout(value, fallback) {
  return Number.isFinite(value) ? Math.max(20, Math.min(30_000, value)) : fallback;
}

async function closeClientResources(client, transport, options = {}) {
  const timeoutMs = positiveTimeout(options.closeTimeoutMs, MCP_CLOSE_TIMEOUT_MS);
  const operations = [];
  if (client && typeof client.close === 'function') {
    operations.push(withTimeout(
      Promise.resolve().then(() => client.close()),
      'MCP 客户端关闭超时',
      timeoutMs,
    ));
  }
  if (transport && typeof transport.close === 'function') {
    operations.push(withTimeout(
      Promise.resolve().then(() => transport.close()),
      'MCP 传输关闭超时',
      timeoutMs,
    ));
  }
  await Promise.allSettled(operations);
}

function expandHome(value) {
  const text = String(value || '');
  if (text === '~') return os.homedir();
  if (text.startsWith(`~${path.sep}`)) return path.join(os.homedir(), text.slice(2));
  return text;
}

// Resolve both syntaxes in one pass. Never interpret a value from the
// environment or vault as another reference.
const connectionReference = new RegExp(SECRET_REFERENCE.source + '|' + /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/.source, 'g');
function expandEnvironmentValue(value, secrets) {
  return String(value).replace(connectionReference, (_match, secretName, name) => {
    if (secretName) return secrets[secretName];
    const resolved = process.env[name];
    if (resolved === undefined) throw new Error(`MCP 引用的环境变量 ${name} 未设置`);
    return resolved;
  });
}

function expandEnvironmentMap(value, label, secrets) {
  const source = sortedMap(value);
  const expanded = {};
  for (const [key, entry] of Object.entries(source)) {
    try {
      expanded[key] = expandEnvironmentValue(entry, secrets);
      if (expanded[key].includes('\0') || (label === 'Header' && /[\r\n]/.test(expanded[key]))) {
        throw new Error('值中含有不允许的控制字符');
      }
    } catch (error) {
      throw new Error(`${label} ${key}：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return expanded;
}

const LOGIN_SHELL_PATH_TIMEOUT_MS = 5_000;
const LOGIN_SHELL_PATH_FAIL_RETRY_MS = 10_000;
const LOGIN_SHELL_PATH_START = '__WEAVE_MCP_PATH_START__';
const LOGIN_SHELL_PATH_END = '__WEAVE_MCP_PATH_END__';

let cachedLoginShellPath = null;
let loginShellPathPromise = null;
let loginShellPathFailedAt = 0;

function compareSemverNamesDesc(a, b) {
  const parse = (name) => String(name || '').replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(b).localeCompare(String(a));
}

function extractMarkedPath(stdout) {
  const text = String(stdout || '');
  const start = text.indexOf(LOGIN_SHELL_PATH_START);
  if (start < 0) return '';
  const valueStart = start + LOGIN_SHELL_PATH_START.length;
  const end = text.indexOf(LOGIN_SHELL_PATH_END, valueStart);
  if (end < 0) return '';
  return text.slice(valueStart, end).trim();
}

/**
 * macOS/Linux GUI apps launched outside a terminal only inherit a minimal PATH
 * (e.g. `/usr/bin:/bin:/usr/sbin:/sbin`). Probe only `$PATH` from the user's
 * login shell — never other shell variables — so stdio MCP commands like `npx`
 * or `uvx` work without leaking shell secrets.
 */
async function resolveLoginShellPath() {
  if (
    process.platform === 'win32'
    || process.env.NODE_ENV === 'test'
    || process.env.PI_STUDIO_SKIP_SHELL_ENV === '1'
  ) {
    return '';
  }
  if (cachedLoginShellPath !== null) return cachedLoginShellPath;
  if (loginShellPathFailedAt && Date.now() - loginShellPathFailedAt < LOGIN_SHELL_PATH_FAIL_RETRY_MS) {
    return '';
  }
  if (loginShellPathPromise) return loginShellPathPromise;

  loginShellPathPromise = (async () => {
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    try {
      const { stdout } = await execFileAsync(
        shell,
        ['-ilc', `printf "${LOGIN_SHELL_PATH_START}%s${LOGIN_SHELL_PATH_END}" "$PATH"`],
        {
          timeout: LOGIN_SHELL_PATH_TIMEOUT_MS,
          maxBuffer: 64 * 1024,
          env: process.env,
        },
      );
      const resolved = extractMarkedPath(stdout);
      cachedLoginShellPath = resolved;
      loginShellPathFailedAt = 0;
      return resolved;
    } catch {
      loginShellPathFailedAt = Date.now();
      return '';
    } finally {
      loginShellPathPromise = null;
    }
  })();

  return loginShellPathPromise;
}

function collectMcpToolchainPathEntries({
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
} = {}) {
  const extras = [];
  if (platform !== 'win32') {
    extras.push(
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.volta', 'bin'),
      path.join(homeDir, '.fnm', 'current', 'bin'),
      path.join(homeDir, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    );
    if (platform === 'darwin') {
      extras.push(path.join(homeDir, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'));
    }
    const nvmVersionsDir = path.join(homeDir, '.nvm', 'versions', 'node');
    try {
      if (fs.existsSync(nvmVersionsDir)) {
        const versions = fs.readdirSync(nvmVersionsDir).sort(compareSemverNamesDesc);
        for (const ver of versions.slice(0, 6)) {
          extras.push(path.join(nvmVersionsDir, ver, 'bin'));
        }
      }
    } catch {
      // Ignore unreadable nvm directory.
    }
    extras.push(
      path.join(homeDir, '.mise', 'shims'),
      path.join(homeDir, '.asdf', 'shims'),
      path.join(homeDir, '.bun', 'bin'),
      path.join(homeDir, '.deno', 'bin'),
      path.join(homeDir, '.cargo', 'bin'),
      path.join(homeDir, 'go', 'bin'),
      path.join(homeDir, '.npm-global', 'bin'),
      path.join(homeDir, '.local', 'share', 'pnpm'),
    );
    if (platform === 'darwin') {
      extras.push(path.join(homeDir, 'Library', 'pnpm'));
    }
    extras.push('/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin');
  } else {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    extras.push(
      path.join(appData, 'npm'),
      path.join(localAppData, 'Programs'),
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.volta', 'bin'),
      path.join(homeDir, '.cargo', 'bin'),
    );
  }
  return extras;
}

function findPathKey(map) {
  for (const key of Object.keys(map || {})) {
    if (key.toUpperCase() === 'PATH') return key;
  }
  return '';
}

function resolveMcpSpawnEnvironment(
  configured = {},
  {
    command = '',
    loginShellPath = '',
    procEnv = process.env,
    homeDir = os.homedir(),
    platform = process.platform,
  } = {},
) {
  const base = {};
  for (const [key, entry] of Object.entries(procEnv)) {
    if (typeof entry === 'string' && INHERITED_ENV_KEYS.has(key.toUpperCase())) {
      base[key] = entry;
    }
  }
  const configuredSorted = sortedMap(configured);
  const sep = platform === 'win32' ? ';' : ':';
  const configuredPathKey = findPathKey(configuredSorted);
  const inheritedPathKey = findPathKey(base);
  const pathKey = configuredPathKey || inheritedPathKey || 'PATH';

  const split = (value) => String(value || '').split(sep).map((item) => item.trim()).filter(Boolean);
  const commandDir = command && path.isAbsolute(command) ? [path.dirname(command)] : [];
  const merged = [
    ...split(configuredPathKey ? configuredSorted[configuredPathKey] : ''),
    ...commandDir,
    ...split(loginShellPath),
    ...split(inheritedPathKey ? base[inheritedPathKey] : ''),
    ...collectMcpToolchainPathEntries({ homeDir, platform, env: procEnv }),
  ];
  const deduped = [...new Set(merged)];

  const result = {
    ...base,
    ...configuredSorted,
  };
  if (inheritedPathKey && inheritedPathKey !== pathKey) delete result[inheritedPathKey];
  if (deduped.length > 0) result[pathKey] = deduped.join(sep);
  return result;
}

/**
 * MCP child processes receive only runtime variables needed to locate tools and
 * write temporary files. Application secrets from Studio or the user's shell
 * must be referenced explicitly through `${ENV_VAR}` in the server config.
 */
function mcpClientEnvironment(configured = {}) {
  const inherited = {};
  for (const [key, entry] of Object.entries(process.env)) {
    if (typeof entry === 'string' && INHERITED_ENV_KEYS.has(key.toUpperCase())) {
      inherited[key] = entry;
    }
  }
  return {
    ...inherited,
    ...sortedMap(configured),
  };
}

function redactDiagnostic(value, secrets) {
  let text = String(value || '');
  for (const secret of secrets) {
    if (secret.length) text = text.replaceAll(secret, '[redacted]');
  }
  return text;
}

function diagnosticTail(transport, server, secrets = []) {
  const text = typeof transport?.stderr === 'string' ? transport.stderr.trim() : '';
  if (!text) return '';
  return utf8Suffix(redactDiagnostic(text, secrets), MAX_MCP_DIAGNOSTIC_BYTES);
}

function failureWithDiagnostics(error, transport, server, secrets) {
  const message = redactDiagnostic(error instanceof Error ? error.message : String(error), secrets);
  const diagnostics = diagnosticTail(transport, server, secrets);
  return new Error(diagnostics ? `${message}\n\nstderr:\n${diagnostics}` : message);
}

async function connectionCredentials(server) {
  const names = connectionSecretNames(server);
  const values = names.length ? await readNamedSecrets(names, getStudioDatabase()) : {};
  const configuredEnv = expandEnvironmentMap(server.env, '环境变量', values);
  const headers = expandEnvironmentMap(server.headers, 'Header', values);
  const connectionValues = [...Object.values(configuredEnv), ...Object.values(headers)];
  const secrets = [...new Set([...Object.values(values), ...connectionValues.filter(value => value.length >= 4)])]
    .sort((a, b) => b.length - a.length);
  const redact = names.length ? createSecretRedactor(values).redact : (item) => item;
  return { configuredEnv, headers, secrets, redact };
}

async function createClient(server, Mcp) {
  const timeoutMs = Math.max(1, Number(server.timeoutSeconds) || 60) * 1_000;
  const { configuredEnv, headers, secrets, redact } = await connectionCredentials(server);
  const command = server.transport === 'http' ? '' : expandHome(server.command);
  const loginShellPath = server.transport === 'http' ? '' : await resolveLoginShellPath();
  const env = server.transport === 'http'
    ? mcpClientEnvironment(configuredEnv)
    : resolveMcpSpawnEnvironment(configuredEnv, { command, loginShellPath });
  // MCP connections are application-scoped. A packaged Electron process's cwd
  // can be the app bundle, so the stable fallback is Studio's data directory.
  const cwd = expandHome(server.cwd || '') || path.dirname(getStudioDatabase().filename);
  const client = new Mcp.McpClient({
    name: 'Weave',
    version: '1.0.0',
    requestTimeoutMs: timeoutMs,
    roots: [{ uri: pathToFileURL(cwd).href, name: path.basename(cwd) || cwd }],
  });
  const oauth = server.transport === 'http'
    ? await import('@earendil-works/pi-mcp/oauth')
    : undefined;
  let transport;
  try {
    transport = server.transport === 'http'
      ? new Mcp.StreamableHttpTransport({
          url: server.url,
          headers,
          authProvider: oauth.adaptOAuthProvider(
            await runtimeOAuthProvider(server.url),
          ),
        })
      : new Mcp.StdioTransport({
          command,
          args: server.args.map(expandHome),
          cwd,
          env,
          inheritEnv: false,
          stderr: 'pipe',
          closeTimeoutMs: MCP_STDIO_CLOSE_TIMEOUT_MS,
        });
    await withTimeout(
      client.connect(transport),
      `MCP「${server.name}」连接超时`,
      timeoutMs,
    );
  } catch (error) {
    // A timed-out connect can still finish later. Close the client now so a
    // slow child process cannot remain attached to the Electron main process.
    await closeClientResources(client, transport);
    throw failureWithDiagnostics(error, transport, server, secrets);
  }
  return {
    client,
    transport,
    redact,
    failure: error => failureWithDiagnostics(error, transport, server, secrets),
    diagnostics: () => diagnosticTail(transport, server, secrets),
  };
}

const MCP_OUTPUT_PREFIX = 'pi-studio-mcp-';
const MCP_OUTPUT_TTL_MS = 24 * 60 * 60 * 1000;
const liveMcpOutputs = new Set();
let mcpOutputsSwept = false;

/** 上一次运行留下的完整输出没有价值，且可能含凭据，第一次落盘时清掉过期的。 */
function sweepStaleMcpOutputs() {
  if (mcpOutputsSwept) return;
  mcpOutputsSwept = true;
  const directory = os.tmpdir();
  let names = [];
  try {
    names = fsp.readdirSync(directory);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    if (!name.startsWith(MCP_OUTPUT_PREFIX) || !name.endsWith('.txt')) continue;
    const file = path.join(directory, name);
    try {
      if (now - fsp.statSync(file).mtimeMs < MCP_OUTPUT_TTL_MS) continue;
      fsp.rmSync(file, { force: true });
    } catch {
      // 另一个实例可能刚删掉它。
    }
  }
}

process.once('exit', () => {
  for (const file of liveMcpOutputs) {
    try { fsp.rmSync(file, { force: true }); } catch { /* 退出阶段尽力而为 */ }
  }
  liveMcpOutputs.clear();
});

async function saveFullMcpOutput(text) {
  sweepStaleMcpOutputs();
  const file = path.join(os.tmpdir(), `${MCP_OUTPUT_PREFIX}${crypto.randomUUID()}.txt`);
  await fsp.writeFile(file, text, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  liveMcpOutputs.add(file);
  return file;
}

/** 只编码一次；超大工具输出若反复 Buffer.from，主进程峰值会到原始体积的数倍。 */
function utf8PrefixBuffer(buffer, maxBytes) {
  let end = Math.max(0, Math.min(maxBytes, buffer.length));
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}

function utf8SuffixBuffer(buffer, maxBytes) {
  let start = Math.max(0, buffer.length - maxBytes);
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  return buffer.subarray(start).toString('utf8');
}

function utf8Prefix(text, maxBytes) {
  const buffer = Buffer.from(text);
  if (buffer.length <= maxBytes) return text;
  return utf8PrefixBuffer(buffer, maxBytes);
}

function utf8Suffix(text, maxBytes) {
  const buffer = Buffer.from(text);
  if (buffer.length <= maxBytes) return text;
  return utf8SuffixBuffer(buffer, maxBytes);
}

async function boundedMcpOutput(content) {
  const text = content
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('\n');
  const encoded = Buffer.from(text, 'utf8');
  if (encoded.length <= MAX_MCP_OUTPUT_BYTES) return { content };
  let fullPath = '';
  try {
    fullPath = await saveFullMcpOutput(text);
  } catch {
    // The bounded result is still useful if the temporary file cannot be saved.
  }
  // Reserve room for the marker, including a long temporary path. Splitting by
  // UTF-8 byte boundaries avoids inflating CJK output past the provider budget.
  const contentBudget = Math.max(0, MAX_MCP_OUTPUT_BYTES - 256);
  const head = utf8PrefixBuffer(encoded, Math.floor(contentBudget / 2));
  const tail = utf8SuffixBuffer(
    encoded,
    Math.max(0, contentBudget - Buffer.byteLength(head)),
  );
  const omitted = Math.max(0, encoded.length - Buffer.byteLength(head) - Buffer.byteLength(tail));
  const marker = `\n\n…${omitted} bytes truncated${fullPath ? `; full output: ${fullPath}` : ''}…\n\n`;
  return {
    content: [
      { type: 'text', text: `${head}${marker}${tail}` },
      ...content.filter((block) => block?.type === 'image'),
    ],
    ...(fullPath ? { fullOutputPath: fullPath } : {}),
  };
}

function mcpToolRegistration(entry, rawTool, registeredName, exposure, durable, piAi, Mcp) {
  const { server } = entry;
  return durable.defineTool({
    name: registeredName,
    label: `${server.name}/${rawTool.name}`,
    description: rawTool.description?.trim()
      || rawTool.title
      || `MCP tool ${rawTool.name} from server ${server.name}`,
    // MCP 服务器给的就是 JSON Schema，原样交给 defineTool。
    parameters: {
      ...(rawTool.inputSchema || {}),
      type: rawTool.inputSchema?.type || 'object',
      properties: rawTool.inputSchema?.properties || {},
    },
    ...(exposure === 'deferred' ? { deferred: true } : {}),
    ...(exposure === 'hidden' ? { callers: ['tools'] } : {}),
    async execute(args, api, context) {
      entry.activeCalls += 1;
      try {
        const response = await raceWithAbort(
          () => entry.client.callTool(rawTool.name, args || {}, {
            signal: context.abortSignal,
            timeoutMs: Math.max(1, Number(server.timeoutSeconds) || 60) * 1_000,
            onProgress: (progress) => {
              const total = progress.total === undefined ? '' : `/${progress.total}`;
              const message = progress.message || `Progress ${progress.progress}${total}`;
              if (typeof api.output === 'function') api.output(entry.redact ? entry.redact(`${message}\n`) : `${message}\n`);
            },
          }),
          context.abortSignal,
          `MCP 工具 ${server.name}/${rawTool.name} 已取消`,
        );
        const result = entry.redact ? entry.redact(response) : response;
        const bounded = await boundedMcpOutput(Mcp.toLlmContent(result));
        return {
          output: bounded.content,
          details: {
            server: server.name,
            tool: rawTool.name,
            exposure,
            isError: result.isError === true,
            ...(bounded.fullOutputPath ? { fullOutputPath: bounded.fullOutputPath } : {}),
            ...(result.structuredContent === undefined
              ? {}
              : { structuredContent: result.structuredContent }),
          },
          ...(result.isError === true ? { isError: true } : {}),
        };
      } catch (error) {
        if (!entry.redact || context.abortSignal?.aborted) throw error;
        throw new Error(entry.redact(error instanceof Error ? error.message : String(error)));
      } finally {
        entry.activeCalls -= 1;
        if (entry.retired && entry.activeCalls === 0) {
          entry.retiredSet?.delete(entry);
          entry.retiredSet = undefined;
          await closeEntry(entry);
        }
      }
    },
  });
}

function serverSummary(entry) {
  const text = entry.server.description?.trim() || entry.instructions?.trim() || '';
  const firstLine = text.split('\n', 1)[0].trim();
  return firstLine.length <= MAX_SERVER_SUMMARY_LENGTH
    ? firstLine
    : `${firstLine.slice(0, MAX_SERVER_SUMMARY_LENGTH - 1).trimEnd()}…`;
}

function renderMcpServersSection(entries, deferredNames) {
  const list = [...entries.values()]
    .filter((entry) => entry.registeredTools.some((tool) => (
      tool.exposure === 'deferred' && (!deferredNames || deferredNames.has(tool.name))
    )))
    .sort((left, right) => left.server.name.localeCompare(right.server.name));
  if (list.length === 0) return undefined;
  const intro = [
    'MCP servers whose tools are not declared to you.',
    'Use `tool_search` to discover and load their tools; loaded tools become callable on the next model request.',
  ].join(' ');
  const lines = list.map((entry) => {
    const namespace = `mcp__${safeServerPart(entry.server.name)}`;
    const summary = serverSummary(entry);
    return `- ${namespace} (deferred)${summary ? `: ${summary}` : ''}`;
  });
  let kept = lines.length;
  const build = () => [intro, ...lines.slice(0, kept), ...(kept < lines.length
    ? [`- … ${lines.length - kept} more server${lines.length - kept === 1 ? '' : 's'}`]
    : [])].join('\n');
  while (kept > 0 && build().length > MAX_SERVERS_SECTION_LENGTH) kept -= 1;
  return build();
}

function catalogExtension(durable, entries) {
  return durable.defineExtension({
    name: CATALOG_RUNTIME,
    sections: [
      durable.section(CATALOG_SECTION, (input) => renderMcpServersSection(
        entries,
        new Set((input.agent?.deferred || []).map((tool) => tool.name)),
      )),
    ],
  });
}

function rebuildRegistry(current, durable, piAi, Mcp) {
  const priorExtensions = current.extensions;
  const extensions = new Map();
  const catalogTools = [];
  const usedNames = new Set();

  for (const entry of [...current.entries.values()].sort((left, right) => (
    left.server.name.localeCompare(right.server.name)
  ))) {
    const registrations = [];
    entry.registeredTools = [];
    for (const tool of [...entry.tools].sort((left, right) => left.name.localeCompare(right.name))) {
      const exposure = toolExposureFor(entry.server, tool.name);
      const registeredName = toolName(entry.server.name, tool.name, (candidate) => usedNames.has(candidate));
      usedNames.add(registeredName);
      const enabledOverride = entry.server.methodAccess?.[tool.name];
      catalogTools.push({
        name: registeredName,
        originalName: tool.name,
        description: tool.description || tool.title || tool.name,
        server: entry.server.name,
        ownerPluginId: entry.server.ownerPluginId || '',
        exposure,
        enabledOverride,
      });
      // Keep disabled methods in server discovery so they can be re-enabled.
      if (enabledOverride === false) continue;
      registrations.push(mcpToolRegistration(entry, tool, registeredName, exposure, durable, piAi, Mcp));
      entry.registeredTools.push({ name: registeredName, originalName: tool.name, exposure });
    }
    const extension = durable.defineExtension({
      name: runtimeName(entry.server.name),
      tools: registrations,
    });
    current.runtime.registry.install(extension);
    extensions.set(entry.server.name, extension);
  }

  const catalog = catalogExtension(durable, current.entries);
  if (renderMcpServersSection(current.entries)) {
    current.runtime.registry.install(catalog);
    current.catalogExtension = catalog;
  } else {
    if (current.catalogExtension) {
      try { current.runtime.registry.uninstall(current.catalogExtension); } catch { /* already gone */ }
    }
    current.catalogExtension = undefined;
  }

  for (const [serverName, extension] of priorExtensions) {
    if (!extensions.has(serverName)) {
      try { current.runtime.registry.uninstall(extension); } catch { /* already replaced */ }
    }
  }
  current.extensions = extensions;
  current.tools = catalogTools.sort((left, right) => left.name.localeCompare(right.name));
}

function setServerError(current, serverName, message) {
  const remaining = current.errors.filter((item) => item.server !== serverName);
  if (message) remaining.push({ server: serverName, message });
  current.errors = remaining.sort((left, right) => left.server.localeCompare(right.server));
}

function closeEntry(entry) {
  if (!entry) return Promise.resolve();
  if (entry.closePromise) return entry.closePromise;
  entry.closing = true;
  entry.closed = true;
  clearTimeout(entry.refreshTimer);
  clearTimeout(entry.reconnectTimer);
  entry.refreshTimer = undefined;
  entry.reconnectTimer = undefined;
  entry.closePromise = closeClientResources(entry.client, entry.transport)
    .catch(() => {})
    .finally(() => {
      entry.closed = true;
    });
  return entry.closePromise;
}

async function retireEntry(current, entry) {
  if (entry.retired) return;
  entry.retired = true;
  entry.closing = true;
  clearTimeout(entry.refreshTimer);
  clearTimeout(entry.reconnectTimer);
  if (entry.activeCalls === 0) {
    await closeEntry(entry);
  } else {
    entry.retiredSet = current.retiredEntries;
    current.retiredEntries.add(entry);
  }
}

async function updateServerTools(runtime, serverName, client, listed) {
  const current = state;
  const entry = current?.runtime === runtime ? current.entries.get(serverName) : undefined;
  if (!entry || entry.client !== client || entry.closing) return;
  const redact = entry.redact ?? (value => value);
  entry.tools = Array.isArray(listed) ? redact(listed) : [];
  entry.instructions = redact(client.instructions?.trim() || entry.instructions);
  const modules = await Promise.all([
    import('@earendil-works/pi-durable'),
    import('@earendil-works/pi-ai'),
    import('@earendil-works/pi-mcp'),
  ]);
  if (
    state !== current
    || current.closing
    || current.entries.get(serverName) !== entry
    || entry.client !== client
    || entry.closing
  ) {
    return;
  }
  rebuildRegistry(current, modules[0], modules[1], modules[2]);
  setServerError(current, serverName, '');
  current.refreshedAt = Date.now();
}

function isCurrentState(current) {
  return state === current && !current.closing;
}

/**
 * 一个「能完成 initialize 但随即自行退出」的 server 会让固定 1s 重连变成
 * 每秒一次的子进程风暴。这里按指数退避重试，次数用尽后停在失败状态。
 */
function scheduleReconnect(current, runtime, serverName) {
  if (!isCurrentState(current)) return;
  const previous = current.reconnectTimers.get(serverName);
  if (previous) clearTimeout(previous);
  const attempts = (current.reconnectAttempts.get(serverName) || 0) + 1;
  current.reconnectAttempts.set(serverName, attempts);
  if (attempts > MCP_RECONNECT_MAX_ATTEMPTS) {
    current.reconnectTimers.delete(serverName);
    setServerError(current, serverName, '连接反复失败，已停止自动重连；请检查配置后手动刷新');
    return;
  }
  const delay = Math.min(
    MCP_RECONNECT_MAX_DELAY_MS,
    MCP_RECONNECT_DELAY_MS * 2 ** (attempts - 1),
  );
  const timer = setTimeout(() => {
    current.reconnectTimers.delete(serverName);
    if (!isCurrentState(current)) return;
    void reloadMcpServers(runtime).catch(() => {});
  }, delay);
  timer.unref?.();
  current.reconnectTimers.set(serverName, timer);
  const entry = current.entries.get(serverName);
  if (entry) entry.reconnectTimer = timer;
}

function clearReconnect(current, serverName) {
  const timer = current.reconnectTimers.get(serverName);
  if (timer) clearTimeout(timer);
  current.reconnectTimers.delete(serverName);
  current.reconnectAttempts?.delete(serverName);
  const entry = current.entries.get(serverName);
  if (entry) entry.reconnectTimer = undefined;
}

function watchClient(current, runtime, serverName, client, Mcp) {
  client.onNotification('notifications/tools/list_changed', () => {
    const entry = current.entries.get(serverName);
    if (!entry || entry.client !== client || entry.closing) return;
    clearTimeout(entry.refreshTimer);
    entry.refreshTimer = setTimeout(() => {
      const active = state;
      if (!active || active !== current || entry.client !== client || entry.closing) return;
      const timeoutMs = Math.max(1, Number(entry.server.timeoutSeconds) || 60) * 1_000;
      void client.listTools({ timeoutMs })
        .then((listed) => updateServerTools(runtime, serverName, client, listed))
        .catch((error) => {
          if (!isCurrentState(current) || !entryIsCurrent(current, serverName, client)) return;
          const message = error instanceof Error ? error.message : String(error);
          setServerError(current, serverName, entry.redact ? entry.redact(message) : message);
        });
    }, 100);
    entry.refreshTimer.unref?.();
  });
  client.onError((error) => {
    if (!entryIsCurrent(current, serverName, client)) return;
    const entry = current.entries.get(serverName);
    setServerError(current, serverName, entry.redact ? entry.redact(error.message) : error.message);
  });
  client.onClose(() => {
    if (!entryIsCurrent(current, serverName, client) || current.closing) return;
    const entry = current.entries.get(serverName);
    if (!entry) return;
    entry.closed = true;
    current.entries.delete(serverName);
    current.closingEntries.add(entry);
    void closeEntry(entry).finally(() => current.closingEntries.delete(entry));
    setServerError(current, serverName, '连接已断开，正在重连');
    const modulesPromise = Promise.all([
      import('@earendil-works/pi-durable'),
      import('@earendil-works/pi-ai'),
      import('@earendil-works/pi-mcp'),
    ]);
    void modulesPromise.then(([durable, piAi, McpModule]) => {
      if (!isCurrentState(current)) return;
      rebuildRegistry(current, durable, piAi, McpModule);
      if (!current.entries.has(serverName)) {
        scheduleReconnect(current, runtime, serverName);
      }
    }).catch(() => {});
  });
}

function entryIsCurrent(current, serverName, client) {
  return current?.entries.get(serverName)?.client === client;
}

async function connectServer(current, server, Mcp) {
  const {
    client,
    transport,
    diagnostics, redact, failure,
  } = await createClient(server, Mcp);
  try {
    const timeoutMs = Math.max(1, Number(server.timeoutSeconds) || 60) * 1_000;
    const tools = client.serverCapabilities?.tools
      ? await client.listTools({ timeoutMs })
      : [];
    return {
      server,
      client,
      transport,
      diagnostics,
      tools: redact(tools),
      redact,
      instructions: redact(client.instructions?.trim() || ''),
      signature: connectionSignature(server),
      registeredTools: [],
      activeCalls: 0,
      closing: false,
      closed: false,
      closePromise: undefined,
      retired: false,
      retiredSet: undefined,
      refreshTimer: undefined,
      reconnectTimer: undefined,
    };
  } catch (error) {
    await closeClientResources(client, transport);
    throw failure(error);
  }
}

async function performReload(runtime, changedSecret) {
  const [
    durable,
    piAi,
    Mcp,
  ] = await Promise.all([
    import('@earendil-works/pi-durable'),
    import('@earendil-works/pi-ai'),
    import('@earendil-works/pi-mcp'),
  ]);
  if (state && state.runtime !== runtime) await disposeMcpState(state);
  if (!state) {
    state = {
      runtime,
      entries: new Map(),
      extensions: new Map(),
      catalogExtension: undefined,
      tools: [],
      errors: [],
      reconnectTimers: new Map(),
      reconnectAttempts: new Map(),
      retiredEntries: new Set(),
      closingEntries: new Set(),
      refreshedAt: 0,
      closing: false,
      closePromise: undefined,
    };
  }
  const current = state;
  current.closing = false;
  const listed = (await getStudioDatabase()
    .listMcpServersAsync({ includeSecrets: true }))
    .filter((server) => server.enabled);
  const invalid = new Map();
  const servers = [];
  for (const server of listed) {
    try {
      connectionSecretNames(server);
      servers.push(server.transport === 'http'
        ? {
            ...server,
            url: normalizeSecureHttpUrl(server.url, {
              label: `MCP「${server.name}」地址`,
            }),
          }
        : server);
    } catch (error) {
      invalid.set(server.name, error instanceof Error ? error.message : String(error));
    }
  }
  const desired = new Map(servers.map((server) => [server.name, server]));

  for (const [serverName, entry] of [...current.entries]) {
    const next = desired.get(serverName);
    const rotated = changedSecret && next && connectionSecretNames(next).includes(changedSecret);
    if (next && !rotated && entry.signature === connectionSignature(next)) {
      // Exposure, descriptions and per-tool overrides affect the registry but
      // do not require reconnecting the MCP client.
      entry.server = next;
      clearReconnect(current, serverName);
    } else {
      current.entries.delete(serverName);
      clearReconnect(current, serverName);
      setServerError(current, serverName, '');
      await retireEntry(current, entry);
    }
  }

  const pending = servers.filter((server) => !current.entries.has(server.name));
  await Promise.all(pending.map(async (server) => {
    try {
      const entry = await connectServer(current, server, Mcp);
      if (entry.signature !== connectionSignature(server)) {
        await retireEntry(current, entry);
        return;
      }
      current.entries.set(server.name, entry);
      clearReconnect(current, server.name);
      setServerError(current, server.name, '');
      watchClient(current, runtime, server.name, entry.client, Mcp);
    } catch (error) {
      setServerError(current, server.name, error instanceof Error ? error.message : String(error));
    }
  }));

  for (const serverName of desired.keys()) {
    const error = current.errors.find((item) => item.server === serverName);
    if (!current.entries.has(serverName) && !error) {
      setServerError(current, serverName, '连接失败');
    }
  }
  for (const [serverName, message] of invalid) {
    setServerError(current, serverName, message);
  }
  rebuildRegistry(current, durable, piAi, Mcp);
  current.refreshedAt = Date.now();
  return mcpSnapshot();
}

async function refreshMigratedMcp(names) {
  if (!state || state.closing) return;
  const current = state;
  // The migration changes connection signatures. A single reload picks up
  // every migrated server, leaving unchanged clients and active calls alone.
  const task = reloadChain.then(async () => {
    if (!isCurrentState(current) || !names.some(name => current.entries.has(name))) return;
    const snapshot = await performReload(current.runtime);
    if (snapshot.errors.some(error => names.includes(error.server))) throw new Error('MCP 重新连接失败');
  });
  reloadChain = task.catch(() => {});
  return task;
}

async function refreshMcpForSecret(name) {
  if (!state || state.closing) return;
  const current = state;
  const task = reloadChain.then(async () => {
    if (!isCurrentState(current)) return;
    const affected = (await getStudioDatabase().listMcpServersAsync({ includeSecrets: true }))
      .filter(server => server.enabled && [...Object.values(server.env), ...Object.values(server.headers)]
        .some(value => value.includes(`{{secret:${name}}}`)));
    if (!affected.length) return;
    const snapshot = await performReload(current.runtime, name);
    if (snapshot.errors.some(error => affected.some(server => server.name === error.server))) {
      throw new Error('MCP 重新连接失败');
    }
  });
  reloadChain = task.catch(() => {});
  return task;
}

function reloadMcpServers(runtime) {
  const task = reloadChain.then(
    () => performReload(runtime),
    () => performReload(runtime),
  );
  reloadChain = task.catch(() => {});
  return task;
}

function mcpSnapshot() {
  return {
    runtimeNames: state
      ? [
          ...state.extensions.keys()].map(runtimeName).concat(
            state.catalogExtension ? [CATALOG_RUNTIME] : [],
          )
      : [],
    catalogRuntimeName: CATALOG_RUNTIME,
    tools: state?.tools || [],
    errors: state?.errors || [],
    servers: state
      ? [...state.entries.values()]
          .map((entry) => ({
            name: entry.server.name,
            description: entry.server.description || '',
            exposure: entry.server.exposure,
            connected: entry.client.connectionState === 'connected',
            toolCount: entry.tools.length,
            instructions: entry.instructions,
            stderr: entry.diagnostics?.() || '',
          }))
          .sort((left, right) => left.name.localeCompare(right.name))
      : [],
    refreshedAt: state?.refreshedAt || 0,
  };
}

async function invalidateMcpConnection(serverName) {
  const current = state;
  const entry = current?.entries.get(serverName);
  if (!current || !entry) return false;
  current.entries.delete(serverName);
  clearReconnect(current, serverName);
  await retireEntry(current, entry);
  current.refreshedAt = Date.now();
  return true;
}

function disposeMcpState(current) {
  if (!current) return Promise.resolve();
  if (current.closePromise) return current.closePromise;
  current.closing = true;
  if (state === current) state = undefined;
  pendingDisposals.add(current);
  current.closePromise = (async () => {
    for (const timer of current.reconnectTimers.values()) clearTimeout(timer);
    current.reconnectTimers.clear();
    current.reconnectAttempts?.clear();
    for (const extension of current.extensions.values()) {
      try { current.runtime.registry.uninstall(extension); } catch { /* runtime may already be closed */ }
    }
    if (current.catalogExtension) {
      try { current.runtime.registry.uninstall(current.catalogExtension); } catch { /* already gone */ }
    }
    const entries = new Set([
      ...current.entries.values(),
      ...current.retiredEntries,
      ...current.closingEntries,
    ]);
    await Promise.allSettled([...entries].map((entry) => closeEntry(entry)));
    current.entries.clear();
    current.retiredEntries.clear();
    current.closingEntries.clear();
  })().finally(() => {
    pendingDisposals.delete(current);
  });
  return current.closePromise;
}

async function closeMcpRuntime() {
  await reloadChain.catch(() => {});
  while (state || pendingDisposals.size > 0) {
    const closing = new Set(pendingDisposals);
    if (state) closing.add(state);
    await Promise.allSettled([...closing].map((current) => disposeMcpState(current)));
  }
}

async function testMcpConnection(server) {
  const Mcp = await import('@earendil-works/pi-mcp');
  const tested = server.transport === 'http'
    ? {
        ...server,
        url: normalizeSecureHttpUrl(server.url, { label: `MCP「${server.name}」地址` }),
      }
    : server;
  const startedAt = Date.now();
  const { client, transport, diagnostics, redact, failure } = await createClient(tested, Mcp);
  try {
    const timeoutMs = Math.max(1, Number(tested.timeoutSeconds) || 60) * 1_000;
    const tools = client.serverCapabilities?.tools
      ? await client.listTools({ timeoutMs })
      : [];
    const resources = client.serverCapabilities?.resources
      ? await client.listResources({ timeoutMs })
      : [];
    return {
      ok: true,
      durationMs: Date.now() - startedAt,
      instructions: redact(String(client.instructions || '')).trim().slice(0, 2_000),
      capabilities: {
        tools: Boolean(client.serverCapabilities?.tools),
        resources: Boolean(client.serverCapabilities?.resources),
        // pi-mcp exposes tools and resources; prompts remain intentionally unintegrated.
        prompts: false,
      },
      tools: redact(tools).map(tool => ({
        name: String(tool.name || '').slice(0, 200),
        title: String(tool.title || '').slice(0, 240),
        description: String(tool.description || '').slice(0, 1_000),
        argumentCount: Object.keys(tool.inputSchema?.properties || {}).length,
        requiredCount: Array.isArray(tool.inputSchema?.required) ? tool.inputSchema.required.length : 0,
        exposure: toolExposureFor(tested, tool.name),
      })),
      resources: redact(resources).map(resource => ({
        uri: String(resource.uri || '').slice(0, 1_000),
        name: String(resource.name || '').slice(0, 240),
        mimeType: String(resource.mimeType || '').slice(0, 200),
      })),
      prompts: [],
      stderr: diagnostics(),
    };
  } catch (error) {
    throw failure(error);
  } finally {
    await closeClientResources(client, transport);
  }
}

module.exports = {
  CATALOG_RUNTIME,
  closeMcpRuntime,
  invalidateMcpConnection,
  mcpSnapshot,
  reloadMcpServers,
  refreshMcpForSecret,
  refreshMigratedMcp,
  runtimeName,
  testMcpConnection,
  toolExposureFor,
  toolName,
  __test: {
    boundedMcpOutput,
    closeClientResources,
    closeEntry,
    connectionSignature,
    connectionCredentials,
    currentState: () => state,
    diagnosticTail,
    disposeMcpState,
    extractMarkedPath,
    failureWithDiagnostics,
    mcpClientEnvironment,
    mcpToolRegistration,
    resolveMcpSpawnEnvironment,
    retireEntry,
    scheduleReconnect,
    updateServerTools,
    utf8Prefix,
    utf8Suffix,
    watchClient,
  },
};
