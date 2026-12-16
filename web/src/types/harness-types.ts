import type { RuntimeRefreshSnapshot } from './runtime-types';
import type { ProfileIcon } from './profile-icon';

export type HarnessSectionId =
  | 'preamble'
  | 'tools'
  | 'rules'
  | 'repositoryDocs'
  | 'projectContext'
  | 'skills'
  | 'cwd'
  | 'openui'
  | 'addendum';

export type HarnessSectionDefinition = {
  id: HarnessSectionId;
  label: string;
  description: string;
  defaultContent?: string;
};

export type HarnessProfile = {
  id: string;
  name: string;
  builtin: boolean;
  icon?: ProfileIcon | null;
  sections: Record<HarnessSectionId, boolean>;
  sectionOverrides: Partial<Record<HarnessSectionId, string>>;
  customInstructions: string;
  toolGuidance: Record<string, string>;
};

export type HarnessProfileDraft = HarnessProfile;

export type RuntimePolicy = {
  version: 1;
  streamTimeoutMs: number;
  retry: {
    enabled: boolean;
    maxRetries: number;
    baseDelayMs: number;
  };
  compaction: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
    backgroundTokens: number;
    /** 用到模型窗口的百分之多少时自动压缩；0 表示只用 token 阈值。 */
    autoCompactPercent: number;
  };
  toolExecution: 'parallel' | 'sequential';
  afterFailedRun: 'keep' | 'continue' | 'withdraw';
  restartLimit: number;
  longTask: {
    maxContinuations: number;
    maxStalledContinuations: number;
  };
  contextRetentionMs: number;
  documentRetentionMs: number;
};

export type HarnessSettingsSnapshot = {
  version: number;
  activeProfileId: string;
  globalProfileId: string;
  workspaceProfileId: string;
  temporaryProfileId?: string;
  sections: HarnessSectionDefinition[];
  profiles: HarnessProfile[];
  activeProfile: HarnessProfile;
  path: string;
  globalInstructionsPath: string;
  globalInstructionsStatus: 'present' | 'missing' | 'unreadable';
  runtimePolicy: RuntimePolicy;
  runtimePolicyDefaults: RuntimePolicy;
  runtimePolicyPath: string;
  runtimeRefresh?: RuntimeRefreshSnapshot;
};
