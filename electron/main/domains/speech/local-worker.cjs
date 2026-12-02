'use strict';

/**
 * 隔离离线语音推理子进程（运行于 ELECTRON_RUN_AS_NODE=1，IPC 使用 serialization: 'advanced' 零 Base64 二进制传输）。
 * 与 Electron 主进程完全隔离：即使底层 ONNX / CoreML 发生崩溃或 OOM，
 * 也绝不会影响主进程与运行中的 Pi Durable 会话。
 */

const fs = require('node:fs');
const os = require('node:os');
const sherpa = require('sherpa-onnx-node');

const IS_LITTLE_ENDIAN = os.endianness() === 'LE';
const VAD_WINDOW_SIZE = 512;

let recognizer = null;
let loadedMeta = null;
let vadModelPath = '';
let cachedVad = null;
let cachedVadKey = '';

function defaultThreads() {
  const cores = Math.max(1, os.cpus().length);
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

function buildRecognizerConfig({ files, language, provider, numThreads }) {
  const modelConfig = {
    tokens: files.tokens,
    numThreads: numThreads || defaultThreads(),
    debug: 0,
    provider: provider || 'cpu',
  };

  if (files.family === 'sensevoice') {
    modelConfig.senseVoice = {
      model: files.model,
      language: language || 'auto',
      useInverseTextNormalization: 1,
    };
  } else if (files.family === 'whisper') {
    modelConfig.whisper = {
      encoder: files.encoder,
      decoder: files.decoder,
      language: language || '',
      task: 'transcribe',
      tailPaddings: -1,
    };
  } else if (files.family === 'parakeet') {
    modelConfig.transducer = {
      encoder: files.encoder,
      decoder: files.decoder,
      joiner: files.joiner,
    };
    modelConfig.modelType = 'nemo_transducer';
  } else {
    throw new Error(`不支持的本地语音模型家族：${files.family}`);
  }

  return {
    featConfig: {
      sampleRate: 16_000,
      featureDim: 80,
    },
    modelConfig,
  };
}

function pcm16BufferToFloat32(buffer) {
  const sampleCount = Math.floor(buffer.length / 2);
  const out = new Float32Array(sampleCount);
  const inv32768 = 1 / 32768;
  if (IS_LITTLE_ENDIAN && (buffer.byteOffset % 2 === 0)) {
    const int16 = new Int16Array(buffer.buffer, buffer.byteOffset, sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      out[i] = int16[i] * inv32768;
    }
  } else {
    for (let i = 0; i < sampleCount; i++) {
      out[i] = buffer.readInt16LE(i * 2) * inv32768;
    }
  }
  return out;
}

function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

function getOrCreateVad(sampleRate) {
  if (!vadModelPath || !fs.existsSync(vadModelPath)) return null;
  const key = `${vadModelPath}|${sampleRate}`;
  if (cachedVad && cachedVadKey === key) {
    cachedVad.reset();
    cachedVad.clear();
    return cachedVad;
  }
  cachedVad = new sherpa.Vad({
    sileroVad: {
      model: vadModelPath,
      threshold: 0.38,
      minSilenceDuration: 0.4,
      minSpeechDuration: 0.16,
      windowSize: VAD_WINDOW_SIZE,
      maxSpeechDuration: 24,
    },
    sampleRate,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  }, 120);
  cachedVadKey = key;
  return cachedVad;
}

function segmentWithSileroVad(samples, sampleRate) {
  const vad = getOrCreateVad(sampleRate);
  if (!vad) return null;

  let offset = 0;
  for (; offset + VAD_WINDOW_SIZE <= samples.length; offset += VAD_WINDOW_SIZE) {
    vad.acceptWaveform(samples.subarray(offset, offset + VAD_WINDOW_SIZE));
  }
  // 补齐末尾不足 512 采样的尾音窗口，避免丢掉最后一个字的 0~32ms 尾声
  if (offset < samples.length) {
    const padded = new Float32Array(VAD_WINDOW_SIZE);
    padded.set(samples.subarray(offset));
    vad.acceptWaveform(padded);
  }
  vad.flush();

  const segments = [];
  while (!vad.isEmpty()) {
    const seg = vad.front();
    vad.pop();
    if (seg?.samples && seg.samples.length > 0) {
      segments.push(seg.samples);
    }
  }
  return segments;
}

function chunkLongAudio(samples, sampleRate, maxSeconds = 25) {
  const maxSamples = sampleRate * maxSeconds;
  if (samples.length <= maxSamples) return [samples];
  const chunks = [];
  for (let offset = 0; offset < samples.length; offset += maxSamples) {
    chunks.push(samples.subarray(offset, Math.min(samples.length, offset + maxSamples)));
  }
  return chunks;
}

/** 智能拼接多段转写文本：中文段落间不插入多余空格，英文/数字相邻时补 1 个空格。 */
function joinDecodedSegments(parts) {
  let out = '';
  for (const raw of parts) {
    const piece = String(raw || '').trim();
    if (!piece) continue;
    if (!out) {
      out = piece;
      continue;
    }
    const needsSpace = /[A-Za-z0-9]$/u.test(out) && /^[A-Za-z0-9]/u.test(piece);
    out += needsSpace ? ` ${piece}` : piece;
  }
  return out.replace(/\s+([，。！？；：,.!?;:])/gu, '$1').trim();
}

async function decodeSamples(samples, sampleRate) {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  const result = await recognizer.decodeAsync(stream);
  return String(result?.text || '').trim();
}

function extractPcmBuffer(payload) {
  if (Buffer.isBuffer(payload?.pcmBuffer)) return payload.pcmBuffer;
  if (ArrayBuffer.isView(payload?.pcmBuffer)) {
    return Buffer.from(payload.pcmBuffer.buffer, payload.pcmBuffer.byteOffset, payload.pcmBuffer.byteLength);
  }
  if (payload?.pcmBuffer instanceof ArrayBuffer) return Buffer.from(payload.pcmBuffer);
  if (typeof payload?.pcmBase64 === 'string' && payload.pcmBase64) {
    return Buffer.from(payload.pcmBase64, 'base64');
  }
  return Buffer.alloc(0);
}

async function handleMessage(msg) {
  const { id, type, payload } = msg || {};
  if (!id) return;

  try {
    if (type === 'load') {
      const config = buildRecognizerConfig(payload);
      recognizer = await sherpa.OfflineRecognizer.createAsync(config);
      loadedMeta = {
        modelId: payload.modelId,
        language: payload.language,
        provider: payload.provider,
        family: payload.files.family,
      };
      vadModelPath = typeof payload.vadModelPath === 'string' ? payload.vadModelPath : '';
      // 顺手预热 Silero VAD 会话（若存在），避免首次长句断句再临时加载磁盘模型
      if (vadModelPath && fs.existsSync(vadModelPath)) {
        try { getOrCreateVad(16_000); } catch { /* ignore */ }
      }
      process.send?.({ id, ok: true, result: { loaded: true, provider: payload.provider } });
      return;
    }

    if (type === 'transcribe') {
      if (!recognizer) throw new Error('本地语音模型尚未加载。');
      const pcmBuf = extractPcmBuffer(payload);
      const sampleRate = Number(payload.sampleRate) || 16_000;
      const samples = pcm16BufferToFloat32(pcmBuf);
      pcmBuf.fill(0);

      try {
        if (samples.length === 0) {
          process.send?.({ id, ok: true, result: { text: '', language: '' } });
          return;
        }

        let segments = null;
        const durationSec = samples.length / sampleRate;
        if (vadModelPath && fs.existsSync(vadModelPath)) {
          try {
            segments = segmentWithSileroVad(samples, sampleRate);
          } catch {
            segments = null;
          }
        }

        // 若短语音（<=25s）有明显人声能量但 VAD 漏检，降级直接整段识别避免吞话
        if (segments && segments.length === 0) {
          if (durationSec <= 25 && computeRms(samples) >= 0.015) {
            segments = null;
          } else {
            process.send?.({ id, ok: true, result: { text: '', language: '', vadEmpty: true } });
            return;
          }
        }

        const toDecode = segments && segments.length > 0
          ? segments
          : (durationSec > 26 ? chunkLongAudio(samples, sampleRate, 25) : [samples]);

        const parts = [];
        for (const seg of toDecode) {
          const piece = await decodeSamples(seg, sampleRate);
          if (piece) parts.push(piece);
        }

        const joined = joinDecodedSegments(parts);
        process.send?.({ id, ok: true, result: { text: joined, language: loadedMeta?.language || '' } });
        return;
      } finally {
        samples.fill(0);
      }
    }

    if (type === 'unload') {
      recognizer = null;
      loadedMeta = null;
      cachedVad = null;
      cachedVadKey = '';
      process.send?.({ id, ok: true, result: { unloaded: true } });
      return;
    }

    process.send?.({ id, ok: false, error: `未知的推理指令：${type}` });
  } catch (error) {
    process.send?.({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

process.on('message', (msg) => {
  void handleMessage(msg);
});
