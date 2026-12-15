'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const {
  getLocalModelSpec,
  isLocalRuntimeAvailable,
  listLocalModelCatalog,
  resolveDownloadUrls,
  resolveInstalledModelFiles,
  whisperLanguageCode,
} = require('../../electron/main/domains/speech/catalog.cjs');
const {
  addVocabularyEntry,
  deleteVocabularyEntry,
  effectiveVocabulary,
  exportWorkspaceVocabularyToProject,
  getSpeechSettings,
  listLocalModelRows,
  listVocabulary,
  saveSpeechSettings,
  suggestWorkspaceTerms,
  updateVocabularyEntry,
} = require('../../electron/main/domains/speech/store.cjs');
const {
  deleteLocalModel,
  downloadLocalModel,
  sileroVadModelPath,
  subscribeDownloadProgress,
} = require('../../electron/main/domains/speech/model-manager.cjs');
const { analyzePcm16, createSilentWav, encodePcm16ToWav } = require('../../electron/main/domains/speech/wav.cjs');
const {
  applyVocabulary,
  buildAsrPrompt,
  extractRepoHints,
  postProcessTranscript,
  removeFillerWords,
} = require('../../electron/main/domains/speech/post-process.cjs');
const { cleanupTranscriptText, isSuspiciousExpansion } = require('../../electron/main/domains/speech/ai-cleanup.cjs');
const { resolveTranscriptionEndpoint } = require('../../electron/main/domains/speech/cloud-transcriber.cjs');

test('SQLite v49 migration creates speech tables and supports settings & scoped vocabulary CRUD', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-speech-db-'));
  const wsDir = path.join(dir, 'agent-skills');
  fs.mkdirSync(path.join(wsDir, '.pi-studio'), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dbPath = path.join(dir, 'studio.sqlite');
  const studio = createStudioDatabase(dbPath);
  t.after(() => studio.close());

  assert.equal(Number(studio.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 49);

  // Settings defaults & roundtrip
  const initial = getSpeechSettings(studio);
  assert.equal(initial.enabled, false);
  assert.equal(initial.triggerMode, 'auto');
  assert.equal(initial.removeFillers, true);
  assert.equal(initial.aiCleanupEnabled, false);

  const saved = saveSpeechSettings({
    enabled: true,
    triggerMode: 'hold',
    engine: 'cloud',
    cloudProviderId: 'openai',
    cloudModelId: 'gpt-4o-transcribe',
    language: 'zh',
    silenceTimeoutSec: 30,
    aiCleanupEnabled: true,
    aiCleanupStyle: 'structured',
  }, studio);
  assert.equal(saved.enabled, true);
  assert.equal(saved.triggerMode, 'hold');
  assert.equal(saved.language, 'zh');
  assert.equal(saved.silenceTimeoutSec, 30);
  assert.equal(saved.aiCleanupStyle, 'structured');

  // Vocabulary scoping: SQLite workspace > .pi-studio/speech-vocabulary.json > global
  const globalEntry = addVocabularyEntry({
    scopeType: 'global',
    term: 'Pi Durable',
    misheard: '皮肚肉, 派度',
  }, studio);
  assert.deepEqual(globalEntry.misheard, ['皮肚肉', '派度']);

  fs.writeFileSync(
    path.join(wsDir, '.pi-studio', 'speech-vocabulary.json'),
    JSON.stringify({ entries: [{ term: 'Worktree', misheard: ['沃克翠'] }] }),
  );

  const wsEntry = addVocabularyEntry({
    scopeType: 'workspace',
    workspacePath: wsDir,
    term: 'Pi Durable',
    misheard: ['派杜拉'],
  }, studio);
  assert.equal(wsEntry.scopeType, 'workspace');

  const listed = listVocabulary({ workspacePath: wsDir }, studio);
  assert.equal(listed.global.length, 1);
  assert.equal(listed.workspace.length, 1);

  const merged = effectiveVocabulary(wsDir, studio);
  const durable = merged.find((e) => e.term === 'Pi Durable');
  const worktree = merged.find((e) => e.term === 'Worktree');
  assert.ok(durable);
  assert.deepEqual(durable.misheard, ['派杜拉']);
  assert.ok(worktree);

  const updated = updateVocabularyEntry({ id: globalEntry.id, enabled: false }, studio);
  assert.equal(updated.enabled, false);
  assert.equal(deleteVocabularyEntry(wsEntry.id, studio), true);
});

test('catalog scores and recommends local speech models dynamically by language', () => {
  const zhModels = listLocalModelCatalog({ language: 'zh' });
  const senseVoiceZh = zhModels.find((m) => m.id === 'sensevoice');
  const parakeetZh = zhModels.find((m) => m.id === 'parakeet-tdt-v2');
  assert.equal(senseVoiceZh.recommended, true);
  assert.equal(senseVoiceZh.supported, true);
  assert.equal(parakeetZh.supported, false);
  assert.equal(parakeetZh.quality, 'unsupported');

  const enModels = listLocalModelCatalog({ language: 'en' });
  const parakeetEn = enModels.find((m) => m.id === 'parakeet-tdt-v2');
  assert.equal(parakeetEn.supported, true);
  assert.equal(parakeetEn.quality, 'great');
  assert.equal(parakeetEn.recommended, true);

  assert.equal(whisperLanguageCode('zh'), 'zh');
  assert.equal(whisperLanguageCode('zh-en'), '');
  assert.equal(whisperLanguageCode('auto'), '');
});

test('wav encoder produces valid RIFF/PCM headers and analyzes speech vs silence', () => {
  const silent = createSilentWav(500, 16_000);
  assert.equal(silent.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(silent.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(silent.readUInt32LE(24), 16_000);
  assert.equal(silent.length, 44 + 16_000);

  const silentStats = analyzePcm16(Buffer.alloc(16_000), 16_000);
  assert.equal(silentStats.durationMs, 500);
  assert.equal(silentStats.activeSpeechMs, 0);

  // Generate 400ms of audible 440Hz tone
  const samples = 6400;
  const tone = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * 12_000);
    tone.writeInt16LE(val, i * 2);
  }
  const wav = encodePcm16ToWav(tone, 16_000, 1);
  assert.equal(wav.length, 44 + tone.length);
  const toneStats = analyzePcm16(tone, 16_000);
  assert.equal(toneStats.durationMs, 400);
  assert.ok(toneStats.activeSpeechMs >= 360);
});

test('post-processing filters hallucinations, cleans fillers carefully, and applies vocabulary', (t) => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-repo-'));
  t.after(() => fs.rmSync(tmpRepo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpRepo, '.git'));
  fs.writeFileSync(
    path.join(tmpRepo, '.git', 'config'),
    '[remote "origin"]\n\turl = git@github.com:huangrx6/pi-studio.git\n',
  );

  const hints = extractRepoHints(tmpRepo);
  assert.ok(hints.includes('pi-studio'));

  const prompt = buildAsrPrompt({
    vocabulary: [{ term: 'Pi Durable', enabled: true }, { term: 'useEffect', enabled: true }],
    repoHints: hints,
    useRepoNameHint: true,
    maxChars: 120,
  });
  assert.ok(prompt.includes('pi-studio'));
  assert.ok(prompt.includes('Pi Durable'));

  // Filler removal preserves real words like error / umber / 啊哈
  assert.equal(removeFillerWords('嗯，帮我修一下，呃，这个 error 吧'), '帮我修一下，这个 error 吧');
  assert.equal(removeFillerWords('um, check the error in umber module, uh please'), 'check the error in umber module, please');
  assert.equal(removeFillerWords('啊哈，找到了'), '啊哈，找到了');

  // Hallucination filter on short audio
  const hallucinated = postProcessTranscript({
    rawText: '谢谢观看',
    activeSpeechMs: 400,
    removeFillers: true,
    vocabulary: [],
  });
  assert.equal(hallucinated.filteredHallucination, true);
  assert.equal(hallucinated.text, '');

  // Misheard mapping + ASCII casing normalization
  const processed = postProcessTranscript({
    rawText: '嗯，把皮肚肉里的 useeffect 迁移到 pi durable',
    activeSpeechMs: 2500,
    removeFillers: true,
    vocabulary: [
      { term: 'Pi Durable', misheard: ['皮肚肉'], enabled: true },
      { term: 'useEffect', misheard: [], enabled: true },
    ],
  });
  assert.equal(processed.filteredHallucination, false);
  assert.equal(processed.text, '把Pi Durable里的 useEffect 迁移到 Pi Durable');
  assert.ok(processed.replacements >= 2);
});

test('AI cleanup applies text-only refinement and falls back safely on guard rejection or timeout', async () => {
  assert.equal(isSuspiciousExpansion('帮我改一下超时', 'x'.repeat(200)), true);

  let capturedOptions = null;
  const ok = await cleanupTranscriptText({
    text: '把超时改成五秒不对改成十秒',
    terms: ['Pi Durable'],
    modelOverride: { id: 'fast', maxTokens: 4096 },
    completeOverride: async (_model, _ctx, opts) => {
      capturedOptions = opts;
      return {
        stopReason: 'stop',
        content: [{ type: 'text', text: '把超时改成 10 秒。' }],
      };
    },
  });
  assert.equal(ok.applied, true);
  assert.equal(ok.text, '把超时改成 10 秒。');
  assert.equal(capturedOptions.cacheRetention, 'none');
  assert.equal(capturedOptions.disableContinuation, true);

  // Guard rejects runaway assistant answer
  const hijacked = await cleanupTranscriptText({
    text: '帮我写个冒泡排序',
    modelOverride: { id: 'fast', maxTokens: 4096 },
    completeOverride: async () => ({
      stopReason: 'stop',
      content: [{ type: 'text', text: '好的，下面是一个非常详细的 JavaScript 冒泡排序实现和复杂度分析：' + 'code '.repeat(50) }],
    }),
  });
  assert.equal(hijacked.applied, false);
  assert.equal(hijacked.fallbackReason, 'guard_rejected');
  assert.equal(hijacked.text, '帮我写个冒泡排序');

  // Timeout gracefully returns original text
  const timedOut = await cleanupTranscriptText({
    text: '保留原文',
    timeoutMs: 30,
    modelOverride: { id: 'fast', maxTokens: 4096 },
    completeOverride: async () => new Promise(() => {}),
  });
  assert.equal(timedOut.applied, false);
  assert.equal(timedOut.text, '保留原文');
  // External AbortSignal skips AI cleanup immediately and returns original text
  const skipController = new AbortController();
  const skippedPromise = cleanupTranscriptText({
    text: '立即保留原文',
    timeoutMs: 5_000,
    signal: skipController.signal,
    modelOverride: { id: 'fast', maxTokens: 4096 },
    completeOverride: async () => new Promise(() => {}),
  });
  setTimeout(() => skipController.abort(), 15);
  const skipped = await skippedPromise;
  assert.equal(skipped.applied, false);
  assert.equal(skipped.fallbackReason, 'skipped');
  assert.equal(skipped.text, '立即保留原文');
});

test('cloud transcription endpoint resolver normalizes provider URLs', () => {
  assert.equal(resolveTranscriptionEndpoint('https://api.openai.com'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(resolveTranscriptionEndpoint('https://api.openai.com/'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(resolveTranscriptionEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(resolveTranscriptionEndpoint('https://api.openai.com/v1/'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(
    resolveTranscriptionEndpoint('https://api.groq.com/openai/v1/audio/transcriptions'),
    'https://api.groq.com/openai/v1/audio/transcriptions',
  );
});

// Keep the main-model download fixture isolated from the optional background VAD fetch.
function installVadFixture(dir) {
  const vad = sileroVadModelPath(dir);
  fs.mkdirSync(path.dirname(vad), { recursive: true });
  fs.writeFileSync(vad, 'test-vad');
}

test('local runtime availability, mirror URLs, file detection, and model download/delete lifecycle', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-speech-m2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(isLocalRuntimeAvailable(), true);
  const spec = getLocalModelSpec('sensevoice');
  assert.ok(spec);

  const autoUrls = resolveDownloadUrls(spec.officialUrl, 'auto');
  assert.equal(autoUrls.length, 2);
  assert.equal(autoUrls[0], spec.officialUrl);
  const mirrorUrls = resolveDownloadUrls(spec.officialUrl, 'hf-mirror');
  assert.ok(mirrorUrls[0].includes('gh-proxy.com'));

  // File detection checks
  const sampleDir = path.join(dir, 'detect-test');
  const nested = path.join(sampleDir, 'nested-folder');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(resolveInstalledModelFiles(spec, sampleDir), null);
  fs.writeFileSync(path.join(nested, 'model.int8.onnx'), Buffer.from('fake-onnx'));
  fs.writeFileSync(path.join(nested, 'tokens.txt'), 'a 0\n');
  const detected = resolveInstalledModelFiles(spec, sampleDir);
  assert.equal(detected.family, 'sensevoice');
  assert.ok(detected.model.endsWith('model.int8.onnx'));
  assert.ok(detected.tokens.endsWith('tokens.txt'));

  // Full download -> verify -> extract -> atomic install -> delete cycle
  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => studio.close());

  const events = [];
  const unsub = subscribeDownloadProgress((ev) => events.push(ev));
  t.after(unsub);

  const fakePayload = Buffer.from('mock-tar-bz2-payload-bytes');
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    headers: new Map([['content-length', String(fakePayload.length)]]),
    arrayBuffer: async () => fakePayload,
  });
  const fakeExtract = async (_archive, stagingDir) => {
    const inner = path.join(stagingDir, 'sherpa-sensevoice');
    fs.mkdirSync(inner, { recursive: true });
    fs.writeFileSync(path.join(inner, 'model.int8.onnx'), Buffer.from('onnx-weights'));
    fs.writeFileSync(path.join(inner, 'tokens.txt'), 'zh 1\n');
  };

  installVadFixture(dir);
  const record = await downloadLocalModel({
    modelId: 'sensevoice',
    mirrorMode: 'official',
    root: dir,
    database: studio,
    fetchImpl: fakeFetch,
    extractImpl: fakeExtract,
  });
  assert.equal(record.modelId, 'sensevoice');
  assert.equal(record.status, 'ready');
  assert.equal(record.sha256.length, 64);
  assert.ok(fs.existsSync(record.installDir));
  assert.ok(events.some((e) => e.type === 'download-complete' && e.modelId === 'sensevoice'));

  const catalogAfterInstall = listLocalModelCatalog({
    language: 'zh',
    installedMap: listLocalModelRows(studio),
  });
  assert.equal(catalogAfterInstall.find((m) => m.id === 'sensevoice').installed, true);

  const del = await deleteLocalModel({ modelId: 'sensevoice', root: dir, database: studio });
  assert.equal(del.deleted, true);
  assert.equal(fs.existsSync(record.installDir), false);
  assert.equal(listLocalModelRows(studio).has('sensevoice'), false);
});

test('workspace vocabulary export and repo term suggestions work cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-speech-m3-'));
  const wsDir = path.join(dir, 'my-agent-repo');
  fs.mkdirSync(path.join(wsDir, 'src', 'features', 'orchestrator'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'package.json'), JSON.stringify({
    name: '@acme/my-agent-repo',
    dependencies: { 'sherpa-onnx-node': '^2.0.0', 'monaco-editor': '^0.58.0' },
  }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => studio.close());

  addVocabularyEntry({ scopeType: 'workspace', workspacePath: wsDir, term: 'Pi Durable', misheard: ['皮肚肉'] }, studio);
  const exported = exportWorkspaceVocabularyToProject(wsDir, studio);
  assert.equal(exported.count, 1);
  assert.ok(fs.existsSync(exported.filePath));
  const parsed = JSON.parse(fs.readFileSync(exported.filePath, 'utf8'));
  assert.equal(parsed.entries[0].term, 'Pi Durable');

  const suggestions = suggestWorkspaceTerms(wsDir, studio);
  assert.ok(suggestions.includes('my-agent-repo'));
  assert.ok(suggestions.includes('sherpa-onnx-node'));
  assert.ok(suggestions.includes('orchestrator'));
});

test('single-pass vocabulary prevents chained corruption and HTTP 416 retries same URL cleanly', async (t) => {
  const chained = applyVocabulary('检查皮和Pi配置', [
    { term: 'Pi Durable', misheard: ['皮'], enabled: true },
    { term: 'Python', misheard: ['Pi'], enabled: true },
  ]);
  // "皮" -> "Pi Durable" MUST NOT be re-matched by "Pi" -> "Python"
  assert.equal(chained.text, '检查Pi Durable和Python配置');
  assert.equal(chained.replacements, 2);

  // HTTP 416 on single official URL must delete stale .part and retry the same URL from byte 0
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-speech-416-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => studio.close());

  const downloadsDir = path.join(dir, 'cache', 'speech-downloads');
  fs.mkdirSync(downloadsDir, { recursive: true });
  fs.writeFileSync(path.join(downloadsDir, 'sensevoice.tar.bz2.part'), Buffer.alloc(1024, 1));

  let attempts = 0;
  const fakePayload = Buffer.from('fresh-payload-after-416');
  const fakeFetch = async (_url, opts) => {
    attempts += 1;
    if (attempts === 1) {
      assert.ok(opts?.headers?.Range);
      return { ok: false, status: 416, headers: new Map() };
    }
    assert.equal(opts?.headers?.Range, undefined);
    return {
      ok: true,
      status: 200,
      headers: new Map([['content-length', String(fakePayload.length)]]),
      arrayBuffer: async () => fakePayload,
    };
  };
  const fakeExtract = async (_archive, stagingDir) => {
    const inner = path.join(stagingDir, 'sv');
    fs.mkdirSync(inner, { recursive: true });
    fs.writeFileSync(path.join(inner, 'model.int8.onnx'), Buffer.from('ok'));
    fs.writeFileSync(path.join(inner, 'tokens.txt'), 'a 0\n');
  };

  installVadFixture(dir);
  const rec = await downloadLocalModel({
    modelId: 'sensevoice',
    mirrorMode: 'official',
    root: dir,
    database: studio,
    fetchImpl: fakeFetch,
    extractImpl: fakeExtract,
  });
  assert.equal(attempts, 2);
  assert.equal(rec.status, 'ready');
});

test('performance & memory stress: 10-minute 19.2MB PCM analysis and 200-term vocabulary stay fast', () => {
  // 10 minutes @ 16kHz Int16 mono = 19,200,000 bytes
  const sampleCount = 16_000 * 600;
  const bigPcm = Buffer.alloc(sampleCount * 2);
  const int16 = new Int16Array(bigPcm.buffer, bigPcm.byteOffset, sampleCount);
  for (let i = 0; i < 16_000 * 5; i++) {
    int16[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * 10_000);
  }

  const t0 = performance.now();
  const stats = analyzePcm16(bigPcm, 16_000);
  const analyzeMs = performance.now() - t0;
  assert.equal(stats.durationMs, 600_000);
  assert.ok(stats.activeSpeechMs >= 4900);
  assert.ok(analyzeMs < 500, `Expected 10-min PCM analysis < 500ms, got ${analyzeMs.toFixed(1)}ms`);

  const bigVocab = Array.from({ length: 200 }, (_, i) => ({
    term: `StudioModule${i}`,
    misheard: [`模块错词${i}`, `wrongterm${i}`],
    enabled: true,
  }));
  const longText = Array.from({ length: 100 }, (_, i) => `请帮我重构 模块错词${i} 和 wrongterm${i} 的接口逻辑。`).join(' ');
  const t1 = performance.now();
  const res = applyVocabulary(longText, bigVocab);
  const vocabMs = performance.now() - t1;
  assert.equal(res.replacements, 200);
  assert.ok(vocabMs < 200, `Expected 200-term vocabulary pass < 200ms, got ${vocabMs.toFixed(1)}ms`);

  bigPcm.fill(0);
});
