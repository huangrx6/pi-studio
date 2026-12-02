export type SpeechTriggerMode = 'auto' | 'hold' | 'toggle';
export type SpeechEngineMode = 'local' | 'cloud';
export type SpeechCleanupStyle = 'minimal' | 'structured';
export type SpeechDownloadMirror = 'auto' | 'official' | 'hf-mirror';
export type SpeechModelQuality = 'great' | 'good' | 'fair' | 'poor' | 'unsupported';

export type SpeechSettings = {
  enabled: boolean;
  triggerMode: SpeechTriggerMode;
  engine: SpeechEngineMode;
  localModelId: string;
  cloudProviderId: string;
  cloudModelId: string;
  language: string;
  microphoneDeviceId: string;
  silenceTimeoutSec: number;
  removeFillers: boolean;
  useRepoNameHint: boolean;
  aiCleanupEnabled: boolean;
  aiCleanupModelRef: string;
  aiCleanupStyle: SpeechCleanupStyle;
  useGpu: boolean;
  keepLoadedMinutes: number;
  downloadMirror: SpeechDownloadMirror;
  updatedAt: number;
};

export type SpeechLanguageOption = {
  id: string;
  label: string;
  whisperCode: string;
};

export type SpeechDownloadProgress = {
  stage: 'downloading' | 'verifying' | 'extracting';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
};

export type SpeechLocalModelInfo = {
  id: string;
  name: string;
  description: string;
  sizeBytes: number;
  sizeLabel: string;
  streaming: boolean;
  engineFamily: string;
  supported: boolean;
  quality: SpeechModelQuality;
  recommended: boolean;
  runtimeReady: boolean;
  installed: boolean;
  status: string;
  downloadProgress?: SpeechDownloadProgress | null;
};

export type SpeechPushEvent =
  | ({ type: 'download-progress'; modelId: string } & SpeechDownloadProgress)
  | { type: 'download-complete'; modelId: string; sizeBytes: number; sha256: string }
  | { type: 'download-cancelled'; modelId: string; message?: string }
  | { type: 'download-error'; modelId: string; message: string }
  | { type: 'session-phase'; sessionId: string; phase: 'cleaning' };

export type SpeechCloudProviderOption = {
  id: string;
  name: string;
  baseUrl: string;
  hasApiKey: boolean;
  ready: boolean;
  isLocalEndpoint: boolean;
  api: string;
};

export type SpeechCloudModelPreset = {
  id: string;
  label: string;
  description: string;
};

export type SpeechVocabularyEntry = {
  id: string;
  scopeType: 'global' | 'workspace';
  workspacePath: string;
  term: string;
  misheard: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
};

export type SpeechPermissionStatus = {
  status: string;
  platform: string;
  canPrompt: boolean;
};

export type SpeechTranscriptResult = {
  id?: string;
  empty: boolean;
  reason: string;
  text: string;
  rawText: string;
  postProcessedText: string;
  aiCleaned: boolean;
  aiFallbackReason?: string;
  replacements?: number;
  durationMs: number;
  createdAt?: number;
};

export type SpeechStateSnapshot = {
  settings: SpeechSettings;
  ready: boolean;
  activeSessionId: string | null;
  permission: SpeechPermissionStatus;
  languages: SpeechLanguageOption[];
  localModels: SpeechLocalModelInfo[];
  localRuntimeAvailable: boolean;
  localDiskUsageBytes: number;
  cloudProviders: SpeechCloudProviderOption[];
  cloudModelPresets: SpeechCloudModelPreset[];
  vocabulary: {
    global: SpeechVocabularyEntry[];
    workspace: SpeechVocabularyEntry[];
  };
  suggestedTerms: string[];
  repoHints: string[];
  recentHistory: SpeechTranscriptResult[];
};

export type SpeechCloudTestResult = {
  ok: boolean;
  latencyMs: number;
  message: string;
};

export type SpeechSessionStartResult = {
  sessionId: string;
  maxDurationMs: number;
  silenceTimeoutSec: number;
};
