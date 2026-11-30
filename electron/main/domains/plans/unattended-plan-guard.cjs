/**
 * Capability-based guard for unattended scheduled plan runs.
 *
 * Interactive tools that wait for human input and high-risk external side-effect
 * categories (external writes, messaging, desktop automation, external browser
 * takeover — including shell commands attempting the same effect via curl/git
 * push/osascript) are classified by capability rather than solely by tool name.
 */

const { parseShell } = require('../permissions/permission-policy.cjs');

/** Timeout for interactive confirmation dialogs during a user-triggered manual plan run. */
const MANUAL_PLAN_CONFIRM_TIMEOUT_MS = 2 * 60 * 1000;

const INTERACTIVE_TOOLS = new Set([
  'contact_supervisor',
  'subagent_supervisor',
  'ask_user',
  'ask_user_question',
  'askuserquestion',
  'request_user_input',
  'enter_plan_mode',
  'exit_plan_mode',
  'enterplanmode',
  'exitplanmode',
]);

const DESKTOP_MUTATING_TOOLS = new Set([
  'desktop_launch',
  'desktop_act',
  'desktop_click',
  'desktop_type',
  'desktop_scroll',
  'desktop_drag',
  'desktop_hotkey',
]);

const LOCAL_AND_OBSERVATION_TOOLS = new Set([
  'read', 'ls', 'find', 'grep', 'write', 'edit', 'bash',
  'tool_search', 'todo', 'long_task', 'workbench_refresh',
  'subagent', 'subagent_stop', 'bg_wait',
  'browser_tabs', 'browser_open', 'browser_navigate', 'browser_snapshot',
  'browser_screenshot', 'browser_wait', 'browser_download', 'browser_highlight',
  'browser_console', 'browser_network', 'browser_click', 'browser_hover',
  'browser_type', 'browser_press', 'browser_drag', 'browser_select',
  'browser_dialog', 'browser_evaluate', 'browser_cdp', 'browser_scroll',
  'browser_viewport', 'browser_external',
  'desktop_status', 'desktop_apps', 'desktop_windows',
  ...DESKTOP_MUTATING_TOOLS,
  ...INTERACTIVE_TOOLS,
]);

const MESSAGING_NAME_RE = /(?:^|[_.:-])(?:send_?mail|send_?email|send_?message|post_?message|reply_?message|send_?dm|send_?chat|send_?sms|send_?notification|broadcast|wechat.*send|feishu.*send|lark.*send|slack.*post|slack.*send|telegram.*send|discord.*send|mail.*send|email.*send)(?:$|[_.:-])/i;
const READ_ONLY_EXTERNAL_NAME_RE = /(?:^|[_.:-])(?:get|list|read|search|query|fetch|find|lookup|inspect|describe|view|show|status|info|count|check|resolve)(?:$|[_.:-])/i;
const EXTERNAL_WRITE_NAME_RE = /(?:^|[_.:-])(?:create|update|delete|remove|upsert|put|post|patch|write|append|insert|publish|push|deploy|merge|comment|submit|trigger|invoke|upload|archive|close|reopen|assign|add|set|edit|modify)(?:$|[_.:-])/i;

const SHELL_NETWORK_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'httpie']);
const SHELL_MESSAGING_BINARIES = new Set(['sendmail', 'mail', 'mailx', 'mutt', 'msmtp']);
const SHELL_REMOTE_WRITE_BINARIES = new Set(['scp', 'sftp', 'ssh', 'ftp']);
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
  if (!text.trim()) return { category: 'shell', detail: '' };
  const parsed = typeof parseShell === 'function' ? parseShell(text) : null;
  const segments = parsed?.segments?.length ? parsed.segments : [text.trim().split(/\s+/)];

  for (const rawSegment of segments) {
    const words = stripShellWrappers(Array.isArray(rawSegment) ? rawSegment : []);
    if (!words.length) continue;
    const bin = words[0].split('/').pop().toLowerCase();

    // Recursively inspect subshell invocations such as `sh -c "curl -X POST ..."`.
    if (depth < 2 && ['sh', 'bash', 'zsh', 'dash', 'fish'].includes(bin)) {
      const cIndex = words.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(w));
      if (cIndex > 0 && words[cIndex + 1]) {
        const nested = classifyBashCapability(words[cIndex + 1], depth + 1);
        if (nested.category !== 'shell') return nested;
      }
    }

    if (SHELL_MESSAGING_BINARIES.has(bin)) {
      return { category: 'messaging', detail: `命令 ${bin} 可能对外发送消息或邮件` };
    }
    if (bin === 'osascript' && /\b(?:mail|messages|wechat|slack|lark|feishu)\b/i.test(text)) {
      return { category: 'messaging', detail: 'osascript 脚本可能触发对外消息或邮件发送' };
    }
    if (SHELL_NETWORK_CLIENTS.has(bin)) {
      for (let i = 1; i < words.length; i += 1) {
        const arg = words[i];
        const next = words[i + 1] || '';
        if (bin === 'curl' && (arg === '-X' || arg === '--request') && SHELL_MUTATING_METHODS.has(next.toUpperCase())) {
          return { category: 'external_write', detail: `curl ${next.toUpperCase()} 属于外部写入操作` };
        }
        if (bin === 'curl' && /^-X(POST|PUT|PATCH|DELETE)$/i.test(arg)) {
          return { category: 'external_write', detail: `curl ${arg.slice(2).toUpperCase()} 属于外部写入操作` };
        }
        if (bin === 'curl' && (SHELL_CURL_WRITE_FLAGS.has(arg) || /^--(?:data|form|json|upload-file)=/.test(arg))) {
          return { category: 'external_write', detail: 'curl 提交数据或上传文件属于外部写入操作' };
        }
        if (bin === 'wget' && /^--(?:post-data|post-file|method=(?:POST|PUT|PATCH|DELETE))/i.test(arg)) {
          return { category: 'external_write', detail: 'wget 提交数据属于外部写入操作' };
        }
        if ((bin === 'http' || bin === 'https' || bin === 'xh' || bin === 'httpie') && SHELL_MUTATING_METHODS.has(arg.toUpperCase())) {
          return { category: 'external_write', detail: `${bin} ${arg.toUpperCase()} 属于外部写入操作` };
        }
      }
    }
    if (bin === 'git') {
      const sub = words.slice(1).find((w) => !w.startsWith('-')) || '';
      if (sub === 'push') return { category: 'external_write', detail: 'git push 属于外部写入操作' };
    }
    if ((bin === 'npm' || bin === 'pnpm' || bin === 'yarn') && words.includes('publish')) {
      return { category: 'external_write', detail: `${bin} publish 属于外部发布操作` };
    }
    if (bin === 'gh') {
      const sub = words.slice(1).filter((w) => !w.startsWith('-')).slice(0, 2).join(' ');
      if (/^(?:pr|issue|release)\s+(?:create|merge|comment|close|edit|delete|review)/i.test(sub) || /^api\b/i.test(sub)) {
        return { category: 'external_write', detail: `gh ${sub} 属于外部写入操作` };
      }
    }
    if (SHELL_REMOTE_WRITE_BINARIES.has(bin)) {
      return { category: 'external_write', detail: `命令 ${bin} 属于远程外部写入/执行操作` };
    }
    if (bin === 'rsync' && words.slice(1).some((w) => !w.startsWith('-') && /^[^/]+:/.test(w))) {
      return { category: 'external_write', detail: 'rsync 远程同步属于外部写入操作' };
    }
  }

  return { category: 'shell', detail: '' };
}

/**
 * Classify a tool call by capability category so unattended runs enforce limits
 * consistently across built-ins, MCP tools, extensions, and bash commands.
 */
function classifyToolCapability(call) {
  const rawName = String(call?.name || '').trim();
  const key = normalizeToolKey(rawName);
  const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};

  if (INTERACTIVE_TOOLS.has(key)) {
    return { category: 'interactive', detail: `工具 ${rawName} 需要人工交互响应` };
  }
  if (key === 'long_task' && String(args.action || '').toLowerCase() === 'block') {
    return { category: 'interactive', detail: 'long_task(block) 需要人工介入回复' };
  }
  if (DESKTOP_MUTATING_TOOLS.has(key)) {
    return { category: 'desktop_control', detail: `工具 ${rawName} 会操控桌面界面` };
  }
  if (key === 'browser_external') {
    const action = String(args.action || 'list').toLowerCase();
    if (action !== 'list' && action !== 'sessions') {
      return { category: 'browser_external', detail: `browser_external(${action}) 会接管用户外部浏览器` };
    }
  }
  if (key === 'bash') {
    return classifyBashCapability(args.command);
  }
  if (MESSAGING_NAME_RE.test(rawName)) {
    return { category: 'messaging', detail: `工具 ${rawName} 属于对外消息/邮件发送` };
  }
  if (!LOCAL_AND_OBSERVATION_TOOLS.has(key)) {
    // External MCP or extension tool: treat mutating or ambiguous names as external_write.
    if (EXTERNAL_WRITE_NAME_RE.test(rawName) || !READ_ONLY_EXTERNAL_NAME_RE.test(rawName)) {
      return { category: 'external_write', detail: `外部工具 ${rawName} 可能产生外部写入或副作用` };
    }
    return { category: 'external_read', detail: '' };
  }
  return { category: 'local', detail: '' };
}

const UNATTENDED_BLOCKED_CATEGORIES = new Set([
  'interactive',
  'messaging',
  'external_write',
  'desktop_control',
  'browser_external',
]);

/**
 * Evaluate whether an unattended (`trigger === 'scheduled'`) plan run must block
 * this tool call regardless of whether the workspace/user policy preset is `full`.
 */
function evaluateUnattendedScheduledGuard(call) {
  const classified = classifyToolCapability(call);
  if (!UNATTENDED_BLOCKED_CATEGORIES.has(classified.category)) return null;
  if (classified.category === 'interactive') {
    return {
      category: classified.category,
      block: `当前为无人值守定时计划，交互式工具（${call?.name || 'unknown'}）暂不可用，无法等待人工输入。`,
    };
  }
  return {
    category: classified.category,
    block: `无人值守定时计划已按能力类别（${classified.category}）拦截工具调用（${call?.name || 'unknown'}）：${classified.detail || '未预先授权该类外部或桌面操作'}`,
  };
}

module.exports = {
  INTERACTIVE_TOOLS,
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  classifyBashCapability,
  classifyToolCapability,
  evaluateUnattendedScheduledGuard,
};
