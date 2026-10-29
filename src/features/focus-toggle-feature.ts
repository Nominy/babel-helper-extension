// @ts-nocheck
import { matchesShortcut } from '../core/shortcuts';
import type { FeatureModule } from '../core/types';
import type { RowModules } from '../services/row-service';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';

export function registerFocusToggle(helper: any, api: Pick<RowModules, 'cursor' | 'time' | 'playback'>) {
  let escapePlaybackQueue = Promise.resolve();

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

      const selStart = active.selectionStart;
      const selEnd = active.selectionEnd;
      const textLen = (active.value || '').length;
      const rowId = row ? (helper.getRowIdentity(row)?.annotationId ?? null) : null;

      helper.state.lastBlur = {
        row: row || helper.getCurrentRow(),
        selectionStart: selStart,
        selectionEnd: selEnd,
        direction: active.selectionDirection || 'none'
      };
      helper.state.blurRestorePending = true;

      // The native selection at blur owns the next playback floor. Input
      // listeners can lag it (or never run for a native selection command),
      // so a remembered numeric baseline must not override this snapshot.
      helper.state.cursorBaseline = selStart;

      const cleared = helper.clearActiveFocus();

      if (helper.analytics) {
        helper.analytics.record('focus:blur', {
          rowId,
          cursorPos: selStart,
          selectionLength: selEnd - selStart,
          textLength: textLen,
          cursorBaseline: helper.state.cursorBaseline,
          cursorRatio: textLen > 0 ? Math.round((selStart / textLen) * 100) / 100 : null
        });
      }

      return cleared;
    }

    const remembered = helper.state.lastBlur;
    if (!helper.state.blurRestorePending) {
      return false;
    }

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
        if (helper.analytics) {
          helper.analytics.record('focus:restore-fallback', {
            reason: preservedGhostTarget ? 'ghost-cursor-no-remembered-blur' : 'no-remembered-blur'
          });
        }
      }
      return focused;
    }

    const rememberedRow = remembered.row;
    const rememberedRowStillCurrent =
      rememberedRow &&
      rememberedRow.isConnected &&
      currentRow &&
      currentRow === rememberedRow &&
      (!preservedGhostTarget || preservedGhostTarget.row === rememberedRow);

    if (rememberedRowStillCurrent) {
      let selectionStart = remembered.selectionStart;
      let selectionEnd = remembered.selectionEnd;
      let direction = remembered.direction;
      let usedProportional = false;

      if (preservedGhostTarget && preservedGhostTarget.row === rememberedRow) {
        selectionStart = preservedGhostTarget.offset;
        selectionEnd = preservedGhostTarget.offset;
        direction = 'none';
        usedProportional = true;
      } else if (helper.config.features.proportionalCursorRestore) {
        const blurTime = helper.state.blurPlaybackTime;
        const restoreTime = helper.state.restorePlaybackTime;
        if (
          typeof blurTime === 'number' && Number.isFinite(blurTime) &&
          typeof restoreTime === 'number' && Number.isFinite(restoreTime) &&
          Math.abs(restoreTime - blurTime) >= api.cursor.PROPORTIONAL_MIN_DELTA_SECONDS
        ) {
          const timeRange = api.time.getRowTimeRange(rememberedRow);
          if (timeRange) {
            const textarea = helper.getRowEditor(rememberedRow);
            const text = textarea?.value || '';
            if (text.length > 0) {
              const baseline = typeof helper.state.cursorBaseline === 'number'
                ? helper.state.cursorBaseline
                : remembered.selectionStart;
              const result = api.cursor.computeRestoreOffset(text, timeRange, restoreTime, blurTime, baseline);
              if (result) {
                selectionStart = result.offset;
                selectionEnd = result.offset;
                direction = 'none';
                usedProportional = true;

                if (helper.analytics) {
                  helper.analytics.record('cursor:proportional-offset', {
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
            }
          }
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

        if (helper.analytics) {
          const rowId = helper.getRowIdentity(rememberedRow)?.annotationId ?? null;
          const eventType = usedProportional ? 'focus:restore-proportional' : 'focus:restore';
          helper.analytics.record(eventType, {
            rowId,
            cursorPos: selectionStart,
            proportional: usedProportional,
            sameRow: true,
            cursorBaseline: helper.state.cursorBaseline
          });
          helper.analytics.endEscCycle({
            playbackTime: helper.state.restorePlaybackTime,
            cursorPos: selectionStart,
            proportional: usedProportional,
            rowId
          });
        }
      }
      return focused;
    }

    if (preservedGhostTarget) {
      helper.state.blurPlaybackTime = null;
      helper.state.restorePlaybackTime = null;
      helper.state.blurRestorePending = false;
      helper.state.cursorBaseline = preservedGhostTarget.offset;

      const focused = focusAtCursor(preservedGhostTarget.row, preservedGhostTarget.offset);
      if (focused && helper.analytics) {
        const rowId = helper.getRowIdentity(preservedGhostTarget.row)?.annotationId ?? null;
        helper.analytics.record('focus:restore-fallback', {
          rowId,
          reason: 'ghost-cursor-target',
          cursorPos: preservedGhostTarget.offset,
          rememberedRowConnected: rememberedRow?.isConnected ?? false,
          currentRowConnected: currentRow?.isConnected ?? false
        });
        helper.analytics.endEscCycle({
          cursorPos: preservedGhostTarget.offset,
          proportional: true,
          rowId
        });
      }
      return focused;
    }

    const fallbackRow =
      (currentRow && currentRow.isConnected && currentRow) ||
      (rememberedRow && rememberedRow.isConnected && rememberedRow) ||
      helper.getTranscriptRows()[0] ||
      null;
    if (!fallbackRow) {
      if (helper.analytics) {
        helper.analytics.record('focus:restore-failed', { reason: 'no-fallback-row' });
      }
      return false;
    }

    const focused = helper.focusRow(fallbackRow, {
      activateRow: false,
      cursor: 'start'
    });
    if (focused) {
      helper.state.blurRestorePending = false;
      if (helper.analytics) {
        const rowId = helper.getRowIdentity(fallbackRow)?.annotationId ?? null;
        helper.analytics.record('focus:restore-fallback', {
          rowId,
          reason: 'row-mismatch',
          rememberedRowConnected: rememberedRow?.isConnected ?? false,
          currentRowConnected: currentRow?.isConnected ?? false
        });
        helper.analytics.endEscCycle({
          cursorPos: 0,
          proportional: false,
          rowId
        });
      }
    }
    return focused;
  };


  function queueEscapePlaybackTask(task) {
    escapePlaybackQueue = escapePlaybackQueue.then(task, task);
    return escapePlaybackQueue;
  }


  helper.syncCurrentRowToPlayback = function syncCurrentRowToPlayback(playback) {
    if (document.hidden) return null;
    if (
      helper.runtime &&
      typeof helper.runtime.isSessionInteractive === 'function' &&
      !helper.runtime.isSessionInteractive()
    ) {
      api.time.rememberPlaybackRow(null);
      return null;
    }
    const isCurrentPlayback = api.cursor.capturePlaybackGuard();
    if (api.cursor.isSourceSwitching() || helper.state.speakerSwitchPending) return null;

    if (document.hidden || !isCurrentPlayback()) return null;
    if (!playback || !playback.ok) return null;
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

    if (playback.paused === false && preferredRow && !helper.state.ghostCursorElement) {
      api.cursor.startGhostCursor(preferredRow);
    } else if (playback.paused !== false && !api.cursor.isSourceSwitching()) {
      api.cursor.stopGhostCursor();
    }

    if (!helper.getActiveRowEditor() && preferredRow) {
      helper.setCurrentRow(preferredRow);
    }

    return {
      row: preferredRow,
      playback
    };
  };


  function focusCurrentEditorForEscape(ghostTarget) {
    if (!ghostTarget && helper.state.blurRestorePending && helper.toggleEditorFocus()) {
      return true;
    }

    api.cursor.stopGhostCursor();

    if (ghostTarget) {
      helper.state.blurPlaybackTime = null;
      helper.state.restorePlaybackTime = null;
      helper.state.blurRestorePending = false;
      helper.state.cursorBaseline = ghostTarget.offset;

      if (helper.analytics) {
        const rowId = helper.getRowIdentity(ghostTarget.row)?.annotationId ?? null;
        helper.analytics.record('focus:restore-fallback', {
          reason: 'ghost-cursor-escape',
          rowId,
          cursorPos: ghostTarget.offset
        });
        helper.analytics.endEscCycle({
          cursorPos: ghostTarget.offset,
          proportional: true,
          rowId
        });
      }

      return focusAtCursor(ghostTarget.row, ghostTarget.offset);
    }

    // toggleEditorFocus may have failed because the remembered row reference
    // went stale (e.g. Babel re-rendered rows while audio was playing).
    // Try to find the correct row by playback time and focus it with a
    // proportional cursor offset.
    const restoreTime = helper.state.restorePlaybackTime;
    if (typeof restoreTime === 'number' && Number.isFinite(restoreTime)) {
      const timeRow = api.time.findRowByPlaybackTime(restoreTime);
      if (timeRow instanceof HTMLElement) {
        const timeRange = api.time.getRowTimeRange(timeRow);
        const textarea = helper.getRowEditor(timeRow);
        if (timeRange && textarea) {
          const text = textarea.value || '';
          if (text.length > 0 && helper.config.features.proportionalCursorRestore) {
            const blurTime = helper.state.blurPlaybackTime;
            const baseline = typeof helper.state.cursorBaseline === 'number'
              ? helper.state.cursorBaseline : 0;
            const result = api.cursor.computeRestoreOffset(text, timeRange, restoreTime, blurTime, baseline);

            helper.state.blurPlaybackTime = null;
            helper.state.restorePlaybackTime = null;
            helper.state.blurRestorePending = false;

            if (result) {
              helper.state.cursorBaseline = result.offset;

              if (helper.analytics) {
                const rowId = helper.getRowIdentity(timeRow)?.annotationId ?? null;
                helper.analytics.record('focus:restore-fallback', {
                  reason: 'time-lookup-proportional',
                  rowId,
                  cursorPos: result.offset,
                  playbackTime: restoreTime,
                  clamped: result.clamped
                });
                helper.analytics.endEscCycle({
                  playbackTime: restoreTime,
                  cursorPos: result.offset,
                  proportional: true,
                  rowId
                });
              }

              return focusAtCursor(timeRow, result.offset);
            }
          }
        }

        // Fall back to start of the time-matched row
        helper.state.blurPlaybackTime = null;
        helper.state.restorePlaybackTime = null;
        helper.state.blurRestorePending = false;

        if (helper.analytics) {
          const rowId = helper.getRowIdentity(timeRow)?.annotationId ?? null;
          helper.analytics.record('focus:restore-fallback', {
            reason: 'time-lookup-start',
            rowId,
            playbackTime: restoreTime
          });
          helper.analytics.endEscCycle({
            playbackTime: restoreTime,
            cursorPos: 0,
            proportional: false,
            rowId
          });
        }

        return helper.focusRow(timeRow, {
          activateRow: false,
          cursor: 'start'
        });
      }
    }

    const currentRow = helper.getCurrentRow();
    if (!(currentRow instanceof HTMLElement)) {
      if (helper.analytics) {
        helper.analytics.record('focus:restore-failed', { reason: 'no-current-row-for-escape' });
      }
      return false;
    }

    if (helper.analytics) {
      const rowId = helper.getRowIdentity(currentRow)?.annotationId ?? null;
      helper.analytics.record('focus:restore-fallback', {
        reason: 'current-row-fallback',
        rowId
      });
      helper.analytics.endEscCycle({
        cursorPos: 0,
        proportional: false,
        rowId
      });
    }

    return helper.focusRow(currentRow, {
      activateRow: false,
      cursor: 'start'
    });
  }


  helper.handleEscapeWorkflow = function handleEscapeWorkflow() {
    const focused = Boolean(helper.getActiveRowEditor());
    const href = window.location.href;
    const revision = helper.state.sessionLifecycleRevision;
    const reviewActionId = document.documentElement?.getAttribute('data-babel-review-action-id') || '';
    const isCurrentSession = () =>
      helper.runtime.isSessionInteractive() &&
      helper.isFeatureEnabled?.('focusToggle') !== false &&
      window.location.href === href && helper.state.sessionLifecycleRevision === revision &&
      (!reviewActionId || document.documentElement?.getAttribute('data-babel-review-action-id') === reviewActionId);

    if (helper.analytics) {
      helper.analytics.record('hotkey:escape', {
        focused,
        blurRestorePending: helper.state.blurRestorePending,
        hasLastBlur: Boolean(helper.state.lastBlur),
        cursorBaseline: helper.state.cursorBaseline
      });
    }

    void queueEscapePlaybackTask(async () => {
      if (!isCurrentSession()) return;
      const isCurrentPlayback = api.cursor.capturePlaybackGuard();
      const playback = await helper.getPlaybackState();
      if (!isCurrentSession() || !isCurrentPlayback()) return;
      if (!playback?.ok) {
        helper.reportPlaybackFailure?.(playback);
        return;
      }
      const focused = Boolean(helper.getActiveRowEditor());
      const isPlaying = Boolean(playback && playback.ok && playback.paused === false);
      const currentTime = playback && typeof playback.currentTime === 'number' ? playback.currentTime : null;

      if (helper.analytics) {
        helper.analytics.record('esc:playback-query', {
          ok: playback?.ok,
          paused: playback?.paused,
          currentTime,
          source: playback?.source
        });
      }

      if (focused && isPlaying) {
        // State 1: focused + playing -> pause only
        if (helper.analytics) {
          helper.analytics.record('esc:state1:focused-playing', {
            playbackTime: currentTime
          });
        }
        if (!(await helper.setPlaybackPaused(true))?.ok) return;
        if (!isCurrentSession()) return;
        if (helper.analytics) {
          helper.analytics.record('playback:pause', { via: 'esc-state1', playbackTime: currentTime });
        }
        return;
      }

      if (!focused && isPlaying) {
        // Preserve the displayed caret before pause notifications tear down the
        // ghost. Restore only after playback has stopped and still owns this task.
        const ghostTarget = api.cursor.getGhostCursorTarget(playback);
        // No committed target yet: keep listening rather than restoring a
        // remembered/first row and forcing another Escape cycle to recover.
        if (helper.config.features.proportionalCursorRestore && !ghostTarget) return;
        const activeElement = document.activeElement;
        const targetText = ghostTarget ? helper.getRowTextValue(ghostTarget.row) : null;
        helper.state.restorePlaybackTime = currentTime;
        // A successful pause retires the ghost, but must not retire this restore.
        const isCurrentRestore = api.cursor.capturePlaybackGuard({ includeCursor: false });

        if (helper.analytics) {
          const rowId = helper.state.lastBlur?.row
            ? (helper.getRowIdentity(helper.state.lastBlur.row)?.annotationId ?? null)
            : null;
          helper.analytics.record('esc:state2:unfocused-playing', {
            playbackTime: currentTime,
            blurPlaybackTime: helper.state.blurPlaybackTime,
            playbackDelta: currentTime != null && helper.state.blurPlaybackTime != null
              ? Math.round((currentTime - helper.state.blurPlaybackTime) * 1000) / 1000
              : null,
            rowId,
            blurRestorePending: helper.state.blurRestorePending
          });
        }

        if (!(await helper.setPlaybackPaused(true))?.ok) return;
        if (!isCurrentSession() || !isCurrentRestore() || document.activeElement !== activeElement) return;
        if (ghostTarget && (!ghostTarget.row.isConnected ||
            helper.getRowTextValue(ghostTarget.row) !== targetText)) return;
        focusCurrentEditorForEscape(ghostTarget);
        if (helper.analytics) {
          helper.analytics.record('playback:pause', { via: 'esc-state2', playbackTime: currentTime });
        }
        return;
      }

      if (focused && !isPlaying) {
        // State 3: focused + not playing -> blur + play
        const activeTextarea = helper.getActiveRowEditor();
        const cursorPos = activeTextarea ? activeTextarea.selectionStart : null;
        const textLen = activeTextarea ? (activeTextarea.value || '').length : null;
        const row = activeTextarea?.row || null;
        const rowId = row ? (helper.getRowIdentity(row)?.annotationId ?? null) : null;

        helper.toggleEditorFocus();
        helper.state.blurPlaybackTime =
          playback && typeof playback.currentTime === 'number' ? playback.currentTime : null;

        if (helper.analytics) {
          helper.analytics.record('esc:state3:focused-notplaying', {
            playbackTime: currentTime,
            cursorPos,
            textLength: textLen,
            rowId,
            cursorBaseline: helper.state.cursorBaseline
          });
          helper.analytics.startEscCycle(3, {
            playbackTime: currentTime,
            rowId,
            cursorPos,
            textLength: textLen
          });
        }

        if (!(await helper.setPlaybackPaused(false))?.ok) return;
        if (!isCurrentSession()) return;
        if (helper.analytics) {
          helper.analytics.record('playback:resume', { via: 'esc-state3', playbackTime: currentTime });
        }

        // Start the ghost cursor on the just-blurred row so the user sees
        // a live preview of where the cursor would land.
        const blurredRow = helper.state.lastBlur && helper.state.lastBlur.row;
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
        (typeof currentTime === 'number' && api.time.findRowByPlaybackTime(currentTime)) ||
        helper.findActiveRowByDomState() ||
        helper.findActiveRowByReactState() ||
        helper.getCurrentRow();

      const bootstrapRowId = bootstrapRow ? (helper.getRowIdentity(bootstrapRow)?.annotationId ?? null) : null;

      if (helper.analytics) {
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
        helper.state.blurPlaybackTime =
          typeof currentTime === 'number' ? currentTime : null;
        helper.setCurrentRow(bootstrapRow);
      }

      if (!(await helper.setPlaybackPaused(false))?.ok) return;
      if (!isCurrentSession()) return;
      if (helper.analytics) {
        helper.analytics.record('playback:resume', { via: 'esc-state4', playbackTime: currentTime });
      }

      // Start the ghost cursor so the user sees a live preview of where
      // the cursor would land if they press Esc.
      if (bootstrapRow && helper.config.features.proportionalCursorRestore) {
        api.cursor.startGhostCursor(bootstrapRow);
      }
    });
    return true;
  };

  return {};
}

export function createFocusToggleFeature(): FeatureModule {
  return {
    id: 'focus-toggle'
  };
}

export function registerFocusInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled, isTypingInTextControl } = input;

  hooks.on('keydown', (event) => {
    if (isFeatureEnabled('focusToggle') && matchesShortcut(helper.config?.shortcuts, 'focus.toggle', event, helper.state?.rightShiftPressed)) {
      if (typeof helper.handleEscapeWorkflow === 'function' && helper.handleEscapeWorkflow()) {
        event.preventDefault();
        event.stopPropagation();
      }
      return true;
    }
  }, 50);
}
