import { isExtensionContextValid } from '../../platform/runtime';
import { SMILEY_SANS_FAMILY } from '../../shared/defaults';

const FONT_STYLE_ID = 'followcue-bundled-fonts';

/**
 * Injects @font-face into document.head (light DOM) so Bundled Smiley Sans
 * renders reliably inside both regular DOM and ShadowRoot containers in Chromium.
 */
export function ensureBundledFontInjected(): void {
  if (document.getElementById(FONT_STYLE_ID)) {
    return;
  }
  if (!isExtensionContextValid()) {
    return;
  }

  try {
    const fontUrl = chrome.runtime.getURL('fonts/SmileySans-Oblique.woff2');
    const style = document.createElement('style');
    style.id = FONT_STYLE_ID;
    style.textContent = `
      @font-face {
        font-family: '${SMILEY_SANS_FAMILY}';
        src: url('${fontUrl}') format('woff2');
        font-weight: 400;
        font-style: normal;
        font-display: swap;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  } catch {
    // Extension context was invalidated before tab refresh; ignore silently
  }
}
