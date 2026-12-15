import { DatabaseSync } from 'node:sqlite';

export async function seedSpatialPages(page, database, ws1, ws2) {
  // Fixtures live exclusively in the temporary profile. No real model, approval, or Git write.
  const db = new DatabaseSync(database);
  const now = Date.now();
  db.prepare(`INSERT INTO weave_temporary_chats(id, durable_id, title, created_at, updated_at, model_ref, thinking_level)
    VALUES ('panel-test', 10001, '梳理迭代计划', ?, ?, 'fixture/quick', 'low')`).run(now, now);
  const addWorkspace = db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)');
  addWorkspace.run(ws1, 'pi-studio-demo', 0, now, now);
  addWorkspace.run(ws2, '智能体工作台', 1, now, now);
  await page.evaluate(async () => {
    await window.piApi.teamSaveBot({ name: '项目负责人', title: '任务规划', description: '拆分开发步骤，梳理依赖并检查交付结果。',
      roleKind: 'lead', engineId: 'pi-studio' });
    await window.piApi.teamSaveBot({ name: '全栈研发工程师', title: '代码实现', description: '按计划实现功能，补充测试并记录验证结果。',
      roleKind: 'worker', engineId: 'codex' });
  });
  const addBoard = db.prepare(`INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  const addEvent = db.prepare(`INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at)
    VALUES(?,?,1,?,?,?,0,?)`);
  addBoard.run('a',ws1,1,'优化空间桌面的导航体验','让用户能从桌面直接回到上次处理的画板，并保留项目筛选。','needs_you','awaiting_plan','orchestrator',now,now);
  addBoard.run('b',ws1,2,'检查工作区磁盘占用','统计历史工作区占用空间，列出需要复核的目录。','ready','ready_for_review','standalone',now,now - 120000);
  addBoard.run('c',ws1,3,'为画廊添加键盘操作','焦点管理、搜索和返回','settled','archived','standalone',now,now - 240000);
  addEvent.run('plan','a','plan_proposal','确认后将开始执行以下两步。',JSON.stringify({ nodes: [
    {key:'nav', title:'整理项目与画板入口', description:'合并重复的路径导航，保留快速切换。'},
    {key:'test', title:'验证键盘和触控板操作', description:'覆盖回车确认、Esc 关闭与焦点恢复。', dependsOnKeys:['nav']},
  ] }), now);
  addEvent.run('first','a','user_message','让用户能从桌面直接回到上次处理的画板，并保留项目筛选。','{}',now - 2000);
  addEvent.run('reply','a','agent_turn','先从桌面和画板的导航入手。我整理了两个步骤，请确认后再开始。','{}',now - 1000);
  db.prepare('UPDATE weave_team_thread_events SET resolved=1 WHERE id IN (?,?)').run('first','reply');
  addBoard.run('d',ws1,4,'补充打包说明','补充发布流程','needs_you','failed','standalone',now,now - 340000);
  db.prepare("UPDATE weave_team_threads SET last_error=?, engine_id=? WHERE id='d'").run('Codex CLI 执行失败（退出码 1）：unexpected status 401 Unauthorized','codex');
  const modelError = "Codex CLI 执行失败（退出码 1）：The 'demo-model' model is not supported when using Codex with a ChatGPT account.";
  addBoard.run('model',ws1,5,'验证账号支持的模型','检查可用模型','needs_you','failed','standalone',now,now - 460000);
  db.prepare("UPDATE weave_team_threads SET last_error=?, engine_id=? WHERE id='model'").run(modelError,'codex');
  addEvent.run('question','model','user_message','检查可用模型','{}',now - 470000);
  addEvent.run('diagnostic','model','agent_turn',modelError,'{}',now - 460000);
  addBoard.run('pick',ws1,7,'选择数据更新策略','为旧版本用户更新本地索引，保留已有的个人设置。','needs_you','awaiting_answer','standalone',now,now - 75000);
  addEvent.run('pick-q','pick','user_message','为旧版本用户更新本地索引，保留已有的个人设置。','{}',now - 91000);
  addEvent.run('pick-a','pick','agent_turn','已检查过索引结构。',JSON.stringify({
    steps:[{kind:'tool', name:'read', summary:'索引结构', status:'completed'}, {kind:'tool', name:'read', summary:'版本记录', status:'completed'}],
  }),now - 89000);
  addEvent.run('old-choice','pick','escalation','如何处理已有的索引？',JSON.stringify({reply:'保留旧索引，验证通过后再切换。'}),now - 85000);
  db.prepare('UPDATE weave_team_thread_events SET resolved=1 WHERE id=?').run('old-choice');
  addEvent.run('choice','pick','escalation','何时重建索引？',JSON.stringify({options:['启动时一次重建','后台分批更新']}),now - 75000);
  addBoard.run('race',ws1,9,'比较两种存储方案','比较两种本地索引的更新策略。','ready','race_ready','race_group',now,now - 200000);
  for (const [i, title, answer] of [[10,'按需更新','只在访问时处理已过期的索引，启动快。'],[11,'后台更新','空闲时分批处理，减少首次访问的等待时间。']]) {
    const id = 'variant-' + i;
    addBoard.run(id,ws1,i,title,title,'ready','answered','worker',now,now - 200000);
    db.prepare("UPDATE weave_team_threads SET parent_thread_id='race', engine_id='codex' WHERE id=?").run(id);
    addEvent.run('answer-' + i,id,'agent_turn',answer,'{}',now - 199000);
  }
  addBoard.run('map',ws1,8,'了解应用架构','这款桌面应用是怎么工作的？','ready','ready_for_review','standalone',now,now - 140000);
  addEvent.run('last-q','map','user_message','你好啊','{}',now - 165000);
  addEvent.run('last-a','map','agent_turn','你好！我在这个线程里，工作目录是 pi-studio-demo 的隔离分支 pi-team/t5。\n\n有什么要处理的，直接说就行——改代码、查问题、跑验证都可以。','{}',now - 160000);
  addEvent.run('map-q','map','user_message','这款桌面应用是怎么工作的？','{}',now - 145000);
  addEvent.run('map-a','map','agent_turn','## 结论\n通过本地工作区串起任务编排、执行与审阅。\n## 桌面工作区\n项目和画板是操作入口。 \x60README.md\x60\n## 消息桥接\n隔离窗口与本地服务。 \x60electron/preload/index.cjs\x60\n## 任务编排\n分配步骤并收集各个执行者的进度。\n## 模型与工具\n由内置引擎或本地 CLI 执行任务。\n## 变更审阅\n按文件显示隔离分支的变更。\n## 本地存储\n在 SQLite 中记录工作区和会话状态。','{}',now - 140000);
  addBoard.run('live',ws1,6,'梳理工作区文档','核对工作区中的材料，整理改动建议。','running','running','standalone',now,now - 20000);
  addEvent.run('live-q','live','user_message','梳理工作区文档','{}',now - 10000);
  addEvent.run('live-a','live','agent_turn','',JSON.stringify({ streaming:true, steps:[
    { kind:'tool', id:'read', name:'read', summary:'README.md', status:'completed' },
    { kind:'thinking', id:'t', text:'读取文档后，需要核对示例和当前实现。\n\n先查看构建入口，再对照安装步骤与使用说明。' },
  ] }),now - 9000);
  addEvent.run('b-q','b','user_message','统计历史工作区占用空间，列出需要复核的目录。','{}',now - 5000);
  addEvent.run('b-a','b','agent_turn','## 构建缓存\n- 若干文件\n## 历史工作树\n- 需要检查',JSON.stringify({
    steps:[{kind:'tool', name:'read', summary:'构建配置', status:'completed'}, {kind:'thinking', text:'历史记录，可重新展开。'}],
  }),now - 4000);
  db.prepare("UPDATE weave_team_thread_events SET resolved=1 WHERE thread_id IN ('map', 'b')").run();
  db.close();
  return now;
}
