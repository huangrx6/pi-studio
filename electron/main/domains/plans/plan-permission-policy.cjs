/**
 * Strict allowlist, capability annotation registry, and 3-way exfiltration guard
 * (Rule B) for unattended scheduled plan runs.
 *
 * Design principles:
 * 1. Allowlist, never blacklist: every tool resolves to a closed capability
 *    category. Any unannotated / dynamically registered tool resolves to
 *    `unknown` (`untrustedInput: true, egressChannel: true, requiresAudit: true`)
 *    and is rejected fail-closed in unattended mode.
 * 2. Single source of truth for Rule B: outbound egress is hard-denied on
 *    `trigger === 'scheduled'` whenever ALL THREE hold simultaneously:
 *    (a) private read root exists (projectCwd, non-managed workdir, or non-managed readRoots),
 *    (b) any untrusted input source exists (independent of `allow.external_read` —
 *        includes browser/MCP/mail/IM/Notion/web/desktop reads, non-managed readRoots,
 *        network-fetching shell commands, or any unannotated tool),
 *    (c) an external egress channel exists (external_write, messaging, browser_interact,
 *        browser_external, browser_open/navigate, desktop_control, shell, or unknown).
 * 3. Honest boundaries: static checks and allowlists are NOT an OS sandbox; when
 *    non-managed readRoots exist, shell is disabled by default unless explicitly
 *    acknowledged, and warnings state plainly that shell can read user-accessible files.
 */

const { parseShell } = require('../permissions/index.cjs');
const { isManagedPlanPath } = require('./plan-storage.cjs');

/** Timeout for interactive confirmation dialogs during a user-triggered manual plan run. */
const MANUAL_PLAN_CONFIRM_TIMEOUT_MS = 2 * 60 * 1000;

const TOOL_CAPABILITY_CATEGORIES = Object.freeze([
  'local_read',
  'local_write',
  'orchestration',
  'shell',
  'external_read',
  'external_write',
  'messaging',
  'browser_interact',
  'browser_external',
  'desktop_read',
  'desktop_control',
  'interactive',
  'unknown',
]);

const PLAN_PERMISSION_MODES = new Set(['safe', 'workspace', 'custom']);

const PLAN_CAPABILITY_KEYS = Object.freeze([
  'local_read',
  'local_write',
  'orchestration',
  'external_read',
  'external_write',
  'messaging',
  'shell',
  'browser_interact',
  'browser_external',
  'desktop_read',
  'desktop_control',
]);

const PRESET_ALLOW_DEFAULTS = Object.freeze({
  safe: Object.freeze({
    local_read: true,
    local_write: true,
    orchestration: true,
    external_read: false,
    external_write: false,
    messaging: false,
    shell: false,
    browser_interact: false,
    browser_external: false,
    desktop_read: false,
    desktop_control: false,
  }),
  workspace: Object.freeze({
    local_read: true,
    local_write: true,
    orchestration: true,
    external_read: false,
    external_write: false,
    messaging: false,
    shell: true,
    browser_interact: false,
    browser_external: false,
    desktop_read: false,
    desktop_control: false,
  }),
  custom: Object.freeze({
    local_read: true,
    local_write: false,
    orchestration: true,
    external_read: false,
    external_write: false,
    messaging: false,
    shell: false,
    browser_interact: false,
    browser_external: false,
    desktop_read: false,
    desktop_control: false,
  }),
});

/**
 * Explicit capability annotations for every built-in Studio & Durable tool
 * plus common interactive tool aliases.
 */
const BUILTIN_TOOL_ANNOTATIONS = Object.freeze({
  // Local read / workspace observation
  read: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  ls: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  find: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  grep: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  tool_search: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  todo: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  workbench_refresh: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  long_task: Object.freeze({ category: 'local_read', untrustedInput: false, egressChannel: false, requiresAudit: false }),

  // Local write
  write: Object.freeze({ category: 'local_write', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  edit: Object.freeze({ category: 'local_write', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  browser_download: Object.freeze({ category: 'local_write', untrustedInput: true, egressChannel: false, requiresAudit: false }),

  // Agent orchestration (descendants inherit the exact same run policy & audit lock)
  subagent: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  subagent_stop: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  bg_wait: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  team_read_context: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  team_publish_result: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  team_ask_peer: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  team_read_blackboard: Object.freeze({ category: 'orchestration', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  team_propose_plan: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  team_submit_review_notes: Object.freeze({ category: 'orchestration', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  team_ask_human: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),

  // Shell (sub-classified per command by classifyBashCapability)
  bash: Object.freeze({ category: 'shell', untrustedInput: false, egressChannel: true, requiresAudit: true }),

  // Browser observation / navigation (external untrusted web content)
  browser_tabs: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_wait: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_highlight: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_viewport: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_scroll: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_snapshot: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_discover_fields: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_extract: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_inspect: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_screenshot: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_console: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_network: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  browser_ask_user: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  // URL navigation can exfiltrate data via query parameters and loads untrusted pages.
  browser_open: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_navigate: Object.freeze({ category: 'external_read', untrustedInput: true, egressChannel: true, requiresAudit: true }),

  // Browser interaction / external browser takeover
  browser_click: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_hover: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_type: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_press: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_drag: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_select: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_extract_pages: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_batch: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_dialog: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_evaluate: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_cdp: Object.freeze({ category: 'browser_interact', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  browser_external: Object.freeze({ category: 'browser_external', untrustedInput: true, egressChannel: true, requiresAudit: true }),

  // Desktop observation (reads arbitrary desktop windows/apps, can ingest untrusted text)
  desktop_status: Object.freeze({ category: 'desktop_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  desktop_apps: Object.freeze({ category: 'desktop_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  desktop_windows: Object.freeze({ category: 'desktop_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  desktop_snapshot: Object.freeze({ category: 'desktop_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),
  desktop_screenshot: Object.freeze({ category: 'desktop_read', untrustedInput: true, egressChannel: false, requiresAudit: false }),

  // Desktop actuation
  desktop_launch: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  desktop_act: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  desktop_click: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  desktop_type: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  desktop_scroll: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  desktop_drag: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),
  desktop_hotkey: Object.freeze({ category: 'desktop_control', untrustedInput: true, egressChannel: true, requiresAudit: true }),

  // Interactive human-waiting tools (always blocked in unattended scheduled runs)
  contact_supervisor: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  subagent_supervisor: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  ask_user: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  ask_user_question: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  askuserquestion: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  request_user_input: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  enter_plan_mode: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  exit_plan_mode: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  enterplanmode: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
  exitplanmode: Object.freeze({ category: 'interactive', untrustedInput: false, egressChannel: false, requiresAudit: false }),
});

const INTERACTIVE_TOOLS = new Set(
  Object.entries(BUILTIN_TOOL_ANNOTATIONS)
    .filter(([, meta]) => meta.category === 'interactive')
    .map(([name]) => name),
);

const MESSAGING_NAME_RE = /(?:^|[_.:-])(?:send_?mail|send_?email|send_?message|post_?message|reply_?message|send_?dm|send_?chat|send_?sms|send_?notification|broadcast|wechat.*send|feishu.*send|lark.*send|slack.*post|slack.*send|telegram.*send|discord.*send|mail.*send|email.*send)(?:$|[_.:-])/i;
const READ_ONLY_EXTERNAL_NAME_RE = /(?:^|[_.:-])(?:get|list|read|search|query|fetch|find|lookup|inspect|describe|view|show|status|info|count|check|resolve)(?:$|[_.:-])/i;
const EXTERNAL_WRITE_NAME_RE = /(?:^|[_.:-])(?:create|update|delete|remove|upsert|put|post|patch|write|append|insert|publish|push|deploy|merge|comment|submit|trigger|invoke|upload|archive|close|reopen|assign|add|set|edit|modify)(?:$|[_.:-])/i;

const SHELL_NETWORK_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'httpie']);
const SHELL_MESSAGING_BINARIES = new Set(['sendmail', 'mail', 'mailx', 'mutt', 'msmtp']);
const SHELL_REMOTE_WRITE_BINARIES = new Set(['scp', 'sftp', 'ssh', 'ftp']);
const SHELL_RAW_NETWORK_BINARIES = new Set(['nc', 'ncat', 'netcat', 'socat', 'telnet']);
const SHELL_CURL_WRITE_FLAGS = new Set([
  '-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--json',
  '-f', '-F', '--form', '--form-string', '-T', '--upload-file',
]);
const SHELL_MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SHELL_WRAPPERS = new Set(['command', 'builtin', 'env', 'exec', 'nohup', 'time', 'nice', 'ionice', 'stdbuf', 'timeout']);

function normalizeToolKey(name) {
  return String(name || '').trim().toLowerCase();
}

function stripShellWrappers(words) {
  let index = 0;
  while (index < words.length) {
    const token = words[index];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1;
      continue;
    }
    if (SHELL_WRAPPERS.has(token)) {
      index += 1;
      if (token === 'timeout' && index < words.length && /^\d/.test(words[index])) index += 1;
      continue;
    }
    break;
  }
  return words.slice(index);
}

function classifyBashCapability(command, depth = 0) {
  const text = String(command || '');
  if (!text.trim()) {
    return { category: 'shell', untrustedInput: false, egressChannel: true, requiresAudit: true, detail: '' };
  }
  const parsed = typeof parseShell === 'function' ? parseShell(text) : null;
  const segments = parsed?.segments?.length ? parsed.segments : [text.trim().split(/\s+/)];
  let fetchesNetworkContent = false;
  let networkDetail = '';

  for (const rawSegment of segments) {
    const words = stripShellWrappers(Array.isArray(rawSegment) ? rawSegment : []);
    if (!words.length) continue;
    const bin = words[0].split('/').pop().toLowerCase();

    if (depth < 2 && ['sh', 'bash', 'zsh', 'dash', 'fish'].includes(bin)) {
      const cIndex = words.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(w));
      if (cIndex > 0 && words[cIndex + 1]) {
        const nested = classifyBashCapability(words[cIndex + 1], depth + 1);
        if (nested.category !== 'shell') return nested;
        if (nested.untrustedInput) {
          fetchesNetworkContent = true;
          networkDetail = nested.detail || networkDetail;
        }
      }
    }

    if (SHELL_MESSAGING_BINARIES.has(bin)) {
      return {
        category: 'messaging',
        untrustedInput: true,
        egressChannel: true,
        requiresAudit: true,
        detail: `命令 ${bin} 可能对外发送消息或邮件`,
      };
    }
    if (bin === 'osascript' && /\b(?:mail|messages|wechat|slack|lark|feishu)\b/i.test(text)) {
      return {
        category: 'messaging',
        untrustedInput: true,
        egressChannel: true,
        requiresAudit: true,
        detail: 'osascript 脚本可能触发对外消息或邮件发送',
      };
    }
    if (SHELL_NETWORK_CLIENTS.has(bin)) {
      fetchesNetworkContent = true;
      networkDetail = `${bin} 发起外部网络请求`;
      for (let i = 1; i < words.length; i += 1) {
        const arg = words[i];
        const next = words[i + 1] || '';
        if (bin === 'curl' && (arg === '-X' || arg === '--request') && SHELL_MUTATING_METHODS.has(next.toUpperCase())) {
          return {
            category: 'external_write',
            untrustedInput: true,
            egressChannel: true,
            requiresAudit: true,
            detail: `curl ${next.toUpperCase()} 属于外部写入操作`,
          };
        }
        if (bin === 'curl' && /^-X(POST|PUT|PATCH|DELETE)$/i.test(arg)) {
          return {
            category: 'external_write',
            untrustedInput: true,
            egressChannel: true,
            requiresAudit: true,
            detail: `curl ${arg.slice(2).toUpperCase()} 属于外部写入操作`,
          };
        }
        if (bin === 'curl' && (SHELL_CURL_WRITE_FLAGS.has(arg) || /^--(?:data|form|json|upload-file)=/.test(arg))) {
          return {
            category: 'external_write',
            untrustedInput: true,
            egressChannel: true,
            requiresAudit: true,
            detail: 'curl 提交数据或上传文件属于外部写入操作',
          };
        }
        if (bin === 'wget' && /^--(?:post-data|post-file|method=(?:POST|PUT|PATCH|DELETE))/i.test(arg)) {
          return {
            category: 'external_write',
            untrustedInput: true,
            egressChannel: true,
            requiresAudit: true,
            detail: 'wget 提交数据属于外部写入操作',
          };
        }
        if ((bin === 'http' || bin === 'https' || bin === 'xh' || bin === 'httpie') && SHELL_MUTATING_METHODS.has(arg.toUpperCase())) {
          return {
            category: 'external_write',
            untrustedInput: true,
            egressChannel: true,
            requiresAudit: true,
            detail: `${bin} ${arg.toUpperCase()} 属于外部写入操作`,
          };
        }
      }
    }
    if (SHELL_RAW_NETWORK_BINARIES.has(bin)) {
      return {
        category: 'external_write',
        untrustedInput: true,
        egressChannel: true,
        requiresAudit: true,
        detail: `命令 ${bin} 属于直接外联网络操作`,
      };
    }
    if (bin === 'git') {
      const sub = words.slice(1).find((w) => !w.startsWith('-')) || '';
      if (sub === 'push') {
        return {
          category: 'external_write',
          untrustedInput: true,
          egressChannel: true,
          requiresAudit: true,
          detail: 'git push 属于外部写入操作',
        };
      }
      if (sub === 'fetch' || sub === 'pull' || sub === 'clone') {
        fetchesNetworkContent = true;
        networkDetail = `git ${sub} 从远程拉取不可信内容`;
      }
    }
    if ((bin === 'npm' || bin === 'pnpm' || bin === 'yarn') && words.includes('publish')) {
      return {
        category: 'external_write',
        untrustedInput: true,
        egressChannel: true,
        requiresAudit: true,
        detail: `${bin} publish 属于外部发布操作`,
      };
    }
    if (bin === 'gh') {
      const sub = words.slice(1).filter((w) => !w.startsWith('-')).slice(0, 2).join(' ');
      if (/^(?:pr|issue|release)\s+(?:create|merge|comment|close|edit|delete|review)/i.test(sub) || /^api\b/i.test(sub)) {
        return {
          category: 'external_write',
          untrustedInput: true,
          egressChannel: true,
          requiresAudit: true,
          detail: `gh ${sub} 属于外部写入操作`,
        };
      }
      fetchesNetworkContent = true;
      networkDetail = `gh ${sub || 'cli'} 访问外部平台内容`;
    }
    if (SHELL_REMOTE_WRITE_BINARIES.has(bin)) {
      return {
        category: 'external_write',
        untrustedInput: true,
        egressChannel: true,
        requiresAudit: true,
        detail: `命令 ${bin} 属于远程外部写入/执行操作`,
      };
    }
    if (bin === 'rsync' && words.slice(1).some((w) => !w.startsWith('-') && /^[^/]+:/.test(w))) {
      return {
        category: 'external_write',
        untrustedInput: true,
        egressChannel: true,
        requiresAudit: true,
        detail: 'rsync 远程同步属于外部写入操作',
      };
    }
    if ((bin === 'python' || bin === 'python3' || bin === 'node' || bin === 'ruby' || bin === 'perl') && /\b(?:https?:\/\/|urllib|requests\.|fetch\(|http\.request|https\.request|socket\.)/i.test(text)) {
      fetchesNetworkContent = true;
      networkDetail = `${bin} 脚本包含网络请求`;
    }
  }

  return {
    category: 'shell',
    untrustedInput: fetchesNetworkContent,
    egressChannel: true,
    requiresAudit: true,
    detail: networkDetail,
  };
}

/**
 * Classify any tool call into a closed capability category with explicit
 * `untrustedInput`, `egressChannel`, `requiresAudit`, and `annotated` flags.
 *
 * Unrecognized / unannotated tools ALWAYS fall into `category: 'unknown'` with
 * `untrustedInput: true, egressChannel: true, requiresAudit: true, annotated: false`
 * (strictly fail-closed).
 */
function classifyToolForPlan(call) {
  const rawName = String(call?.name || '').trim();
  const key = normalizeToolKey(rawName);
  const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};

  if (!key) {
    return {
      name: '',
      category: 'unknown',
      untrustedInput: true,
      egressChannel: true,
      requiresAudit: true,
      annotated: false,
      detail: '工具名称缺失，按未标注高风险工具拦截',
    };
  }

  if (key === 'long_task' && String(args.action || '').toLowerCase() === 'block') {
    return {
      name: rawName,
      category: 'interactive',
      untrustedInput: false,
      egressChannel: false,
      requiresAudit: false,
      annotated: true,
      detail: 'long_task(block) 需要人工介入回复',
    };
  }

  if (key === 'browser_external') {
    const action = String(args.action || 'list').toLowerCase();
    if (action === 'list' || action === 'sessions') {
      return {
        name: rawName,
        category: 'external_read',
        untrustedInput: true,
        egressChannel: false,
        requiresAudit: false,
        annotated: true,
        detail: '',
      };
    }
    return {
      name: rawName,
      category: 'browser_external',
      untrustedInput: true,
      egressChannel: true,
      requiresAudit: true,
      annotated: true,
      detail: `browser_external(${action}) 会接管用户外部浏览器`,
    };
  }

  if (key === 'bash') {
    const bashClass = classifyBashCapability(args.command);
    return {
      name: rawName,
      ...bashClass,
      annotated: true,
    };
  }

  if (Object.hasOwn(BUILTIN_TOOL_ANNOTATIONS, key)) {
    const meta = BUILTIN_TOOL_ANNOTATIONS[key];
    return {
      name: rawName,
      category: meta.category,
      untrustedInput: meta.untrustedInput,
      egressChannel: meta.egressChannel,
      requiresAudit: meta.requiresAudit,
      annotated: true,
      detail: meta.category === 'interactive'
        ? `工具 ${rawName} 需要人工交互响应`
        : meta.category === 'desktop_control'
          ? `工具 ${rawName} 会操控桌面界面`
          : '',
    };
  }

  // Non-built-in (MCP / extension / plugin / dynamically loaded) tools:
  // ALWAYS treated as untrusted input sources (`untrustedInput: true`) and never
  // promoted to `local_read` / `local_write`.
  if (MESSAGING_NAME_RE.test(rawName)) {
    return {
      name: rawName,
      category: 'messaging',
      untrustedInput: false,
      egressChannel: true,
      requiresAudit: true,
      annotated: false,
      detail: `外部工具 ${rawName} 属于对外消息/邮件发送`,
    };
  }
  if (EXTERNAL_WRITE_NAME_RE.test(rawName)) {
    return {
      name: rawName,
      category: 'external_write',
      untrustedInput: false,
      egressChannel: true,
      requiresAudit: true,
      annotated: false,
      detail: `外部工具 ${rawName} 可能产生外部写入或副作用`,
    };
  }
  if (READ_ONLY_EXTERNAL_NAME_RE.test(rawName)) {
    return {
      name: rawName,
      category: 'external_read',
      untrustedInput: true,
      egressChannel: false,
      requiresAudit: false,
      annotated: false,
      detail: `外部读取工具 ${rawName} 属于不可信外部输入源`,
    };
  }

  // Fail-closed: unrecognized / dynamically registered tool is `unknown`
  // (never allowed in unattended allowlist; treated as both untrusted input & egress).
  return {
    name: rawName,
    category: 'unknown',
    untrustedInput: true,
    egressChannel: true,
    requiresAudit: true,
    annotated: false,
    detail: `未标注工具 ${rawName} 未在受信任分类表中声明，默认按不可信输入与高风险外部能力拦截`,
  };
}

/**
 * Inspect a live tool registry, extension Map, or array of tool definitions to
 * verify capability annotations at runtime or in guard tests.
 */
function auditRuntimeToolRegistry(source) {
  const entries = [];
  const seen = new Set();

  const pushTool = (tool, extensionName = '') => {
    const name = typeof tool === 'string' ? tool : String(tool?.name || '').trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    const classified = classifyToolForPlan({ name, arguments: {} });
    entries.push({
      name,
      extensionName,
      category: classified.category,
      untrustedInput: classified.untrustedInput,
      egressChannel: classified.egressChannel,
      requiresAudit: classified.requiresAudit,
      annotated: classified.annotated,
    });
  };

  if (source instanceof Map) {
    for (const [extId, ext] of source.entries()) {
      for (const tool of ext?.tools || []) pushTool(tool, String(ext?.name || extId));
    }
  } else if (Array.isArray(source)) {
    for (const item of source) {
      if (item && Array.isArray(item.tools)) {
        for (const tool of item.tools) pushTool(tool, String(item.name || ''));
      } else {
        pushTool(item, '');
      }
    }
  } else if (source && typeof source === 'object') {
    if (Array.isArray(source.tools)) {
      for (const tool of source.tools) pushTool(tool, String(source.name || ''));
    }
    if (Array.isArray(source.extensions)) {
      for (const ext of source.extensions) {
        for (const tool of ext?.tools || []) pushTool(tool, String(ext?.name || ''));
      }
    }
  }

  const unannotatedTools = entries.filter((item) => !item.annotated).map((item) => item.name);
  return {
    total: entries.length,
    annotatedCount: entries.length - unannotatedTools.length,
    unannotatedTools,
    entries,
  };
}

function hasNonManagedReadRoots(readRoots, storageOptions) {
  if (!Array.isArray(readRoots) || !readRoots.length) return false;
  return readRoots.some((root) => typeof root === 'string' && root.trim() && !isManagedPlanPath(root.trim(), storageOptions));
}

function hasPrivateReadRoot(configSnapshot = {}, storageOptions) {
  if (!configSnapshot || typeof configSnapshot !== 'object') return false;
  if (typeof configSnapshot.projectCwd === 'string' && configSnapshot.projectCwd.trim()) return true;
  if (typeof configSnapshot.workdir === 'string' && configSnapshot.workdir.trim() && !isManagedPlanPath(configSnapshot.workdir.trim(), storageOptions)) {
    return true;
  }
  return hasNonManagedReadRoots(configSnapshot.readRoots, storageOptions);
}

/**
 * Normalize a plan's `permissionPolicy` into a concrete allowlist matrix.
 * Never widens scope from user/workspace presets.
 */
function normalizePlanPermissionPolicy(raw, { readRoots = [], storageOptions } = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mode = PLAN_PERMISSION_MODES.has(input.mode) ? input.mode : 'safe';
  const preset = PRESET_ALLOW_DEFAULTS[mode];
  const rawAllow = input.allow && typeof input.allow === 'object' && !Array.isArray(input.allow)
    ? input.allow
    : {};

  const allow = {};
  for (const key of PLAN_CAPABILITY_KEYS) {
    if (typeof rawAllow[key] === 'boolean') {
      allow[key] = rawAllow[key];
    } else if (typeof input[key] === 'boolean') {
      allow[key] = input[key];
    } else {
      allow[key] = preset[key];
    }
  }

  const unmanagedReadRootsPresent = hasNonManagedReadRoots(readRoots, storageOptions);
  const allowUnmanagedReadWithShell = input.allowUnmanagedReadWithShell === true;
  let shellAutoDisabledReason = '';
  // Q1 safeguard: when non-managed readRoots are attached, disable shell by default
  // because shell commands are not OS-sandboxed to the readRoots allowlist.
  if (unmanagedReadRootsPresent && allow.shell && !allowUnmanagedReadWithShell) {
    allow.shell = false;
    shellAutoDisabledReason = '计划包含非托管额外可读目录，已默认禁用 shell 命令执行（命令执行不受目录白名单隔离）。';
  }

  return {
    mode,
    allow,
    draftFallback: input.draftFallback !== false,
    allowUnmanagedReadWithShell,
    shellAutoDisabledReason,
    shellFullAccountWarning: allow.shell
      ? '此计划启用了命令执行（bash），命令执行可读取当前系统账户有权限访问的全部文件（非 OS 级沙箱）。'
      : '',
  };
}

function allowedCategoriesForPolicy(effectivePolicy) {
  const allowed = new Set();
  for (const key of PLAN_CAPABILITY_KEYS) {
    if (effectivePolicy?.allow?.[key] === true) {
      allowed.add(key);
    }
  }
  // Never permit `interactive` or `unknown` in any unattended allowlist.
  allowed.delete('interactive');
  allowed.delete('unknown');
  return allowed;
}

/**
 * Rule B: 3-way exfiltration risk evaluation.
 *
 * Independent of `allow.external_read`: evaluates whether all three hold:
 * 1. Private read root exists (projectCwd / non-managed workdir / non-managed readRoots)
 * 2. Any untrusted input source exists (policy-enabled external/browser/desktop reads,
 *    non-managed readRoots, permitted untrusted-input tools in active catalog, or current
 *    tool call itself fetching untrusted input)
 * 3. External egress channel exists (current call has `egressChannel: true`, or static
 *    policy enables an egress category when `call` is omitted)
 */
function evaluatePlanExfiltrationRisk({
  configSnapshot = {},
  call = null,
  availableTools = [],
  storageOptions,
} = {}) {
  const snapshot = configSnapshot && typeof configSnapshot === 'object' ? configSnapshot : {};
  const effectivePolicy = normalizePlanPermissionPolicy(snapshot.permissionPolicy, {
    readRoots: snapshot.readRoots,
    storageOptions,
  });
  const allowedCategories = allowedCategoriesForPolicy(effectivePolicy);

  // Condition 1: private read root
  const privateRootReasons = [];
  if (typeof snapshot.projectCwd === 'string' && snapshot.projectCwd.trim()) {
    privateRootReasons.push(`关联项目工作区（${snapshot.projectCwd.trim()}）`);
  } else if (typeof snapshot.workdir === 'string' && snapshot.workdir.trim() && !isManagedPlanPath(snapshot.workdir.trim(), storageOptions)) {
    privateRootReasons.push(`非托管工作目录（${snapshot.workdir.trim()}）`);
  }
  const unmanagedRoots = Array.isArray(snapshot.readRoots)
    ? snapshot.readRoots.filter((root) => typeof root === 'string' && root.trim() && !isManagedPlanPath(root.trim(), storageOptions))
    : [];
  if (unmanagedRoots.length > 0) {
    privateRootReasons.push(`非托管额外可读目录（${unmanagedRoots.length} 个）`);
  }
  const privateReadRoot = privateRootReasons.length > 0;

  // Condition 2: untrusted input source (does NOT depend solely on allow.external_read)
  const untrustedInputReasons = [];
  if (effectivePolicy.allow.external_read) untrustedInputReasons.push('策略允许外部读取（external_read）');
  if (effectivePolicy.allow.browser_interact) untrustedInputReasons.push('策略允许浏览器交互（browser_interact）');
  if (effectivePolicy.allow.browser_external) untrustedInputReasons.push('策略允许接管外部浏览器（browser_external）');
  if (effectivePolicy.allow.desktop_read || effectivePolicy.allow.desktop_control) {
    untrustedInputReasons.push('策略允许桌面读取或操控（可能摄入外部窗口内容）');
  }
  if (unmanagedRoots.length > 0) {
    untrustedInputReasons.push('非托管额外可读目录可能包含外部下载的不可信文件');
  }

  const catalogAudit = auditRuntimeToolRegistry(availableTools);
  for (const entry of catalogAudit.entries) {
    if (!entry.untrustedInput) continue;
    // If evaluating statically (no specific call), ANY unannotated or untrusted-input
    // tool in the catalog counts. During live call evaluation, count tools whose
    // category is allowed in the run OR any unannotated tool when explicitly included.
    const isPermittedInRun = allowedCategories.has(entry.category);
    const isStaticUnannotated = !call && !entry.annotated;
    if (!isPermittedInRun && !isStaticUnannotated) continue;
    untrustedInputReasons.push(`活跃工具 ${entry.name}（${entry.category}${entry.annotated ? '' : ', 未标注'}）为不可信输入源`);
  }

  const callClassified = call ? classifyToolForPlan(call) : null;
  if (callClassified?.untrustedInput) {
    untrustedInputReasons.push(`当前调用 ${callClassified.name}（${callClassified.category}）本身可摄入不可信外部输入`);
  }
  const hasUntrustedInput = untrustedInputReasons.length > 0;

  // Condition 3: external egress channel
  const egressReasons = [];
  if (callClassified) {
    if (callClassified.egressChannel) {
      egressReasons.push(`工具 ${callClassified.name}（${callClassified.category}）具备对外输出能力`);
    }
  } else {
    const egressCaps = ['external_write', 'messaging', 'browser_interact', 'browser_external', 'desktop_control', 'shell'];
    for (const cap of egressCaps) {
      if (effectivePolicy.allow[cap]) egressReasons.push(`策略启用了对外通道类别（${cap}）`);
    }
  }
  const hasExternalEgress = egressReasons.length > 0;

  return {
    blocked: privateReadRoot && hasUntrustedInput && hasExternalEgress,
    hasPrivateReadRoot: privateReadRoot,
    hasUntrustedInput,
    hasExternalEgress,
    privateRootReasons,
    untrustedInputReasons,
    egressReasons,
    effectivePolicy,
  };
}

function buildDraftFallbackInstruction(category, effectiveOutputDir) {
  if (category !== 'messaging' && category !== 'external_write') return '';
  const targetDir = typeof effectiveOutputDir === 'string' && effectiveOutputDir.trim()
    ? effectiveOutputDir.trim()
    : '本次运行的产出目录';
  return ` 请不要直接对外发送或写入，改为使用本地写入工具在产出目录（${targetDir}）生成草稿文件（如 draft-message.md 或 draft-action.md），并在最终报告中说明待人工审核发送。`;
}

/**
 * Authoritative runtime guard for unattended (`trigger === 'scheduled'`) plan runs.
 * Enforces:
 * 1. Interactive tool denial
 * 2. Rule B 3-way exfiltration hard-deny (overrides even explicit policy opt-in or workspace `full`)
 * 3. Strict allowlist based on the run's frozen `configSnapshot.permissionPolicy`
 *    (fail-closed on `unknown` / dynamically added unannotated tools)
 * 4. Draft-fallback guidance when messaging / external_write is blocked
 */
function evaluateUnattendedPlanPolicy({
  call,
  configSnapshot = {},
  effectiveOutputDir = '',
  availableTools = [],
  storageOptions,
} = {}) {
  const classified = classifyToolForPlan(call);
  const snapshot = configSnapshot && typeof configSnapshot === 'object' ? configSnapshot : {};
  const effectivePolicy = normalizePlanPermissionPolicy(snapshot.permissionPolicy, {
    readRoots: snapshot.readRoots,
    storageOptions,
  });
  const allowedCategories = allowedCategoriesForPolicy(effectivePolicy);

  if (classified.category === 'interactive') {
    return {
      allowed: false,
      reason: 'interactive_unavailable',
      category: classified.category,
      classified,
      effectivePolicy,
      block: `当前为无人值守定时计划，交互式工具（${classified.name || 'unknown'}）暂不可用，无法等待人工输入。`,
    };
  }

  // Fail-closed on any unannotated / dynamically loaded unknown tool.
  if (classified.category === 'unknown') {
    return {
      allowed: false,
      reason: 'unannotated_tool_denied',
      category: classified.category,
      classified,
      effectivePolicy,
      block: `无人值守定时计划按白名单策略拦截未标注工具调用（${classified.name || 'unknown'}，类别 unknown）：该工具未在受信任分类表中标注（fail-closed 拦截）。`,
    };
  }

  // Rule B: 3-way exfiltration combo hard-deny on any egress call.
  const exfiltration = evaluatePlanExfiltrationRisk({
    configSnapshot: snapshot,
    call,
    availableTools,
    storageOptions,
  });
  if (exfiltration.blocked) {
    const draftHint = effectivePolicy.draftFallback
      ? buildDraftFallbackInstruction(classified.category, effectiveOutputDir || snapshot.outputDir)
      : '';
    return {
      allowed: false,
      reason: 'rule_b_exfiltration_combo',
      category: classified.category,
      classified,
      effectivePolicy,
      exfiltration,
      block: `无人值守定时计划触发外泄组合硬拒绝（规则 B：私有可读根 + 不可信输入源 + 对外输出通道同时成立），已拦截工具（${classified.name}，类别 ${classified.category}）。${draftHint}`,
    };
  }

  // Strict allowlist check (fail-closed: `unknown` is never in `allowedCategories`).
  if (!allowedCategories.has(classified.category)) {
    const draftHint = effectivePolicy.draftFallback
      ? buildDraftFallbackInstruction(classified.category, effectiveOutputDir || snapshot.outputDir)
      : '';
    const extraDetail = classified.category === 'unknown'
      ? '该工具未在受信任分类表中标注（fail-closed 拦截）'
      : classified.detail || `当前计划权限策略（mode=${effectivePolicy.mode}）未将类别 ${classified.category} 列入无人值守白名单`;
    return {
      allowed: false,
      reason: classified.category === 'unknown' ? 'unannotated_tool_denied' : 'allowlist_denied',
      category: classified.category,
      classified,
      effectivePolicy,
      exfiltration,
      block: `无人值守定时计划按白名单策略拦截工具调用（${classified.name || 'unknown'}，类别 ${classified.category}）：${extraDetail}。${draftHint}`,
    };
  }

  return {
    allowed: true,
    reason: 'allowlisted',
    category: classified.category,
    classified,
    effectivePolicy,
    exfiltration,
  };
}

module.exports = {
  BUILTIN_TOOL_ANNOTATIONS,
  INTERACTIVE_TOOLS,
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  PLAN_CAPABILITY_KEYS,
  PLAN_PERMISSION_MODES,
  PRESET_ALLOW_DEFAULTS,
  TOOL_CAPABILITY_CATEGORIES,
  allowedCategoriesForPolicy,
  auditRuntimeToolRegistry,
  buildDraftFallbackInstruction,
  classifyBashCapability,
  classifyToolForPlan,
  evaluatePlanExfiltrationRisk,
  evaluateUnattendedPlanPolicy,
  hasNonManagedReadRoots,
  hasPrivateReadRoot,
  normalizePlanPermissionPolicy,
};
