/**
 * Web Audio API 麦克风采集与设备枚举工具。
 * - 使用同源 AudioWorklet 采集 16kHz Int16 PCM，回退支持 ScriptProcessor 以防极少数旧环境异常
 * - 支持实时音量回调、静音计时探测与外设热插拔断开事件
 */

export type AudioInputDeviceOption = {
  deviceId: string;
  label: string;
};

export type ActiveAudioCapture = {
  sampleRate: number;
  stop: () => Promise<void>;
};

export async function listAudioInputDevices(): Promise<AudioInputDeviceOption[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  const seen = new Set<string>();
  const inputs: AudioInputDeviceOption[] = [];
  let index = 1;
  for (const device of devices) {
    if (device.kind !== 'audioinput') continue;
    if (!device.deviceId || device.deviceId === 'default' || device.deviceId === 'communications') continue;
    if (seen.has(device.deviceId)) continue;
    seen.add(device.deviceId);
    inputs.push({
      deviceId: device.deviceId,
      label: device.label?.trim() || `麦克风 ${index}`,
    });
    index += 1;
  }
  return inputs;
}

export async function startMicrophoneCapture({
  deviceId = 'default',
  onPcmChunk,
  onLevel,
  onDeviceEnded,
}: {
  deviceId?: string;
  onPcmChunk?: (chunk: Uint8Array) => void;
  onLevel?: (rms: number) => void;
  onDeviceEnded?: () => void;
}): Promise<ActiveAudioCapture> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风音频采集。');
  }

  const audioConstraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(deviceId && deviceId !== 'default' ? { deviceId: { ideal: deviceId } } : {}),
  };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
  } catch (error) {
    // 若指定的外接设备已被拔掉，自动回退系统默认麦克风重试一次
    if (deviceId && deviceId !== 'default') {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } else {
      throw error;
    }
  }

  const audioContext = new AudioContext();
  if (audioContext.state === 'suspended') {
    await audioContext.resume().catch(() => {});
  }

  const source = audioContext.createMediaStreamSource(stream);
  const silentGain = audioContext.createGain();
  silentGain.gain.value = 0;

  let stopped = false;
  let flushing = false;
  let resolveFlush: (() => void) | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let scriptNode: ScriptProcessorNode | null = null;

  const track = stream.getAudioTracks()[0];
  if (track) {
    track.addEventListener('ended', () => {
      if (!stopped) onDeviceEnded?.();
    });
  }

  try {
    const workletUrl = new URL('./pcm-worklet.ts', import.meta.url);
    await audioContext.audioWorklet.addModule(workletUrl);
    workletNode = new AudioWorkletNode(audioContext, 'pi-speech-pcm-processor');
    workletNode.port.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.type === 'flushed') {
        resolveFlush?.();
        resolveFlush = null;
        return;
      }
      if (stopped && !flushing) return;
      if (msg?.type === 'level' && typeof msg.rms === 'number' && !stopped) {
        onLevel?.(msg.rms);
      } else if (msg?.type === 'pcm' && msg.buffer instanceof ArrayBuffer) {
        onPcmChunk?.(new Uint8Array(msg.buffer));
      }
    };
    source.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(audioContext.destination);
  } catch {
    // 回退路径：若 AudioWorklet 不可用则使用 ScriptProcessor 线性插值重采样到 16kHz（兼容 8kHz 蓝牙 HFP 与 48kHz 设备）
    const targetRate = 16_000;
    const ratio = Math.min(16, Math.max(0.125, audioContext.sampleRate / targetRate));
    scriptNode = audioContext.createScriptProcessor(4096, 1, 1);
    scriptNode.onaudioprocess = (event) => {
      if (stopped) return;
      const input = event.inputBuffer.getChannelData(0);
      const outLen = Math.max(1, Math.floor(input.length / ratio));
      const int16 = new Int16Array(outLen);
      let sumSq = 0;
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio;
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = input[idx] ?? 0;
        const s1 = input[idx + 1] ?? s0;
        const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
        sumSq += sample * sample;
        int16[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      }
      onLevel?.(Math.sqrt(sumSq / outLen));
      onPcmChunk?.(new Uint8Array(int16.buffer));
    };
    source.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(audioContext.destination);
  }

  return {
    sampleRate: 16_000,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      // 冲出 AudioWorklet 缓冲中最后不足 250ms 的尾音，避免吞掉最后一个字
      if (workletNode) {
        flushing = true;
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(() => {
            resolveFlush = null;
            resolve();
          }, 120);
          resolveFlush = () => {
            window.clearTimeout(timer);
            resolve();
          };
          try {
            workletNode?.port.postMessage({ type: 'flush' });
          } catch {
            window.clearTimeout(timer);
            resolveFlush = null;
            resolve();
          }
        });
        flushing = false;
      }
      try { workletNode?.disconnect(); } catch { /* ignore */ }
      try { scriptNode?.disconnect(); } catch { /* ignore */ }
      try { source.disconnect(); } catch { /* ignore */ }
      try { silentGain.disconnect(); } catch { /* ignore */ }
      for (const item of stream.getTracks()) {
        try { item.stop(); } catch { /* ignore */ }
      }
      try { await audioContext.close(); } catch { /* ignore */ }
    },
  };
}
