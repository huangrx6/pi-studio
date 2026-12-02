'use strict';

/**
 * 内存级 16kHz 单声道 PCM -> RIFF WAV 编码器。
 * 音频全程只留在内存 Buffer 中，不落盘。
 */

function encodePcm16ToWav(pcmBuffer, sampleRate = 16_000, channels = 1) {
  const data = Buffer.isBuffer(pcmBuffer) ? pcmBuffer : Buffer.from(pcmBuffer);
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM subchunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);

  return Buffer.concat([header, data]);
}

function createSilentWav(durationMs = 500, sampleRate = 16_000) {
  const sampleCount = Math.max(160, Math.round((sampleRate * durationMs) / 1000));
  return encodePcm16ToWav(Buffer.alloc(sampleCount * 2), sampleRate, 1);
}

const os = require('node:os');
const IS_LITTLE_ENDIAN = os.endianness() === 'LE';

/** 计算 Int16 PCM 的有效 RMS 与估算时长，用于静音短路保护。 */
function analyzePcm16(pcmBuffer, sampleRate = 16_000) {
  const data = Buffer.isBuffer(pcmBuffer) ? pcmBuffer : Buffer.from(pcmBuffer);
  const sampleCount = Math.floor(data.length / 2);
  if (sampleCount <= 0) {
    return { durationMs: 0, rms: 0, peak: 0, activeSpeechMs: 0 };
  }
  const int16 = IS_LITTLE_ENDIAN && (data.byteOffset % 2 === 0)
    ? new Int16Array(data.buffer, data.byteOffset, sampleCount)
    : null;
  const frameSamples = Math.max(1, Math.round(sampleRate * 0.02)); // 20ms frame
  const activeThreshold = 0.003;
  const inv32768 = 1 / 32768;
  let sumSq = 0;
  let peak = 0;
  let activeFrames = 0;

  for (let offset = 0; offset < sampleCount; offset += frameSamples) {
    const end = Math.min(sampleCount, offset + frameSamples);
    let frameSumSq = 0;
    if (int16) {
      for (let i = offset; i < end; i++) {
        const sample = int16[i] * inv32768;
        const abs = sample < 0 ? -sample : sample;
        if (abs > peak) peak = abs;
        const sq = sample * sample;
        sumSq += sq;
        frameSumSq += sq;
      }
    } else {
      for (let i = offset; i < end; i++) {
        const sample = data.readInt16LE(i * 2) * inv32768;
        const abs = sample < 0 ? -sample : sample;
        if (abs > peak) peak = abs;
        const sq = sample * sample;
        sumSq += sq;
        frameSumSq += sq;
      }
    }
    const frameRms = Math.sqrt(frameSumSq / Math.max(1, end - offset));
    if (frameRms >= activeThreshold) activeFrames += 1;
  }

  return {
    durationMs: Math.round((sampleCount / sampleRate) * 1000),
    rms: Math.sqrt(sumSq / sampleCount),
    peak,
    activeSpeechMs: activeFrames * 20,
  };
}

module.exports = {
  analyzePcm16,
  createSilentWav,
  encodePcm16ToWav,
};
