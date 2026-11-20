import {
  LOADING_CONTINUE_EVENT, LOADING_SCREEN_ATTRIBUTE, LOADING_SCREEN_EVENT, LOADING_SCREEN_MARK, LOADING_TIP_SHOWN_ATTRIBUTE,
  LOADING_TIP_SHOWN_EVENT, type LoadingScreenState, type LoadingTip
} from '../core/loading-screen';
import { loadingTipId, markLoadingTipSeen, orderLoadingTips, resolveLoadingTip } from '../core/loading-tips';
import type { ShortcutSettings } from '../core/shortcuts';
import type { StartupGateActions, StartupGateView } from './startup-gate';

const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];

export interface LoadingScreenView extends StartupGateView {
  /** Publishes again after the user's key bindings or the set of tips changed. */
  refresh(): void;
}

/**
 * The startup gate's view. While the task is getting ready it publishes the stage and progress for
 * Babel's own loading screen (src/content/native-loading-screen.ts renders it in the MAIN world);
 * a failure goes to `dialog`, which does not depend on Babel's code. Tips are published from page
 * start, so Babel's loader shows them before any task is held.
 */
export function createLoadingScreenView(options: {
  doc: Document;
  actions: StartupGateActions;
  /** Shows failed checks. */
  dialog: StartupGateView;
  /** The current set, before the user's bindings are applied. */
  getTips(): readonly LoadingTip[];
  /** Ids of the tips shown in this round before this page (`loadingTipId`). */
  getSeen(): ReadonlySet<string>;
  /** The round's seen tips after this page showed another one. */
  saveSeen(ids: readonly string[]): void;
  getShortcuts(): ShortcutSettings;
  random?: () => number;
}): LoadingScreenView {
  const { doc, actions, dialog } = options;
  const view = doc.defaultView;
  let holding = false, stage = '', percent: number | null = null, published = '';
  // One order per set and per stored record of seen tips, so later publications keep the tip on
  // screen: unseen lines first. Tips this page shows are remembered at once but do not reorder it.
  let source: readonly LoadingTip[] | null = null, basis: ReadonlySet<string> | null = null, order: number[] = [];
  let shown: { tip: LoadingTip; id: string }[] = [], tipsShortcuts: ShortcutSettings | null = null;
  let seen = new Set<string>();

  function publish(): void {
    const current = options.getTips(), stored = options.getSeen(), shortcuts = options.getShortcuts();
    if (current !== source || stored !== basis || shortcuts !== tipsShortcuts) {
      if (current !== source || stored !== basis) {
        order = orderLoadingTips(current, stored, options.random);
        seen = new Set(stored);
      }
      source = current;
      basis = stored;
      tipsShortcuts = shortcuts;
      shown = order.flatMap(index => {
        const tip = resolveLoadingTip(current[index], shortcuts);
        return tip ? [{ tip, id: loadingTipId(current[index]) }] : [];
      });
    }
    const state: LoadingScreenState = { holding, stage, percent, tips: shown.map(entry => entry.tip) };
    const next = JSON.stringify(state);
    if (next === published) return;
    published = next;
    doc.documentElement.setAttribute(LOADING_SCREEN_ATTRIBUTE, next);
    view?.dispatchEvent(new CustomEvent(LOADING_SCREEN_EVENT));
  }
  /** The loading screen kept a tip up long enough to be read. */
  const onTipShown = () => {
    const text = doc.documentElement.getAttribute(LOADING_TIP_SHOWN_ATTRIBUTE);
    const entry = shown.find(candidate => candidate.tip.text === text);
    if (!entry || seen.has(entry.id)) return;
    const next = markLoadingTipSeen(seen, entry.id, shown.map(candidate => candidate.id));
    seen = new Set(next);
    options.saveSeen(next);
  };
  function release(): void {
    holding = false;
    stage = '';
    percent = null;
    publish();
  }

  const onContinue = () => {
    if (holding) actions.continueTask();
  };
  // The held editor takes no keys, and only while Babel's loader really covers it: where Helper
  // could not attach to the loader nothing is held. Registered at document_start, ahead of Babel's
  // and Helper's own capture listeners; the screen's own button still answers Enter and Space
  // (a click, not a key handler).
  const guard = (event: Event) => {
    if (holding && doc.querySelector(`[${LOADING_SCREEN_MARK}]`)) event.stopImmediatePropagation();
  };
  view?.addEventListener(LOADING_CONTINUE_EVENT, onContinue);
  view?.addEventListener(LOADING_TIP_SHOWN_EVENT, onTipShown);
  for (const type of KEY_EVENTS) view?.addEventListener(type, guard, true);
  publish();

  return {
    show(model) {
      if (model.phase === 'failed') {
        release();
        dialog.show(model);
        return;
      }
      dialog.hide();
      const loading = model.loading;
      holding = true;
      stage = loading?.detail ?? '';
      percent = loading ? Math.min(100, Math.round(loading.progress.completed / loading.progress.total * 100)) : null;
      publish();
    },
    hide() {
      release();
      dialog.hide();
    },
    refresh: publish,
    dispose() {
      view?.removeEventListener(LOADING_CONTINUE_EVENT, onContinue);
      view?.removeEventListener(LOADING_TIP_SHOWN_EVENT, onTipShown);
      for (const type of KEY_EVENTS) view?.removeEventListener(type, guard, true);
      doc.documentElement.removeAttribute(LOADING_SCREEN_ATTRIBUTE);
      view?.dispatchEvent(new CustomEvent(LOADING_SCREEN_EVENT));
      dialog.dispose();
    }
  };
}
