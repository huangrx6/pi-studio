import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as presets from '../../web/src/features/models/provider-presets.ts';

function harness(file, name, initial) {
  let slots = [], cursor = 0, tree, props = initial;
  const module = { exports: {} };
  const jsx = (type, props) => ({ type, props });
  let source = fs.readFileSync(new URL(`../../web/src/features/${file}`, import.meta.url), 'utf8');
  if (name === 'McpEditorTestResult') source += '\nexport { McpEditorTestResult };';
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, {
    module, exports: module.exports,
    require(id) {
      if (id === 'react') return {
        useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
        useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
        useEffect() {},
      };
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (id === './provider-presets') return presets;
      if (id.endsWith('/Accordion')) return { Accordion: 'Accordion' };
      if (id.endsWith('/Select')) return { Select: 'Select' };
      if (id.endsWith('/InfoHint')) return { InfoHint: 'InfoHint' };
      if (id.endsWith('/SettingsToast')) return { SettingsToast: 'SettingsToast', useSettingsToast: () => () => {} };
      if (id.endsWith('/error-text')) return { errorText: error => error.message };
      return {};
    },
  });
  const text = node => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.type === 'Accordion' ? [node.props.summary, node.props.badge, node.props.children] : node.props?.children) : String(node ?? '');
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
  const render = next => { props = { ...props, ...next }; cursor = 0; tree = module.exports[name](props); };
  render();
  return { render, text: () => text(tree), find: predicate => nodes(tree).find(predicate), all: predicate => nodes(tree).filter(predicate) };
}
const provider = { providerId: 'source-a', name: 'Source A', baseUrl: 'https://source.example/v1', api: 'custom-api', apiKey: '', modelsUrl: '', icon: '' };
test('selecting a registered media model updates only its intended capability and accepts custom model IDs', () => {
  let models = { speech: [], image: ['image/custom'] };
  const h = harness('models/ProviderMediaFields.tsx', 'ProviderMediaFields', {
    models, catalog: [{ id: 'voice/a', name: '配音候选' }, { id: 'image/custom', name: '插画模型' }], onChange: next => { models = next; },
  });
  const select = label => h.find(node => node.type === 'Select' && node.props.label === label);
  assert.equal(select('语音合成 · 从已有模型选择').props.options.find(option => option.value === 'voice/a').label, '配音候选');
  select('语音合成 · 从已有模型选择').props.onChange('voice/a');
  h.render({ models });
  assert.equal(models.speech.join(), 'voice/a');
  assert.equal(models.image.join(), 'image/custom');
  assert.ok(!select('语音合成 · 从已有模型选择').props.options.some(option => option.value === 'voice/a'));
  h.find(node => node.props?.['aria-label'] === '图像生成模型 ID').props.onChange({ target: { value: 'image/custom\nimage/new' } });
  assert.equal(models.image.join(), 'image/custom,image/new');
});
const mcp = { name: 'server', transport: 'stdio', command: 'npx', args: 'one\npath with spaces', cwd: '', url: '', description: '', env: 'TOKEN=', headers: '', exposure: 'deferred', timeoutSeconds: '60', toolExposure: '', clearEnv: false, clearHeaders: false };
const input = id => node => node.props?.id === id;

test('provider preserves unknown API types, explicit credential semantics and independent draft changes', () => {
  let draft = { ...provider };
  const h = harness('models/ProviderEditorFields.tsx', 'ProviderEditorFields', { draft, setDraft: update => { draft = update(draft); }, editing: true, apiTypeOptions: [{ value: 'openai', label: 'OpenAI' }] });
  const select = h.find(node => node.type === 'Select');
  assert.equal(select.props.options.at(-1).value, 'custom-api'); assert.equal(h.find(input('provider-id')).props.disabled, true);
  assert.match(h.text(), /全局模型来源/); assert.match(h.text(), /留空保留已保存的 API Key，不会清除凭据/);
  h.find(input('provider-api-key')).props.onChange({ target: { value: 'new-secret' } });
  h.find(input('provider-models-url')).props.onChange({ target: { value: 'https://source.example/catalog' } });
  assert.equal(draft.apiKey, 'new-secret'); assert.equal(draft.modelsUrl, 'https://source.example/catalog');
});

test('billing keeps per-model defaults separate from subscriptions and suggests a dedicated plan without changing it', () => {
  let draft = { ...provider, billingMode: 'auto', pricingCurrency: 'CNY', pricingMultiplier: '0.8',
    allowInferredPricing: true, baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4/' };
  const h = harness('models/ProviderEditorFields.tsx', 'ProviderEditorFields', { draft,
    setDraft: update => { draft = update(draft); }, editing: true, apiTypeOptions: [] });
  assert.match(h.text(), /默认 ×0.8/);
  const toggle = h.find(node => node.props?.role === 'switch');
  toggle.props.onClick();
  assert.equal(draft.allowInferredPricing, false);
  assert.equal(draft.billingMode, 'auto');
  h.find(node => node.props?.children === '切换为套餐').props.onClick();
  h.render({ draft });
  assert.equal(draft.billingMode, 'plan');
  assert.equal(h.find(input('provider-pricing-multiplier')), undefined);
  assert.equal(h.find(node => node.props?.role === 'switch'), undefined);
  h.render({ draft: { ...draft, billingMode: 'auto', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' } });
  assert.doesNotMatch(h.text(), /切换为套餐/);
  assert.equal(h.find(input('provider-pricing-multiplier')).props.value, '0.8');
});

test('configured provider advanced fields are discoverable; collapsed invalid field opens synchronously without cancelling validation', () => {
  const h = harness('models/ProviderEditorFields.tsx', 'ProviderEditorFields', { draft: { ...provider, modelsUrl: 'bad-url' }, setDraft() {}, editing: true, apiTypeOptions: [] });
  let advanced = h.find(node => node.type === 'Accordion'); assert.equal(advanced.props.open, true); assert.match(h.text(), /高级选项已配置/);
  advanced.props.onToggle({ currentTarget: { open: false } }); h.render(); advanced = h.find(node => node.type === 'Accordion');
  assert.equal(advanced.props.open, false); assert.equal(h.find(input('provider-models-url')).props.type, 'url');
  const nativeDetails = { open: false };
  advanced.props.onInvalidCapture({ currentTarget: nativeDetails, preventDefault() { assert.fail('must preserve native validation'); } });
  assert.equal(nativeDetails.open, true); h.render(); assert.equal(h.find(node => node.type === 'Accordion').props.open, true);
});

test('MCP retains explicit credential clearing after the text is erased and restores text after cancelling clear', () => {
  let draft = { ...mcp, env: '' };
  const h = harness('mcp/McpEditorFields.tsx', 'McpEditorFields', { draft, setDraft: update => { draft = update(draft); }, editing: true, mcpTesting: false, settingsBusy: false, testCurrentMcp() {}, testResult: null });
  assert.match(h.text(), /适用于所有工作区/); assert.match(h.text(), /清除全部已保存环境变量/);
  h.find(input('mcp-env')).props.onChange({ target: { value: 'TOKEN=unchanged-draft' } });
  h.find(node => node.props?.type === 'checkbox').props.onChange({ target: { checked: true } }); h.render({ draft });
  assert.equal(h.find(input('mcp-env')).props.disabled, true); assert.match(h.text(), /上方输入不会生效/);
  h.find(node => node.props?.type === 'checkbox').props.onChange({ target: { checked: false } }); h.render({ draft });
  assert.equal(h.find(input('mcp-env')).props.value, 'TOKEN=unchanged-draft'); assert.equal(h.find(input('mcp-env')).props.disabled, false);
  h.render({ draft: { ...draft, transport: 'http' } }); assert.equal(h.find(input('mcp-env')), undefined);
  assert.equal(h.find(input('mcp-url')).props.required, true); assert.match(h.text(), /清除全部已保存 Headers/);
});

test('MCP test respects native validation and busy state; advanced timeout remains validatable while collapsed', () => {
  let tests = 0;
  const h = harness('mcp/McpEditorFields.tsx', 'McpEditorFields', { draft: mcp, setDraft() {}, editing: false, mcpTesting: false, settingsBusy: false, testCurrentMcp() { tests++; }, testResult: null });
  const button = () => h.find(node => node.type === 'button');
  button().props.onClick({ currentTarget: { form: { reportValidity: () => false } } }); assert.equal(tests, 0);
  button().props.onClick({ currentTarget: { form: { reportValidity: () => true } } }); assert.equal(tests, 1);
  const timeout = h.find(input('mcp-timeout')); assert.equal(timeout.props.min, '1'); assert.equal(timeout.props.max, '3600');
  const advanced = h.find(node => node.type === 'Accordion'), nativeDetails = { open: false };
  assert.equal(advanced.props.open, false); advanced.props.onInvalidCapture({ currentTarget: nativeDetails }); assert.equal(nativeDetails.open, true);
  h.render({ mcpTesting: true }); assert.equal(button().props.disabled, true); button().props.onClick({ currentTarget: {} }); assert.equal(tests, 1);
});

test('MCP test failures stay failures and long result bodies mount only after explicit expansion', () => {
  const result = { ok: false, durationMs: 12, tools: [{ name: 'tool', description: 'very long tool description', argumentCount: 2, exposure: 'direct' }], resources: [], capabilities: { resources: false }, instructions: 'diagnostic summary', stderr: 'diagnostic stderr' };
  const h = harness('mcp/McpEditorFields.tsx', 'McpEditorTestResult', { result });
  assert.match(h.text(), /连接测试未成功/); assert.doesNotMatch(h.text(), /连接成功|very long tool description|diagnostic stderr/);
  assert.ok(h.find(node => node.props?.role === 'alert')); assert.equal(h.all(node => node.type === 'pre').length, 0);
  h.all(node => node.type === 'Accordion').forEach(node => node.props.onToggle({ currentTarget: { open: true } })); h.render();
  assert.match(h.text(), /very long tool description/); assert.match(h.text(), /diagnostic stderr/); assert.equal(h.all(node => node.type === 'pre').length, 1);
  h.render({ result: { ...result, ok: true } }); assert.match(h.text(), /连接成功/); assert.ok(h.find(node => node.props?.role === 'status'));
});

test('MCP picker preserves masked lines, adds sensible defaults and never appends to an existing credential', async () => {
  const { insertMcpSecret } = await import('../../web/src/features/mcp/mcp-secret-input.ts');
  const ref = '{{secret:DEMO}}';
  assert.equal(insertMcpSecret('', 0, 0, ref, true).text, 'DEMO=' + ref);
  assert.equal(insertMcpSecret('', 0, 0, ref, false).text, 'Authorization=Bearer ' + ref);
  assert.equal(insertMcpSecret('K=\nTOKEN=', 9, 9, ref, true).text, 'K=\nTOKEN=' + ref);
  assert.equal(insertMcpSecret('Authorization=Basic {{secret:OLD}}', 16, 16, ref, false).text, 'Authorization=Basic ' + ref);
  assert.equal(insertMcpSecret('K=old', 5, 5, ref, true), null);
  assert.equal(insertMcpSecret('K=old', 2, 5, ref, true).text, 'K=' + ref);
  assert.equal(insertMcpSecret('DEMO=\n', 6, 6, ref, true), null);
  assert.equal(insertMcpSecret('K={{secret:OLD}}', 4, 4, ref, true).text, 'K=' + ref);
});
