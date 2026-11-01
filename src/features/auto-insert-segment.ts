// @ts-nocheck
import type { TimelineModules } from '../services/timeline-selection-service';
import { captureL0TaskGuard } from '../services/l0-timing-identity';
import { phasedFraction } from '../core/overall-progress';

export function registerAutoInsertSegment(helper: any, api: Pick<TimelineModules, 'segmentation' | 'site' | 'loop' | 'progress' | 'trim'>) {
  const MERGE_WINDOW_SECONDS = 1;
  // One bar: finding speech, then adding segments. Per lane, finding speech is one audio
  // analysis request; adding is a native create plus a trim (its own analysis requests and
  // boundary moves) and a merge, so it weighs about three scans.
  const PROGRESS_WEIGHTS = [1, 3];

  helper.state.autoInsertSegmentHotkeyHandledAt = 0;

  const getRowIdentity = (row) => helper.getRowIdentity?.(row) ?? null;

  function reportProgress(phase, completed, total, detail) {
    api.progress.updateLongTaskProgress({
      label: 'Adding segment…',
      percent: phasedFraction(PROGRESS_WEIGHTS, phase, completed, total) * 100,
      detail
    });
  }

  async function collectLaneTargets() {
    const candidates = [];
    for (const container of api.site.discoverWaveformContainers()) {
      if (!(container instanceof HTMLElement) || !(api.site.getWaveformHostFromContainer(container) instanceof HTMLElement)) {
        continue;
      }
      const hostMarker = api.loop.ensureSelectionHostMarker(container);
      if (hostMarker) candidates.push({ container, hostMarker });
    }
    if (!candidates.length) return [];

    const bridgeResult = await api.site.callSelectionBridge('resolve-visible-lane-targets', {
      lanes: candidates.map(({ hostMarker }, index) => ({ index, hostMarker }))
    });
    const resolvedByMarker = new Map();
    for (const lane of Array.isArray(bridgeResult?.targets) ? bridgeResult.targets : []) {
      if (lane && typeof lane.hostMarker === 'string' && lane.hostMarker) resolvedByMarker.set(lane.hostMarker, lane);
    }

    const targets = [];
    const seen = new Set();
    for (const { container, hostMarker } of candidates) {
      const lane = resolvedByMarker.get(hostMarker) || {};
      const trackId = typeof lane.processedRecordingId === 'string' ? lane.processedRecordingId : '';
      // `ok` already requires the MAIN bridge to see the lane as visible (resolveVisibleLaneTargets).
      if (!trackId || lane.ok === false || lane.hasWave !== true || seen.has(trackId)) continue;
      seen.add(trackId);
      const speakerKey =
        (typeof lane.speakerKey === 'string' && lane.speakerKey) ||
        (typeof lane.trackLabel === 'string' && lane.trackLabel) ||
        trackId;
      targets.push({ container, hostMarker, trackId, speakerKey });
    }
    return targets;
  }

  // A successful native create always returns the committed row's annotation
  // ID. Never substitute a neighboring row with matching labels or times.
  function findCreatedRow(target, createResult) {
    const verification = createResult.verification || createResult;
    const row = helper.findRowByIdentity?.({
      annotationId: verification.annotationId,
      reviewActionId: verification.reviewActionId,
      processedRecordingId: verification.processedRecordingId || target.trackId
    });
    return row instanceof HTMLElement && row.isConnected ? row : null;
  }

  function buildTrimTarget(target, createResult) {
    const row = findCreatedRow(target, createResult);
    const labels = row && api.site.getRowTimeLabels(row);
    if (!labels || !labels.startText || !labels.endText) {
      return null;
    }

    const speakerKey = helper.getRowSpeakerKey(row);
    const entry = { startText: labels.startText, endText: labels.endText };
    api.site.rememberTimelineSegmentTarget(row, target.container, entry, speakerKey);
    return { row, rowIdentity: getRowIdentity(row), speakerKey, container: target.container, entry };
  }

  async function mergeAdjacent(row, direction) {
    const current = api.segmentation.getAutoSegmentRowActionSnapshot(row);
    const sameSpeakerRows = !current?.speakerKey ? [] : helper
      .getTranscriptRows()
      .map((candidateRow) => api.segmentation.getAutoSegmentRowActionSnapshot(candidateRow))
      .filter((candidate) => candidate && candidate.speakerKey === current.speakerKey)
      .sort((left, right) => left.startSeconds - right.startSeconds);
    const currentIndex = sameSpeakerRows.findIndex((candidate) => candidate.row === current.row);
    const neighbor = currentIndex < 0 ? null : sameSpeakerRows[currentIndex + (direction === 'above' ? -1 : 1)];
    const gapSeconds = !neighbor ? Infinity : direction === 'above'
      ? current.startSeconds - neighbor.endSeconds
      : neighbor.startSeconds - current.endSeconds;
    if (!Number.isFinite(gapSeconds) || gapSeconds > MERGE_WINDOW_SECONDS) {
      return { ok: true, changed: false, direction, reason: 'no-adjacent-segment' };
    }

    const neighborText = helper.getRowTextValue(neighbor.row) || '';
    const merge = await helper.mergeSegmentWithNativeAction({
      direction,
      annotationId: current.annotationId,
      rowIdentity: current.rowIdentity,
      startText: current.startText,
      endText: current.endText,
      startSeconds: current.startSeconds,
      endSeconds: current.endSeconds,
      speakerKey: current.speakerKey
    });
    if (!merge || !merge.ok) {
      return { ok: false, changed: false, direction, gapSeconds, merge: merge || null };
    }

    await helper.sleep(api.segmentation.AUTO_SEGMENT_SPLIT_SETTLE_MS);
    const mergedRow = api.site.findRowByTimeRange(
      Math.min(neighbor.startSeconds, current.startSeconds),
      Math.max(neighbor.endSeconds, current.endSeconds),
      { speakerKey: current.speakerKey }
    );
    return {
      ok: true,
      changed: true,
      direction,
      gapSeconds,
      merge,
      neighborTextLength: neighborText.length,
      row: mergedRow instanceof HTMLElement ? mergedRow : row
    };
  }

  // Returns the merged row for focusing; `results` are already serializable, or null once the task changed.
  async function mergeAdjacentRows(row, isCurrentTask) {
    if (typeof helper.mergeSegmentWithNativeAction !== 'function') {
      return { ok: false, changed: false, reason: 'missing-merge-action', mergeCount: 0 };
    }

    const { row: leftRow, ...left } = await mergeAdjacent(row, 'above');
    // The merged row is looked up in the live transcript, which may already belong to another task.
    if (!isCurrentTask()) return null;
    const { row: rightRow, ...right } = await mergeAdjacent(leftRow || row, 'below');
    const finalRow = rightRow || leftRow || row;
    return {
      ok: left.ok && right.ok,
      changed: left.changed || right.changed,
      mergeCount: Number(left.changed) + Number(right.changed),
      // Above-merge puts the new text after the neighbor's; a below-merge only appends.
      caretPosition: !left.changed ? 'start' : right.changed ? 'offset' : 'end',
      caretOffset: left.changed ? left.neighborTextLength : 0,
      row: finalRow,
      rowIdentity: getRowIdentity(finalRow),
      results: [left, right]
    };
  }

  function focusResultRow(fallbackRow, mergeResult, target) {
    const byIdentity = mergeResult?.rowIdentity && typeof mergeResult.rowIdentity === 'object'
      ? helper.findRowByIdentity?.(mergeResult.rowIdentity)
      : null;
    const row = byIdentity instanceof HTMLElement ? byIdentity
      : mergeResult?.row instanceof HTMLElement && mergeResult.row.isConnected ? mergeResult.row
        : fallbackRow;
    if (!(row instanceof HTMLElement) || !row.isConnected || typeof helper.focusRow !== 'function') {
      return { ok: false, reason: 'missing-row' };
    }

    const labels = api.site.getRowTimeLabels(row);
    if (labels) api.site.rememberTimelineSegmentTarget(row, target.container, labels, helper.getRowSpeakerKey(row));
    const textLength = (helper.getRowEditor(row)?.value || '').length;
    const caretOffset = mergeResult?.caretPosition === 'end' ? textLength
      : mergeResult?.caretPosition === 'offset' ? api.site.clamp(mergeResult.caretOffset, 0, textLength)
        : 0;
    const focused = helper.focusRow(row, { activateRow: true, selectionStart: caretOffset, selectionEnd: caretOffset });
    return { ok: Boolean(focused), caretOffset, rowIdentity: getRowIdentity(row) };
  }

  helper.autoInsertSegmentAtCaret = async function autoInsertSegmentAtCaret() {
    if (helper.state.autoSegmentationPending) {
      return { ok: false, reason: 'auto-segmentation-pending', createCount: 0 };
    }

    if (typeof helper.createSegmentWithNativeAction !== 'function') {
      return { ok: false, reason: 'missing-create-action', createCount: 0 };
    }

    const isCurrentTask = captureL0TaskGuard({ includeAudioVariant: true });
    const isSameReviewTask = captureL0TaskGuard();
    // Claim the run before the first await so a repeated press cannot start a
    // second one while lanes resolve. Nothing else can start while it is held.
    helper.state.autoSegmentationPending = true;
    let targets;
    try {
      targets = await collectLaneTargets();
    } catch (error) {
      helper.state.autoSegmentationPending = false;
      throw error;
    }
    if (!isCurrentTask() || !targets.length) {
      helper.state.autoSegmentationPending = false;
      return { ok: false, reason: isCurrentTask() ? 'missing-visible-lanes' : 'stale-task', createCount: 0 };
    }

    reportProgress(0, 0, targets.length, 'Looking for speech…');

    try {
      let scannedCount = 0;
      // A late lane after a failed scan must not resurrect the dismissed toast.
      let scanning = true;
      const scanned = await Promise.all(
        targets.map(async (target) => {
          const islandResult = await api.site.callSelectionBridge('find-nearest-speech-island', {
            hostMarker: target.hostMarker,
            speakerKey: target.speakerKey,
            strictHost: true,
            scanWindowSeconds: 1,
            amplitudeThreshold: api.segmentation.AUTO_SEGMENT_STRUCTURAL_SILENCE_THRESHOLD,
            paddingSeconds: 0.05
          });
          scannedCount += 1;
          if (scanning) reportProgress(0, scannedCount, targets.length, 'Looking for speech…');
          return { target, islandResult };
        })
      ).finally(() => { scanning = false; });

      let createCount = 0;
      let trimCount = 0;
      let mergeCount = 0;
      let skippedCount = 0;
      let focusedExistingCount = 0;
      const results = [];
      let focusCandidate = null;
      const stale = () => ({ ok: false, reason: 'stale-task', createCount });

      for (let index = 0; index < scanned.length; index += 1) {
        if (!isCurrentTask()) return stale();
        const { target, islandResult } = scanned[index];
        const { trackId } = target;
        reportProgress(1, index, scanned.length, 'Created ' + createCount + ' segments');

        if (!islandResult || !islandResult.ok) {
          results.push({ ok: false, trackId, reason: islandResult?.reason || 'bridge-failed', island: islandResult || null });
          continue;
        }

        if (islandResult.skipped || !islandResult.foundAudio) {
          skippedCount += 1;
          const result = {
            ok: true,
            changed: false,
            trackId,
            reason: islandResult.reason || 'no-nearest-speech',
            island: islandResult,
            focus: null
          };
          if (islandResult.reason === 'covered-at-caret' && Number.isFinite(islandResult.caretSeconds) && !focusCandidate?.createResult) {
            const { caretSeconds } = islandResult;
            const existing = helper.getTranscriptRows().find(row => {
              const range = api.site.getRowTimeRange(row);
              return helper.getRowIdentity(row)?.processedRecordingId === trackId && range &&
                caretSeconds >= range.startSeconds && caretSeconds < range.endSeconds;
            });
            if (existing) {
              focusCandidate = { target, row: existing, mergeResult: { rowIdentity: getRowIdentity(existing) }, result };
            }
          }
          results.push(result);
          continue;
        }

        const startSeconds = Number(islandResult.targetStartSeconds);
        const endSeconds = Number(islandResult.targetEndSeconds);
        if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
          results.push({ ok: false, trackId, reason: 'invalid-island-range', island: islandResult });
          continue;
        }

        const createResult = await helper.createSegmentWithNativeAction({
          processedRecordingId: trackId,
          speakerKey: target.speakerKey,
          startSeconds,
          endSeconds
        });
        if (!isCurrentTask()) return stale();
        if (!createResult || !createResult.ok) {
          results.push({
            ok: false,
            trackId,
            reason: createResult?.reason || 'create-failed',
            island: islandResult,
            create: createResult || null
          });
          continue;
        }

        createCount += 1;
        const trimTarget = buildTrimTarget(target, createResult);
        const trimResult = trimTarget
          ? await api.trim.trimSegmentTarget(trimTarget, { progressLabel: 'Trimming…', keepProgress: true })
          : null;
        if (!isCurrentTask()) return stale();
        const trimmed = Boolean(trimResult?.ok);
        const mergeResult = trimmed ? await mergeAdjacentRows(trimTarget.row, isCurrentTask) : null;
        if (!isCurrentTask()) return stale();
        if (trimmed) trimCount += 1;
        if (mergeResult?.ok) mergeCount += mergeResult.mergeCount;

        const { row: _mergedRow, ...merge } = mergeResult || {};
        const result = {
          ok: trimmed && (!mergeResult || mergeResult.ok),
          changed: true,
          trackId,
          island: islandResult,
          create: createResult,
          trim: trimResult || { ok: false, reason: 'created-row-not-found' },
          merge: mergeResult ? merge : null,
          focus: null
        };
        results.push(result);
        focusCandidate = { target, createResult, mergeResult, result };
        reportProgress(1, index + 1, scanned.length, 'Created ' + createCount + ' segments');
        await helper.sleep(16);
      }
      if (!isCurrentTask()) return stale();
      if (focusCandidate) {
        // All lanes share one keyboard action. An unchanged covered lane must
        // never undo the focus/scroll of a created or extended segment.
        // Resolve the chosen row only after all mutations have settled.
        const { target, createResult, mergeResult, result } = focusCandidate;
        const row = createResult ? findCreatedRow(target, createResult) : focusCandidate.row;
        result.focus = focusResultRow(row, mergeResult, target);
        if (!createResult && result.focus.ok) focusedExistingCount += 1;
      }

      const ok = createCount > 0 || focusedExistingCount > 0;
      return {
        ok,
        changed: createCount > 0,
        reason: ok ? null : 'no-nearest-speech',
        laneCount: targets.length,
        createCount,
        trimCount,
        focusedExistingCount,
        mergeCount,
        skippedCount,
        results
      };
    } finally {
      // This run holds the only claim: no other run can start while it is set.
      helper.state.autoSegmentationPending = false;
      if (isSameReviewTask()) api.progress.dismissLongTaskProgress();
    }
  };
}
