import assert from 'node:assert/strict';

const notes = `root = Card([CardHeader("搜索结果有两处变化","同分时先显示最近编辑的笔记。"), tags, notice, changes, details, more])
tags = TagBlock(["本地索引","标题匹配","离线读取"])
notice = Callout("warning","离线快照有延迟","只读取上次同步的快照，重新联网后再更新。")
changes = ListBlock([ListItem("标题优先","完整匹配排在模糊匹配之前。"),ListItem("按编辑时间排序","只有相关度相同的结果才会比较时间。")])
details = Accordion([AccordionItem("rule","为什么这条笔记排在最前面？",[TextContent("标题完整匹配，编辑时间只用于同分排序。")]),AccordionItem("cache","离线时能否保留搜索结果？",[TextContent("可以读取已同步到本地的笔记。")])])
more = SectionBlock([SectionItem("files","涉及的文件",[TextContent("search.ts 负责结果排序。")]), SectionItem("limits","适用范围",[TextContent("仅限本地工作区。")])],true)`;
const choices = `root = Card([CardHeader("整理学习资料","按你的阅读场景生成一份提纲。"),fields])
fields = Form("outline",Buttons([Button("生成提纲",@ToAssistant("按选择生成提纲"))]),[format,parts,note])
format = FormControl("阅读场景",OptionCards("场景","single",[OptionCard("快速浏览","快速浏览","先看重点与结论"),OptionCard("系统学习","系统学习","按章节组织讲义和练习"),OptionCard("分享演讲","分享演讲","按主题提炼演讲要点")]))
parts = FormControl("保留内容",Chips("内容","multiple",[ChipItem("示例","示例"), ChipItem("练习","练习"), ChipItem("参考链接","参考链接")]))
note = FormControl("补充要求",Input("要求","例如，适合初学者"))`;
const code = `root = Card([InlineHeader("读取离线快照","找不到缓存时返回空列表"),CodeBlock("typescript","const notes = await store.read(workspaceId, { snapshot: true, includeArchived: false, orderBy: 'updatedAt' });\\nreturn notes ?? [];"),TextCallout("success","本地验证","已覆盖空列表与离线读取。"),Callout("error","请求未完成","网络连接中断，请稍后重试。")])`;

export async function checkComponents(page, project, shot) {
  for (const [name, program] of Object.entries({ notes, choices, code })) {
    await page.setViewportSize({ width: 816, height: name === 'notes' ? 580 : name === 'code' ? 340 : 458 });
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    await project(program);
    if (name === 'choices') {
      await page.getByRole('radio', { name: /系统学习/ }).click();
      const chip = page.getByRole('option', { name: '练习' });
      const width = (await chip.boundingBox()).width;
      await chip.click();
      assert.equal((await chip.boundingBox()).width, width);
    }
    await shot('components-' + name);
    await page.setViewportSize({ width: 390, height: 830 });
    await page.evaluate(() => document.documentElement.dataset.theme = 'light');
    await shot('components-' + name + '-narrow');
    if (name === 'notes') {
      const accordion = page.locator('.openui-accordion-trigger').filter({ hasText: '离线时' });
      await accordion.click();
      await page.getByText('可以读取已同步到本地的笔记。').waitFor();
      await page.locator('.openui-foldable-section-trigger').filter({ hasText: '适用范围' }).click();
      await page.getByText('仅限本地工作区。').waitFor();
    }
    if (name === 'choices') {
      await page.getByPlaceholder('例如，适合初学者').fill('限定两章');
      await page.getByRole('button', { name: '生成提纲' }).click();
      const draft = await page.evaluate(() => window.actions.at(-1)?.prompt);
      for (const value of ['系统学习', '练习', '限定两章']) assert.ok(draft?.includes(value), draft);
    }
    if (name === 'code') {
      const box = page.locator('.answer-code .openui-code-block-syntax-highlighter');
      const toggle = page.getByRole('button', { name: '自动换行' });
      assert.ok(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await toggle.press('Enter');
      assert.ok(await box.evaluate(el => el.scrollWidth > el.clientWidth));
      // Verify the original text without writing to the user's clipboard.
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true, value: async text => { window.copiedCode = text; },
        });
      });
      await page.locator('.answer-code .openui-code-block-copy-button').click();
      const copied = await page.evaluate(() => {
        delete navigator.clipboard.writeText;
        return window.copiedCode;
      });
      assert.equal(copied, "const notes = await store.read(workspaceId, { snapshot: true, includeArchived: false, orderBy: 'updatedAt' });\nreturn notes ?? [];");
      assert.equal(await page.locator('.answer-notice[data-tone=error]').count(), 1);
    }
  }
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
}

// Keep the streaming prefix and final answer independent of the production prompt.
export const partialSearchExample = `root = Card([hdr, sections])
hdr = CardHeader("笔记搜索按相关度优先")
sections = SectionBlock([behavior, exception, checks, files], false)
behavior = SectionItem("behavior", "排序如何变化", [TextContent("相关度相同时，最近编辑的笔记排在前面。")])
exception = SectionItem("exception", "例外", [TextContent("标题完全匹配的结果仍然优先。")])
`;
export const searchExample = partialSearchExample + `checks = SectionItem("checks", "验证情况", [MarkDownRenderer("- 同名笔记排序测试已通过。\\n- 未在离线模式下验证。")])
files = SectionItem("files", "相关文件", [TextContent("search.ts 负责排序，search.test.ts 覆盖同名笔记。")])`;

export const reportExample = `root = Card([CardHeader("同步失败，导出仍缺少样本"),report])
report = CheckReport("离线验收",[a,b,c,d])
a = CheckItem("离线读取","passed","成功返回上次快照。")
b = CheckItem("同步","failed","服务器返回 503。")
c = CheckItem("断网重试","untested","尚未模拟断网。")
d = CheckItem("导出验证","blocked","样本文件尚未提供。")`;
export const metricExample = `root = Card([CardHeader("首屏耗时减少了 350 毫秒"),metrics])
metrics = MetricCompare("旧版","新版",[MetricChange("首屏耗时",860,510,"毫秒"),MetricChange("缓存命中率",72,87,"%"),MetricChange("重试次数",0,3,"次"),MetricChange("峰值内存",null,96,"MB")])`;

export async function checkInsights(page, project, shot, report, metrics) {
  await page.setViewportSize({ width: 816, height: 520 });
  const checks = page.locator('.answer-checks');
  const chart = page.locator('.answer-metrics');
  const failure = checks.getByRole('button', { name: /^失败/ });
  const articles = checks.locator('article');
  if (!report) {
    await project('root = Card([CheckReport("验证", [CheckItem("读取", "passed")])])');
    assert.equal(await articles.first().getAttribute('data-state'), 'unknown');
    assert.match(await articles.first().textContent(), /待确认.*未提供依据/);
    await project(reportExample.split('c = CheckItem')[0], true, true);
    assert.equal(await articles.count(), 2);
    assert.ok(await articles.first().getByRole('button').isDisabled());
    await failure.click();
  }
  await project(report || reportExample);
  if (report) await failure.click();
  assert.equal(await articles.count(), 1);
  assert.match(await articles.first().textContent(), /503/);
  await articles.first().getByRole('button').press('Enter');
  assert.match(await page.evaluate(() => window.actions.at(-1)?.prompt), /同步.*失败/);
  await checks.getByRole('button', { name: /全部/ }).click();
  assert.deepEqual((await articles.evaluateAll(els => els.map(el => el.dataset.state))).sort(), ['blocked','failed','passed','untested']);
  await shot(report ? 'deepseek-verification' : 'verification');
  await page.setViewportSize({ width: 390, height: 850 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await shot(report ? 'deepseek-verification-narrow' : 'verification-narrow');
  if (!metrics) {
    await project(metricExample.replace('null,96', '96,null'));
    assert.match(await chart.locator('article').last().innerText(), /96 MB[\s\S]*缺测/);
    await project(metricExample.replace('null,96','-4,2'), true, true);
    await chart.getByRole('button', { name: '变化率' }).click();
    await chart.getByText('基准为负').waitFor();
  }
  await project(metrics || metricExample);
  await chart.getByRole('button', { name: '变化率' }).click();
  const changes = chart.locator('article > div > b');
  assert.match(await chart.innerText(), /96 MB/);
  assert.match(await chart.innerText(), /缺测/);
  assert.deepEqual((await changes.allTextContents()).sort(), ['−40.7%', '+20.83%', '基准为零', '缺少数据'].sort());
  await shot(metrics ? 'deepseek-metrics-narrow' : 'metrics-narrow');
  await page.setViewportSize({ width: 816, height: 500 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await chart.getByRole('button', { name: '差值' }).click();
  assert.ok((await changes.allTextContents()).includes('+15 个百分点'));
  await shot(metrics ? 'deepseek-metrics' : 'metrics');
  if (!metrics) {
    await page.setViewportSize({ width: 1180, height: 768 });
    await project(metricExample, false);
    await chart.getByRole('button', { name: '变化率' }).click();
    await page.getByRole('button', { name: '全屏', exact: true }).click();
    assert.equal(await changes.first().innerText(), '−40.7%');
    await shot('metrics-fullscreen');
    await page.getByRole('button', { name: '退出全屏' }).click();
  }
}
