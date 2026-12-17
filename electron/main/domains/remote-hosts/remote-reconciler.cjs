/**
 * Zero-Daemon Remote Placement Launcher & Pull-Based Reconciler (Phase 3).
 *
 * Protocol invariants (remote-hosts-design.md Sections 1 & 2):
 * - Single-Home ownership via atomic `ln owner.<nonce>.tmp owner.json` with `ownerGeneration`.
 * - Atomic `slot` adjudication via writing complete `slot.<nonce>.tmp` then `ln tmp slot`.
 * - Wrapper MUST atomically write `meta.json` (`.tmp` + `mv`) BEFORE `exec`ing the Agent,
 *   and MUST `unset PI_AGENT_LAUNCH_TOKEN` before `exec`ing third-party CLIs.
 * - Authoritative truth for `running` vs terminal is ONLY Home's live OS process
 *   incarnation check (`hostBootId + pid + procStartTime`); `status.json` is strictly an
 *   advisory hint and NEVER overrides a live OS process.
 * - Home -> Remote inbox delivery writes JSON strictly into `inbox/<seq>.json`; optional
 *   `tmux send-keys` sends ONLY fixed constant `"check inbox"`, never interpolating user text.
 */

const crypto = require('node:crypto');
const os = require('node:os');
const { remoteRunsBaseDir } = require('../../core/studio-paths.cjs');
const { execBounded, redactErrorText } = require('./ssh-client.cjs');
const {
  assertMutateFence,
  createPlacementStore,
  isTerminalPlacementState,
} = require('./placement-state-machine.cjs');

const FIXED_TMUX_WAKE_LITERAL = 'check inbox';
const SAFE_REQUEST_KEY_RE = /^rk_[a-f0-9]{8,40}$/;
const MAX_STALE_BASE_COMMITS = 20;

function shQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function assertSafeRequestKey(requestKey) {
  if (!SAFE_REQUEST_KEY_RE.test(String(requestKey || ''))) {
    throw new Error(`非法 request_key：${requestKey}`);
  }
}

/**
 * POSIX helper snippet to read live hostBootId (NEVER falls back to kern.boottime).
 */
const LIVE_BOOT_ID_SNIPPET = [
  'BOOT_ID=""',
  'if [ -r /proc/sys/kernel/random/boot_id ]; then BOOT_ID="$(cat /proc/sys/kernel/random/boot_id 2>/dev/null | tr -d "\\r\\n")";',
  'elif command -v sysctl >/dev/null 2>&1; then BOOT_ID="$(sysctl -n kern.bootsessionuuid 2>/dev/null | tr -d "\\r\\n")"; fi',
].join('\n');

/**
 * POSIX helper snippet to inspect a process incarnation start time by PID.
 * Sets `$PROC_ALIVE` (`1` or `0`) and `$PROC_START`.
 */
const PROC_START_FN_SNIPPET = [
  'pi_proc_start() {',
  '  P="$1"',
  '  if [ -z "$P" ] || ! kill -0 "$P" 2>/dev/null; then printf ""; return 1; fi',
  '  if [ -r "/proc/$P/stat" ]; then',
  '    awk \'{ sub(/^.*\\) /, ""); print $20 }\' "/proc/$P/stat" 2>/dev/null || true',
  '  else',
  '    ps -o lstart= -p "$P" 2>/dev/null | tr -s " " | sed "s/^ //;s/ $//" || true',
  '  fi',
  '}',
].join('\n');

function buildLiveBootIdCommand() {
  return `${LIVE_BOOT_ID_SNIPPET}; printf "__PI_BOOT__=%s\\n" "$BOOT_ID"`;
}

function buildClaimOwnerCommand({
  homeInstanceId,
  hostname = os.hostname(),
  forceTakeover = false,
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  const nonce = crypto.randomBytes(6).toString('hex');
  const nowSec = Math.floor(Date.now() / 1000);
  const ownerJsonGen1 = JSON.stringify({
    homeInstanceId,
    ownerGeneration: 1,
    hostname,
    claimedAt: nowSec,
  });

  return [
    `BASE=${runsBaseDir}`,
    'mkdir -p "$BASE" && chmod 700 "$BASE"',
    `TMP="$BASE/owner.${nonce}.tmp"`,
    `printf "%s\\n" ${shQuote(ownerJsonGen1)} > "$TMP"`,
    'if ln "$TMP" "$BASE/owner.json" 2>/dev/null; then',
    '  rm -f "$TMP"',
    '  printf "__PI_OWNER_RESULT__=claimed\\n__PI_OWNER_GEN__=1\\n"',
    'else',
    '  rm -f "$TMP"',
    '  CUR="$(cat "$BASE/owner.json" 2>/dev/null || true)"',
    '  CUR_HOME="$(printf "%s" "$CUR" | sed -n \'s/.*"homeInstanceId":"\\([^"]*\\)".*/\\1/p\')"',
    '  CUR_GEN="$(printf "%s" "$CUR" | sed -n \'s/.*"ownerGeneration":\\([0-9]*\\).*/\\1/p\')"',
    '  [ -z "$CUR_GEN" ] && CUR_GEN=1',
    `  if [ "$CUR_HOME" = ${shQuote(homeInstanceId)} ]; then`,
    '    printf "__PI_OWNER_RESULT__=existing\\n__PI_OWNER_GEN__=%s\\n" "$CUR_GEN"',
    `  elif [ ${forceTakeover ? '1' : '0'} -eq 1 ]; then`,
    '    NEXT_GEN=$((CUR_GEN + 1))',
    `    NEXT_JSON=$(printf '{"homeInstanceId":%s,"ownerGeneration":%s,"hostname":%s,"claimedAt":%s}' ${shQuote(JSON.stringify(homeInstanceId))} "$NEXT_GEN" ${shQuote(JSON.stringify(hostname))} ${nowSec})`,
    `    TMP2="$BASE/owner.${nonce}.takeover.tmp"`,
    '    printf "%s\\n" "$NEXT_JSON" > "$TMP2" && mv -f "$TMP2" "$BASE/owner.json"',
    '    printf "__PI_OWNER_RESULT__=takeover\\n__PI_OWNER_GEN__=%s\\n" "$NEXT_GEN"',
    '  else',
    '    printf "__PI_OWNER_RESULT__=conflict\\n__PI_OWNER_GEN__=%s\\n__PI_OWNER_HOME__=%s\\n" "$CUR_GEN" "$CUR_HOME"',
    '  fi',
    'fi',
  ].join('\n');
}

/**
 * Build the atomic zero-daemon remote launch wrapper script.
 * Guarantees:
 * 1. Verifies `owner.json` generation inside the same remote shell invocation.
 * 2. Atomically creates `slot` via complete temp file + `ln tmp slot`.
 * 3. Writes `meta.json` atomically BEFORE `exec`ing the Agent (preserving agentPid/startTime).
 * 4. Unsets `PI_AGENT_LAUNCH_TOKEN` before `exec`ing the Agent command.
 * 5. Writes advisory `status.json` on Agent exit.
 */
function buildWrapperLaunchCommand({
  requestKey,
  ownerGeneration,
  launchTokenSha256,
  consumerGeneration,
  workdir = '',
  command,
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  assertSafeRequestKey(requestKey);
  const nonce = crypto.randomBytes(6).toString('hex');

  return [
    'set -u',
    LIVE_BOOT_ID_SNIPPET,
    PROC_START_FN_SNIPPET,
    `BASE=${runsBaseDir}`,
    `RUN_DIR="$BASE/runs/${requestKey}"`,
    'mkdir -p "$RUN_DIR/inbox" && chmod 700 "$BASE" "$RUN_DIR"',
    // 1. Check ownerGeneration fence atomically in same command
    'CUR="$(cat "$BASE/owner.json" 2>/dev/null || true)"',
    'CUR_GEN="$(printf "%s" "$CUR" | sed -n \'s/.*"ownerGeneration":\\([0-9]*\\).*/\\1/p\')"',
    `if [ -z "$CUR_GEN" ] || [ "$CUR_GEN" -ne ${Number(ownerGeneration)} ]; then`,
    '  printf "__PI_FENCED__=%s\\n" "${CUR_GEN:-0}"',
    '  exit 0',
    'fi',
    // 2. Atomic slot claim via complete temp file + ln
    'WRAPPER_PID=$$',
    'WRAPPER_START="$(pi_proc_start "$WRAPPER_PID")"',
    `SLOT_TMP="$RUN_DIR/slot.${nonce}.tmp"`,
    `printf "started %s %s %s %s\\n" "$WRAPPER_PID" "$WRAPPER_START" "$BOOT_ID" "${Number(ownerGeneration)}" > "$SLOT_TMP"`,
    'if ! ln "$SLOT_TMP" "$RUN_DIR/slot" 2>/dev/null; then',
    '  rm -f "$SLOT_TMP"',
    '  EXISTING_SLOT="$(cat "$RUN_DIR/slot" 2>/dev/null || true)"',
    '  printf "__PI_SLOT_EXISTS__=%s\\n" "$EXISTING_SLOT"',
    '  exit 0',
    'fi',
    'rm -f "$SLOT_TMP"',
    // 3. Launch detached child that writes meta.json BEFORE exec, and strips PI_AGENT_LAUNCH_TOKEN
    `AGENT_CMD=${shQuote(command)}`,
    `AGENT_WORKDIR=${shQuote(workdir || '')}`,
    '( sh -c \'',
    '  set -u',
    '  AGENT_PID=$$',
    '  if [ -r "/proc/$AGENT_PID/stat" ]; then',
    '    AGENT_START="$(awk "{ sub(/^.*\\\\) /, \\"\\"); print \\$20 }" "/proc/$AGENT_PID/stat" 2>/dev/null || true)"',
    '  else',
    '    AGENT_START="$(ps -o lstart= -p "$AGENT_PID" 2>/dev/null | tr -s " " | sed "s/^ //;s/ $//" || true)"',
    '  fi',
    '  META_TMP="$1/meta.tmp.$$"',
    '  printf "{\\"requestKey\\":\\"%s\\",\\"ownerGeneration\\":%s,\\"hostBootId\\":\\"%s\\",\\"agentPid\\":%s,\\"agentProcStartTime\\":\\"%s\\",\\"consumerGeneration\\":%s,\\"launchTokenSha256\\":\\"%s\\",\\"startedAt\\":%s}\\n" "$2" "$3" "$4" "$AGENT_PID" "$AGENT_START" "$5" "$6" "$(date +%s)" > "$META_TMP"',
    '  mv -f "$META_TMP" "$1/meta.json"',
    '  unset PI_AGENT_LAUNCH_TOKEN',
    '  if [ -n "$8" ]; then cd "$8" || exit 126; fi',
    '  exec sh -c "$7"',
    `\' -- "$RUN_DIR" ${shQuote(requestKey)} "${Number(ownerGeneration)}" "$BOOT_ID" "${Number(consumerGeneration)}" ${shQuote(launchTokenSha256)} "$AGENT_CMD" "$AGENT_WORKDIR" >"$RUN_DIR/stdout.log" 2>"$RUN_DIR/stderr.log" < /dev/null &`,
    '  CHILD_PID=$!',
    '  wait "$CHILD_PID"',
    '  EXIT_RC=$?',
    '  ST_TMP="$RUN_DIR/status.tmp.$$"',
    '  printf "{\\"exitCode\\":%s,\\"finishedAt\\":%s}\\n" "$EXIT_RC" "$(date +%s)" > "$ST_TMP"',
    '  mv -f "$ST_TMP" "$RUN_DIR/status.json"',
    ') >/dev/null 2>&1 &',
    // Wait briefly (up to 2s) for meta.json to be atomically committed before returning receipt
    'TRIES=0',
    'while [ ! -f "$RUN_DIR/meta.json" ] && [ "$TRIES" -lt 40 ]; do',
    '  sleep 0.05',
    '  TRIES=$((TRIES + 1))',
    'done',
    'printf "__PI_BOOT__=%s\\n" "$BOOT_ID"',
    'printf "__PI_WRAPPER_PID__=%s\\n" "$WRAPPER_PID"',
    'printf "__PI_WRAPPER_START__=%s\\n" "$WRAPPER_START"',
    'if [ -f "$RUN_DIR/meta.json" ]; then',
    '  printf "__PI_META__=%s\\n" "$(cat "$RUN_DIR/meta.json" | tr -d "\\r\\n")"',
    'fi',
  ].join('\n');
}

function buildInspectAndReconcileCommand({
  requestKey,
  expectedOwnerGen,
  attemptCancelIfNoMeta = false,
  homeInstanceId = '',
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  assertSafeRequestKey(requestKey);
  const nonce = crypto.randomBytes(6).toString('hex');
  const nowSec = Math.floor(Date.now() / 1000);

  return [
    'set -u',
    LIVE_BOOT_ID_SNIPPET,
    PROC_START_FN_SNIPPET,
    `BASE=${runsBaseDir}`,
    `RUN_DIR="$BASE/runs/${requestKey}"`,
    'CUR_OWNER="$(cat "$BASE/owner.json" 2>/dev/null || true)"',
    'CUR_GEN="$(printf "%s" "$CUR_OWNER" | sed -n \'s/.*"ownerGeneration":\\([0-9]*\\).*/\\1/p\')"',
    'printf "__PI_BOOT__=%s\\n" "$BOOT_ID"',
    'printf "__PI_OWNER_GEN__=%s\\n" "${CUR_GEN:-0}"',
    `if [ -n "$CUR_GEN" ] && [ "$CUR_GEN" -gt ${Number(expectedOwnerGen)} ]; then`,
    '  printf "__PI_FENCED__=%s\\n" "$CUR_GEN"',
    '  exit 0',
    'fi',
    'if [ ! -f "$RUN_DIR/meta.json" ] && [ ' + (attemptCancelIfNoMeta ? '1' : '0') + ' -eq 1 ]; then',
    '  mkdir -p "$RUN_DIR" && chmod 700 "$RUN_DIR"',
    `  CANCEL_TMP="$RUN_DIR/slot.${nonce}.cancel.tmp"`,
    `  printf "cancelled %s %s %s\\n" ${shQuote(homeInstanceId)} "${Number(expectedOwnerGen)}" "${nowSec}" > "$CANCEL_TMP"`,
    '  if ln "$CANCEL_TMP" "$RUN_DIR/slot" 2>/dev/null; then',
    '    rm -f "$CANCEL_TMP"',
    '    printf "__PI_CANCEL_WON__=1\\n"',
    '  else',
    '    rm -f "$CANCEL_TMP"',
    '    printf "__PI_CANCEL_WON__=0\\n"',
    '  fi',
    'fi',
    'SLOT_LINE="$(cat "$RUN_DIR/slot" 2>/dev/null | head -n 1 || true)"',
    'printf "__PI_SLOT__=%s\\n" "$SLOT_LINE"',
    'if [ -f "$RUN_DIR/meta.json" ]; then',
    '  META_JSON="$(cat "$RUN_DIR/meta.json" | tr -d "\\r\\n")"',
    '  printf "__PI_META__=%s\\n" "$META_JSON"',
    '  APID="$(printf "%s" "$META_JSON" | sed -n \'s/.*"agentPid":\\([0-9]*\\).*/\\1/p\')"',
    '  if [ -n "$APID" ]; then',
    '    ASTART="$(pi_proc_start "$APID")"',
    '    if [ -n "$ASTART" ]; then',
    '      printf "__PI_AGENT_ALIVE__=1\\n__PI_AGENT_START__=%s\\n" "$ASTART"',
    '    else',
    '      printf "__PI_AGENT_ALIVE__=0\\n"',
    '    fi',
    '  fi',
    'fi',
    // Also check wrapper PID from slot if slot is `started <wpid> ...`
    'case "$SLOT_LINE" in',
    '  started\\ *)',
    '    WPID="$(printf "%s" "$SLOT_LINE" | awk \'{print $2}\')"',
    '    if [ -n "$WPID" ]; then',
    '      WSTART="$(pi_proc_start "$WPID")"',
    '      if [ -n "$WSTART" ]; then',
    '        printf "__PI_WRAPPER_ALIVE__=1\\n__PI_WRAPPER_START__=%s\\n" "$WSTART"',
    '      else',
    '        printf "__PI_WRAPPER_ALIVE__=0\\n"',
    '      fi',
    '    fi',
    '    ;;',
    'esac',
    'if [ -f "$RUN_DIR/status.json" ]; then',
    '  printf "__PI_STATUS__=%s\\n" "$(cat "$RUN_DIR/status.json" | tr -d "\\r\\n")"',
    'fi',
  ].join('\n');
}

function buildStopProcessCommand({
  pid,
  expectedOwnerGen,
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    throw new Error('无效的远端 PID');
  }
  return [
    `BASE=${runsBaseDir}`,
    'CUR_OWNER="$(cat "$BASE/owner.json" 2>/dev/null || true)"',
    'CUR_GEN="$(printf "%s" "$CUR_OWNER" | sed -n \'s/.*"ownerGeneration":\\([0-9]*\\).*/\\1/p\')"',
    `if [ -n "$CUR_GEN" ] && [ "$CUR_GEN" -gt ${Number(expectedOwnerGen)} ]; then`,
    '  printf "__PI_FENCED__=%s\\n" "$CUR_GEN"',
    '  exit 0',
    'fi',
    `kill -TERM ${numericPid} 2>/dev/null || true`,
    'sleep 0.2',
    `if kill -0 ${numericPid} 2>/dev/null; then printf "__PI_ALIVE_AFTER_TERM__=1\\n"; else printf "__PI_ALIVE_AFTER_TERM__=0\\n"; fi`,
  ].join('\n');
}

function buildWorktreeStaleCheckCommand(workdir) {
  if (!workdir) return 'printf "__PI_BEHIND__=0\\n"';
  return [
    `if [ -d ${shQuote(workdir)} ] && command -v git >/dev/null 2>&1 && git -C ${shQuote(workdir)} rev-parse --is-inside-work-tree >/dev/null 2>&1; then`,
    `  BEHIND="$(git -C ${shQuote(workdir)} rev-list --count HEAD..@{u} 2>/dev/null || printf 0)"`,
    '  printf "__PI_BEHIND__=%s\\n" "$BEHIND"',
    'else',
    '  printf "__PI_BEHIND__=0\\n"',
    'fi',
  ].join('\n');
}

function buildReadPlacementLogsCommand({
  requestKey,
  tmuxSession = '',
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  assertSafeRequestKey(requestKey);
  const safeTmux = tmuxSession && /^[A-Za-z0-9._-]{1,64}$/.test(tmuxSession) ? tmuxSession : '';
  return [
    `BASE=${runsBaseDir}`,
    `RUN_DIR="$BASE/runs/${requestKey}"`,
    safeTmux
      ? `if command -v tmux >/dev/null 2>&1 && tmux has-session -t ${shQuote(safeTmux)} 2>/dev/null; then printf "__PI_LOG_SOURCE__=tmux\\n__PI_LOG_BEGIN__\\n"; tmux capture-pane -p -t ${shQuote(safeTmux)} -S -200 2>/dev/null || true; printf "\\n__PI_LOG_END__\\n"; exit 0; fi`
      : ':',
    'printf "__PI_LOG_SOURCE__=log-files\\n__PI_LOG_BEGIN__\\n"',
    'if [ -f "$RUN_DIR/stdout.log" ]; then tail -n 200 "$RUN_DIR/stdout.log" 2>/dev/null || true; fi',
    'printf "\\n__PI_LOG_END__\\n__PI_ERR_BEGIN__\\n"',
    'if [ -f "$RUN_DIR/stderr.log" ]; then tail -n 80 "$RUN_DIR/stderr.log" 2>/dev/null || true; fi',
    'printf "\\n__PI_ERR_END__\\n"',
  ].join('\n');
}

function buildGcPlacementCommand({
  requestKey,
  expectedOwnerGen,
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  assertSafeRequestKey(requestKey);
  return [
    `BASE=${runsBaseDir}`,
    `RUN_DIR="$BASE/runs/${requestKey}"`,
    'CUR_OWNER="$(cat "$BASE/owner.json" 2>/dev/null || true)"',
    'CUR_GEN="$(printf "%s" "$CUR_OWNER" | sed -n \'s/.*"ownerGeneration":\\([0-9]*\\).*/\\1/p\')"',
    `if [ -n "$CUR_GEN" ] && [ "$CUR_GEN" -gt ${Number(expectedOwnerGen)} ]; then`,
    '  printf "__PI_FENCED__=%s\\n" "$CUR_GEN"',
    '  exit 0',
    'fi',
    'if [ -d "$RUN_DIR" ]; then rm -rf "$RUN_DIR"; printf "__PI_GC__=cleaned\\n"; else printf "__PI_GC__=already_gone\\n"; fi',
  ].join('\n');
}

function buildDeliverInboxCommand({
  requestKey,
  seq,
  payloadJson,
  expectedOwnerGen,
  tmuxSession = '',
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  assertSafeRequestKey(requestKey);
  const paddedSeq = String(Number(seq)).padStart(4, '0');
  const nonce = crypto.randomBytes(4).toString('hex');
  const parts = [
    `BASE=${runsBaseDir}`,
    `INBOX="$BASE/runs/${requestKey}/inbox"`,
    'CUR_OWNER="$(cat "$BASE/owner.json" 2>/dev/null || true)"',
    'CUR_GEN="$(printf "%s" "$CUR_OWNER" | sed -n \'s/.*"ownerGeneration":\\([0-9]*\\).*/\\1/p\')"',
    `if [ -n "$CUR_GEN" ] && [ "$CUR_GEN" -gt ${Number(expectedOwnerGen)} ]; then`,
    '  printf "__PI_FENCED__=%s\\n" "$CUR_GEN"',
    '  exit 0',
    'fi',
    'mkdir -p "$INBOX"',
    `TMP="$INBOX/.${paddedSeq}.${nonce}.tmp"`,
    `printf "%s\\n" ${shQuote(payloadJson)} > "$TMP" && mv -f "$TMP" "$INBOX/${paddedSeq}.json"`,
    'printf "__PI_DELIVERED__=1\\n"',
  ];
  // Strictly send ONLY fixed literal `"check inbox"` — never interpolate user text!
  if (tmuxSession && /^[A-Za-z0-9._-]{1,64}$/.test(tmuxSession)) {
    parts.push(
      `if command -v tmux >/dev/null 2>&1 && tmux has-session -t ${shQuote(tmuxSession)} 2>/dev/null; then tmux send-keys -t ${shQuote(tmuxSession)} ${shQuote(FIXED_TMUX_WAKE_LITERAL)} Enter 2>/dev/null || true; fi`,
    );
  }
  return parts.join('\n');
}

function parseKeyValues(stdout) {
  const map = new Map();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return map;
}

function safeJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function createRemotePlacementsService({
  database,
  hostStore,
  connectHost,
  execFn = execBounded,
  onFingerprintMismatch,
  homeInstanceId,
  runsBaseDir = remoteRunsBaseDir(),
} = {}) {
  const placementStore = createPlacementStore({ database, homeInstanceId });

  async function withHostExec(hostId, fn, connectOptions = {}) {
    let connection;
    try {
      connection = await connectHost(hostId, connectOptions);
    } catch (err) {
      const code = err?.code || 'CONNECTION_FAILED';
      const safeMsg = redactErrorText(err?.message || String(err), err?._secrets || {});
      if (code === 'FINGERPRINT_MISMATCH' && err?.challenge?.hostId) {
        onFingerprintMismatch?.(err.challenge.hostId);
      }
      return {
        ok: false,
        code,
        message: safeMsg,
        ...(err?.challenge ? { challenge: err.challenge } : {}),
      };
    }

    try {
      return await fn(connection.client);
    } finally {
      try { connection.dispose?.(); } catch { /* noop */ }
    }
  }

  async function launchPlacement(input = {}, { commandSummary, ...connectOptions } = {}) {
    const hostRecord = hostStore.getHost(input.hostId);
    if (!hostRecord) {
      return { ok: false, code: 'HOST_NOT_FOUND', message: '远程主机不存在' };
    }
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) {
      return { ok: false, code: 'FENCE_REJECTED', message: '请提供要执行的远端命令' };
    }

    let task;
    try {
      task = placementStore.createTask({
        title: input.taskTitle || command.slice(0, 60),
        description: input.description || '',
        parentTaskId: input.parentTaskId || null,
      });
    } catch (err) {
      return { ok: false, code: err?.code || 'FENCE_REJECTED', message: err.message };
    }

    return withHostExec(hostRecord.id, async (client) => {
      // Step 1: Read LIVE hostBootId (NEVER reuse cached capabilities_json!)
      const bootRes = await execFn(client, buildLiveBootIdCommand(), { timeoutMs: 5_000, maxBytes: 4096 });
      const liveBootId = parseKeyValues(bootRes.stdout).get('__PI_BOOT__') || '';

      // Step 2: Claim or validate single-Home ownership (`owner.json` atomic `ln`)
      const claimRes = await execFn(client, buildClaimOwnerCommand({
        homeInstanceId: placementStore.homeInstanceId,
        forceTakeover: Boolean(input.forceTakeover),
        runsBaseDir,
      }), { timeoutMs: 5_000, maxBytes: 8192 });
      const claimKv = parseKeyValues(claimRes.stdout);
      const ownerResult = claimKv.get('__PI_OWNER_RESULT__');
      const ownerGen = Number(claimKv.get('__PI_OWNER_GEN__')) || 0;

      if (ownerResult === 'conflict') {
        const otherHome = claimKv.get('__PI_OWNER_HOME__') || '另一台 Home';
        return {
          ok: false,
          code: 'OWNER_FENCED',
          message: `远端主机当前由「${otherHome}」(ownerGeneration=${ownerGen}) 持有所有权，如需接管请显式开启强制接管。`,
        };
      }

      const localOwner = placementStore.getOwnership(hostRecord.id);
      if (localOwner && ownerGen > Number(localOwner.owner_generation) && ownerResult !== 'takeover') {
        placementStore.fenceHostPlacements(hostRecord.id, ownerGen);
        return {
          ok: false,
          code: 'OWNER_FENCED',
          message: `远端 ownerGeneration (${ownerGen}) 已超过本机代际 (${localOwner.owner_generation})，本机在途任务已全部标记为 fenced。`,
        };
      }

      placementStore.recordOwnership(hostRecord.id, { ownerGeneration: ownerGen });

      // Step 3: Fail-closed Mutating Fence check
      try {
        assertMutateFence({
          hostRecord,
          hostRevision: hostRecord.hostRevision,
          expectedHostBootId: liveBootId,
          ownerGeneration: ownerGen,
          readyOnly: true,
        });
      } catch (fenceErr) {
        return { ok: false, code: fenceErr.code || 'FENCE_REJECTED', message: fenceErr.message };
      }

      // Step 3b: Optional Git Worktree stale-base guardrail (> 20 commits behind upstream)
      const targetWorkdir = input.workdir || hostRecord.defaultWorkdir || '';
      if (targetWorkdir && !input.allowStaleBase) {
        const staleRes = await execFn(client, buildWorktreeStaleCheckCommand(targetWorkdir), {
          timeoutMs: 5_000,
          maxBytes: 2048,
        });
        const behind = Number(parseKeyValues(staleRes.stdout).get('__PI_BEHIND__')) || 0;
        if (behind > MAX_STALE_BASE_COMMITS) {
          return {
            ok: false,
            code: 'WORKTREE_STALE_BASE',
            behindCount: behind,
            message: `远端工作目录当前落后上游基线 ${behind} 个提交（超过护栏阈值 ${MAX_STALE_BASE_COMMITS}），请先同步分支或勾选「允许落后基线派发 (allowStaleBase)」。`,
          };
        }
      }

      // Step 4: Two-phase WAL-First reservation -> dispatching BEFORE sending SSH bytes
      let reserved;
      try {
        reserved = placementStore.reservePlacement({
          taskId: task.id,
          hostId: hostRecord.id,
          workspaceId: input.workspaceId || null,
          driver: input.driver || 'custom',
          hostRevision: hostRecord.hostRevision,
          ownerGeneration: ownerGen,
          hostBootId: liveBootId,
          workdir: input.workdir || hostRecord.defaultWorkdir || '',
          commandSummary: commandSummary || command,
        });
      } catch (err) {
        return { ok: false, code: err?.code || 'CIRCUIT_BROKEN', message: err.message };
      }

      const { placement, launchTokenSha256 } = reserved;
      const launchCmd = buildWrapperLaunchCommand({
        requestKey: placement.requestKey,
        ownerGeneration: ownerGen,
        launchTokenSha256,
        consumerGeneration: placement.consumerGeneration,
        workdir: placement.workdir,
        command,
        runsBaseDir,
      });

      // WAL-First: commit dispatching + dispatch_started_at BEFORE sending SSH launch bytes!
      placementStore.transitionPlacement(placement.requestKey, 'dispatching', {
        dispatchStartedAt: Date.now(),
      });

      try {
        const launchOut = await execFn(client, launchCmd, { timeoutMs: 10_000, maxBytes: 16 * 1024 });
        if (launchOut.timedOut) {
          const unknown = placementStore.transitionPlacement(placement.requestKey, 'start_unknown', {
            failureReason: '启动回执超时，需对账确认远端进程状态（禁止自动重试）',
          });
          return { ok: true, placement: unknown, note: '启动回执超时，已进入 start_unknown 待对账' };
        }
        const kv = parseKeyValues(launchOut.stdout);
        if (kv.has('__PI_FENCED__')) {
          const remoteGen = Number(kv.get('__PI_FENCED__')) || ownerGen + 1;
          placementStore.fenceHostPlacements(hostRecord.id, remoteGen);
          return {
            ok: false,
            code: 'OWNER_FENCED',
            placement: placementStore.getPlacement(placement.requestKey),
            message: `远端所有权代际已变更为 ${remoteGen}，本次启动已被围栏阻断。`,
          };
        }
        const meta = safeJson(kv.get('__PI_META__'));
        if (!meta || !meta.agentPid) {
          const unknown = placementStore.transitionPlacement(placement.requestKey, 'start_unknown', {
            wrapperPid: Number(kv.get('__PI_WRAPPER_PID__')) || null,
            wrapperProcStartTime: kv.get('__PI_WRAPPER_START__') || '',
            failureReason: '未收到完整 meta.json 回执，需对账确认',
          });
          return { ok: true, placement: unknown, note: '未收到完整 meta.json，已进入 start_unknown 待对账' };
        }

        const accepted = placementStore.transitionPlacement(placement.requestKey, 'accepted', {
          acceptedAt: Date.now(),
          hostBootId: meta.hostBootId || liveBootId,
          agentPid: Number(meta.agentPid),
          agentProcStartTime: String(meta.agentProcStartTime || ''),
          wrapperPid: Number(kv.get('__PI_WRAPPER_PID__')) || null,
          wrapperProcStartTime: kv.get('__PI_WRAPPER_START__') || '',
        });
        return { ok: true, placement: accepted };
      } catch (err) {
        // Sent bytes may already have reached remote -> MUST go to start_unknown, never auto-retry!
        const unknown = placementStore.transitionPlacement(placement.requestKey, 'start_unknown', {
          failureReason: `发送后连接中断：${err instanceof Error ? err.message : String(err)}`,
        });
        return { ok: true, placement: unknown, note: '发送后连接异常，已转入 start_unknown 待对账' };
      }
    }, connectOptions);
  }

  async function reconcilePlacement(requestKey, connectOptions = {}) {
    const current = placementStore.getPlacement(requestKey);
    if (!current) {
      return { ok: false, code: 'PLACEMENT_NOT_FOUND', message: '找不到任务放置记录' };
    }
    if (isTerminalPlacementState(current.state)) {
      return { ok: true, placement: current, note: '已处于终态，无需对账' };
    }

    return withHostExec(current.hostId, async (client) => {
      const cmd = buildInspectAndReconcileCommand({
        requestKey: current.requestKey,
        expectedOwnerGen: current.ownerGeneration,
        attemptCancelIfNoMeta: current.state === 'start_unknown',
        homeInstanceId: placementStore.homeInstanceId,
        runsBaseDir,
      });
      const res = await execFn(client, cmd, { timeoutMs: 8_000, maxBytes: 16 * 1024 });
      const kv = parseKeyValues(res.stdout);

      if (kv.has('__PI_FENCED__')) {
        const remoteGen = Number(kv.get('__PI_FENCED__')) || current.ownerGeneration + 1;
        placementStore.fenceHostPlacements(current.hostId, remoteGen);
        return {
          ok: true,
          placement: placementStore.getPlacement(requestKey),
          note: `远端 ownerGeneration (${remoteGen}) 已超越本机代际，已标为 fenced`,
        };
      }

      const liveBootId = kv.get('__PI_BOOT__') || '';
      const meta = safeJson(kv.get('__PI_META__'));
      const statusHint = safeJson(kv.get('__PI_STATUS__'));
      const slotLine = kv.get('__PI_SLOT__') || '';
      const cancelWon = kv.get('__PI_CANCEL_WON__') === '1';

      // Case A: start_unknown with NO meta.json
      if (current.state === 'start_unknown' && !meta) {
        if (cancelWon || slotLine.startsWith('cancelled ')) {
          const failed = placementStore.transitionPlacement(requestKey, 'failed', {
            neverSentAt: Date.now(),
            failureReason: '对账确认：cancelled 裁决槽胜出（never_started），可安全发起新派发',
          });
          return { ok: true, placement: failed, note: '对账确认从未启动（ln cancelled 胜出）' };
        }
        // Pre-Phase-3 rule: slot won (`started`) but NO meta.json -> NEVER auto-fail or auto-retry!
        const wrapperAlive = kv.get('__PI_WRAPPER_ALIVE__') === '1';
        return {
          ok: true,
          placement: current,
          note: wrapperAlive
            ? 'wrapper 仍在运行但尚未落盘 meta.json，请稍后再次对账'
            : 'slot 已显示 started 但缺失 meta.json 且 wrapper 已退出，保持 start_unknown，仅允许人工裁决（禁止自动重试）',
        };
      }

      // Case B: Authoritative OS incarnation liveness check
      const metaBootId = meta?.hostBootId || current.hostBootId;
      const bootChanged = Boolean(liveBootId && metaBootId && liveBootId !== metaBootId);
      const agentAliveFlag = kv.get('__PI_AGENT_ALIVE__') === '1';
      const liveAgentStart = kv.get('__PI_AGENT_START__') || '';
      const expectedAgentStart = meta?.agentProcStartTime || current.agentProcStartTime;
      const startTimeMatches = !expectedAgentStart || !liveAgentStart || liveAgentStart === expectedAgentStart;
      const osProcessAlive = !bootChanged && agentAliveFlag && startTimeMatches;

      // Trust boundary rule: OS liveness is authoritative; ignore forged status.json while alive!
      if (osProcessAlive) {
        const advisoryConflict = Boolean(statusHint && statusHint.exitCode !== undefined);
        if (current.state === 'accepted' || current.state === 'start_unknown' || current.state === 'stop_unknown') {
          const running = placementStore.transitionPlacement(requestKey, 'running', {
            agentPid: Number(meta?.agentPid || current.agentPid) || null,
            agentProcStartTime: expectedAgentStart,
            hostBootId: metaBootId,
            advisoryConflict,
          });
          return {
            ok: true,
            placement: running,
            note: advisoryConflict
              ? 'OS 复核进程仍在运行，已忽略存在冲突的 status.json 提示文件'
              : 'OS 复核进程存活（running）',
          };
        }
        const updated = placementStore.markAdvisoryConflict(requestKey, advisoryConflict);
        return {
          ok: true,
          placement: updated,
          note: advisoryConflict
            ? 'OS 复核进程仍在运行，已忽略疑似伪造或过期的 status.json'
            : 'OS 复核进程仍在运行',
        };
      }

      // OS confirms process incarnation is GONE -> terminal transition!
      const exitCodeHint = typeof statusHint?.exitCode === 'number' ? statusHint.exitCode : null;
      if (current.state === 'stopping' || current.state === 'stop_unknown') {
        const stopped = placementStore.transitionPlacement(requestKey, 'stopped', {
          exitCodeHint,
          advisoryConflict: false,
        });
        return { ok: true, placement: stopped, note: 'OS 复核确认进程已停止' };
      }

      if (bootChanged) {
        const failed = placementStore.transitionPlacement(requestKey, 'failed', {
          exitCodeHint,
          failureReason: `远端主机已重启（hostBootId 从 ${metaBootId} 变为 ${liveBootId}）`,
          advisoryConflict: false,
        });
        return { ok: true, placement: failed, note: '检测到远端主机重启，任务已标记 failed' };
      }

      // status.json exitCode === 0 only chooses display label (`exited` vs `failed`) AFTER OS confirms dead
      const nextTerminal = exitCodeHint === 0 ? 'exited' : 'failed';
      const done = placementStore.transitionPlacement(requestKey, nextTerminal, {
        exitCodeHint,
        failureReason: nextTerminal === 'failed'
          ? (exitCodeHint !== null ? `远端进程退出（exitCode=${exitCodeHint}）` : 'OS 复核进程已消失且无正常退出提示')
          : '',
        advisoryConflict: false,
      });
      return { ok: true, placement: done, note: `OS 复核确认进程已结束（${nextTerminal}）` };
    }, connectOptions);
  }

  async function stopPlacement(requestKey, connectOptions = {}) {
    const current = placementStore.getPlacement(requestKey);
    if (!current) {
      return { ok: false, code: 'PLACEMENT_NOT_FOUND', message: '找不到任务放置记录' };
    }
    if (!current.agentPid) {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: '尚无已确认的远端 agentPid，无法发送停止指令，请先对账或人工裁决' };
    }

    placementStore.transitionPlacement(requestKey, 'stopping');

    return withHostExec(current.hostId, async (client) => {
      try {
        const res = await execFn(client, buildStopProcessCommand({
          pid: current.agentPid,
          expectedOwnerGen: current.ownerGeneration,
          runsBaseDir,
        }), { timeoutMs: 8_000, maxBytes: 4096 });
        const kv = parseKeyValues(res.stdout);
        if (kv.has('__PI_FENCED__')) {
          placementStore.fenceHostPlacements(current.hostId, Number(kv.get('__PI_FENCED__')) || current.ownerGeneration + 1);
          return { ok: true, placement: placementStore.getPlacement(requestKey), note: '所有权已被接管，已标记 fenced' };
        }
        if (kv.get('__PI_ALIVE_AFTER_TERM__') === '0') {
          const stopped = placementStore.transitionPlacement(requestKey, 'stopped');
          return { ok: true, placement: stopped, note: 'OS 复核确认进程已退出' };
        }
        const unknown = placementStore.transitionPlacement(requestKey, 'stop_unknown', {
          failureReason: '已发送 SIGTERM 但进程尚未退出，需再次对账或人工裁决',
        });
        return { ok: true, placement: unknown, note: '进程尚未退出，已转入 stop_unknown' };
      } catch (err) {
        const unknown = placementStore.transitionPlacement(requestKey, 'stop_unknown', {
          failureReason: `停止指令发送后失联：${err instanceof Error ? err.message : String(err)}`,
        });
        return { ok: true, placement: unknown, note: '停止后失联，已转入 stop_unknown' };
      }
    }, connectOptions);
  }

  function adjudicatePlacement({ requestKey, decision, note = '' } = {}) {
    try {
      const updated = placementStore.adjudicatePlacement(requestKey, decision, note);
      return { ok: true, placement: updated };
    } catch (err) {
      return { ok: false, code: err?.code || 'ILLEGAL_TRANSITION', message: err.message };
    }
  }

  async function sendInboxMessage({ requestKey, kind = 'text', body } = {}, connectOptions = {}) {
    const current = placementStore.getPlacement(requestKey);
    if (!current) return { ok: false, message: '找不到任务放置记录' };
    if (isTerminalPlacementState(current.state)) {
      return { ok: false, message: `任务已处于终态（${current.state}），无法投递消息` };
    }
    const msg = placementStore.enqueueMessage({
      requestKey,
      direction: 'home_to_remote',
      kind,
      payload: { body: String(body ?? ''), sentAt: Date.now() },
    });

    const deliverRes = await withHostExec(current.hostId, async (client) => {
      const res = await execFn(client, buildDeliverInboxCommand({
        requestKey,
        seq: msg.seq,
        payloadJson: JSON.stringify(msg),
        expectedOwnerGen: current.ownerGeneration,
        tmuxSession: current.hasTmux ? current.tmuxSession : '',
        runsBaseDir,
      }), { timeoutMs: 8_000, maxBytes: 4096 });
      const kv = parseKeyValues(res.stdout);
      if (kv.has('__PI_FENCED__')) {
        placementStore.fenceHostPlacements(current.hostId, Number(kv.get('__PI_FENCED__')) || current.ownerGeneration + 1);
        return { ok: false, message: '远端所有权代际已变更，消息投递被围栏拦截' };
      }
      if (kv.get('__PI_DELIVERED__') === '1') {
        placementStore.markMessageDelivered(requestKey, msg.seq);
        return { ok: true, seq: msg.seq, delivered: true };
      }
      return { ok: true, seq: msg.seq, delivered: false, message: '消息已入队等待主机重连后投递' };
    }, connectOptions);

    if (!deliverRes.ok && deliverRes.challenge) return deliverRes;
    if (!deliverRes.ok) {
      // Offline queueing: message stays queued in SQLite; Home offline != failure!
      return { ok: true, seq: msg.seq, delivered: false, message: '远端暂不可达，消息已离线排队' };
    }
    return deliverRes;
  }

  // Main process only. The UI log preview tails 200 lines and uses delimiters
  // that can appear inside a CLI answer, so it cannot serve as a transcript.
  async function readPlacementOutput(requestKey) {
    assertSafeRequestKey(requestKey);
    const current = placementStore.getPlacement(requestKey);
    if (current?.state !== 'exited') return { ok: false, message: '远程任务未正常结束' };
    return withHostExec(current.hostId, async client => {
      const command = `BASE=${runsBaseDir}; cat "$BASE/runs/${requestKey}/stdout.log"`;
      const res = await execFn(client, command, { timeoutMs: 15_000, maxBytes: 4 * 1024 * 1024 });
      if (res.timedOut || res.truncated || res.code) return { ok: false, message: '无法完整读取远程任务输出' };
      return { ok: true, stdout: String(res.stdout || '') };
    });
  }

  async function readPlacementLogs(requestKey, connectOptions = {}) {
    const current = placementStore.getPlacement(requestKey);
    if (!current) {
      return { ok: false, code: 'PLACEMENT_NOT_FOUND', message: '找不到任务放置记录' };
    }
    return withHostExec(current.hostId, async (client) => {
      const res = await execFn(client, buildReadPlacementLogsCommand({
        requestKey: current.requestKey,
        tmuxSession: current.hasTmux ? current.tmuxSession : '',
        runsBaseDir,
      }), { timeoutMs: 6_000, maxBytes: 64 * 1024 });
      const raw = String(res.stdout || '');
      const sourceMatch = raw.match(/__PI_LOG_SOURCE__=([^\r\n]+)/);
      const source = sourceMatch?.[1]?.trim() === 'tmux' ? 'tmux' : 'log-files';
      const extractSection = (startTag, endTag) => {
        const s = raw.indexOf(startTag);
        if (s === -1) return '';
        const from = s + startTag.length;
        const e = raw.indexOf(endTag, from);
        return (e === -1 ? raw.slice(from) : raw.slice(from, e)).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      };
      return {
        ok: true,
        source,
        stdout: extractSection('__PI_LOG_BEGIN__', '__PI_LOG_END__'),
        stderr: extractSection('__PI_ERR_BEGIN__', '__PI_ERR_END__'),
        truncated: Boolean(res.truncated),
      };
    }, connectOptions);
  }

  async function cleanupPlacementRemoteDir(requestKey, connectOptions = {}) {
    const current = placementStore.getPlacement(requestKey);
    if (!current) {
      return { ok: false, code: 'PLACEMENT_NOT_FOUND', message: '找不到任务放置记录' };
    }
    if (!isTerminalPlacementState(current.state)) {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: `仅允许清理已处于终态的远端运行目录（当前状态：${current.state}）` };
    }
    return withHostExec(current.hostId, async (client) => {
      const res = await execFn(client, buildGcPlacementCommand({
        requestKey: current.requestKey,
        expectedOwnerGen: current.ownerGeneration,
        runsBaseDir,
      }), { timeoutMs: 6_000, maxBytes: 4096 });
      const kv = parseKeyValues(res.stdout);
      if (kv.has('__PI_FENCED__')) {
        return { ok: false, code: 'OWNER_FENCED', message: '远端所有权代际已变更，已拒绝清理远端目录' };
      }
      return {
        ok: true,
        placement: current,
        note: kv.get('__PI_GC__') === 'cleaned' ? '已安全清理远端 runs 目录' : '远端 runs 目录已不存在',
      };
    }, connectOptions);
  }

  return {
    store: placementStore,
    listPlacements: (hostId) => placementStore.listPlacements(hostId),
    getPlacement: (requestKey) => placementStore.getPlacement(requestKey),
    launchPlacement,
    reconcilePlacement,
    stopPlacement,
    adjudicatePlacement,
    sendInboxMessage,
    readPlacementLogs,
    readPlacementOutput,
    cleanupPlacementRemoteDir,
    recoverOnStartup: () => placementStore.recoverInFlightOnStartup(),
    hasUnsettledPlacements: (hostId) => placementStore.hasUnsettledPlacements(hostId),
  };
}

module.exports = {
  FIXED_TMUX_WAKE_LITERAL,
  MAX_STALE_BASE_COMMITS,
  buildLiveBootIdCommand,
  buildClaimOwnerCommand,
  buildWrapperLaunchCommand,
  buildInspectAndReconcileCommand,
  buildStopProcessCommand,
  buildWorktreeStaleCheckCommand,
  buildReadPlacementLogsCommand,
  buildGcPlacementCommand,
  buildDeliverInboxCommand,
  createRemotePlacementsService,
};
