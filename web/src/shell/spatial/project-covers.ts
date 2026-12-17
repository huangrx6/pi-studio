import type { PiWorkspace } from '../../types/workspace';

export const coverNames = [
  '编织', '拼图', '网页', '组件', '手机', '书本',
  '数据库', '终端', '芯片', '方块', '原子', '手柄',
  '纽结', '纸飞机', '图层', '地球', '声波', '山峦',
];

const motifs = [
  /^weave$/i,
  /plugin|extension|addon|插件|扩展/i,
  /web|site|front.?end|网页|网站|前端/i,
  /design|component|\bui\b|设计|组件/i,
  /mobile|android|ios|手机|移动端/i,
  /docs?|book|wiki|notes?|文档|笔记|知识库/i,
  /database|sql|data|storage|数据|存储/i,
  /cli\b|shell|terminal|script|命令行|终端|脚本/i,
  /hardware|firmware|chip|iot|硬件|芯片/i,
  /docker|container|package|容器/i,
  /science|physics|research|实验|科学|研究/i,
  /game|play|游戏/i,
  /knot|math|数学/i,
  /mail|send|flight|邮件|飞行/i,
  /stack|layer|图层/i,
  /network|cloud|map|earth|网络|地图/i,
  /audio|music|sound|voice|音乐|语音|音频/i,
  /travel|mountain|旅行|户外/i,
];

export const coverTones = 12;
export const coverKey = 'studio.project-covers.v1';
export type CoverAssignments = Record<string, number>;
type Project = Pick<PiWorkspace, 'cwd' | 'name'>;

// Keep folder names and paths out of the saved visual preferences.
export function coverId(cwd: string) {
  let a = 5381, b = 2166136261;
  for (let i = 0; i < cwd.length; i++) {
    a = Math.imul(a, 33) ^ cwd.charCodeAt(i);
    b = Math.imul(b ^ cwd.charCodeAt(i), 16777619);
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

export function readCovers(): CoverAssignments {
  try {
    const saved = JSON.parse(localStorage.getItem(coverKey) || '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch { return {}; }
}

// Reserve existing choices first, then give name matches priority over generic names.
// A complete pass uses every illustration before any illustration repeats.
export function assignCovers(projects: readonly Project[], saved: CoverAssignments): CoverAssignments {
  const result: CoverAssignments = {};
  const count = coverNames.length;
  const usage = Array<number>(count).fill(0);
  const variants = Array<number>(count * coverTones).fill(0);
  const pending = [];
  function assign(id: string, value: number) {
    result[id] = value;
    usage[value % count]++;
    variants[value]++;
  }
  for (const { cwd, name } of projects) {
    const id = coverId(cwd);
    const value = saved[id];
    if (Number.isInteger(value) && value >= 0 && value < variants.length) assign(id, value);
    else pending.push({ id, preferred: motifs.findIndex(pattern => pattern.test(name)) });
  }
  pending.sort((a, b) => Number(a.preferred < 0) - Number(b.preferred < 0) || a.id.localeCompare(b.id));
  for (const { id, preferred } of pending) {
    const seed = parseInt(id, 36);
    const leastUsed = Math.min(...usage);
    let motif = preferred >= 0 && usage[preferred] === leastUsed ? preferred : seed % count;
    while (usage[motif] !== leastUsed) motif = (motif + 1) % count;
    // Alternate warm and cool tints before approaching neighboring hues.
    let value = motif;
    for (let i = 1; i < coverTones; i++) {
      const next = motif + ((i * 5) % coverTones) * count;
      if (variants[next] < variants[value]) value = next;
    }
    assign(id, value);
  }
  return result;
}

// Single-thread boards have no branch graph. Prefer a relevant illustration,
// keeping the fallback stable when the gallery is searched or reordered.
const boardPlates = [
  /动效|动画|窗口|界面|布局|交互|前端|animation|layout|window|transition/i,
  /密钥|凭据|鉴权|权限|登录|安全|密码|认证|auth|secret|security|credential/i,
  /画板|流程|节点|分支|协作|调度|工作流|workflow|graph|board|pipeline/i,
  /用量|统计|报表|分析|监控|图表|指标|usage|analytics|metrics|chart/i,
];

export function boardCover(id: string, title: string) {
  const plate = boardPlates.findIndex(pattern => pattern.test(title));
  if (plate >= 0) return { plate };
  const motif = motifs.findIndex(pattern => pattern.test(title));
  const seed = parseInt(coverId(id), 36);
  return { cover: motif >= 0 ? motif : seed % (coverNames.length * coverTones) };
}
