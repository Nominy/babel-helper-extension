// @ts-nocheck
import { parseTimeValue } from '../hooks/parsing';
import type { TimelineModules } from '../services/timeline-selection-service';
import { captureL0TaskGuard } from '../services/l0-timing-identity';

export function registerAudioTrim(helper: any, api: Pick<TimelineModules, 'loop' | 'site' | 'segmentation' | 'progress'>) {
  const AUDIO_TRIM_EPSILON_SECONDS = 0.0015;

  const AUDIO_TRIM_NEIGHBOR_GUARD_SECONDS = 0.01;

  // Inward trims pad the detected audio; outward passes walk to silence in fixed steps.
  const TRIM_SCAN = {
    container: 'trim-segment-audio',
    speaker: 'trim-segment-audio-for-speaker',
    extra: { paddingSeconds: 0.005 }
  };

  const EXTEND_SCAN = {
    container: 'extend-segment-audio-to-silence',
    speaker: 'extend-segment-audio-to-silence-for-speaker',
    extra: { stepSeconds: 0.05 }
  };


  function callAudioScan(operation, scope, entry, extra, options) {
    if (!entry) {
      return null;
    }

    const startSeconds = parseTimeValue(entry.startText);
    const endSeconds = parseTimeValue(entry.endText);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
      return null;
    }

    const threshold = Number(options?.amplitudeThreshold);
    return api.site.callSelectionBridge(operation, {
      ...scope,
      startSeconds,
      endSeconds,
      amplitudeThreshold: Number.isFinite(threshold) && threshold > 0
        ? threshold
        : api.segmentation.AUTO_SEGMENT_STRUCTURAL_SILENCE_THRESHOLD,
      ...extra
    });
  }


  /** Scans the target's own waveform host first, then the speaker lane. */
  async function requestAudioScan(scan, target, labels, speakerKey, options) {
    const hostMarker =
      target?.container instanceof HTMLElement && target.entry
        ? api.loop.ensureSelectionHostMarker(target.container)
        : null;
    const primary = hostMarker
      ? await callAudioScan(scan.container, { hostMarker }, target.entry, scan.extra, options)
      : null;
    if (primary?.ok) {
      return primary;
    }

    const fallbackEntry = target?.entry || (labels?.startText && labels.endText ? labels : null);
    const fallback = await callAudioScan(scan.speaker, { speakerKey }, fallbackEntry, scan.extra, options);
    return fallback || primary;
  }


  function requestTrimTargets(target, labels, speakerKey, options) {
    return requestAudioScan(TRIM_SCAN, target, labels, speakerKey, options);
  }


  async function moveSegmentBoundary(side, labels, speakerKey, targetSeconds, row) {
    if (!(row instanceof HTMLElement) || !row.isConnected) {
      return { ok: false, reason: 'stale-row' };
    }
    const rowIdentity = typeof helper.getRowIdentity === 'function' ? helper.getRowIdentity(row) : null;
    return helper.setSegmentBoundaryTime({
      side,
      startText: labels.startText,
      endText: labels.endText,
      startSeconds: parseTimeValue(labels.startText),
      endSeconds: parseTimeValue(labels.endText),
      speakerKey,
      targetSeconds,
      annotationId:
        rowIdentity && typeof rowIdentity.annotationId === 'string' ? rowIdentity.annotationId : '',
      rowIdentity
    });
  }


  function getCurrentMoveLabels(row, fallbackLabels) {
    return api.site.getRowTimeLabels(row) || fallbackLabels;
  }


  /** Clamps an outward edge move so it stops short of the nearest same-speaker neighbour. */
  function capOutwardBoundaryTarget(row, side, speakerKey, targetSeconds) {
    if (!Number.isFinite(targetSeconds) || !(row instanceof HTMLElement)) {
      return targetSeconds;
    }

    const targetSpeakerKey =
      (typeof speakerKey === 'string' && speakerKey) || helper.getRowSpeakerKey(row);
    if (!targetSpeakerKey) {
      return targetSeconds;
    }

    const sameSpeakerRows = helper
      .getTranscriptRows()
      .filter(
        (candidate) =>
          candidate instanceof HTMLElement &&
          candidate.isConnected &&
          helper.getRowSpeakerKey(candidate) === targetSpeakerKey
      );
    const rowIndex = sameSpeakerRows.indexOf(row);
    if (rowIndex < 0) {
      return targetSeconds;
    }

    const right = side === 'right';
    const step = right ? 1 : -1;
    for (let index = rowIndex + step; index >= 0 && index < sameSpeakerRows.length; index += step) {
      const range = api.site.getRowTimeRange(sameSpeakerRows[index]);
      const neighborEdge = range && (right ? range.startSeconds : range.endSeconds);
      if (Number.isFinite(neighborEdge)) {
        return right
          ? Math.min(targetSeconds, neighborEdge - AUDIO_TRIM_NEIGHBOR_GUARD_SECONDS)
          : Math.max(targetSeconds, neighborEdge + AUDIO_TRIM_NEIGHBOR_GUARD_SECONDS);
      }
    }

    return targetSeconds;
  }


  /**
   * Moves the right edge, then (while the task is current) the left edge. Each picker
   * returns the edge's target seconds, or null to leave it; the left picker runs after the
   * right move so it sees the row's updated range. `action` names failures (`right-trim-failed`).
   * `onMoved` receives each successful boundary move's native result.
   */
  async function moveRowEdges(row, speakerKey, labels, isCurrentTask, action, pickRight, pickLeft, onMoved) {
    const rightTarget = pickRight();
    if (rightTarget !== null) {
      const movedRight = await moveSegmentBoundary('right', labels, speakerKey, rightTarget, row);
      if (!movedRight || !movedRight.ok) {
        return { ok: false, reason: `right-${action}-failed` };
      }
      onMoved?.(movedRight);
      labels = getCurrentMoveLabels(row, labels);
      await helper.sleep(32);
    }

    if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };
    const leftTarget = pickLeft();
    if (leftTarget !== null) {
      const movedLeft = await moveSegmentBoundary('left', getCurrentMoveLabels(row, labels), speakerKey, leftTarget, row);
      if (!movedLeft || !movedLeft.ok) {
        return { ok: false, reason: `left-${action}-failed` };
      }
      onMoved?.(movedLeft);
    }

    const rightChanged = rightTarget !== null;
    const leftChanged = leftTarget !== null;
    return { ok: true, changed: leftChanged || rightChanged, leftChanged, rightChanged };
  }


  /** Applies a found-audio trim result, moving only edges that land strictly inside the row. */
  async function applyInwardTrimToRow(row, speakerKey, trimBridgeResult, onMoved) {
    const isCurrentTask = captureL0TaskGuard({ includeAudioVariant: true });
    const labels = api.site.getRowTimeLabels(row);
    const rowRange = api.site.getRowTimeRange(row);
    if (!labels || !rowRange) {
      return { ok: true, changed: false };
    }

    const inside = (seconds) =>
      Number.isFinite(seconds) &&
      seconds > rowRange.startSeconds + AUDIO_TRIM_EPSILON_SECONDS &&
      seconds < rowRange.endSeconds - AUDIO_TRIM_EPSILON_SECONDS
        ? seconds
        : null;
    return moveRowEdges(row, speakerKey, labels, isCurrentTask, 'trim',
      () => inside(Number(trimBridgeResult.targetEndSeconds)),
      () => inside(Number(trimBridgeResult.targetStartSeconds)), onMoved);
  }


  async function trimSegmentTarget(target, options) {
    const isCurrentTask = captureL0TaskGuard({ includeAudioVariant: true });
    if (!target || !target.entry) {
      return { ok: false, reason: 'missing-target' };
    }

    const speakerKey =
      typeof target.speakerKey === 'string'
        ? target.speakerKey
        : target.row instanceof HTMLElement
          ? helper.getRowSpeakerKey(target.row)
          : '';
    const entryStartSeconds = parseTimeValue(target.entry.startText);
    const entryEndSeconds = parseTimeValue(target.entry.endText);
    const row =
      api.site.findRowByTimeLabels(target.entry.startText, target.entry.endText, {
        speakerKey
      }) ||
      (Number.isFinite(entryStartSeconds) &&
        Number.isFinite(entryEndSeconds) &&
        entryEndSeconds > entryStartSeconds
        ? api.site.findRowByTimeRange(entryStartSeconds, entryEndSeconds, {
          speakerKey
        })
        : null) ||
      (target.row instanceof HTMLElement ? target.row : null);
    if (!(row instanceof HTMLElement)) {
      return { ok: false, reason: 'missing-row' };
    }

    let labels = api.site.getRowTimeLabels(row);
    const rowRange = api.site.getRowTimeRange(row);
    if (!labels || !rowRange) {
      return { ok: false, reason: 'missing-row-range' };
    }

    const liveEntry =
      target.container instanceof HTMLElement && target.container.isConnected
        ? api.site.findRegionEntryForRow(row, target.container)
        : null;
    const liveTarget = {
      ...target,
      row,
      entry: liveEntry || labels
    };
    if (helper.state.currentTimelineTarget && helper.state.currentTimelineTarget.row === row) {
      helper.state.currentTimelineTarget.startText = labels.startText;
      helper.state.currentTimelineTarget.endText = labels.endText;
    }

    const trimResult = await requestTrimTargets(liveTarget, labels, speakerKey, options);
    if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };
    if (!trimResult || !trimResult.ok) {
      return { ok: false, reason: 'bridge-failed', bridge: trimResult || null };
    }

    if (!trimResult.foundAudio) {
      return { ok: true, changed: false, reason: 'no-audio-above-threshold' };
    }

    const onMoved = options?.onBoundaryMoved;
    const inwardMove = await applyInwardTrimToRow(row, speakerKey, trimResult, onMoved);
    if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };
    if (!inwardMove.ok) {
      return { ok: false, reason: inwardMove.reason, bridge: trimResult };
    }

    const shouldExtendLeft = !inwardMove.leftChanged;
    const shouldExtendRight = !inwardMove.rightChanged;
    if (!shouldExtendLeft && !shouldExtendRight) {
      return { ok: true, changed: inwardMove.changed, trim: trimResult };
    }

    if (!api.site.isFeatureEnabled('audioTrimOutwardPass')) {
      return {
        ok: true,
        changed: inwardMove.changed,
        trim: trimResult,
        extend: { ok: false, reason: 'outward-pass-disabled' }
      };
    }

    labels = getCurrentMoveLabels(row, labels);
    liveTarget.entry = labels;
    const extendResult = await requestAudioScan(EXTEND_SCAN, liveTarget, labels, speakerKey, options);
    if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };
    if (!extendResult || !extendResult.ok) {
      return { ok: true, changed: inwardMove.changed, trim: trimResult, extend: extendResult || null };
    }

    const currentRightRange = api.site.getRowTimeRange(row) || rowRange;
    const outwardMove = await moveRowEdges(row, speakerKey, labels, isCurrentTask, 'extend',
      () => {
        const capped = capOutwardBoundaryTarget(row, 'right', speakerKey, Number(extendResult.targetEndSeconds));
        return shouldExtendRight &&
          Number.isFinite(capped) &&
          capped > currentRightRange.endSeconds + AUDIO_TRIM_EPSILON_SECONDS &&
          capped > currentRightRange.startSeconds + AUDIO_TRIM_EPSILON_SECONDS
          ? capped
          : null;
      },
      () => {
        const capped = capOutwardBoundaryTarget(row, 'left', speakerKey, Number(extendResult.targetStartSeconds));
        const currentLeftRange = api.site.getRowTimeRange(row) || currentRightRange;
        return shouldExtendLeft &&
          Number.isFinite(capped) &&
          capped < currentLeftRange.startSeconds - AUDIO_TRIM_EPSILON_SECONDS &&
          capped < currentLeftRange.endSeconds - AUDIO_TRIM_EPSILON_SECONDS
          ? capped
          : null;
      }, onMoved);
    if (!outwardMove.ok) {
      return outwardMove.reason === 'stale-task' ? outwardMove : { ...outwardMove, bridge: extendResult };
    }

    const changed = inwardMove.changed || outwardMove.changed;
    let finalTrimResult = null;
    if (changed) {
      await helper.sleep(32);
      finalTrimResult = await callAudioScan(
        TRIM_SCAN.speaker, { speakerKey }, api.site.getRowTimeLabels(row), TRIM_SCAN.extra, options);
      if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };
      if (finalTrimResult && finalTrimResult.ok && finalTrimResult.foundAudio) {
        const finalInwardMove = await applyInwardTrimToRow(row, speakerKey, finalTrimResult, onMoved);
        if (!finalInwardMove.ok) {
          return { ok: false, reason: finalInwardMove.reason, bridge: finalTrimResult };
        }
      }
    }

    return {
      ok: true,
      changed,
      trim: trimResult,
      extend: extendResult,
      finalTrim: finalTrimResult
    };
  }

  helper.trimCurrentSegmentToAudio = async function trimCurrentSegmentToAudio(options) {
    const target = api.site.findCurrentSegmentTarget();
    if (!target) {
      return { ok: false, reason: 'missing-current-segment' };
    }

    return trimSegmentTarget(target, options);
  };


  helper.trimAllSegmentsToAudio = async function trimAllSegmentsToAudio(options) {
    const isCurrentTask = captureL0TaskGuard({ includeAudioVariant: true });
    const progressLabel = (typeof options?.progressLabel === 'string' && options.progressLabel.trim()) || 'Trimming segments…';
    const progressPhase = typeof options?.progressPhase === 'string' ? options.progressPhase : '';
    const targets = api.site.collectAllSegmentTargets();
    if (!targets.length) {
      return { ok: false, reason: 'missing-segments', changedCount: 0 };
    }

    let changedCount = 0;
    const updateTrimProgress = (current) => {
      const progress = { label: progressLabel, current, total: targets.length, detail: `${current} / ${targets.length} segments` };
      if (progressPhase) {
        api.segmentation.updateAutoSegmentProgress({ phase: progressPhase, ...progress });
      } else {
        api.progress.updateLongTaskProgress(progress);
      }
    };
    updateTrimProgress(0);

    try {
      for (let index = 0; index < targets.length; index += 1) {
        if (!isCurrentTask()) return { ok: false, reason: 'stale-task', changedCount };
        updateTrimProgress(index);

        const result = await trimSegmentTarget(targets[index], options);
        if (!result.ok) {
          return { ok: false, reason: result.reason, changedCount };
        }
        if (result.changed) {
          changedCount += 1;
        }
        updateTrimProgress(index + 1);
        await helper.sleep(16);
      }

      return { ok: true, changedCount };
    } finally {
      if (!options?.keepProgress) {
        api.progress.dismissLongTaskProgress();
      }
    }
  };

  return { requestTrimTargets, trimSegmentTarget, capOutwardBoundaryTarget, AUDIO_TRIM_EPSILON_SECONDS, moveSegmentBoundary, getCurrentMoveLabels };
}
