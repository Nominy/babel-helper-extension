// @ts-nocheck
import { matchesHelperShortcut } from '../core/shortcuts';
import type { RowModules } from '../services/row-service';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';

export function registerFocusToggle(helper: any, api: Pick<RowModules, 'cursor' | 'time' | 'playback'>) {
  let escapePlaybackQueue = Promise.resolve();

  const rowIdOf = (row) => (row ? (helper.getRowIdentity(row)?.annotationId ?? null) : null);

  function focusAtCursor(row, offset) {
    const focused = helper.focusRow(row, {
      activateRow: false,
      scroll: false,
      selectionStart: offset,
      selectionEnd: offset,
      direction: 'none'
    });
    if (focused) api.cursor.scrollToCaret(row, offset);
    return focused;
  }

  function focusRowStart(row) {
    return helper.focusRow(row, { activateRow: false, cursor: 'start' });
  }

  function clearRestoreState() {
    helper.state.blurPlaybackTime = null;
    helper.state.restorePlaybackTime = null;
    helper.state.blurRestorePending = false;
  }

  // Records a focus restore and closes the analytics Escape cycle.
  function recordRestore(row, details, cycle, eventType = 'focus:restore-fallback') {
    if (!helper.analytics) return;
    const rowId = rowIdOf(row);
    helper.analytics.record(eventType, { rowId, ...details });
    helper.analytics.endEscCycle({ ...cycle, rowId });
  }


  helper.clearActiveFocus = function clearActiveFocus() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      return false;
    }

    if (helper.isEditable(active)) {
      active.blur();
    }

    if (document.activeElement === active) {
      document.body.setAttribute('tabindex', '-1');
      document.body.focus({
        preventScroll: true
      });
      document.body.removeAttribute('tabindex');
    }

    return document.activeElement !== active;
  };


  helper.toggleEditorFocus = function toggleEditorFocus() {
    const active = helper.getActiveRowEditor();
    if (active) {
      const row = active.row;
      if (row) {
        helper.setCurrentRow(row);
      }

      const { selectionStart, selectionEnd } = active;
      const textLength = (active.value || '').length;
      const rowId = rowIdOf(row);

      helper.state.lastBlur = {
        row: row || helper.getCurrentRow(),
        selectionStart,
        selectionEnd,
        direction: active.selectionDirection || 'none'
      };
      helper.state.blurRestorePending = true;

      // The native selection at blur owns the next playback floor. Input
      // listeners can lag it (or never run for a native selection command),
      // so a remembered numeric baseline must not override this snapshot.
      helper.state.cursorBaseline = selectionStart;

      const cleared = helper.clearActiveFocus();

      helper.analytics?.record('focus:blur', {
        rowId,
        cursorPos: selectionStart,
        selectionLength: selectionEnd - selectionStart,
        textLength,
        cursorBaseline: helper.state.cursorBaseline,
        cursorRatio: textLength > 0 ? Math.round((selectionStart / textLength) * 100) / 100 : null
      });

      return cleared;
    }

    if (!helper.state.blurRestorePending) {
      return false;
    }
    const remembered = helper.state.lastBlur;

    // Snapshot the visible ghost target before teardown, including a lane
    // selected with Tab rather than the originally blurred row.
    const preservedGhostTarget = api.cursor.getGhostCursorTarget();

    // Tear down the ghost cursor as soon as we begin restoring focus.
    api.cursor.stopGhostCursor();

    const currentRow = helper.getCurrentRow();
    if (!remembered) {
      const focused = preservedGhostTarget
        ? focusAtCursor(preservedGhostTarget.row, preservedGhostTarget.offset)
        : helper.focusRow(currentRow, { cursor: 'start' });
      if (focused) {
        helper.state.blurRestorePending = false;
        helper.analytics?.record('focus:restore-fallback', {
          reason: preservedGhostTarget ? 'ghost-cursor-no-remembered-blur' : 'no-remembered-blur'
        });
      }
      return focused;
    }

    const rememberedRow = remembered.row;
    const rowConnectivity = () => ({
      rememberedRowConnected: rememberedRow?.isConnected ?? false,
      currentRowConnected: currentRow?.isConnected ?? false
    });

    if (
      rememberedRow?.isConnected &&
      currentRow === rememberedRow &&
      (!preservedGhostTarget || preservedGhostTarget.row === rememberedRow)
    ) {
      const blurTime = helper.state.blurPlaybackTime;
      const restoreTime = helper.state.restorePlaybackTime;
      let { selectionStart, selectionEnd, direction } = remembered;
      let usedProportional = false;

      if (preservedGhostTarget) {
        selectionStart = selectionEnd = preservedGhostTarget.offset;
        direction = 'none';
        usedProportional = true;
      } else if (
        helper.config.features.proportionalCursorRestore &&
        Number.isFinite(blurTime) &&
        Number.isFinite(restoreTime) &&
        Math.abs(restoreTime - blurTime) >= api.cursor.PROPORTIONAL_MIN_DELTA_SECONDS
      ) {
        const timeRange = api.time.getRowTimeRange(rememberedRow);
        const text = helper.getRowEditor(rememberedRow)?.value || '';
        const baseline = typeof helper.state.cursorBaseline === 'number'
          ? helper.state.cursorBaseline
          : remembered.selectionStart;
        const result = timeRange && text
          ? api.cursor.computeRestoreOffset(text, timeRange, restoreTime, blurTime, baseline)
          : null;
        if (result) {
          selectionStart = selectionEnd = result.offset;
          direction = 'none';
          usedProportional = true;

          helper.analytics?.record('cursor:proportional-offset', {
            blurTime,
            restoreTime,
            playbackDelta: Math.round((restoreTime - blurTime) * 1000) / 1000,
            timeRange,
            textLength: text.length,
            baseline,
            rawOffset: result.offset,
            clamped: result.clamped,
            rememberedPos: remembered.selectionStart
          });
        }
      }

      helper.state.blurPlaybackTime = null;
      helper.state.restorePlaybackTime = null;

      // Update baseline to the restored position so the next Esc cycle
      // uses it as the floor. The user can further advance it by editing.
      helper.state.cursorBaseline = selectionStart;

      const focused = preservedGhostTarget
        ? focusAtCursor(rememberedRow, selectionStart)
        : helper.focusRow(rememberedRow, {
          activateRow: false,
          selectionStart,
          selectionEnd,
          direction
        });
      if (focused) {
        helper.state.blurRestorePending = false;
        recordRestore(
          rememberedRow,
          {
            cursorPos: selectionStart,
            proportional: usedProportional,
            sameRow: true,
            cursorBaseline: helper.state.cursorBaseline
          },
          { playbackTime: restoreTime, cursorPos: selectionStart, proportional: usedProportional },
          usedProportional ? 'focus:restore-proportional' : 'focus:restore'
        );
      }
      return focused;
    }

    if (preservedGhostTarget) {
      const { row, offset } = preservedGhostTarget;
      clearRestoreState();
      helper.state.cursorBaseline = offset;

      const focused = focusAtCursor(row, offset);
      if (focused) {
        recordRestore(
          row,
          { reason: 'ghost-cursor-target', cursorPos: offset, ...rowConnectivity() },
          { cursorPos: offset, proportional: true }
        );
      }
      return focused;
    }

    const fallbackRow =
      [currentRow, rememberedRow].find((row) => row?.isConnected) ||
      helper.getTranscriptRows()[0] ||
      null;
    if (!fallbackRow) {
      helper.analytics?.record('focus:restore-failed', { reason: 'no-fallback-row' });
      return false;
    }

    const focused = focusRowStart(fallbackRow);
    if (focused) {
      helper.state.blurRestorePending = false;
      recordRestore(
        fallbackRow,
        { reason: 'row-mismatch', ...rowConnectivity() },
        { cursorPos: 0, proportional: false }
      );
    }
    return focused;
  };


  helper.syncCurrentRowToPlayback = function syncCurrentRowToPlayback(playback) {
    if (document.hidden) return null;
    if (typeof helper.runtime?.isSessionInteractive === 'function' && !helper.runtime.isSessionInteractive()) {
      api.time.rememberPlaybackRow(null);
      return null;
    }
    const isCurrentPlayback = api.cursor.capturePlaybackGuard();
    if (api.cursor.isSourceSwitching() || helper.state.speakerSwitchPending) return null;
    if (!isCurrentPlayback() || !playback?.ok) return null;
    // The active ghost already owns this native sample's one row collection,
    // lane-locked current row and lastPlaybackRow update.
    if (playback.paused === false && helper.state.ghostCursorElement) {
      return { row: helper.state.ghostCursorRow, playback };
    }

    const playbackRow =
      typeof playback.currentTime === 'number' ? api.time.findRowByPlaybackTime(playback.currentTime) : null;
    const preferredRow = playbackRow || api.time.getLastPlaybackRow();

    if (playbackRow) {
      api.time.rememberPlaybackRow(playbackRow);
    }

    if (playback.paused !== false) {
      api.cursor.stopGhostCursor();
    } else if (preferredRow) {
      api.cursor.startGhostCursor(preferredRow);
    }

    if (!helper.getActiveRowEditor() && preferredRow) {
      helper.setCurrentRow(preferredRow);
    }

    return { row: preferredRow, playback };
  };


  function focusCurrentEditorForEscape(ghostTarget) {
    if (!ghostTarget && helper.state.blurRestorePending && helper.toggleEditorFocus()) {
      return true;
    }

    api.cursor.stopGhostCursor();

    if (ghostTarget) {
      const { row, offset } = ghostTarget;
      clearRestoreState();
      helper.state.cursorBaseline = offset;
      recordRestore(row, { reason: 'ghost-cursor-escape', cursorPos: offset }, { cursorPos: offset, proportional: true });
      return focusAtCursor(row, offset);
    }

    // toggleEditorFocus may have failed because the remembered row reference
    // went stale (e.g. Babel re-rendered rows while audio was playing).
    // Try to find the correct row by playback time and focus it with a
    // proportional cursor offset.
    const restoreTime = helper.state.restorePlaybackTime;
    const timeRow = Number.isFinite(restoreTime) ? api.time.findRowByPlaybackTime(restoreTime) : null;
    if (timeRow instanceof HTMLElement) {
      const timeRange = api.time.getRowTimeRange(timeRow);
      const text = helper.getRowEditor(timeRow)?.value || '';
      const baseline = typeof helper.state.cursorBaseline === 'number' ? helper.state.cursorBaseline : 0;
      const result = timeRange && text && helper.config.features.proportionalCursorRestore
        ? api.cursor.computeRestoreOffset(text, timeRange, restoreTime, helper.state.blurPlaybackTime, baseline)
        : null;
      clearRestoreState();

      if (result) {
        helper.state.cursorBaseline = result.offset;
        recordRestore(
          timeRow,
          { reason: 'time-lookup-proportional', cursorPos: result.offset, playbackTime: restoreTime, clamped: result.clamped },
          { playbackTime: restoreTime, cursorPos: result.offset, proportional: true }
        );
        return focusAtCursor(timeRow, result.offset);
      }

      // Fall back to start of the time-matched row
      recordRestore(
        timeRow,
        { reason: 'time-lookup-start', playbackTime: restoreTime },
        { playbackTime: restoreTime, cursorPos: 0, proportional: false }
      );
      return focusRowStart(timeRow);
    }

    const currentRow = helper.getCurrentRow();
    if (!(currentRow instanceof HTMLElement)) {
      helper.analytics?.record('focus:restore-failed', { reason: 'no-current-row-for-escape' });
      return false;
    }

    recordRestore(currentRow, { reason: 'current-row-fallback' }, { cursorPos: 0, proportional: false });
    return focusRowStart(currentRow);
  }


  helper.handleEscapeWorkflow = function handleEscapeWorkflow() {
    const href = window.location.href;
    const revision = helper.state.sessionLifecycleRevision;
    const reviewActionId = document.documentElement?.getAttribute('data-babel-review-action-id') || '';
    const isCurrentSession = () =>
      helper.runtime.isSessionInteractive() &&
      helper.isFeatureEnabled?.('focusToggle') !== false &&
      window.location.href === href && helper.state.sessionLifecycleRevision === revision &&
      (!reviewActionId || document.documentElement?.getAttribute('data-babel-review-action-id') === reviewActionId);

    helper.analytics?.record('hotkey:escape', {
      focused: Boolean(helper.getActiveRowEditor()),
      blurRestorePending: helper.state.blurRestorePending,
      hasLastBlur: Boolean(helper.state.lastBlur),
      cursorBaseline: helper.state.cursorBaseline
    });

    const task = async () => {
      // Only a listening skill guide hears why this Escape did nothing.
      const noop = (reason: 'stale') => {
        if (helper.skillEvents?.listening) helper.skillEvents.emit('skill:noop', { action: 'esc', reason });
      };
      if (!isCurrentSession()) return;
      const isCurrentPlayback = api.cursor.capturePlaybackGuard();
      const playback = await helper.getPlaybackState();
      if (!isCurrentSession() || !isCurrentPlayback()) return noop('stale');
      if (!playback?.ok) {
        helper.reportPlaybackFailure?.(playback);
        return;
      }
      const activeEditor = helper.getActiveRowEditor();
      const isPlaying = playback.paused === false;
      const currentTime = typeof playback.currentTime === 'number' ? playback.currentTime : null;
      // False once the native request fails or this Escape's session is gone.
      const setPaused = async (paused) => Boolean((await helper.setPlaybackPaused(paused))?.ok) && isCurrentSession();
      // Called only after setPaused succeeded for this Escape.
      const recordPlayback = (event, state) => {
        helper.analytics?.record(event, { via: `esc-state${state}`, playbackTime: currentTime });
        const skillEvents = helper.skillEvents;
        if (!skillEvents?.listening) return;
        if (event === 'playback:pause') {
          skillEvents.emit('focus:paused', { state, rowId: rowIdOf(helper.getActiveRowEditor()?.row) });
        } else {
          skillEvents.emit('focus:resumed', { state });
        }
      };

      helper.analytics?.record('esc:playback-query', {
        ok: playback.ok,
        paused: playback.paused,
        currentTime,
        source: playback.source
      });

      if (activeEditor && isPlaying) {
        // State 1: focused + playing -> pause only
        helper.analytics?.record('esc:state1:focused-playing', { playbackTime: currentTime });
        if (await setPaused(true)) recordPlayback('playback:pause', 1);
        else noop('stale');
        return;
      }

      if (isPlaying) {
        // State 2: unfocused + playing. Preserve the displayed caret before pause
        // notifications tear down the ghost. Restore only after playback has
        // stopped and still owns this task.
        // Between segments there is no ghost; return to where speech stopped instead. While
        // lanes remount neither exists: pause anyway and leave focus alone rather than guess a
        // stale or first row.
        const ghostTarget = api.cursor.getGhostCursorTarget(playback) ??
          (helper.config.features.proportionalCursorRestore ? api.cursor.getEscapeGapTarget(playback) : null);
        const restoreFocus = Boolean(ghostTarget) || !helper.config.features.proportionalCursorRestore;
        const activeElement = document.activeElement;
        const targetText = ghostTarget ? helper.getRowTextValue(ghostTarget.row) : null;
        helper.state.restorePlaybackTime = currentTime;
        // A successful pause retires the ghost, but must not retire this restore.
        const isCurrentRestore = api.cursor.capturePlaybackGuard({ includeCursor: false });

        if (helper.analytics) {
          const blurPlaybackTime = helper.state.blurPlaybackTime;
          helper.analytics.record('esc:state2:unfocused-playing', {
            playbackTime: currentTime,
            blurPlaybackTime,
            playbackDelta: currentTime != null && blurPlaybackTime != null
              ? Math.round((currentTime - blurPlaybackTime) * 1000) / 1000
              : null,
            rowId: rowIdOf(helper.state.lastBlur?.row),
            blurRestorePending: helper.state.blurRestorePending
          });
        }

        if (!(await setPaused(true)) || !isCurrentRestore() || document.activeElement !== activeElement) return noop('stale');
        if (ghostTarget && (!ghostTarget.row.isConnected ||
            helper.getRowTextValue(ghostTarget.row) !== targetText)) return noop('stale');
        if (restoreFocus) focusCurrentEditorForEscape(ghostTarget);
        else clearRestoreState();
        recordPlayback('playback:pause', 2);
        return;
      }

      if (activeEditor) {
        // State 3: focused + not playing -> blur + play
        const cursorPos = activeEditor.selectionStart;
        const textLength = (activeEditor.value || '').length;
        const rowId = rowIdOf(activeEditor.row);

        helper.toggleEditorFocus();
        helper.state.blurPlaybackTime = currentTime;

        if (helper.analytics) {
          helper.analytics.record('esc:state3:focused-notplaying', {
            playbackTime: currentTime,
            cursorPos,
            textLength,
            rowId,
            cursorBaseline: helper.state.cursorBaseline
          });
          helper.analytics.startEscCycle(3, { playbackTime: currentTime, rowId, cursorPos, textLength });
        }

        if (!(await setPaused(false))) return noop('stale');
        recordPlayback('playback:resume', 3);

        // Start the ghost cursor on the just-blurred row so the user sees
        // a live preview of where the cursor would land.
        const blurredRow = helper.state.lastBlur?.row;
        if (blurredRow) {
          api.cursor.startGhostCursor(blurredRow);
        }
        return;
      }

      // State 4: !focused && !isPlaying — bootstrap a synthetic blur so the
      // next Esc press (State 2) can restore focus with proportional cursor.

      // Find the row matching current playback position, falling back to
      // Babel-active row or the DOM/React-state active row.
      const bootstrapRow =
        (currentTime !== null && api.time.findRowByPlaybackTime(currentTime)) ||
        helper.findActiveRowByDomState() ||
        helper.findActiveRowByReactState() ||
        helper.getCurrentRow();

      if (helper.analytics) {
        const bootstrapRowId = rowIdOf(bootstrapRow);
        helper.analytics.record('esc:state4:unfocused-notplaying', {
          playbackTime: currentTime,
          bootstrapRowId,
          hasBootstrapRow: Boolean(bootstrapRow)
        });
        helper.analytics.startEscCycle(4, {
          playbackTime: currentTime,
          rowId: bootstrapRowId,
          cursorPos: 0,
          textLength: bootstrapRow ? (helper.getRowTextValue(bootstrapRow) || '').length : null
        });
      }

      if (bootstrapRow) {
        helper.state.lastBlur = {
          row: bootstrapRow,
          selectionStart: 0,
          selectionEnd: 0,
          direction: 'none',
          synthetic: true
        };
        helper.state.blurRestorePending = true;
        helper.state.cursorBaseline = 0;
        helper.state.blurPlaybackTime = currentTime;
        helper.setCurrentRow(bootstrapRow);
      }

      if (!(await setPaused(false))) return noop('stale');
      recordPlayback('playback:resume', 4);

      // Start the ghost cursor so the user sees a live preview of where
      // the cursor would land if they press Esc.
      if (bootstrapRow && helper.config.features.proportionalCursorRestore) {
        api.cursor.startGhostCursor(bootstrapRow);
      }
    };
    escapePlaybackQueue = escapePlaybackQueue.then(task, task);
    return true;
  };
}

export function registerFocusInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;

  hooks.on('keydown', (event) => {
    if (isFeatureEnabled('focusToggle') && matchesHelperShortcut(helper, 'focus.toggle', event)) {
      if (helper.handleEscapeWorkflow?.()) {
        event.preventDefault();
        event.stopPropagation();
      }
      return true;
    }
  }, 50);
}
