import assert from 'node:assert/strict';

export const boardTopics = `root = Card([CardHeader("我能做什么","Weave 智能体 · 当前工作区 learning-scout"), Tabs([code,docs,web,team]), note, follow])
code = TabItem("code","代码与工程",[TextContent("分析项目与代码")])
docs = TabItem("docs","文档与知识",[ListBlock([ListItem("学习笔记整理","把零散内容梳理成结构化 Markdown / HTML 讲义"),ListItem("PPT 制作","走 PPT 工作流程：大纲、风格、成稿、质检导出"),ListItem("画图","架构图、流程图、时序图、思维导图（Excalidraw）"),ListItem("知识库沉淀","检索与整理你的 PARA 笔记库")])])
web = TabItem("web","浏览与联网",[ListBlock([ListItem("查找资料","检索公开文档",null,"查找",@ToAssistant("检索公开文档")),ListItem("提炼要点","概括关键段落"),ListItem("比较来源","核对文档差异")])])
team = TabItem("team","协作与任务",[TextContent("管理项目任务")])
note = Callout("info","看到你的工作区","这里有两套 Git 学习资料，可以帮你对比两版、补充章节、生成目录页，或整理成一份 PPT。")
follow = FollowUpBlock([FollowUpItem("对比两套 Git 学习资料的差异"), FollowUpItem("把 Git 学习内容整理成一份 PPT"), FollowUpItem("检查 index.html 的渲染效果")])`;

export async function checkTabs(page, project, shot) {
  await page.setViewportSize({ width: 816, height: 460 });
  await project(boardTopics);
  const docsTab = page.getByRole('tab', { name: '文档与知识' });
  await docsTab.click();
  await page.getByText('知识库沉淀').waitFor();
  const tabs = page.locator('.studio-openui [role=tab]');
  const items = page.locator('.openui-tabs-content .openui-list-item');
  const columns = () => items.evaluateAll(els => new Set(els.map(el => el.getBoundingClientRect().left)).size);
  const widths = await tabs.evaluateAll(els => els.map(el => el.offsetWidth));
  assert.equal(widths.length, 4);
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1);
  assert.ok(await docsTab.evaluate(el => {
    const css = getComputedStyle(el);
    return css.outlineStyle === 'none' || parseFloat(css.outlineOffset) <= -parseFloat(css.outlineWidth);
  }), 'focus must not extend into the scroll clip');
  assert.equal(await columns(), 1);
  assert.ok(await items.evaluateAll(els => els.every(el => {
    const box = name => el.querySelector('.openui-list-item-' + name).getBoundingClientRect();
    return box('indicator').right <= box('title').left && box('title').left === box('subtitle').left && box('title').bottom <= box('subtitle').top;
  })));
  await shot('tabs');
  await docsTab.press('ArrowRight');
  const webTab = page.getByRole('tab', { name: '浏览与联网' });
  await page.getByText('比较来源').waitFor();
  assert.ok(await webTab.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el, '::after').content !== 'none'));
  assert.equal((await items.last().boundingBox()).width, (await items.first().boundingBox()).width);
  await shot('tabs-actions');
  const action = page.getByRole('button', { name: /查找资料/ });
  const count = await page.evaluate(() => window.actions.length);
  await action.click();
  await action.press('Enter');
  await action.press('Space');
  assert.deepEqual(await page.evaluate(i => window.actions.slice(i).map(a => a.prompt), count), Array(3).fill('检索公开文档'));
  await webTab.press('ArrowLeft');
  await page.getByText('知识库沉淀').waitFor();
  await page.setViewportSize({ width: 390, height: 760 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await shot('tabs-narrow');
  assert.equal(await columns(), 1);
  await project(boardTopics.replace('浏览与联网', '浏览网页、收集资料与对照来源'));
  const strip = page.locator('.openui-tabs-list');
  assert.ok(await strip.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await tabs.nth(2).evaluate(el => el.scrollHeight <= el.clientHeight));
  await shot('tabs-long');
  await page.setViewportSize({ width: 310, height: 760 });
  await page.getByRole('button', { name: 'Scroll tabs right' }).click();
  await page.getByRole('tab', { name: '协作与任务' }).click();
  await page.getByText('管理项目任务').waitFor();
  await shot('tabs-overflow');
  await page.setViewportSize({ width: 1150, height: 760 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await project(boardTopics, false);
  await docsTab.click();
  await shot('tabs-detail');
  assert.equal(await columns(), 1);
  await page.getByRole('button', { name: '全屏', exact: true }).click();
  await shot('tabs-fullscreen');
  assert.equal(await columns(), 1);
  await page.getByRole('button', { name: '退出全屏' }).click();
}
