// @ts-nocheck
import { BABEL_TRANSCRIPT_ROW_SELECTOR, BABEL_ROW_EDITOR_SELECTOR } from '../core/babel-editor-contract';
import { getEditorControlFromTarget } from '../site/editor-control';

export function registerPlaybackRowTracking(helper: any) {
  const isFeatureEnabled = (key) => helper.isFeatureEnabled?.(key) ?? true;
  let unsubscribePlayback = null;
  let trackingGeneration = 0;

  /** The transcript row (with an editor) an interactive-session event targets, if any. */
  function eventEditorRow(event) {
    if (!helper.runtime.isSessionInteractive() || !(event.target instanceof HTMLElement)) return null;
    const row = event.target.closest(BABEL_TRANSCRIPT_ROW_SELECTOR);
    return row && row.querySelector(helper.config.rowEditorSelector) ? row : null;
  }

  function handleRowFocusIn(event) {
    const row = eventEditorRow(event);
    if (!row) return;
    // Reset the cursor baseline when focus moves to a different row,
    // since the baseline is only meaningful within a single segment.
    const rowChanged = helper.state.currentRow && helper.state.currentRow !== row;
    if (rowChanged) helper.state.cursorBaseline = null;
    helper.setCurrentRow(row);
    helper.analytics?.record('row:focus-in', {
      rowId: typeof helper.getRowIdentity === 'function' ? (helper.getRowIdentity(row)?.annotationId ?? null) : null,
      rowChanged,
      isEditor: Boolean(getEditorControlFromTarget(event.target))
    });
  }

  function handleRowPointerDown(event) {
    const row = eventEditorRow(event);
    if (!row) return;
    const active = document.activeElement;
    if (event.button === 0 && active instanceof HTMLElement && active.isConnected &&
        active.matches(BABEL_ROW_EDITOR_SELECTOR) &&
        active.closest(BABEL_TRANSCRIPT_ROW_SELECTOR) !== row) {
      // Native onMouseDown activates the next turn before the browser's
      // default blur. Flush the still-mounted Slate editor first.
      active.blur();
    }
    helper.setCurrentRow(row);
  }

  /**
   * Update the cursor baseline when the user manually interacts with a
   * transcript editor. Covers typing (input), arrow keys / click
   * selection changes (keyup + pointerup) so that the proportional restore
   * system never drags the cursor backward past a position the user
   * intentionally placed it at.
   */
  function handleCursorBaselineUpdate(event) {
    const target = getEditorControlFromTarget(event.target);
    const pos = target?.selectionStart;
    if (typeof pos !== 'number') return;
    const prevBaseline = helper.state.cursorBaseline;
    helper.state.cursorBaseline = pos;
    if (!helper.analytics) return;
    const textLength = (target.value || '').length;
    if (event.type === 'input') {
      helper.analytics.recordTextEdit({ cursorPos: pos, textLength, prevBaseline });
    } else if (prevBaseline !== pos) {
      // Only log meaningful baseline changes (not every micro-movement)
      helper.analytics.record('cursor:baseline-update', { pos, prevBaseline, eventType: event.type, textLength });
    }
  }

  function handleTimestampWordSeekClick(event) {
    if (!helper.runtime.isSessionInteractive() || !isFeatureEnabled('rowActions') || !event.altKey ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
    const editor = getEditorControlFromTarget(event.target);
    if (!editor) return;
    // Native text and Slate handlers may play on mouseup.
    // Own the complete gesture before native approximate seeking can run.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    const row = editor.row;
    const offset = editor.getOffsetAtPoint(event.clientX, event.clientY);
    if (!(row instanceof HTMLElement) || typeof offset !== 'number' ||
        typeof helper.getL0TimestampForRowOffset !== 'function') return;
    const revision = helper.state.sessionLifecycleRevision;
    const isLive = () => editor.isConnected && editor.state &&
      revision === helper.state.sessionLifecycleRevision &&
      helper.runtime.isSessionInteractive() && isFeatureEnabled('rowActions');
    // Slate's pointer handlers still own the mounted editor for this event.
    // Activate/select only after the whole gesture has finished dispatching.
    queueMicrotask(() => {
      if (!isLive()) return;
      // The click was swallowed above; a listening guide hears that the word has no timing.
      const noTimings = () => {
        if (helper.skillEvents?.listening) helper.skillEvents.emit('skill:noop', { action: 'word-seek', reason: 'no-timings' });
      };
      let targetSeconds = helper.getL0TimestampForRowOffset(row, offset);
      if (!Number.isFinite(targetSeconds)) return noTimings();
      if (helper.getActiveRowEditor()?.row === row) {
        if (!editor.setSelectionRange(offset, offset)) return;
      } else if (!helper.focusRow(row, { selectionStart: offset, selectionEnd: offset, scroll: false })) {
        return;
      }
      helper.setCurrentRow(row);
      void helper.getPlaybackState()
        .then((playback) => {
          if (!isLive() || !Number.isFinite(playback?.currentTime) ||
              typeof helper.seekPlaybackBySeconds !== 'function') return false;
          targetSeconds = helper.getL0TimestampForRowOffset(row, offset);
          if (!Number.isFinite(targetSeconds)) {
            noTimings();
            return false;
          }
          return helper.seekPlaybackBySeconds(targetSeconds - playback.currentTime);
        })
        .then((seekResult) => {
          const rowId = helper.getRowIdentity(row)?.annotationId ?? null;
          if (seekResult !== false) helper.analytics?.record('playback:seek', {
            source: 'timestamp-word-alt-click',
            targetSeconds,
            rowId,
            characterOffset: offset
          });
          if (seekResult === true && rowId && helper.skillEvents?.listening) {
            helper.skillEvents.emit('playback:word-seek', { rowId, targetSeconds });
          }
        });
    });
  }

  function stopPlayback() {
    unsubscribePlayback?.();
    unsubscribePlayback = null;
    helper.stopGhostCursor?.();
  }

  function handlePlaybackSample(playback) {
    if (!helper.state.rowTrackingBound || document.hidden) return;
    if (playback?.fatal) {
      stopPlayback();
      return;
    }
    if (!helper.runtime.isSessionInteractive()) return;
    helper.perf?.count?.('playback.sync.tick');
    helper.syncCurrentRowToPlayback?.(playback);
  }

  const documentListeners = [
    ['focusin', handleRowFocusIn],
    ['pointerdown', handleRowPointerDown],
    ['input', handleCursorBaselineUpdate],
    ['keyup', handleCursorBaselineUpdate],
    ['pointerup', handleCursorBaselineUpdate],
    ['mousedown', handleTimestampWordSeekClick],
    ['mouseup', handleTimestampWordSeekClick],
    ['click', handleTimestampWordSeekClick]
  ] as const;

  helper.bindRowTracking = function bindRowTracking() {
    if (helper.state.rowTrackingBound) return;
    for (const [type, listener] of documentListeners) document.addEventListener(type, listener, true);
    helper.state.rowTrackingBound = true;
    const generation = ++trackingGeneration;
    try {
      if (typeof helper.subscribePlayback !== 'function') throw new Error('Native playback subscription is unavailable');
      unsubscribePlayback = helper.subscribePlayback(sample => {
        if (generation === trackingGeneration) handlePlaybackSample(sample);
      });
    } catch (error) {
      helper.reportPlaybackFailure?.({ reason: 'native-playback-subscription-failed', message: String(error) });
      helper.stopGhostCursor?.();
    }
    helper.perf?.count?.('row-tracking.bound');
  };

  helper.unbindRowTracking = function unbindRowTracking() {
    trackingGeneration += 1;
    stopPlayback();
    helper.state.ghostCursorLaneLock = null;
    helper.cancelSpeakerWorkflow?.();
    helper.invalidateRowTimeCache?.();
    helper.state.lastBlur = null;
    helper.state.blurRestorePending = false;
    helper.state.blurPlaybackTime = null;
    helper.state.restorePlaybackTime = null;
    helper.state.cursorBaseline = null;
    if (!helper.state.rowTrackingBound) return;
    for (const [type, listener] of documentListeners) document.removeEventListener(type, listener, true);
    helper.state.lastPlaybackRow = null;
    helper.state.lastPlaybackRowIdentity = null;
    helper.state.rowTrackingBound = false;
  };
}
