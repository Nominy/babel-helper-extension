import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';

/** Marks the notice element; shared by both extension worlds so only one shows at a time. */
const HELPER_NOTICE_ATTRIBUTE = 'data-babel-helper-notice';
export const HELPER_NOTICE_DURATION_MS = 5000;

/**
 * A calm, non-modal status for a user action that didn't happen (for example
 * "The task changed. Try again."), and for the outcome of the comma check the
 * person asked for. Never for compatibility failures. A new notice replaces
 * the current one; each notice removes itself after ~5 s.
 */
export function showHelperNotice(text: string): HTMLElement | null {
  const parent = document.body ?? document.documentElement;
  if (!parent) return null;
  document.querySelectorAll(`[${HELPER_NOTICE_ATTRIBUTE}]`).forEach(node => node.remove());
  const notice = document.createElement('div');
  notice.setAttribute(HELPER_NOTICE_ATTRIBUTE, '');
  themeRoot(notice, 'white');
  applyComponent(notice, 'toast');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-live', 'polite');
  notice.textContent = text;
  Object.assign(notice.style, {
    position: 'fixed', right: '18px', bottom: '18px', zIndex: '2147483646',
    maxWidth: 'min(380px, calc(100vw - 36px))', padding: '10px 14px', pointerEvents: 'none'
  });
  parent.appendChild(notice);
  setTimeout(() => notice.remove(), HELPER_NOTICE_DURATION_MS);
  return notice;
}
