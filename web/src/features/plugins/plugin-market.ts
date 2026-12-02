import { errorText } from '../../shared/lib/error-text.ts';
import type { PluginMarketSnapshot } from '../../types/global';

type MarketState = { catalog?: PluginMarketSnapshot; loading: boolean; error: string };
let state: MarketState = { loading: true, error: '' };
const listeners = new Set<() => void>();
let activeRequest: symbol | undefined;

export const getPluginMarket = () => state;
export function subscribePluginMarket(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: Partial<MarketState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** Both directory views share the earliest expiry reported by their enabled sources. */
export async function loadPluginMarket(refresh = false): Promise<PluginMarketSnapshot | undefined> {
  if (!refresh && (activeRequest || (state.catalog && state.catalog.expiresAt > Date.now()))) {
    return state.catalog;
  }
  const request = activeRequest = Symbol();
  publish({ loading: true, error: '' });
  try {
    if (!refresh && !state.catalog) {
      const preview = await window.piApi.pluginMarket({ cachedOnly: true });
      if (activeRequest !== request) return state.catalog;
      publish({ catalog: preview });
      if (preview.expiresAt > Date.now()) return preview;
    }
    const catalog = await window.piApi.pluginMarket({ refresh });
    if (activeRequest === request) publish({ catalog });
    return catalog;
  } catch (error) {
    if (activeRequest === request) publish({ error: errorText(error) });
    return undefined;
  } finally {
    if (activeRequest === request) {
      activeRequest = undefined;
      publish({ loading: false });
    }
  }
}
