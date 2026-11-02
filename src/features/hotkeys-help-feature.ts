// @ts-nocheck
import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';

import type { FeatureModule } from '../core/types';

const CONTENT_MAX_HEIGHT = 'min(80vh, calc(100vh - 96px))';

function createStyled(tag, component, style) {
  const element = document.createElement(tag);
  applyComponent(element, component);
  Object.assign(element.style, style);
  return element;
}

export function registerHotkeysHelpService(helper: any) {
  if (!helper || helper.__hotkeysRegistered) return;
  helper.__hotkeysRegistered = true;
  const resizedHosts = new Map();
  const markerSelector = () => '[' + helper.config.hotkeysHelpMarker + ']';

  helper.clearHotkeysHelp = function clearHotkeysHelp() {
    document.querySelectorAll(markerSelector()).forEach((node) => node.remove());
    for (const [host, previous] of resizedHosts) {
      if (host.style.overflowY === 'auto') host.style.overflowY = previous.overflowY;
      if (host.style.maxHeight === CONTENT_MAX_HEIGHT) host.style.maxHeight = previous.maxHeight;
    }
    resizedHosts.clear();
  };

  function findHotkeysHosts() {
    const isVisibleElement = (candidate) => candidate instanceof HTMLElement && helper.isVisible(candidate);
    return Array.from(document.querySelectorAll('[role="dialog"], [data-radix-popper-content-wrapper], [data-radix-portal]'))
      .filter(isVisibleElement)
      .map((candidate) =>
        candidate.matches('[role="dialog"]') ? candidate : candidate.querySelector('[role="dialog"]') || candidate)
      .filter(isVisibleElement)
      .filter((candidate) => {
        const text = helper.normalizeText(candidate);
        return helper.config.hotkeysDialogPatterns.some((pattern) => pattern.test(text));
      });
  }

  function buildHotkeysHelpBlock(rowsJson) {
    const wrapper = createStyled('div', 'body', {
      marginTop: '12px', paddingTop: '12px', borderTop: '1px solid rgba(148, 163, 184, 0.35)'
    });
    wrapper.setAttribute(helper.config.hotkeysHelpMarker, 'true');
    wrapper.dataset.shortcutRows = rowsJson;
    themeRoot(wrapper, 'white');

    const title = createStyled('div', 'row', { marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' });
    const titleText = createStyled('span', 'title', {});
    titleText.textContent = 'Babel Helper';
    const supportLink = createStyled('a', 'link', { textDecoration: 'none' });
    supportLink.classList.add('babel-helper-support-link');
    supportLink.href = 'https://ko-fi.com/naftsan';
    supportLink.target = '_blank';
    supportLink.rel = 'noopener noreferrer';
    supportLink.textContent = 'Saves you time? Support Helper on Ko-fi';
    supportLink.addEventListener('click', (event) => event.stopPropagation());
    title.append(titleText, supportLink);
    wrapper.appendChild(title);

    for (const [shortcut, description] of helper.config.hotkeysHelpRows) {
      const row = createStyled('div', 'row', {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginTop: '4px'
      });
      const text = createStyled('span', 'meta', { flex: '1', minWidth: '0', textAlign: 'left' });
      text.textContent = description;
      const key = createStyled('kbd', 'kbd', { marginLeft: 'auto', padding: '3px 8px', whiteSpace: 'nowrap' });
      key.textContent = shortcut;
      row.append(text, key);
      wrapper.appendChild(row);
    }
    return wrapper;
  }

  helper.enhanceHotkeysDialog = function enhanceHotkeysDialog() {
    if (helper.settings?.features?.hotkeysHelp === false) {
      helper.clearHotkeysHelp();
      return;
    }
    for (const host of resizedHosts.keys()) {
      if (!host.isConnected) resizedHosts.delete(host);
    }
    const rowsJson = JSON.stringify(helper.config.hotkeysHelpRows);
    for (const host of findHotkeysHosts()) {
      const existing = host.querySelector(markerSelector());
      if (existing?.dataset.shortcutRows === rowsJson) continue;
      existing?.remove();

      const contentTarget =
        host.querySelector('[data-slot="dialog-content"]') ||
        host.querySelector('[class*="overflow-y-auto"]') ||
        host.querySelector('[class*="overflow-auto"]') ||
        host.querySelector('[class*="max-h"]') ||
        host;
      if (contentTarget instanceof HTMLElement) {
        if (!resizedHosts.has(contentTarget)) {
          resizedHosts.set(contentTarget, { overflowY: contentTarget.style.overflowY, maxHeight: contentTarget.style.maxHeight });
        }
        contentTarget.style.overflowY = 'auto';
        contentTarget.style.maxHeight = CONTENT_MAX_HEIGHT;
      }
      contentTarget.appendChild(buildHotkeysHelpBlock(rowsJson));
      // First rows in this opened dialog; a settings change only replaces them.
      if (!existing) helper.skillEvents?.emit('hotkeys-help:shown', {});
    }
  };
}

export function createHotkeysHelpFeature(): FeatureModule {
  const clear = (ctx) => ctx.helper.clearHotkeysHelp();
  return {
    id: 'hotkeys-help',
    register(ctx) {
      if (!Array.isArray(ctx.config.hotkeysHelpRows)) ctx.config.hotkeysHelpRows = [];
    },
    activate(ctx) {
      ctx.helper.enhanceHotkeysDialog();
    },
    deactivate: clear,
    stop: clear
  };
}
