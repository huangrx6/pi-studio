/**
 * 同源 AudioWorklet 处理器：
 *  - 运行在独立音频渲染线程，将系统采样率（通常 44.1kHz / 48kHz）重采样为 16kHz 单声道 Int16 PCM
 *  - 每 ~250ms 发送一块 PCM，每 ~50ms 发送一次 RMS 音量电平，零主线程卡顿
 *  - 支持 stop 前显式 `flush` 冲出最后不足 250ms 的尾音，绝不吞掉最后一个字
 *  - 通过 Vite 静态资源 URL 加载，严格遵守 script-src 'self' CSP
 */

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, processorCtor: new () => AudioWorkletProcessor): void;
declare const sampleRate: number;

const TARGET_SAMPLE_RATE = 16_000;
const CHUNK_SAMPLES = 4_000; // 250ms @ 16kHz
const LEVEL_INTERVAL_SAMPLES = 800; // 50ms @ 16kHz

class PiSpeechPcmProcessor extends AudioWorkletProcessor {
  private readonly ratio: number;
  private phase = 0;
  private chunk = new Int16Array(CHUNK_SAMPLES);
  private chunkIndex = 0;
  private levelSumSq = 0;
  private levelCount = 0;
  private stopped = false;

  constructor() {
    super();
    // 允许 < 1 的比率（如蓝牙 HFP 8kHz 麦克风需升采样到 16kHz），防止 2 倍速变调
    this.ratio = Math.min(16, Math.max(0.125, sampleRate / TARGET_SAMPLE_RATE));
    this.port.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'flush') {
        this.flushRemaining();
        this.stopped = true;
        this.port.postMessage({ type: 'flushed' });
      }
    };
  }

  private flushRemaining() {
    if (this.chunkIndex <= 0) return;
    const tail = this.chunk.slice(0, this.chunkIndex);
    this.chunkIndex = 0;
    this.port.postMessage({ type: 'pcm', buffer: tail.buffer }, [tail.buffer]);
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;

    let pos = this.phase;
    const len = channel.length;
    while (pos < len) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = channel[idx] ?? 0;
      const s1 = channel[idx + 1] ?? s0;
      const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));

      this.levelSumSq += sample * sample;
      this.levelCount += 1;
      if (this.levelCount >= LEVEL_INTERVAL_SAMPLES) {
        const rms = Math.sqrt(this.levelSumSq / this.levelCount);
        this.port.postMessage({ type: 'level', rms });
        this.levelSumSq = 0;
        this.levelCount = 0;
      }

      this.chunk[this.chunkIndex++] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      if (this.chunkIndex >= CHUNK_SAMPLES) {
        const payload = this.chunk;
        this.chunk = new Int16Array(CHUNK_SAMPLES);
        this.chunkIndex = 0;
        this.port.postMessage({ type: 'pcm', buffer: payload.buffer }, [payload.buffer]);
      }

      pos += this.ratio;
    }
    this.phase = pos - len;
    return true;
  }
}

registerProcessor('pi-speech-pcm-processor', PiSpeechPcmProcessor);
