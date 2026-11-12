// @ts-nocheck
import { BABEL_TRANSCRIPT_ROW_SELECTOR, isBabelActiveRowClassList } from '../core/babel-editor-contract';
import { getEditorControl, getEditorControlFromTarget, readTurnState, readNativeRowIdentityIndex } from './editor-control';
import type { RowModules } from '../services/row-service';
import { getClassicTranscriptScrollTop, scrollTranscriptTo } from '../services/transcript-scroll';
import { revealTilingRow } from '../core/tiling-layout';
import { formatTimeLabel } from '../hooks/parsing';

export function createRowSiteApi(helper: any, api: Pick<RowModules, 'time'>) {

  let rows = [], byRow = new Map(), byAnnotation = new Map(), rowOrder = new Map();
  let dirty = true, revision = 0, publication = null, activeIds = new Set();
  let observer = null;

  const isVisibleRow = row => row instanceof HTMLElement &&
    !row.closest('[data-babel-tiling-pane]')?.hasAttribute('hidden');
  function invalidate() {
    dirty = true;
    revision++;
    helper.invalidateRowTimeCache?.();
  }

  function membershipChanged(mutations) {
    for (const mutation of mutations) {
      if (mutation.type === 'attributes') {
        if (byRow.has(mutation.target) || mutation.target.matches(BABEL_TRANSCRIPT_ROW_SELECTOR)) return true;
        continue;
      }
      for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
        if (node instanceof Element &&
            (node.matches(BABEL_TRANSCRIPT_ROW_SELECTOR) || node.querySelector(BABEL_TRANSCRIPT_ROW_SELECTOR))) return true;
      }
    }
    return false;
  }

  function onCommit(event) {
    let next;
    try { next = typeof event.detail === 'string' ? JSON.parse(event.detail) : event.detail; } catch { return; }
    if (!next || next.href !== document.location.href) return;
    const changed = !publication || next.generation !== publication.generation ||
      next.reviewActionId !== publication.reviewActionId || next.annotationRevision !== publication.annotationRevision;
    publication = next;
    activeIds = new Set(next.activeIds || []);
    if (changed) invalidate();
  }

  function onSessionChange() {
    publication = null;
    activeIds.clear();
    rows = [];
    byRow.clear();
    byAnnotation.clear();
    rowOrder.clear();
    invalidate();
  }

  const windowListeners = [
    ['babel-helper:native-editor-commit', onCommit],
    ['babel-helper:native-session-change', onSessionChange],
    ['babel-helper:native-route-change', onSessionChange]
  ];

  function observe() {
    if (observer) return;
    observer = new MutationObserver(mutations => {
      if (membershipChanged(mutations)) invalidate();
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-annotation-id', 'data-babel-classic-row']
    });
    for (const [type, listener] of windowListeners) window.addEventListener(type, listener);
  }

  function drainMembership() {
    observe();
    if (membershipChanged(observer.takeRecords())) invalidate();
  }

  function ensureIndex() {
    drainMembership();
    if (!dirty) return;
    helper.perf?.count?.('row.scan');
    rows = Array.from(document.querySelectorAll(BABEL_TRANSCRIPT_ROW_SELECTOR));
    const snapshot = readNativeRowIdentityIndex();
    publication = snapshot;
    activeIds = new Set(snapshot?.activeIds || []);
    byRow = new Map();
    byAnnotation = new Map();
    const identities = new Map((snapshot?.identities || []).map(identity => [identity.annotationId, identity]));
    if (rows.some(row => row.closest('[data-babel-tiling-pane]'))) {
      const nativeOrder = new Map((snapshot?.identities || []).map((identity, index) => [identity.annotationId, index]));
      rows.sort((left, right) => {
        const a = identities.get(left.dataset.annotationId), b = identities.get(right.dataset.annotationId);
        return (a?.startSeconds ?? Infinity) - (b?.startSeconds ?? Infinity) ||
          (a?.endSeconds ?? Infinity) - (b?.endSeconds ?? Infinity) ||
          (nativeOrder.get(left.dataset.annotationId) ?? Infinity) - (nativeOrder.get(right.dataset.annotationId) ?? Infinity);
      });
    }
    rowOrder = new Map(rows.map((row, index) => [row, index]));
    for (const row of rows) {
      const identity = identities.get(row.dataset.annotationId);
      if (!identity) continue;
      const speaker = row.querySelector('select[id^="speaker-"]');
      const processedRecordingId = identity.processedRecordingId || speaker?.value || null;
      const value = { ...identity, processedRecordingId,
        trackLabel: identity.trackLabel || speaker?.selectedOptions?.[0]?.textContent?.trim() || '',
        speakerKey: processedRecordingId || '', startText: formatTimeLabel(identity.startSeconds, 3),
        endText: formatTimeLabel(identity.endSeconds, 3) };
      byRow.set(row, value);
      byAnnotation.set(identity.annotationId, row);
    }
    helper.perf?.count?.('row-index.rebuild');
    dirty = false;
  }

  helper.getRowIndexRevision = function getRowIndexRevision() {
    drainMembership();
    return revision;
  };
  helper.disposeRowIndex = function disposeRowIndex() {
    observer?.disconnect();
    observer = null;
    for (const [type, listener] of windowListeners) window.removeEventListener(type, listener);
    onSessionChange();
  };

  helper.getTranscriptRows = function getTranscriptRows() {
    ensureIndex();
    return rows;
  };


  helper.getRowEditor = getEditorControl;


  helper.getRowTextValue = function getRowTextValue(row) {
    return row instanceof HTMLElement ? readTurnState(row)?.text ?? '' : '';
  };


  helper.getActiveRowEditor = function getActiveRowEditor() {
    return getEditorControlFromTarget(document.activeElement);
  };




  // Cached identities describe presentation only. EditorControl requests still
  // revalidate current task, source, permissions and native input ownership.
  helper.getRowIdentity = function getRowIdentity(row) {
    if (!(row instanceof HTMLElement) || !row.isConnected) return null;
    ensureIndex();
    const identity = byRow.get(row);
    if (!identity || identity.annotationId !== row.dataset.annotationId) return null;
    return { ...identity, isActive: activeIds.has(identity.annotationId),
      isEditing: publication?.editingId === identity.annotationId, readOnly: publication?.readOnly !== false };
  };


  helper.getRowSpeakerKey = function getRowSpeakerKey(row) {
    const identity = helper.getRowIdentity(row);
    return identity && typeof identity.speakerKey === 'string' ? identity.speakerKey : '';
  };


  helper.rowsShareSpeaker = function rowsShareSpeaker(leftRow, rightRow) {
    const leftKey = helper.getRowSpeakerKey(leftRow);
    const rightKey = helper.getRowSpeakerKey(rightRow);
    return Boolean(leftKey && rightKey && leftKey === rightKey);
  };


  helper.findAdjacentRowBySpeaker = function findAdjacentRowBySpeaker(row, offset) {
    if (!(row instanceof HTMLElement) || !offset) {
      return null;
    }

    const rows = helper.getTranscriptRows();
    const currentIndex = rows.indexOf(row);
    const speakerKey = helper.getRowSpeakerKey(row);
    if (currentIndex < 0 || !speakerKey) {
      return null;
    }

    const direction = offset < 0 ? -1 : 1;
    for (let index = currentIndex + direction; index >= 0 && index < rows.length; index += direction) {
      if (helper.getRowSpeakerKey(rows[index]) === speakerKey) {
        return rows[index];
      }
    }

    return null;
  };


  /** The earliest visible active row by `start` (constant without `byStart`), then transcript order. */
  function findFirstActiveRow(byStart) {
    ensureIndex();
    let first = null, firstStart = Infinity, firstOrder = Infinity;
    for (const id of activeIds) {
      const row = byAnnotation.get(id);
      if (!isVisibleRow(row) || !row.isConnected) continue;
      const start = byStart ? byRow.get(row)?.startSeconds ?? 0 : 0, order = rowOrder.get(row);
      if (start < firstStart || start === firstStart && order < firstOrder) {
        first = row;
        firstStart = start;
        firstOrder = order;
      }
    }
    return first;
  }


  helper.findActiveRowByReactState = function findActiveRowByReactState() {
    return findFirstActiveRow(false);
  };


  helper.findActiveRowByDomState = function findActiveRowByDomState() {
    return helper.getTranscriptRows().find(row => isVisibleRow(row) && isBabelActiveRowClassList(row.classList)) || null;
  };


  function adoptRow(row) {
    helper.setCurrentRow(row);
    return row;
  }

  /**
   * Focus, optionally the timeline target, the live ghost, the committed active
   * row, then the last playback row. `undefined` lets the caller fall back further.
   */
  function resolvePrimaryRow(includeTimelineTarget) {
    const active = document.activeElement;
    const activeRow = active instanceof HTMLElement ? active.closest(BABEL_TRANSCRIPT_ROW_SELECTOR) : null;
    if (isVisibleRow(activeRow)) return adoptRow(activeRow);

    if (includeTimelineTarget) {
      const timelineRow = helper.resolveTimelineSegmentTargetRow?.();
      if (isVisibleRow(timelineRow)) return adoptRow(timelineRow);
    }

    // The live ghost owns playback-time/lane selection, including gaps and
    // filtered remounts. A missing projection must not become a first-row guess.
    if (helper.state.ghostCursorElement) {
      const ghostRow = helper.getGhostCursorTarget?.()?.row;
      return isVisibleRow(ghostRow) && ghostRow.isConnected ? adoptRow(ghostRow) : null;
    }

    const snapshotRow = findFirstActiveRow(true);
    if (snapshotRow) return adoptRow(snapshotRow);

    const playbackRow = api.time.getLastPlaybackRow();
    return isVisibleRow(playbackRow) ? adoptRow(playbackRow) : undefined;
  }


  helper.rowMatchesIdentity = function rowMatchesIdentity(row, identity) {
    if (!(row instanceof HTMLElement) || !identity || typeof identity !== 'object') {
      return false;
    }

    const rowIdentity = helper.getRowIdentity(row);
    if (!rowIdentity || (identity.reviewActionId && identity.reviewActionId !== rowIdentity.reviewActionId)) {
      return false;
    }

    if (identity.annotationId && identity.annotationId === rowIdentity.annotationId) {
      return true;
    }

    // Without an annotation match, the same lane and either the same labels or no labels at all.
    return Boolean(
      identity.speakerKey &&
      identity.speakerKey === rowIdentity.speakerKey &&
      (identity.startText && identity.endText
        ? identity.startText === rowIdentity.startText && identity.endText === rowIdentity.endText
        : !identity.startText && !identity.endText)
    );
  };


  helper.findRowByIdentity = function findRowByIdentity(identity) {
    if (!identity || typeof identity !== 'object') {
      return null;
    }

    const rows = helper.getTranscriptRows();
    if (identity.annotationId) {
      const byId = byAnnotation.get(identity.annotationId);
      if (byId && (!identity.reviewActionId || identity.reviewActionId === byRow.get(byId)?.reviewActionId)) return byId;
    }

    if (identity.startText && identity.endText) {
      return rows.find((row) => {
        const rowIdentity = helper.getRowIdentity(row);
        return rowIdentity &&
          (!identity.reviewActionId || identity.reviewActionId === rowIdentity.reviewActionId) &&
          (!identity.speakerKey || !rowIdentity.speakerKey || rowIdentity.speakerKey === identity.speakerKey) &&
          rowIdentity.startText === identity.startText &&
          rowIdentity.endText === identity.endText;
      }) || null;
    }

    return null;
  };


  helper.getCurrentRow = function getCurrentRow(options) {
    const primaryRow = resolvePrimaryRow(false);
    if (primaryRow !== undefined) return primaryRow;

    // The committed index already excluded every visible active row, so only
    // Babel's active-row class can still name one here.
    const activeRowByDom = helper.findActiveRowByDomState();
    if (activeRowByDom) return adoptRow(activeRowByDom);

    const cachedRow = helper.state.currentRow;
    const cachedIdentity =
      helper.state.currentRowIdentity ||
      (cachedRow instanceof HTMLElement ? helper.getRowIdentity(cachedRow) : null);

    if (isVisibleRow(cachedRow) && cachedRow.isConnected) {
      if (!cachedIdentity || helper.rowMatchesIdentity(cachedRow, cachedIdentity)) {
        return cachedRow;
      }
    }

    if (cachedIdentity) {
      const resolved = helper.findRowByIdentity(cachedIdentity);
      if (isVisibleRow(resolved)) {
        helper.state.currentRow = resolved;
        helper.state.currentRowIdentity = helper.getRowIdentity(resolved);
        return resolved;
      }
    }

    return options?.allowFallback === false ? null : helper.getTranscriptRows().find(isVisibleRow) || null;
  };


  helper.getCurrentActionRow = function getCurrentActionRow(options) {
    const primaryRow = resolvePrimaryRow(true);
    if (primaryRow !== undefined) return primaryRow;

    const cachedRow = helper.state.currentRow;
    const cachedIdentity =
      helper.state.currentRowIdentity ||
      (cachedRow instanceof HTMLElement ? helper.getRowIdentity(cachedRow) : null);
    const resolvedCached = api.time.resolveConnectedRow(cachedRow, cachedIdentity);
    if (isVisibleRow(resolvedCached)) return adoptRow(resolvedCached);

    return options?.allowFallback === true ? helper.getCurrentRow({ allowFallback: true }) : null;
  };


  helper.setCurrentRow = function setCurrentRow(row) {
    if (row && row.isConnected) {
      helper.state.currentRow = row;
      helper.state.currentRowIdentity = helper.getRowIdentity(row);
    } else {
      helper.state.currentRow = null;
      helper.state.currentRowIdentity = null;
    }
  };


  helper.focusRow = function focusRow(row, options) {
    if (!row || !revealTilingRow(row)) {
      return false;
    }

    const editor = helper.getRowEditor(row);
    if (!editor || editor.readOnly) {
      return false;
    }

    helper.setCurrentRow(row);
    if (!editor.focus({ preventScroll: true, activateRow: options?.activateRow !== false })) return false;
    const start = typeof options?.selectionStart === 'number'
      ? options.selectionStart
      : options?.cursor === 'start' ? 0 : editor.value.length;
    const end = typeof options?.selectionEnd === 'number' ? options.selectionEnd : start;
    const direction = options?.direction || 'none';
    if (!editor.setSelectionRange(start, end, direction)) return false;
    if (!options || options.scroll !== false) {
      // Scroll only the transcript. Classic shares playback's row center,
      // revealing the actual caret instead when a row exceeds the viewport.
      const viewport = row.closest('[data-transcript-scroll]');
      const caret = viewport && editor.getCaretRect(direction === 'backward' ? start : end);
      if (caret) {
        if (row.hasAttribute('data-babel-classic-row')) {
          const target = getClassicTranscriptScrollTop(viewport, row, caret);
          if (target !== null) scrollTranscriptTo(viewport, target);
          return true;
        }
        const bounds = viewport.getBoundingClientRect();
        viewport.scrollTop += caret.top + caret.height / 2 -
          (bounds.top + viewport.clientTop + viewport.clientHeight / 2);
      }
    }
    return true;
  };


  /** Focuses the row `offset` rows away in the current pane; `edge` when there is no such row. */
  helper.moveFocus = function moveFocus(offset) {
    const currentRow = helper.getCurrentRow();
    const pane = currentRow?.closest('[data-babel-tiling-pane]');
    const rows = pane
      ? helper.getTranscriptRows().filter(row => row.closest('[data-babel-tiling-pane]') === pane)
      : helper.getTranscriptRows().filter(isVisibleRow);
    if (!rows.length) {
      return { moved: false, edge: false };
    }

    const currentIndex = rows.indexOf(currentRow);
    const baseIndex = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = Math.max(0, Math.min(rows.length - 1, baseIndex + offset));
    if (nextIndex === baseIndex && currentIndex >= 0) {
      return { moved: false, edge: true };
    }

    return { moved: helper.focusRow(rows[nextIndex], { cursor: 'start' }), edge: false };
  };

  return { dispose: helper.disposeRowIndex };
}
