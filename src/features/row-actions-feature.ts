// @ts-nocheck
import { matchesHelperShortcut } from '../core/shortcuts';
import type { FeatureModule } from '../core/types';
import { getBabelRowActionLabel } from '../core/babel-editor-contract';
import type { RowModules } from '../services/row-service';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { readNativeSessionState } from '../site/editor-control';
import { reportCompatibilityFailure } from '../ui/native-automation-failure';
import { showHelperNotice } from '../ui/helper-notice';
import { parseTimeValue } from '../hooks/parsing';
import { errorMessage } from '../core/error-message';

const WARNING_OUTCOME_NOTICES: Record<string, string> = {
  changed: 'The task changed. Try again.',
  'read-only': 'This task is read-only.'
};

// Map, not a literal: action names come from callers and must not match prototype keys.
const MERGE_ACTIONS = new Map([
  ['mergePrevious', { step: -1, direction: 'above', event: 'text:merge-previous' }],
  ['mergeNext', { step: 1, direction: 'below', event: 'text:merge-next' }]
]);

const MENU_ITEM_SELECTOR =
  '[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[data-radix-collection-item]';

function getActionRow(helper, allowFallback) {
  const options = { allowFallback };
  return typeof helper.getCurrentActionRow === 'function'
    ? helper.getCurrentActionRow(options)
    : helper.getCurrentRow(options);
}

export function registerRowActions(helper: any, api: Pick<RowModules, 'time'>) {

  function collectMenuCandidates() {
    // Native menus appear asynchronously in portals outside the row; never scope lookup to the row.
    const portalRoots = Array.from(
      document.querySelectorAll('[data-radix-popper-content-wrapper], [data-radix-portal], [role="menu"]')
    );
    const roots = portalRoots.length ? portalRoots : [document.body];
    const seen = new Set();
    const collect = (selector, accept) => {
      const found = [];
      for (const root of roots) {
        for (const node of root.querySelectorAll(selector)) {
          if (!accept(node) || seen.has(node) || !helper.isVisible(node) || !helper.normalizeText(node)) {
            continue;
          }
          seen.add(node);
          found.push(node);
        }
      }
      return found;
    };

    const items = collect(MENU_ITEM_SELECTOR, () => true);
    return items.length
      ? items
      : collect('button, [role], div, span', (node) =>
        node instanceof HTMLElement && (node.children.length <= 1 || node.matches('button, [role]')));
  }


  // Clicks the row's DOM menu entry for the action; false when it never appears.
  async function clickMenuAction(actionName, row) {
    // Only the DOM menu fallback needs the row's mounted menu button.
    const actionTrigger = row.querySelector(helper.config.actionTriggerSelector);
    if (!(actionTrigger instanceof HTMLElement)) {
      return false;
    }

    const actionLabel = getBabelRowActionLabel(actionName);
    const previousCandidates = new Set(collectMenuCandidates());
    helper.dispatchClick(actionTrigger);

    await helper.waitFor(
      () =>
        actionTrigger.getAttribute('aria-expanded') === 'true' ||
        actionTrigger.getAttribute('data-state') === 'open',
      250,
      25
    );

    // Prefer an entry that appeared with this menu over one already open.
    const actionItem = await helper.waitFor(() => {
      const matches = collectMenuCandidates().filter((candidate) => helper.normalizeText(candidate) === actionLabel);
      return matches.find((candidate) => !previousCandidates.has(candidate)) || matches[0] || null;
    }, 1000, 50);
    if (!(actionItem instanceof HTMLElement)) {
      helper.dispatchClick(actionTrigger);
      return false;
    }

    helper.dispatchClick(actionItem);
    return true;
  }


  function getMergeActionPlan(step, row, rows, originalIndex) {
    const adjacentRow = originalIndex < 0 ? null : rows[originalIndex + step];
    if (!(adjacentRow instanceof HTMLElement)) {
      return null;
    }

    const rowText = helper.getRowTextValue(row);
    const adjacentText = helper.getRowTextValue(adjacentRow);
    const [survivingRow, survivingText, appendedText] =
      step < 0 ? [adjacentRow, adjacentText, rowText] : [row, rowText, adjacentText];
    const mergedText = helper.joinSegmentText(survivingText, appendedText);

    return {
      adjacentRow,
      adjacentText,
      expectedRowCount: rows.length - 1,
      mergedText,
      survivingRow,
      survivingText,
      targetIndex: step < 0 ? originalIndex - 1 : originalIndex,
      caretOffset:
        appendedText && mergedText.endsWith(appendedText)
          ? mergedText.length - appendedText.length
          : survivingText.length
    };
  }


  function isMergedText(plan, text) {
    return text === plan.mergedText || (
      text !== plan.survivingText &&
      text.includes(plan.survivingText) &&
      (!plan.adjacentText || text.includes(plan.adjacentText))
    );
  }


  function findMergedRow(plan, updatedRows) {
    if (!updatedRows.length) {
      return null;
    }

    const candidates = [...new Set([
      plan.survivingRow.isConnected ? plan.survivingRow : null,
      updatedRows[plan.targetIndex],
      ...updatedRows
    ])].filter((row) => row instanceof HTMLElement);

    return candidates.find((row) => {
      const text = helper.getRowTextValue(row);
      return text && isMergedText(plan, text);
    }) || candidates[0] || null;
  }


  async function restoreAfterMergeAction(plan, isCurrentSession) {
    const mergedRow = await helper.waitFor(() => {
      const updatedRows = helper.getTranscriptRows();
      const candidate = findMergedRow(plan, updatedRows);
      const settled = candidate && (
        updatedRows.length <= plan.expectedRowCount ||
        isMergedText(plan, helper.getRowTextValue(candidate)) ||
        !plan.adjacentRow.isConnected
      );
      return settled ? candidate : null;
    }, 1200, 40);

    // A task switch also disconnects the adjacent row; the transcript then belongs to another task.
    if (!isCurrentSession()) return true;
    const row = mergedRow || findMergedRow(plan, helper.getTranscriptRows());
    if (!row) {
      return false;
    }

    helper.setCurrentRow(row);
    const textarea = helper.getRowEditor(row);
    if (textarea && !textarea.readOnly) {
      const caret = Math.min(textarea.value.length, plan.caretOffset);
      helper.state.lastBlur = {
        row,
        selectionStart: caret,
        selectionEnd: caret,
        direction: 'none'
      };
      helper.state.blurRestorePending = true;
      // The native merge has already committed. Restore once; deferred focus
      // replays would steal a subsequent edit or Escape/Delete workflow.
      helper.focusRow(row, {
        activateRow: false,
        scroll: false,
        selectionStart: caret,
        selectionEnd: caret
      });
    }
    return true;
  }


  function getNativeRowActionPayload(row) {
    const rowIdentity = helper.getRowIdentity(row) || {};
    const timeRange = api.time.getRowTimeRange(row) || {};
    const startText = rowIdentity.startText || '';
    const endText = rowIdentity.endText || '';

    return {
      annotationId: typeof rowIdentity.annotationId === 'string' ? rowIdentity.annotationId : '',
      rowIdentity,
      speakerKey:
        (typeof rowIdentity.speakerKey === 'string' && rowIdentity.speakerKey) ||
        api.time.getRowSpeakerKeySafe(row),
      startText,
      endText,
      startSeconds: typeof timeRange.startSeconds === 'number' ? timeRange.startSeconds : parseTimeValue(startText),
      endSeconds: typeof timeRange.endSeconds === 'number' ? timeRange.endSeconds : parseTimeValue(endText)
    };
  }


  function runNativeRowAction(actionName, row, merge) {
    if (actionName === 'deleteSegment') {
      return helper.deleteSegmentWithNativeAction?.(getNativeRowActionPayload(row));
    }
    if (merge) {
      return helper.mergeSegmentWithNativeAction?.({ ...getNativeRowActionPayload(row), direction: merge.direction });
    }
    return null;
  }


  helper.runRowAction = async function runRowAction(actionName, options) {
    const settings = options || {};
    if (typeof helper.refreshEditorSnapshot === 'function') {
      await helper.refreshEditorSnapshot('row-action').catch(() => null);
    }

    const row = settings.row instanceof HTMLElement
      ? settings.row
      : getActionRow(helper, settings.allowFallback === true);
    if (!row) {
      return false;
    }

    const rows = helper.getTranscriptRows();
    const originalIndex = rows.indexOf(row);
    const merge = MERGE_ACTIONS.get(actionName);
    const mergePlan = merge ? getMergeActionPlan(merge.step, row, rows, originalIndex) : null;
    helper.setCurrentRow(row);
    const revision = helper.state.sessionLifecycleRevision;
    const isCurrentSession = () => revision === helper.state.sessionLifecycleRevision;

    const nativeResult = settings.preferNative === false ? null : await runNativeRowAction(actionName, row, merge);
    if (!nativeResult?.ok) {
      // The row menu is the same native command. Use it only when the bridge
      // refused before invoking one; an invoked or unanswered command may have run.
      if (nativeResult && nativeResult.commandInvoked !== false) return false;
      if (!(await clickMenuAction(actionName, row))) return false;
    }

    if (merge) {
      helper.analytics?.record(merge.event, { rowIndex: originalIndex, hasMergePlan: Boolean(mergePlan) });
    }
    if (mergePlan && await restoreAfterMergeAction(mergePlan, isCurrentSession)) {
      return true;
    }

    window.setTimeout(() => {
      if (!isCurrentSession()) return;
      const updatedRows = helper.getTranscriptRows();
      helper.setCurrentRow(
        updatedRows.length ? updatedRows[originalIndex >= 0 ? Math.min(originalIndex, updatedRows.length - 1) : 0] : null
      );
    }, 180);
    return true;
  };
}

export function createRowActionsFeature(): FeatureModule {
  return {
    id: 'row-actions',
    register(ctx) {
      if (typeof ctx.services.rows.getTranscriptRows !== 'function') {
        ctx.logger.warn('Row service is missing getTranscriptRows');
      }
    }
  };
}

export function registerRowActionInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled, isTypingInTextControl } = input;
  const consume = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  let acceptingWarnings = false;

  async function acceptAllWarnings() {
    const session = readNativeSessionState();
    if (!session) {
      showHelperNotice(WARNING_OUTCOME_NOTICES.changed);
      return;
    }
    if (session.readOnly) return;
    acceptingWarnings = true;
    try {
      if (typeof helper.acceptAllNativeWarnings !== 'function') {
        throw new Error('The native warning acknowledgement bridge is unavailable');
      }
      const result = await helper.acceptAllNativeWarnings({ reviewActionId: session.reviewActionId });
      if (!result) {
        // No answer from Helper's page bridge in time; nothing was confirmed.
        showHelperNotice('Couldn’t accept the warnings. Try again.');
        return;
      }
      if (!result.ok) {
        // 'busy': the run already in progress continues.
        if (result.outcome === 'busy') return;
        const notice = WARNING_OUTCOME_NOTICES[result.outcome];
        if (notice) {
          showHelperNotice(notice);
          return;
        }
        throw new Error(result.error || 'Native warning acknowledgement did not complete');
      }
    } catch (error) {
      reportCompatibilityFailure('Accept all warnings', errorMessage(error));
    } finally {
      acceptingWarnings = false;
    }
  }

  hooks.on('keydown', (event) => {
    if (!isFeatureEnabled('rowActions') ||
        !helper.runtime.isSessionInteractive() ||
        !matchesHelperShortcut(helper, 'warnings.acceptAll', event)) {
      return false;
    }
    if (event.isComposing || event.keyCode === 229) return false;
    consume(event);
    if (!event.repeat && !acceptingWarnings) {
      void acceptAllWarnings();
    }
    return true;
  }, 94);

  hooks.on('keydown', (event) => {
    if (!isFeatureEnabled('rowActions') || !matchesHelperShortcut(helper, 'row.delete', event) || isTypingInTextControl(event)) {
      return false;
    }
    const row = getActionRow(helper, false);
    if (!row) {
      return false;
    }
    consume(event);
    void helper.runRowAction('deleteSegment', { row, allowFallback: false });
    helper.analytics?.record('hotkey:delete', { key: 'D' });
    return true;
  }, 60);

  for (const [order, actionName, direction] of [[95, 'mergePrevious', 'previous'], [96, 'mergeNext', 'next']]) {
    hooks.on('keydown', (event) => {
      if (!isFeatureEnabled('rowActions') || !matchesHelperShortcut(helper, `row.${actionName}`, event)) {
        return false;
      }
      void helper.runRowAction(actionName);
      helper.analytics?.record('hotkey:merge', { direction });
      consume(event);
      return true;
    }, order);
  }

  hooks.on('capture', (event) => {
    if (!isFeatureEnabled('rowActions')) return false;
    const offset = matchesHelperShortcut(helper, 'row.next', event) ? 1 : matchesHelperShortcut(helper, 'row.previous', event) ? -1 : 0;
    if (!offset) return false;

    const handled = helper.moveFocus?.(offset);
    event.preventDefault();
    event.stopImmediatePropagation();
    if (handled) {
      helper.analytics?.record('hotkey:segment-nav', {
        direction: offset > 0 ? 'next' : 'previous',
        via: 'right-shift-arrow'
      });
    }
    return true;
  }, 30);
}
