/**
 * Safely checks whether the current Chrome extension runtime context is still alive.
 * In real Chrome, reloading an extension sets `chrome.runtime.id` to `undefined`
 * on still-open tabs, causing subsequent `chrome.*` calls to throw
 * "Extension context invalidated."
 */
export function isExtensionContextValid(): boolean {
  try {
    if (typeof chrome === 'undefined' || !chrome) {
      return false;
    }
    if (chrome.runtime && 'id' in chrome.runtime) {
      return Boolean(chrome.runtime.id);
    }
    return Boolean(chrome.storage || chrome.runtime);
  } catch {
    return false;
  }
}
