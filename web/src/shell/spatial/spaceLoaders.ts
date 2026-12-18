import type { SpatialLocation } from './spatial-types';

export const loadPluginHub = () => import('../../features/plugins/PluginHubCanvas');
export const loadTemporaryChat = () => import('../../features/temporary-chat/TemporaryChatCanvas');
export const loadSettings = () => import('../settings/SettingsOverlay');

// Warm only the indicated destination. Navigation still owns mounting and data requests.
export function preloadSpace(target: SpatialLocation) {
  switch (target.level) {
    case 'scratchpad':
      void loadTemporaryChat().catch(() => {});
      break;
    case 'capabilities':
      void loadPluginHub().catch(() => {});
      break;
    case 'settings':
      void loadSettings().then(module => module.preloadSettingsTab('general')).catch(() => {});
      break;
  }
}
