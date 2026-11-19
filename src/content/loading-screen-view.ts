import {
  LOADING_CONTINUE_EVENT, LOADING_SCREEN_ATTRIBUTE, LOADING_SCREEN_EVENT, LOADING_SCREEN_MARK, type LoadingScreenState, type LoadingTip
} from '../core/loading-screen';
import { resolveLoadingTips, shuffleLoadingTips } from '../core/loading-tips';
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
  getShortcuts(): ShortcutSettings;
  random?: () => number;
}): LoadingScreenView {
  const { doc, actions, dialog } = options;
  const view = doc.defaultView;
  let holding = false, stage = '', percent: number | null = null, published = '';
  // One shuffled order per set, so later publications keep the tip on screen.
  let source: readonly LoadingTip[] | null = null, order: number[] = [];
  let tips: LoadingTip[] = [], tipsShortcuts: ShortcutSettings | null = null;

  function publish(): void {
    const current = options.getTips(), shortcuts = options.getShortcuts();
    if (current !== source || shortcuts !== tipsShortcuts) {
      if (current !== source) order = shuffleLoadingTips(current.length, options.random);
      source = current;
      tipsShortcuts = shortcuts;
      tips = resolveLoadingTips(current, order, shortcuts);
    }
    const state: LoadingScreenState = { holding, stage, percent, tips };
    const next = JSON.stringify(state);
    if (next === published) return;
    published = next;
    doc.documentElement.setAttribute(LOADING_SCREEN_ATTRIBUTE, next);
    view?.dispatchEvent(new CustomEvent(LOADING_SCREEN_EVENT));
  }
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
      for (const type of KEY_EVENTS) view?.removeEventListener(type, guard, true);
      doc.documentElement.removeAttribute(LOADING_SCREEN_ATTRIBUTE);
      view?.dispatchEvent(new CustomEvent(LOADING_SCREEN_EVENT));
      dialog.dispose();
    }
  };
}
