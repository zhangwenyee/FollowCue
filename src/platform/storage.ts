import { DEFAULT_SETTINGS, mergeWithDefaults } from '../shared/defaults';
import type { UserSettings } from '../shared/types';
import { isExtensionContextValid } from './runtime';

const SETTINGS_KEY = 'followcue_settings_v1';

export async function getSettings(): Promise<UserSettings> {
  if (!isExtensionContextValid() || !chrome.storage?.local) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  try {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    return mergeWithDefaults(result[SETTINGS_KEY] as Partial<UserSettings> | undefined);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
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
  if (isExtensionContextValid() && chrome.storage?.local) {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    } catch {
      // Ignore context invalidated error
    }
  }
  return next;
}

export async function resetSettingsToDefault(): Promise<UserSettings> {
  const current = await getSettings();
  const reset: UserSettings = {
    ...structuredClone(DEFAULT_SETTINGS),
    enabled: current.enabled,
    provider: structuredClone(current.provider),
  };
  if (isExtensionContextValid() && chrome.storage?.local) {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: reset });
    } catch {
      // Ignore context invalidated error
    }
  }
  return reset;
}

export function subscribeSettings(listener: (settings: UserSettings) => void): () => void {
  if (!isExtensionContextValid() || !chrome.storage?.onChanged) {
    return () => {};
  }
  const handler = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string,
  ) => {
    if (!isExtensionContextValid()) return;
    if (areaName === 'local' && changes[SETTINGS_KEY]) {
      listener(mergeWithDefaults(changes[SETTINGS_KEY].newValue as Partial<UserSettings>));
    }
  };
  try {
    chrome.storage.onChanged.addListener(handler);
    return () => {
      try {
        if (isExtensionContextValid()) {
          chrome.storage.onChanged.removeListener(handler);
        }
      } catch {
        // Ignore
      }
    };
  } catch {
    return () => {};
  }
}
