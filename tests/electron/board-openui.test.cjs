const test = require('node:test');
const assert = require('node:assert/strict');
const { parseOpenUI, parseOpenUIWithReason, OPENUI_PROMPT, MAX_BYTES, catalog } = require('../../electron/main/domains/team/board-openui.cjs');
const { projectReading } = require('../../electron/main/domains/team/board-observer.cjs');

const board = block => 'root = Board("回答", "结论", [a])\na = ' + block;
const sample = board('Note("原理","与原文对应的解释")');

test('OpenUI exposes the catalog without prescribing a component count, outline or sample board', () => {
  for (const signature of catalog.signatures) assert.ok(OPENUI_PROMPT.includes(signature), signature);
  const guide = OPENUI_PROMPT.split(catalog.signatures[0])[0];
  assert.doesNotMatch(guide, /\d+\s*(?:[~～至到-]\s*\d+\s*)?(?:个组件|个层次|句)|先讲.*再讲|^\w+ = \w+\(/m);
  assert.match(guide, /原文依据/);
});

test('short and extended explanations preserve every block through the SDK and history projection', () => {
  for (const length of [1, 11, 49, 110]) {
    const ids = Array.from({ length }, (_, i) => 'step' + i);
    const blocks = ids.map((id, i) => 'Note("环节' + i + '","解释' + i + '")');
    for (const program of [
      ['root = Board("原理","说明",[' + ids.join(',') + '])', ...ids.map((id, i) => id + '=' + blocks[i])].join('\n'),
      'root = Board("原理","说明",[' + blocks.join(',') + '])',
    ]) {
      const { scene, reason } = parseOpenUIWithReason(program);
      assert.ok(scene, length + ' blocks: ' + reason);
      const entry = { kind: 'diagram', outcome: 'applied', openui: scene.response };
      const projected = projectReading({ payload: { readingLog: [entry] } }).payload.readingLog[0].scene;
      assert.deepEqual(projected, scene);
      assert.deepEqual(catalog.parser.parse(projected.response).root.props.items.map(i => i.props.body), ids.map((_, i) => '解释' + i));
    }
  }
});

test('all allowed data calls round trip through the SDK', () => {
  for (const program of [
    sample, board('Metrics([["首屏","1.4 秒","减少 1 秒"]])'),
    board('Chart("走势","line",["一","二"],[["值",0,-2]])'),
    board('Table("测试",["名称","数量"],[["一",1]])'),
    board('Flow("链路",[["A","经过","B"]])'), board('Steps("步骤",[["验证","测试"]])'),
    board('MindMap("家族图谱","荣国府",[["核心","贾宝玉","林黛玉","薛宝钗"],["管家","王熙凤","探春"]])'),
    board('Timeline("兴衰主线",[["初入","黛玉进府","初见宝玉"],["鼎盛","元妃省亲","大观园落成"]])'),
    board('Cards("核心人物",[["王熙凤","荣府管家，机关算尽","管家"],["林黛玉","敏感诗意，木石前盟","才女"]])'),
    board('Layers("系统分层",[["渲染层","React 界面","BoardView、BoardOpenUI"],["主进程","领域服务与 SQLite","board-observer、ipc"]])'),
    board('Compare("对比",[["A","小","慢"],["B","快","大"]])'),
    board('Findings("评审",[["风险","依据","P1","src/main.ts"]])'),
    board('Formula("斜率","\\\\frac{y}{x}","x 非零")'),
    board('Code("js","const message = \\"hello\\";\\n// test")'),
    board('FollowUp(["继续吗？"])'), board('Note("标题","只读")'),
    board('Clock("世界时间",[["北京","14:30:00","UTC+8"],["纽约","01:30:00","UTC-5"]],"world")'),
    board('Clock("倒计时",[["发版截止","02:15:30","剩余 2 天"]],"countdown")'),
    board('Calendar("十二月安排",[["2026-12-01","需求冻结"],["2026-12-15","正式发布","v2.4"]],"month","2026-12")'),
    board('Calendar("今日日程",[["09:30","站会","同步进展","info"],["14:00","评审","架构定稿"]],"schedule")'),
    board('Gauge("系统健康",[["可用性",99.6,"%","SLA 达标"],["内存",72,100,"11.5 / 16 GB"]],"dial")'),
    board('Metrics([["吞吐","12k/s","提升 2x","zap"],["延迟","18ms","P99","clock"]],"flip")'),
    board('Chart("转化漏斗","funnel",["访问","试用","付费"],[["人数",1000,420,118]])'),
    board('Chart("模块热力","heatmap",["周一","周二","周三"],[["构建",4,9,6],["测试",2,7,8]])'),
    board('Flow("迭代闭环",[["需求","拆解","开发"],["开发","验证","发布"],["发布","反馈","需求"]],"cycle")'),
    board('MindMap("能力放射","Pi Studio",[["画板","OpenUI","白板"],["引擎","Durable","MCP"]],"radial")'),
    board('Layers("优先级金字塔",[["P0","核心主线"],["P1","体验打磨"],["P2","探索增强"]],"pyramid")'),
    board('Matrix("技术评估",[["S","解耦清晰"],["W","文档滞后"],["O","组件生态"],["T","模型波动"]],"swot")'),
    board('Venn("角色边界",[["前端","交互","样式"],["后端","存储","安全"]],["契约","验证"])'),
    board('Sequence("认证握手",[["客户端","POST /login","网关","sync"],["网关","签发令牌","客户端","reply"]])'),
    board('Gantt("发版排期",[["设计",0,30,"第一周",100],["开发",25,75,"第二周",60],["验收",70,100,"第三周",0]])'),
    board('Cards("核心角色",[["宝玉","怡红公子","主角","sparkles"],["黛玉","潇湘妃子","才女","book"]],"profile")'),
    board('Timeline("版本里程碑",[["v1","基础画布"],["v2","实时流式"],["v3","组件库"]],"horizontal")'),
    board('ProCon("方案权衡",["离线零外链","双画风统一"],["前期构建成本"],"balance")'),
    board('Checklist("上线清单",[["通过全部单测","done"],["验证暗色主题","todo","检查对比度"]])'),
    board('Kanban("迭代看板",[["待办","甘特图","热力图"],["已完成","时钟","日历","仪表盘"]])'),
    board('HeroBanner("Weave Visual Kit","离线高颜值可视化组件体系","architecture","circuit","v2")'),
    board('StatusBoard("服务巡检",[["SQLite","ok","1.2ms","本地正常"],["模型代理","warn","420ms","偶发抖动"]])'),
    board('Diff("渲染改造",[["数据解析","硬编码行数阈值","自适应列数规整"],["流式体验","答完再出图","边答边渐进生长"]],"split")'),
    board('SpecSheet("常用命令",[["pnpm test","运行全部自动化测试","cmd"],["pnpm run build","类型检查并构建前端","cmd"]])'),
  ]) {
    const scene = parseOpenUI(program);
    assert.ok(scene, program);
    assert.equal(scene.kind, 'openui');
    assert.deepEqual(parseOpenUI(scene.response), scene);
  }
});

test('streaming exposes only complete referenced blocks and tolerates formatting variations', () => {
  const part = 'root = Board("T", "S", [a,b])\na = Note("A","ok")\nb = Note("B","unfinished';
  assert.equal(parseOpenUI(part), null);
  const preview = parseOpenUI(part, { final: false });
  assert.match(preview.response, /Note\("A"/);
  assert.doesNotMatch(preview.response, /unfinished/);
  assert.deepEqual(parseOpenUI(preview.response), preview);
  const pending = { kind: 'diagram', outcome: 'pending', openui: preview.response };
  const projected = projectReading({ payload: { readingLog: [pending] } });
  assert.deepEqual(projected.payload.readingLog[0].scene, preview);
  assert.equal(projectReading({ payload: { readingLog: [{ ...pending, openui: part }] } }).payload.readingLog[0].scene, null);
  assert.equal(parseOpenUI('~~~openui\r\nroot=Board("T","S",[\r\nNote("A","ok (x)"),\r\nMetrics([["字数",2]])])\r\n~~~').alt, 'T');
  assert.equal(parseOpenUI('以下是图解：\n```openui\n// 概览\nconst root = Board("能力", "结论", [a,])\nconst a = Note("提示", "内容", null) // 尾部注释\n```\n以上是整理结果。').alt, '能力');
  const eightyOne = Array.from({ length: 81 }, (_, i) => `["第${i + 1}难","妖怪${i + 1}"]`).join(',');
  assert.ok(parseOpenUI(`root = Board("八十一难","按回整理",[t])\nt = Table("清单",["难","妖怪"],[${eightyOne}])`));
  const adaptive = [
    'root = Board("西游记","漫漫取经路",[a,b,c,d,e,f,g])',
    'a = Steps("历程",[["1","缘起","唐太宗水陆大会","补充"],["收徒"]])',
    'b = Timeline("兴衰",[["初入"],["三打白骨精","信任裂痕","悟空被逐","重要转折"]])',
    'c = Flow("关系",[["唐僧","孙悟空"],["孙悟空","师兄","保护","猪八戒"]])',
    'd = Cards("人物",[["悟空"],["八戒","贪吃","天蓬元帅","二师兄"]])',
    'e = Layers("层级",[["天庭"],["取经小队","核心成员","悟空","八戒","沙僧"]])',
    'f = Compare("方案",[["方案A","快"],["方案B","稳","重","适合大型团队"]])',
    'g = Note("提示","内容","tip")',
  ].join('\n');
  assert.ok(parseOpenUI(adaptive), 'adaptive arities and unknown note tone should normalize cleanly');
});

test('code fences and paired quotes in literal text survive model wrappers and mixed punctuation', () => {
  const code = '开始\n```js\nlet i = 0 // 注释\n```\n结束';
  const program = board('Code("md","' + code + '")');
  for (const source of [program, "Here's the diagram:\n" + program, '```openui\n' + program + '\n```']) {
    const { scene, reason } = parseOpenUIWithReason(source);
    assert.ok(scene, reason);
    assert.equal(catalog.parser.parse(scene.response).root.props.items[0].props.code, code);
    assert.deepEqual(parseOpenUI(scene.response), scene);
  }
  const mixed = 'root = Board（"名称"，"目的"，【a】）\na = Note（"说明"，"重点（“键”）与“值”, 缺一不可。"）';
  const { scene, reason } = parseOpenUIWithReason(mixed);
  assert.ok(scene, reason);
  assert.equal(catalog.parser.parse(scene.response).root.props.items[0].props.body, '重点（“键”）与“值”, 缺一不可。');
});

test('a stream publishes through the last closed call even across lines or in the middle of a chunk', () => {
  const start = 'root = Board("T","S",[a,b])\na = Code("md","x // example\nends with )")';
  const complete = parseOpenUI(start + '\n', { final: false });
  assert.match(complete.response, /example/);
  assert.deepEqual(parseOpenUI(start, { final: false }), complete);
  assert.deepEqual(parseOpenUI(start + ' b = Note("T","unfinished\nnext )', { final: false }), complete);
  assert.equal(parseOpenUI(start + ' b = Note("T","unfinished\nnext )'), null);
});

test('numeric years and quoted chart values normalize, missing values and units never become zero', () => {
  const result = parseOpenUI(board('Chart("趋势","bar",[2024,2025],[["值","0","-1.2"]])'));
  assert.match(result.response, /"2024", "2025"/);
  assert.match(result.response, /"值", 0, -1\.2/);
  for (const v of ['', '1%', '12ms', 'NaN']) {
    assert.equal(parseOpenUI(board('Chart("趋势","bar",[2024,2025],[["值","' + v + '",1]])')), null);
  }
});

test('only bounded literal data can reach the renderer, never tools, state or unsafe paths', () => {
  for (const block of [
    'Query("get", [])', 'Mutation("write", [])', 'Html("<img>")', 'Note("A",$state)',
    'Note("A",@Run("tool"))', 'Note("A","B","info","extra")', 'Note("A",a)',
    'Table("t",["a","b"],[[1,2,3]])', 'Chart("t","bar",["a","b"],[["A",1]])',
    'Chart("t","pie",["a","b"],[["A",1,-1]])', 'Chart("t","line",["a","b"],[["__proto__",1,2]])',
    'Chart("t","bar",["a","b"],[["A",1,2],["A",5,6]])', 'Metrics([[1,[1,2]]])',
    ...['../secret', '/etc/test', 'dir/../file', 'C:\\\\file', 'file:///x'].map(s => 'Findings("t",[["A","B","P1","' + s + '"]])'),
  ]) assert.equal(parseOpenUI(board(block)), null, block);
  for (const input of [
    'root = Board("A","B",[root])', 'root = Board("A","B",[a,a])\na=Note("A","B")',
    'root = Board("T","S",[a])', board('Note("A","B")') + '\na = Note("A","B")',
    board('Note("A","B")') + '\nb = Note("A","B")', 'a'.repeat(MAX_BYTES + 1),
  ]) assert.equal(parseOpenUI(input), null, input.slice(0, 60));
});

test('history projection revalidates the program and archives retired component trees', () => {
  const entry = { kind: 'diagram', outcome: 'applied', openui: sample };
  const payload = { readingLog: [entry, { ...entry, outcome: 'cancelled' },
    { ...entry, openui: board('Query("get",[])') }, { outcome: 'applied', spec: { private: true } }] };
  const projected = projectReading({ payload }).payload.readingLog;
  assert.equal(projected[0].scene.kind, 'openui');
  assert.equal(projected[1].scene, null);
  assert.equal(projected[2].scene, null);
  assert.equal(projected[3].archived, true);
  assert.ok(projected.every(r => !('openui' in r) && !('spec' in r)));
  assert.equal(entry.openui, sample);
});

test('tolerates single-backslash LaTeX, named props, booleans, single quotes, multi-line strings with =, and emits diagnostic subreasons', () => {
  const kvProgram = [
    '好的，下面是 KV Cache 原理图解：',
    'a = Formula("注意力公式", "\\text{Attention}(Q,K,V) = \\text{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V", "历史 token 的 K、V 缓存在显存中")',
    'b = Flow("推理链路", [["输入 Token", "计算", "Q / K / V"], ["历史 KV", "拼接复用", "当前注意力"]], variant=\'lr\')',
    'c = Checklist("关键特性", [["缓存历史 K/V", true], ["重算全部前缀", false]])',
    'd = Code("python", "K = X @ W_K\nV = X @ W_V\ncache.append((K, V))")',
    'root = Board("KV Cache 原理", [a, b, c, d])',
    '注：以上内容均来自回答原文。',
  ].join('\n');
  const kvRes = parseOpenUIWithReason(kvProgram);
  assert.ok(kvRes.scene, kvRes.reason);
  assert.equal(kvRes.scene.alt, 'KV Cache 原理');
  assert.match(kvRes.scene.response, /\\\\text\{Attention\}/);
  assert.match(kvRes.scene.response, /\\\\frac\{QK\^T\}\{\\\\sqrt\{d_k\}\}/);
  assert.match(kvRes.scene.response, /"done"/);
  assert.match(kvRes.scene.response, /"todo"/);

  // Single-backslash raw LaTeX (as models frequently emit without double-escaping JSON)
  const rawLatex = 'root = Board("余弦相似度", "衡量向量方向接近程度", [a])\na = Formula("公式", "\\cos\\theta = \\frac{A \\cdot B}{\\|A\\| \\|B\\|}", "只看方向不看长度")';
  const rawRes = parseOpenUIWithReason(rawLatex);
  assert.ok(rawRes.scene, rawRes.reason);
  assert.match(rawRes.scene.response, /\\\\cos\\\\theta/);
  assert.match(rawRes.scene.response, /\\\\frac\{A \\\\cdot B\}/);

  // Truly invalid programs still fail with specific diagnostic subreasons
  const bad = parseOpenUIWithReason('root = Board("T", "S", [a])\na = InventedWidget("x")');
  assert.equal(bad.scene, null);
  assert.equal(bad.reason, 'syntax:unknown_component:InventedWidget');
  assert.ok(bad.diagnostic?.linePreview?.includes('InventedWidget'));
});

test('normalizes Chinese curly quotes and fullwidth punctuation used as DSL delimiters while keeping inner Chinese punctuation', () => {
  const curlyProgram = [
    'root = Board(\u201cKV Cache 速览\u201d，\u201cKV Cache 用显存换计算：缓存历史 token 的 K、V，使解码每步只算一个新 token；长上下文下显存成为主要瓶颈。\u201d，[a, b])',
    'a = Flow(\u201c解码流程：KV Cache 介入点\u201d, [[\u201c当前 Token\u201d, \u201c计算\u201d, \u201cQuery 与新 KV\u201d], [\u201c历史 KV 缓存\u201d, \u201c拼接复用\u201d, \u201c注意力输出\u201d]], \u201clr\u201d)',
    'b = Note("中文引号保留", "原文中的\u201c核心概念\u201d不应被破坏", "info")',
  ].join('\n');
  const res = parseOpenUIWithReason(curlyProgram);
  assert.ok(res.scene, res.reason);
  assert.equal(res.scene.alt, 'KV Cache 速览');
  assert.match(res.scene.response, /原文中的\u201c核心概念\u201d不应被破坏/);
});

test('handles unescaped inner ASCII quotes, safe aliases, plain backticks, fullwidth brackets, while blocking template interpolation', () => {
  const tricky = [
    'root = Board("余弦相似度", "核心指标说明", 【a, b, c】)',
    'a = Callout("概念", "机器学习里最核心的"cos"，直接衡量夹角余弦", "info")',
    'b = Equation("公式", `\\cos\\theta = \\frac{A \\cdot B}{\\|A\\| \\|B\\|}`, "只看方向")',
    'c = Flowchart("计算流", [["向量 A/B", "点积与模长", "余弦值"]], "lr")',
  ].join('\n');
  const ok = parseOpenUIWithReason(tricky);
  assert.ok(ok.scene, ok.reason);
  assert.match(ok.scene.response, /Note\("概念"/);
  assert.match(ok.scene.response, /Formula\("公式"/);
  assert.match(ok.scene.response, /Flow\("计算流"/);
  assert.match(ok.scene.response, /\\"cos\\"/);

  // Backtick template interpolation MUST remain strictly rejected
  const unsafeTpl = 'root = Board("T", "S", [a])\na = Note("标题", `hello ${process.env.SECRET}`)';
  assert.equal(parseOpenUI(unsafeTpl), null);
});

test('unified lexer preserves single-quoted LaTeX, multi-line // code, spaced 2-arg Board, single-quoted // and ), prompt escapes, and true original line numbers', () => {
  // 1. Prompt explicitly shows double backslashes \\frac, \\cdot, \\sqrt
  assert.match(OPENUI_PROMPT, /\\\\frac/);
  assert.match(OPENUI_PROMPT, /\\\\cdot/);
  assert.match(OPENUI_PROMPT, /\\\\sqrt/);

  // 2. Single-quoted Formula must NOT turn \theta or \frac into control chars (\t / \f)
  const sqFormula = "root = Board('余弦相似度' , [a])\na = Formula('公式', '\\cos\\theta = \\frac{A \\cdot B}{\\|A\\| \\|B\\|}', '单引号公式测试')";
  const fRes = parseOpenUIWithReason(sqFormula);
  assert.ok(fRes.scene, fRes.reason);
  assert.equal(fRes.scene.alt, '余弦相似度');
  assert.equal(/[\t\f\r\b]/.test(fRes.scene.response), false, 'Formula output must not contain corrupted control chars');
  assert.match(fRes.scene.response, /\\\\theta/);
  assert.match(fRes.scene.response, /\\\\frac/);

  // 3. Multi-line Code containing Python `//` floor division must NOT be truncated as a line comment
  const pyCode = [
    'root = Board("整数除法" , [a, b])',
    'a = Code("python", "tokens = 1024',
    'N = tokens // 2',
    'print(N)")',
    "b = Note('说明 (重要)', '路径参考 docs//guide) 完整保留', 'info')",
  ].join('\n');
  const cRes = parseOpenUIWithReason(pyCode);
  assert.ok(cRes.scene, cRes.reason);
  assert.match(cRes.scene.response, /N = tokens \/\/ 2/);
  assert.match(cRes.scene.response, /print\(N\)/);
  assert.match(cRes.scene.response, /说明 \(重要\)/);
  assert.match(cRes.scene.response, /docs\/\/guide\) 完整保留/);

  // 4. Diagnostic lineNumber matches the TRUE 1-based original output line inside a fenced block
  const fencedWithError = [
    '以下是图解：',
    '```openui',
    'root = Board("标题", "摘要", [a, b])',
    'a = Note("第一条", "正常内容")',
    'b = UnknownBlock("出错行")',
    '```',
  ].join('\n');
  const errRes = parseOpenUIWithReason(fencedWithError);
  assert.equal(errRes.scene, null);
  assert.equal(errRes.reason, 'syntax:unknown_component:UnknownBlock');
  assert.equal(errRes.diagnostic?.lineNumber, 5);
  assert.equal(errRes.diagnostic?.linePreview, 'b = UnknownBlock("出错行")');

  // 5. Real-world glm-5.4 slip: opening Chinese curly quote “ paired with closing ASCII quote "
  const mixedQuotes = 'root = Board(\u201cKV Cache：用显存换计算\u201d,\u201c缓存历史 token 的 Key/Value，成为长上下文部署的主要瓶颈。",[a])\na = Note("说明", "正常内容\u201d, "info")';
  const mRes = parseOpenUIWithReason(mixedQuotes);
  assert.ok(mRes.scene, mRes.reason);
  assert.equal(mRes.scene.alt, 'KV Cache：用显存换计算');
  assert.match(mRes.scene.response, /成为长上下文部署的主要瓶颈。/);

  // 6. Real-world glm-5.4 slip: right curly quote ” used as opening delimiter + swapped Flow(title, variant, edges)
  const invertedAndSwapped = [
    'root = Board(\u201cKV Cache:用显存换计算\u201d,\u201c它被称为\u201c缓存\u201d机制，每步解码只算一个新 token\u201d,[a,b,c,d])',
    'a = Flow(\u201c自回归解码与缓存复用\u201d,\u201dlr\u201d,[[\u201cPrefill 并行算整个 prompt\u201d,\u201c产出初始 K/V\u201d,\u201cKV Cache\u201d],[\u201cKV Cache\u201d,\u201c历史 K/V 直接复用\u201d,\u201cDecode 每步 1 token\u201d]])',
    'b = Metrics("关键指标", [["每 token 缓存", "0.5 MB"]], "hero")',
    'c = Cards("优化技术", "grid", [["PagedAttention", "分页管理显存"]])',
    'd = Note(\u201c易混淆点\u201d\uff0c\u201dKV Cache 不是模型权重缓存，训练时不用。\u201d,\u201dwarning\u201d)',
  ].join('\n');
  const invRes = parseOpenUIWithReason(invertedAndSwapped);
  assert.ok(invRes.scene, invRes.reason);
  assert.equal(invRes.scene.alt, 'KV Cache:用显存换计算');
  assert.match(invRes.scene.response, /Prefill 并行算整个 prompt/);
  assert.match(invRes.scene.response, /PagedAttention/);
  assert.match(invRes.scene.response, /KV Cache 不是模型权重缓存/);
});

test('strict-first lexer preserves inner Chinese curly quotes containing punctuation and comment markers', () => {
  const cases = [
    '这是\u201c,\u201d的示例。',
    '使用\u201c//\u201d注释',
    '支持\u201c/* */\u201d注释',
    '参数\u201c)\u201d标识关闭',
    '解释\u201c;\u201d符号',
    '原文中的\u201c核心概念\u201d',
  ];
  for (const body of cases) {
    const res = parseOpenUIWithReason(`root = Board("标题", "摘要", [a])\na = Note("T", "${body}")`);
    assert.ok(res.scene, `${body}: ${res.reason}`);
    const parsed = catalog.parser.parse(res.scene.response);
    assert.equal(parsed.root.props.items[0].props.body, body);
  }
});

test('content integrity: 201-row table, long code, and wide MindMap preserve every entry without silent truncation', () => {
  const rows201 = [
    ...Array.from({ length: 200 }, (_, i) => `["case-${i + 1}","PASS"]`),
    '["case-201","FAIL"]',
  ].join(',');
  const tableRes = parseOpenUIWithReason(`root = Board("测试结果", "共 201 项", [t])\nt = Table("用例明细", ["用例","状态"], [${rows201}])`);
  assert.ok(tableRes.scene, tableRes.reason);
  const parsedTable = catalog.parser.parse(tableRes.scene.response).root.props.items[0].props;
  assert.equal(parsedTable.rows.length, 201);
  assert.deepEqual(parsedTable.rows[200], ['case-201', 'FAIL']);
  const projected = projectReading({ payload: { readingLog: [{ kind: 'diagram', outcome: 'applied', openui: tableRes.scene.response }] } });
  const projectedTable = catalog.parser.parse(projected.payload.readingLog[0].scene.response).root.props.items[0].props;
  assert.equal(projectedTable.rows.length, 201);
  assert.deepEqual(projectedTable.rows[200], ['case-201', 'FAIL']);

  // Code > 16,000 chars (still within MAX_BYTES) is preserved intact without silent truncation
  const longCode = Array.from({ length: 500 }, (_, i) => `const line_${i} = "value_${i}_abcdef1234567890";`).join('\n');
  assert.ok(longCode.length > 16_000);
  const codeRes = parseOpenUIWithReason(`root = Board("长代码", "完整保留", [c])\nc = Code("ts", ${JSON.stringify(longCode)})`);
  assert.ok(codeRes.scene, codeRes.reason);
  assert.equal(catalog.parser.parse(codeRes.scene.response).root.props.items[0].props.code, longCode);

  // MindMap branch > 32 items preserves all items
  const children = Array.from({ length: 40 }, (_, i) => `"节点${i + 1}"`).join(',');
  const mmRes = parseOpenUIWithReason(`root = Board("知识树", "全量分支", [m])\nm = MindMap("结构", "核心", [["主分支", ${children}]])`);
  assert.ok(mmRes.scene, mmRes.reason);
  assert.equal(catalog.parser.parse(mmRes.scene.response).root.props.items[0].props.branches[0].length, 41);
});

test('numeric literals never silently lose precision or underflow to zero', () => {
  const tableRes = parseOpenUIWithReason(
    'root = Board("精度检查", "保留原始字面量", [t])\nt = Table("数值", ["项","值"], [["大整数", 9007199254740993], ["极小值", 1e-400], ["正常值", 42]])',
  );
  assert.ok(tableRes.scene, tableRes.reason);
  const rows = catalog.parser.parse(tableRes.scene.response).root.props.items[0].props.rows;
  assert.equal(rows[0][1], '9007199254740993');
  assert.equal(rows[1][1], '1e-400');
  assert.equal(rows[2][1], 42);

  // Chart numeric series must explicitly reject precision loss instead of plotting mutated values
  const badChartInt = parseOpenUIWithReason('root = Board("T", "S", [c])\nc = Chart("C", "line", ["A","B"], [["s", 9007199254740993, 1]])');
  assert.equal(badChartInt.scene, null);
  assert.match(badChartInt.reason, /number_precision/);

  const badChartUnderflow = parseOpenUIWithReason('root = Board("T", "S", [c])\nc = Chart("C", "line", ["A","B"], [["s", 1e-400, 1]])');
  assert.equal(badChartUnderflow.scene, null);
  assert.match(badChartUnderflow.reason, /number_precision/);

  // Quoted unsafe numbers in Chart series must also be rejected rather than rounded
  const badChartQuoted = parseOpenUIWithReason('root = Board("T", "S", [c])\nc = Chart("C", "line", ["A","B"], [["s", "9007199254740993", "1"]])');
  assert.equal(badChartQuoted.scene, null);
  assert.equal(badChartQuoted.reason, 'data:Chart');
});

test('Formula only applies LaTeX escape protection to the latex field, never explanation or title', () => {
  const res = parseOpenUIWithReason('root = Board("公式", "测试", [f])\nf = Formula("计算", "\\\\theta", "first\\nnext")');
  assert.ok(res.scene, res.reason);
  const props = catalog.parser.parse(res.scene.response).root.props.items[0].props;
  assert.equal(props.latex, '\\theta');
  assert.equal(props.explanation, 'first\nnext');

  // Single-backslash LaTeX in latex field still preserved while explanation \n becomes a real newline
  const resSingle = parseOpenUIWithReason('root = Board("公式", "测试", [f])\nf = Formula("计算", "\\theta + \\frac{1}{2}", "line1\\nline2")');
  assert.ok(resSingle.scene, resSingle.reason);
  const propsSingle = catalog.parser.parse(resSingle.scene.response).root.props.items[0].props;
  assert.equal(propsSingle.latex, '\\theta + \\frac{1}{2}');
  assert.equal(propsSingle.explanation, 'line1\nline2');
});

test('empty Board is rejected on final validation and data/schema errors report exact componentId, lineNumber, and field', () => {
  const empty = parseOpenUIWithReason('root = Board("标题", "摘要", [])');
  assert.equal(empty.scene, null);
  assert.equal(empty.reason, 'empty_board');
  assert.equal(empty.diagnostic?.componentId, 'root');
  assert.equal(empty.diagnostic?.lineNumber, 1);

  const lines = [
    'root = Board("长报告", "含中间表格", [n1, n2, n3, results, n4])',
    'n1 = Note("一", "正文 1")',
    'n2 = Note("二", "正文 2")',
    'n3 = Note("三", "正文 3")',
    ...Array.from({ length: 11 }, (_, i) => `// filler line ${i + 5}`),
    'results = Table("测试表", ["A", "B", "C"], [["r0", 1, 2], ["r1", 3, 4], ["r2", 5, 6], ["r3", 7]])',
    'n4 = Note("四", "正文 4")',
  ];
  const bad = parseOpenUIWithReason(lines.join('\n'));
  assert.equal(bad.scene, null);
  assert.equal(bad.reason, 'data:Table');
  assert.equal(bad.diagnostic?.componentId, 'results');
  assert.equal(bad.diagnostic?.lineNumber, 16);
  assert.equal(bad.diagnostic?.field, 'rows[3]');
  assert.equal(bad.diagnostic?.expectedColumns, 3);
  assert.equal(bad.diagnostic?.actualColumns, 2);
});

test('literal accuracy survives decimal rounding, exponent notation and the editor JSON path', () => {
  const { parseBoardJson } = require('../../electron/main/domains/team/board-kit/normalizer.cjs');
  const literals = ['9007199254740993.5', '1.00000000000000001', '9.9999999999999999e-1', '1e-400'];
  for (const n of literals) {
    const scene = parseOpenUI(board('Table("结果",["值","备注"],[[' + n + ',null]])'));
    assert.ok(scene, n);
    assert.deepEqual(catalog.parser.parse(scene.response).root.props.items[0].props.rows, [[n, '']]);
    assert.equal(parseBoardJson('{"n":' + n + '}').n, n);
    const chart = parseOpenUIWithReason('root=Board("T",[sales=Chart("Q","line",["a","b"],[["s",1,' + n + ']])])');
    assert.match(chart.reason, /number_precision/);
    assert.equal(chart.diagnostic.componentId, 'sales');
    assert.equal(chart.diagnostic.field, 'series[0][2]');
  }
  assert.deepEqual(parseBoardJson('[0.10,1e-3,-1.5,1.00e2]'), [0.1, 0.001, -1.5, 100]);
});

test('inline aliases and named Formula fields survive round trips and direct diagnostics', () => {
  const source = 'root = Board("T", [formula = Formula(explanation="a\\nb", latex="\\theta", title="参数“)”\\n解释")])';
  const scene = parseOpenUI(source);
  const [formula] = catalog.parser.parse(scene.response).root.props.items;
  assert.equal(formula.statementId, 'formula');
  assert.deepEqual(formula.props, { title: '参数“)”\n解释', latex: '\\theta', explanation: 'a\nb' });
  assert.deepEqual(parseOpenUI(scene.response), scene);
  const bad = parseOpenUIWithReason('\nroot = Board("T", [\n  rows = Table("T",["X","Y"],[[1]])])');
  assert.equal(bad.diagnostic.componentId, 'rows');
  assert.equal(bad.diagnostic.lineNumber, 3);
  assert.equal(bad.diagnostic.field, 'rows[0]');
});

test('whiteboard content pins, header pins and hidden keys stay independent across redraws', () => {
  const { extractProtectedBlocks } = require('../../electron/main/domains/team/board-whiteboard.cjs');
  const { importProgram, snapshotScene } = require('../../electron/main/domains/team/board-presentation.cjs');
  const { undoBoardCommit } = require('../../electron/main/domains/team/board-evolution.cjs');
  const incoming = parseOpenUI('root=Board("新标题", [intro, b])\nintro=Note("N","新值")\nb=Note("B","尾部")');
  const old = { order: ['intro'], heading: '旧标题', revision: 2, blocks: {
    intro: { id: 'intro', placement: 'main', revision: 2, kind: 'Note', props: { title: 'N', body: '旧值' } },
  } };
  const keys = extractProtectedBlocks({ pins: { 'blk-intro': 2 }, offsets: { 'blk-a': [1, 1] },
    marks: [{ anchor: 'blk-m' }], hiddenByUser: ['blk-b'] });
  assert.deepEqual([...keys.allProtected].sort(), ['a', 'b', 'intro', 'm']);
  const applied = importProgram(old, incoming, keys.allProtected);
  assert.equal(applied.nextSnapshot.heading, '新标题');
  assert.equal(applied.nextSnapshot.blocks.intro.props.body, '旧值');
  const visible = snapshotScene(applied.nextSnapshot, keys.hidden);
  assert.equal(visible.revisions.intro, 2);
  assert.doesNotMatch(visible.response, /尾部/);
  const header = { pins: { 'sys-intro': 1 } };
  const updated = importProgram(old, incoming, extractProtectedBlocks(header).allProtected).nextSnapshot;
  assert.equal(updated.heading, '旧标题');
  assert.equal(updated.blocks.intro.props.body, '新值');
  assert.equal(undoBoardCommit(applied.nextSnapshot, applied.inverse, header).heading, '新标题');
});

test('model ID length is bounded before namespacing and snapshot IDs retain different suffixes', () => {
  const raw = 'i'.repeat(48);
  for (const id of [raw, raw + 'x']) {
    assert.equal(Boolean(parseOpenUI('root=Board("T",[' + id + '])\n' + id + '=Note("T","body")')), id === raw);
  }
});

test('explicit inline aliases never collide with anonymous or later declared blocks', () => {
  const result = parseOpenUIWithReason('root=Board("T",[inlineBlock1=Note("A","first"),Note("B","second"),inlineBlock2])\ninlineBlock2=Note("C","third")');
  assert.equal(result.itemCount, 3);
  assert.deepEqual(parseOpenUI(result.scene.response), result.scene);
  const bad = parseOpenUIWithReason('root=Board("T",[\n  wrong=UnknownWidget("X")])');
  assert.equal(bad.diagnostic.componentId, 'wrong');
  assert.equal(bad.diagnostic.lineNumber, 2);
});
