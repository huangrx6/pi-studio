import type {
  RemoteCliProbeState,
  RemoteHost,
  RemoteHostAuthMethod,
  RemoteHostRiskTier,
  RemoteHostStatus,
  RemoteProbeCliItem,
} from '../../types/remote-hosts';

export const VALID_PROBE_COMMAND_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

export type RemoteHostStatusFilter = 'all' | RemoteHostStatus;
export type RemoteHostRiskFilter = 'all' | RemoteHostRiskTier;

export const REMOTE_HOST_STATUS_FILTERS: ReadonlyArray<{ id: RemoteHostStatusFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'reachable', label: '已连通' },
  { id: 'unreachable', label: '连接失败' },
  { id: 'fingerprint_mismatch', label: '安全待核对' },
  { id: 'unknown', label: '未测试' },
];

export const REMOTE_HOST_RISK_OPTIONS: ReadonlyArray<{ value: RemoteHostRiskTier; label: string }> = [
  { value: 'dev', label: '开发环境' },
  { value: 'staging', label: '测试环境' },
  { value: 'prod', label: '生产环境' },
];

export const REMOTE_HOST_AUTH_OPTIONS: ReadonlyArray<{ value: RemoteHostAuthMethod; label: string }> = [
  { value: 'agent', label: '本机已登录密钥（自动免密）' },
  { value: 'key-file', label: '选择本地密钥文件' },
  { value: 'key-vault', label: '粘贴密钥内容（加密保存）' },
  { value: 'password', label: '账号密码登录' },
];

/** Phase 1 keeps Windows SSH Agent disabled until verified on Windows CI. */
export function isAgentAuthSupported(platform: string): boolean {
  return platform !== 'win32';
}

export function validateProbeCommandList(rawText: string): {
  commands: string[];
  invalid: string[];
} {
  const tokens = rawText
    .split(/[,，\r\n]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  const commands: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (!VALID_PROBE_COMMAND_RE.test(token)) {
      invalid.push(token);
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      commands.push(token);
    }
  }
  return { commands, invalid };
}

export function hostStatusLabel(status: RemoteHostStatus): string {
  switch (status) {
    case 'reachable':
      return '已连通';
    case 'unreachable':
      return '连接失败';
    case 'fingerprint_mismatch':
      return '安全待核对';
    default:
      return '未测试';
  }
}

export function riskTierLabel(tier: RemoteHostRiskTier): string {
  switch (tier) {
    case 'prod':
      return '生产';
    case 'staging':
      return '测试';
    default:
      return '开发';
  }
}

export function authMethodLabel(method: RemoteHostAuthMethod): string {
  switch (method) {
    case 'agent':
      return '本机已登录密钥（免密）';
    case 'key-file':
      return '本地密钥文件';
    case 'key-vault':
      return '加密保存的密钥';
    case 'password':
      return '账号密码';
  }
}

export type CliDisplayMeta = {
  label: string;
  vendor?: string;
};

const CLI_TOOL_META: Record<string, CliDisplayMeta> = {
  // International AI coding CLIs
  claude: { label: 'Claude Code', vendor: 'Anthropic' },
  codex: { label: 'Codex CLI', vendor: 'OpenAI' },
  gemini: { label: 'Gemini CLI', vendor: 'Google' },
  copilot: { label: 'Copilot CLI', vendor: 'GitHub' },
  'cursor-agent': { label: 'Cursor CLI', vendor: 'Cursor' },
  'kiro-cli': { label: 'Kiro CLI', vendor: 'AWS' },
  droid: { label: 'Factory Droid', vendor: 'Factory' },
  opencode: { label: 'OpenCode', vendor: '开源' },
  pi: { label: 'Pi CLI', vendor: 'Pi' },
  aider: { label: 'Aider', vendor: '开源' },
  cline: { label: 'Cline CLI', vendor: '开源' },
  kilo: { label: 'Kilo Code', vendor: '开源' },
  goose: { label: 'Goose', vendor: 'Block' },
  // Domestic AI coding CLIs
  zcode: { label: 'ZCode', vendor: '智谱' },
  codebuddy: { label: 'CodeBuddy / WorkBuddy', vendor: '腾讯' },
  mcode: { label: 'MiniMax Code', vendor: 'MiniMax' },
  qwen: { label: 'Qwen Code', vendor: '阿里通义' },
  qodercli: { label: 'Qoder CLI', vendor: '阿里' },
  iflow: { label: 'iFlow 心流', vendor: '阿里' },
  kimi: { label: 'Kimi Code', vendor: '月之暗面' },
  trae: { label: 'Trae', vendor: '字节跳动' },
  zulu: { label: '文心快码 Zulu', vendor: '百度' },
  // Languages & package managers
  node: { label: 'Node.js' },
  npm: { label: 'npm' },
  pnpm: { label: 'pnpm' },
  bun: { label: 'Bun' },
  deno: { label: 'Deno' },
  python3: { label: 'Python 3' },
  pip3: { label: 'pip' },
  uv: { label: 'uv' },
  go: { label: 'Go' },
  rustc: { label: 'Rust' },
  cargo: { label: 'Cargo' },
  java: { label: 'Java' },
  ruby: { label: 'Ruby' },
  // Runtime, containers & common tools
  git: { label: 'Git' },
  gh: { label: 'GitHub CLI' },
  docker: { label: 'Docker' },
  kubectl: { label: 'Kubernetes' },
  tmux: { label: 'tmux' },
  screen: { label: 'Screen' },
  nginx: { label: 'Nginx' },
  mysql: { label: 'MySQL' },
  psql: { label: 'PostgreSQL' },
  'redis-cli': { label: 'Redis CLI' },
  jq: { label: 'jq' },
  rg: { label: 'ripgrep' },
};

export function cliDisplayMeta(name: string): CliDisplayMeta {
  return CLI_TOOL_META[name] || { label: name };
}

export function cliDisplayTitle(name: string): string {
  const meta = cliDisplayMeta(name);
  return meta.vendor ? `${meta.label}（${meta.vendor}）` : meta.label;
}

export function cliStateLabel(status: RemoteCliProbeState): string {
  switch (status) {
    case 'installed':
      return '可用';
    case 'missing':
      return '未安装';
    default:
      return '待确认';
  }
}

export function formatHostEndpoint(host: Pick<RemoteHost, 'username' | 'host' | 'port'>): string {
  return `${host.username}@${host.host}${host.port === 22 ? '' : `:${host.port}`}`;
}

export function formatHardwareSummary(host: RemoteHost): string {
  const caps = host.capabilities || {};
  const parts: string[] = [];
  if (caps.osPretty) parts.push(caps.osPretty);
  if (caps.arch) parts.push(caps.arch);
  if (caps.cpuCores) parts.push(`${caps.cpuCores}C`);
  if (caps.memoryGb) parts.push(`${caps.memoryGb}G`);
  if (caps.gpuSummary) parts.push(caps.gpuSummary);
  return parts.join(' · ');
}

export function visibleCliBadges(host: RemoteHost): RemoteProbeCliItem[] {
  const list = host.capabilities?.detectedClis || [];
  return list.filter((item) => item.status === 'installed' || item.status === 'unknown');
}

export function countHostStatuses(hosts: readonly RemoteHost[]): Record<RemoteHostStatusFilter, number> {
  const counts: Record<RemoteHostStatusFilter, number> = {
    all: hosts.length,
    reachable: 0,
    unreachable: 0,
    fingerprint_mismatch: 0,
    unknown: 0,
  };
  for (const host of hosts) {
    counts[host.lastStatus] = (counts[host.lastStatus] || 0) + 1;
  }
  return counts;
}

export function filterRemoteHosts(
  hosts: readonly RemoteHost[],
  {
    query = '',
    status = 'all',
    risk = 'all',
  }: {
    query?: string;
    status?: RemoteHostStatusFilter;
    risk?: RemoteHostRiskFilter;
  } = {},
): RemoteHost[] {
  const q = query.trim().toLowerCase();
  return hosts.filter((host) => {
    if (status !== 'all' && host.lastStatus !== status) return false;
    if (risk !== 'all' && host.riskTier !== risk) return false;
    if (!q) return true;
    const haystack = [
      host.name,
      host.host,
      host.username,
      host.groupName,
      host.defaultWorkdir,
      ...host.tags,
      ...(host.capabilities?.detectedClis || [])
        .filter((c) => c.status === 'installed')
        .flatMap((c) => {
          const meta = cliDisplayMeta(c.name);
          return [c.name, meta.label, meta.vendor || ''];
        }),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}
