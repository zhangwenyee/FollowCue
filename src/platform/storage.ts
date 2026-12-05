import { DEFAULT_SETTINGS, mergeWithDefaults } from '../shared/defaults';
import type { UserSettings } from '../shared/types';

const SETTINGS_KEY = 'followcue_settings_v1';

export async function getSettings(): Promise<UserSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  return mergeWithDefaults(result[SETTINGS_KEY] as Partial<UserSettings> | undefined);
}

export async function updateSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  const current = await getSettings();
  const next = mergeWithDefaults({
    ...current,
    ...patch,
    background: patch.background
      ? { ...current.background, ...patch.background }
      : current.background,
    enStyle: patch.enStyle ? { ...current.enStyle, ...patch.enStyle } : current.enStyle,
    zhStyle: patch.zhStyle ? { ...current.zhStyle, ...patch.zhStyle } : current.zhStyle,
    provider: patch.provider
      ? {
          ...current.provider,
          ...patch.provider,
          gemini: patch.provider.gemini
            ? { ...current.provider.gemini, ...patch.provider.gemini }
            : current.provider.gemini,
          openai: patch.provider.openai
            ? { ...current.provider.openai, ...patch.provider.openai }
            : current.provider.openai,
        }
      : current.provider,
  });
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  }
  return next;
}

export async function resetSettingsToDefault(): Promise<UserSettings> {
  const current = await getSettings();
  // Preserve API key & model when resetting visual styles so user doesn't lose credentials
  const reset: UserSettings = {
    ...structuredClone(DEFAULT_SETTINGS),
    enabled: current.enabled,
    provider: structuredClone(current.provider),
  };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: reset });
  }
  return reset;
}

export function subscribeSettings(listener: (settings: UserSettings) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }
  const handler = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string,
  ) => {
    if (areaName === 'local' && changes[SETTINGS_KEY]) {
      listener(mergeWithDefaults(changes[SETTINGS_KEY].newValue as Partial<UserSettings>));
    }
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
