// @ts-nocheck
import type { TimelineModules } from '../services/timeline-selection-service';
import { captureL0TaskGuard } from '../services/l0-timing-identity';

export function registerTimelineEdgeAdjustment(helper: any, api: Pick<TimelineModules, 'selection' | 'site' | 'loop' | 'trim'>) {
  function isAltTimelineEdgeClickEvent(event) {
    return Boolean(event && event.button === 0 && event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey);
  }

  function getAltClickTimelineEdgeDraft(event) {
    if (!isAltTimelineEdgeClickEvent(event)) {
      return null;
    }

    const lane = api.selection.getTimelineLaneFromEvent(event);
    if (!lane || !(lane.container instanceof HTMLElement)) {
      return null;
    }

    const containerRect = lane.container.getBoundingClientRect();
    if (containerRect.width <= 0 || containerRect.height <= 0) {
      return null;
    }

    api.site.rememberCutContainer(lane.container);

    return {
      pointerId: typeof event.pointerId === 'number' ? event.pointerId : 1,
      sourceRegion: lane.sourceRegion,
      container: lane.container,
      containerRect,
      startClientX: api.site.clamp(event.clientX, containerRect.left, containerRect.right),
      startClientY: api.site.clamp(event.clientY, containerRect.top, containerRect.bottom)
    };
  }

  function suppressAltTimelineEdgeEvent(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  }

  /** The visible lane captured at pointerdown (or, once unmounted, the lane under the release) and the click's lane-local x. */
  function measureAltClickLanePoint(draft, event) {
    const lane =
      draft && draft.container instanceof HTMLElement && draft.container.isConnected
        ? {
          container: draft.container,
          sourceRegion: draft.sourceRegion instanceof HTMLElement ? draft.sourceRegion : null
        }
        : api.selection.getTimelineLaneFromEvent(event);
    if (!lane || !(lane.container instanceof HTMLElement) || !api.site.isVisibleWaveformContainer(lane.container)) {
      return null;
    }

    const containerRect = lane.container.getBoundingClientRect();
    if (containerRect.width <= 0) {
      return null;
    }

    return {
      container: lane.container,
      sourceRegion: lane.sourceRegion,
      localX: api.site.clamp(event.clientX - containerRect.left, 0, containerRect.width)
    };
  }

  async function resolveAltClickTimelinePointSeconds(draft, event) {
    const point = measureAltClickLanePoint(draft, event);
    const hostMarker = point && api.loop.ensureSelectionHostMarker(point.container);
    if (!hostMarker) {
      return null;
    }

    const result = await api.site.callSelectionBridge('selection-time-range', {
      hostMarker,
      leftPx: point.localX,
      rightPx: point.localX + 1
    });

    const startSeconds = Number(result?.startSeconds);
    return result?.ok && Number.isFinite(startSeconds) ? Math.max(0, startSeconds) : null;
  }

  function getAltClickTargetSeconds({ entry, rowRange, side }, localX, bridgeTargetSeconds, laneTargetSeconds) {
    const knownSeconds = [bridgeTargetSeconds, laneTargetSeconds].find(Number.isFinite);
    if (knownSeconds !== undefined) {
      return Math.max(0, knownSeconds);
    }

    const width = entry.rightPx - entry.leftPx;
    const duration = rowRange.endSeconds - rowRange.startSeconds;
    if (!(width > 0) || !(duration > 0)) {
      return side === 'left' ? rowRange.startSeconds : rowRange.endSeconds;
    }

    return Math.max(0, rowRange.startSeconds + ((localX - entry.leftPx) / width) * duration);
  }

  function chooseNearestAltClickTimelineBoundary(draft, event, bridgeTargetSeconds) {
    const point = measureAltClickLanePoint(draft, event);
    if (!point) {
      return null;
    }

    const { container, sourceRegion, localX } = point;
    const speakerKey = api.site.getSpeakerKeyForContainer(container);
    const laneScale = api.site.getLaneTimeScale(container);
    const laneTargetSeconds =
      laneScale && Number.isFinite(laneScale.secondsPerPx) && laneScale.secondsPerPx > 0
        ? laneScale.offsetSeconds + localX * laneScale.secondsPerPx
        : null;
    const snapshot = api.site.collectRegionSnapshot(container);
    if (!snapshot) {
      return null;
    }

    const sourceEntry =
      sourceRegion instanceof HTMLElement
        ? snapshot.bounds.find((entry) => entry.region === sourceRegion) || null
        : null;
    let candidate = null;
    let bestDistance = Infinity;

    for (const entry of sourceEntry ? [sourceEntry] : snapshot.bounds) {
      if (!entry || !entry.startText || !entry.endText) {
        continue;
      }

      const row = api.site.findRowByTimeLabels(entry.startText, entry.endText, { speakerKey });
      if (!(row instanceof HTMLElement)) {
        continue;
      }

      const rowRange = api.site.getRowTimeRange(row);
      const labels = api.site.getRowTimeLabels(row);
      if (!rowRange || !labels) {
        continue;
      }

      const leftDistance = Math.abs(localX - entry.leftPx);
      const rightDistance = Math.abs(localX - entry.rightPx);
      const side = leftDistance <= rightDistance ? 'left' : 'right';
      const distance = side === 'left' ? leftDistance : rightDistance;
      if (distance < bestDistance) {
        candidate = { row, rowRange, labels, entry, side };
        bestDistance = distance;
      }
    }

    if (!candidate) {
      return null;
    }

    const { row, rowRange, side } = candidate;
    let targetSeconds = getAltClickTargetSeconds(candidate, localX, bridgeTargetSeconds, laneTargetSeconds);
    if (!Number.isFinite(targetSeconds)) {
      return null;
    }

    targetSeconds = api.trim.capOutwardBoundaryTarget(row, side, speakerKey, targetSeconds);
    const epsilon = api.trim.AUDIO_TRIM_EPSILON_SECONDS;
    const currentBoundarySeconds = side === 'left' ? rowRange.startSeconds : rowRange.endSeconds;
    if (
      (side === 'right'
        ? targetSeconds <= rowRange.startSeconds + epsilon
        : targetSeconds >= rowRange.endSeconds - epsilon) ||
      Math.abs(targetSeconds - currentBoundarySeconds) <= epsilon
    ) {
      return null;
    }

    return { row, labels: candidate.labels, speakerKey, container, entry: candidate.entry, side, targetSeconds };
  }

  helper.adjustNearestTimelineSegmentEdgeFromAltClick = async function adjustNearestTimelineSegmentEdgeFromAltClick(draft, event) {
    const isCurrentTask = captureL0TaskGuard({ includeAudioVariant: true });
    const bridgeTargetSeconds = await resolveAltClickTimelinePointSeconds(draft, event);
    if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };

    const move = chooseNearestAltClickTimelineBoundary(draft, event, bridgeTargetSeconds);
    if (!move) {
      return { ok: false, reason: 'missing-alt-click-boundary' };
    }

    helper.state.cutCommitPending = true;
    try {
      api.site.rememberTimelineSegmentTarget(move.row, move.container, move.entry, move.speakerKey);
      const result = await api.trim.moveSegmentBoundary(move.side, move.labels, move.speakerKey, move.targetSeconds, move.row);
      if (!isCurrentTask()) return { ok: false, reason: 'stale-task' };
      if (!result || !result.ok) {
        return { ok: false, reason: 'alt-click-boundary-move-failed', verification: result || null };
      }

      const labels = api.trim.getCurrentMoveLabels(move.row, move.labels);
      const target = helper.state.currentTimelineTarget;
      if (target && target.row === move.row) {
        target.startText = labels.startText;
        target.endText = labels.endText;
      }

      return { ok: true, changed: true, side: move.side, targetSeconds: move.targetSeconds, verification: result };
    } finally {
      helper.state.cutCommitPending = false;
    }
  };

  return { isAltTimelineEdgeClickEvent, getAltClickTimelineEdgeDraft, suppressAltTimelineEdgeEvent };
}
