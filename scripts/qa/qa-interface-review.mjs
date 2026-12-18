// Package isolated desktop captures from qa-capability-details, qa-plans, qa-remote-hosts,
// qa-mobile-capabilities, qa-weave-desktop, qa-project-gallery and qa-content-widths.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../.qa/', import.meta.url);
const entries = [
  ['能力扩展', '插件目录', 'capabilities/plugins', '推荐区标题缩小，卡片名称与其他资源列表同级。'],
  ['能力扩展', 'MCP 工具', 'capabilities/mcp-services', '服务名用 13px 半粗体，连接状态和错误提示仍然分开显示。'],
  ['能力扩展', '技能管理', 'capabilities/skill-library', '技能名与 MCP 服务名同级，说明文字保留原字号。'],
  ['能力扩展', '扩展管理', 'capabilities/extension-library', '卡片名称从 15px 调至 13px，版本号与状态保留在同一行。'],
  ['能力扩展', '内置扩展', 'capabilities/builtin', '内置和已安装扩展使用相同字号，图标与状态列保持对齐。'],
  ['计划任务', '执行日程', 'plans/schedule', '缩小重点任务名称，保留日期数字和日程格的原有层级。'],
  ['计划任务', '全部计划', 'plans/plans', '计划名称采用统一的卡片字号，摘要和下次执行时间分行。'],
  ['计划任务', '运行记录', 'plans/runs', '记录名称维持 12px，避免进一步缩小密集的执行信息。'],
  ['远程主机', '主机管理', 'hosts/hosts', '主机名称与计划卡片同级，保留封面及地址的独立区域。'],
  ['远程主机', '远程文件', 'hosts/files', '主机分组名称缩小，长路径保留末尾，目录名称维持原字号。'],
  ['远程主机', '端口映射', 'hosts/ports', '映射名称已是 12px，保留现有大小，方便对照两端地址。'],
  ['远程主机', '后台任务', 'hosts/jobs', '任务名缩小到 13px，状态文字和操作区仍然可辨。'],
  ['移动端', '扫码配对', 'mobile/pair', '保留单一引导标题和主操作，避免把引导文字缩成列表字号。'],
  ['移动端', '配对码', 'mobile/code', '二维码和连接信息均为模拟数据，仅用于检查布局。'],
  ['移动端', '设备管理', 'mobile/devices', '设备名与资源列表同级，在线状态同时显示文字。'],
  ['项目空间', '最近画板', 'weave-desktop/projects-three', '缩略图对应上方项目封面，标题和项目名上下排列，右侧对齐状态与时间。'],
  ['项目空间', '项目详情', 'gallery/gallery', '点顶栏的「项目空间」返回列表，点项目名切换项目。下方插图与输入框左侧对齐。'],
  ['项目空间', '筛选无结果', 'gallery/search-empty', '匹配数和画板总数用文字区分，保留当前搜索条件和重置操作。'],
  ['项目空间', '执行方式下拉框', 'gallery/launch-mode', '下拉框按选项定宽，为说明和选中标记留出空间。超长内容可悬停查看。'],
  ['项目空间', '展开输入框', 'gallery/expanded-mode', '展开编辑后，执行方式沿用同一菜单，方向键移动焦点，Esc 返回按钮。'],
  ['临时对话', '新建草稿', 'content-widths/empty', '插图和标题独立成组，直接说明何时保存草稿。'],
  ['临时对话', '继续对话', 'content-widths/chat', '打开已有草稿后保留对话阅读宽度，输入框回到底部。'],
];

const unsuffixedDark = new Set(['capabilities/plugins', 'capabilities/mcp-services', 'capabilities/skill-library',
  'capabilities/extension-library', 'weave-desktop/projects-three', 'gallery/gallery', 'gallery/search-empty']);
const pages = [];
for (const [section, title, base, note] of entries) {
  const data = { section, title, note };
  for (const theme of ['light', 'dark']) {
    const name = base + (theme === 'dark' && unsuffixedDark.has(base) ? '' : '-' + theme);
    data[theme] = 'data:image/png;base64,' + await readFile(new URL(name + '.png', root), 'base64');
  }
  pages.push(data);
}

const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Weave · 界面审查</title>
<style>
*{box-sizing:border-box}
:root{--bg:#f6f6f4;--fg:#222321;--sub:#61635f;--line:#dddedb;--paper:white;--blue:#2458bc;--active:#e7eefc}
:root.dark{color-scheme:dark;--bg:#202020;--fg:#f1f1ef;--sub:#b2b3b0;--line:#393a39;--paper:#171717;--blue:#a5c5ff;--active:#273859}
body{margin:0;display:grid;grid-template-columns:190px minmax(0,1fr);height:100dvh;background:var(--bg);color:var(--fg);font:13px/1.5 system-ui,sans-serif}
nav{overflow:auto;padding:18px 12px;border-right:1px solid var(--line);background:var(--paper)}
strong{display:block;padding:0 9px;font-size:15px}small{display:block;margin:16px 10px 4px;font-size:11px;color:var(--sub)}
button{color:inherit;font:inherit;cursor:pointer;background:none;border:0;padding:6px 10px;border-radius:7px}
button:hover{background:var(--bg)}button:focus-visible{outline:2px solid var(--blue)}
nav button{display:flex;width:100%;gap:10px;text-align:left;align-items:center}nav span{font-size:11px;color:var(--sub);font-variant-numeric:tabular-nums}
[aria-current=page],[aria-pressed=true]{background:var(--active);color:var(--blue);font-weight:600}
main{display:flex;flex-direction:column;gap:14px;padding:18px 22px;min-height:0}
header,footer{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
h1{font-size:17px;margin:0 auto 0 0}header button{border:1px solid var(--line);background:var(--paper)}
p{margin:0;color:var(--sub)}footer{font-size:12px;color:var(--sub);justify-content:space-between}
figure{margin:0;min-height:0;flex:1;overflow:auto;display:flex}
img{display:block;margin:auto;max-width:100%;max-height:100%;box-shadow:0 0 0 1px var(--line);border-radius:10px;cursor:zoom-in}
.full img{max-width:none;max-height:none;flex:none;cursor:zoom-out}
@media(max-width:760px){body{grid-template-columns:100%;grid-template-rows:auto minmax(0,1fr)}nav{display:flex;white-space:nowrap;padding:6px}nav strong,nav small{display:none}main{padding:12px}h1{width:100%}}
</style>
<nav aria-label="页面"><strong>Weave · 界面审查</strong></nav>
<main>
<header><h1 aria-live="polite"></h1><button id="light">浅色</button><button id="dark">深色</button><button id="zoom">原始尺寸</button></header>
<figure><img id="screen" alt=""></figure>
<p></p>
<footer><span>模拟数据 · Electron 实机截图 · 静态预览</span><span>← → 翻页　·　点击图片缩放</span></footer>
</main>
<script>
const pages=${JSON.stringify(pages)};
const $=selector=>document.querySelector(selector);
let index=0,theme='light';
const buttons=pages.map(({section,title},i)=>{
  if(!i||section!==pages[i-1].section){
    const group=document.createElement('small');group.textContent=section;$('nav').append(group)
  }
  const btn=document.createElement('button'),num=document.createElement('span');
  num.textContent=String(i+1).padStart(2,'0');btn.append(num,title);btn.onclick=()=>show(i);$('nav').append(btn);return btn;
});
function show(i){
  index=(i+pages.length)%pages.length;
  const page=pages[index];
  buttons.forEach((btn,n)=>btn.setAttribute('aria-current',n===index?'page':'false'));
  buttons[index].scrollIntoView({block:'nearest',inline:'nearest'});
  $('h1').textContent=page.section+' / '+page.title;
  $('p').textContent=page.note;
  $('#screen').src=page[theme];$('#screen').alt=page.title+' · '+(theme==='dark'?'深色':'浅色');
  document.documentElement.classList.toggle('dark',theme==='dark');
  for(const t of ['light','dark']) $('#'+t).setAttribute('aria-pressed',String(theme===t));
  $('figure').scrollTo(0,0)
}
for(const t of ['light','dark']) $('#'+t).onclick=()=>{theme=t;show(index)};
$('#screen').onclick=$('#zoom').onclick=()=>{$('#zoom').textContent=$('figure').classList.toggle('full')?'适应窗口':'原始尺寸'};
onkeydown=e=>{if(e.altKey||e.ctrlKey||e.metaKey)return;if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();show(index+(e.key==='ArrowRight'?1:-1));if($('nav').contains(document.activeElement))buttons[index].focus()}};
show(0);
</script></html>`;
await mkdir(new URL('review/', root), { recursive: true });
const out = new URL('review/Weave.html', root);
await writeFile(out, html);
console.log(fileURLToPath(out), pages.length * 2, 'screens');
