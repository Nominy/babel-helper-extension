// @ts-nocheck
import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import type { TimelineModules } from '../services/timeline-selection-service';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { formatShortcut, matchesShortcut } from '../core/shortcuts';
import { captureL0TaskGuard } from '../services/l0-timing-identity';

export function registerTimelineSelection(helper: any, api: Pick<TimelineModules, 'site' | 'edge' | 'loop' | 'split'>) {

  const CUT_PREVIEW_ATTR = 'data-babel-helper-cut-preview';

  const CUT_PREVIEW_HANDLE_ATTR = 'data-babel-helper-cut-handle';

  const CUT_PREVIEW_MIN_SECONDS = 1;

  const CUT_PREVIEW_SAFETY_MIN_SECONDS = 0.008;

  const CUT_PREVIEW_SAFETY_MAX_SECONDS = 0.03;

  const CUT_PREVIEW_MIN_WIDTH = 8;

  const CUT_PREVIEW_DRAG_THRESHOLD = 5;

  const CUT_PREVIEW_HANDLE_HIT_WIDTH = 12;


  helper.state.cutDraft = null;

  helper.state.cutPreview = null;

  helper.state.cutCommitPending = false;

  helper.state.cutLastContainer = null;

  if (api.site.isFeatureEnabled('timelineSelection')) {
    const row = (action, label) => [formatShortcut(helper.config.shortcuts, action), label];
    helper.config.hotkeysHelpRows.unshift(
      ['Alt + Drag', 'Select a range'],
      row('preview.commitLeft', 'Smart-split selection'),
      row('preview.commit', 'Split selection'),
      row('preview.loop', 'Loop selection'),
      ['Shift + Ctrl/Cmd + Click', 'Split and move words'],
      row('timeline.trimCurrent', 'Trim current segment'),
      row('timeline.trimAll', 'Trim all visible segments'),
      row('timeline.autoSegment', 'Split on pauses, then trim'),
      row('timeline.transcribe', 'Transcribe empty segment'),
      row('timeline.insert', 'Add segment at nearest speech')
    );
  }


  function isNativeTimelineDoubleClickTarget(event) {
    if (api.edge.isAltTimelineEdgeClickEvent(event) && getTimelineLaneFromEvent(event)) {
      return true;
    }

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      if (node.hasAttribute(CUT_PREVIEW_ATTR)) {
        return false;
      }

      if (api.site.isRegionHandle(node) || api.site.isRegionBody(node)) {
        return true;
      }
    }

    const target = event.target;
    return Boolean(
      target instanceof HTMLElement &&
      (api.site.getRegionHandleElement(target) || api.site.getOwningRegionBody(target))
    );
  }


  function handleTimelineDoubleClick(event) {
    if (!api.site.isFeatureEnabled('disableNativeTimelineDoubleClick')) {
      return;
    }

    if (!isNativeTimelineDoubleClickTarget(event)) {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  }


  function getPreviewHostFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (node instanceof HTMLElement && node.hasAttribute(CUT_PREVIEW_ATTR)) {
        return node;
      }
    }

    return null;
  }


  function getPreviewCommitSafetySeconds(preview) {
    if (!(preview.container instanceof HTMLElement)) {
      return CUT_PREVIEW_SAFETY_MIN_SECONDS;
    }
    const pixelsPerSecond = api.site.getWaveformPixelsPerSecond(preview.container);
    if (!(Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0)) {
      return CUT_PREVIEW_SAFETY_MIN_SECONDS;
    }
    return api.site.clamp(
      2 / pixelsPerSecond,
      CUT_PREVIEW_SAFETY_MIN_SECONDS,
      CUT_PREVIEW_SAFETY_MAX_SECONDS
    );
  }


  function rejectCutPreview(preview, reason) {
    preview.failureReason = reason || 'selection-target-unavailable';
    preview.timeRange = null;
    if (helper.state.cutPreview === preview) updatePreviewElement();
    return false;
  }

  function isPreviewHostCurrent(preview) {
    return preview.container?.isConnected && preview.host?.isConnected &&
      api.site.getWaveformHostFromContainer(preview.container) === preview.host &&
      preview.host.getAttribute(api.loop.SELECTION_LOOP_HOST_ATTR) === preview.hostMarker;
  }

  async function refreshPreviewTimeRange(preview, options) {
    if (!preview || helper.state.cutPreview !== preview) {
      return null;
    }

    const settings = options || {};
    if (preview.timeRangeRequest && !settings.force) {
      return preview.timeRangeRequest;
    }

    if (!isPreviewHostCurrent(preview) || !preview.isCurrentTask?.()) {
      rejectCutPreview(preview, 'stale-selection-source');
      return null;
    }
    if (preview.failureReason) return null;
    if (!preview.selectionTarget && preview.targetRequest) {
      await preview.targetRequest;
      return refreshPreviewTimeRange(preview, options);
    }
    const hostMarker = preview.hostMarker;
    const captureTarget = !preview.targetRequest;
    const requestLeftPx = preview.leftPx;
    const requestRightPx = preview.rightPx;
    const request = api.site.callSelectionBridge('selection-time-range', {
      hostMarker,
      leftPx: requestLeftPx,
      rightPx: requestRightPx,
      captureTarget,
      selectionTarget: preview.selectionTarget
    }).then((result) => {
      const captured = captureTarget && result?.ok && result.selectionTarget;
      if (captured) preview.selectionTarget = result.selectionTarget;
      // A superseded response describes older pixels: it must neither clear
      // nor reject the newer request. A failed target capture still rejects,
      // because every later request waits on it and needs its target.
      if (preview.timeRangeRequest !== request && (captured || !captureTarget)) {
        return null;
      }
      if (!result?.ok || !result.selectionTarget || !isPreviewHostCurrent(preview) || !preview.isCurrentTask?.()) {
        preview.timeRangeRequest = null;
        rejectCutPreview(preview, result?.reason || 'stale-selection-source');
        return null;
      }

      preview.timeRangeRequest = null;
      // A response belongs only to its captured pixels, never a newer drag.
      if (preview.leftPx !== requestLeftPx || preview.rightPx !== requestRightPx) {
        return null;
      }
      // The bridge clamps times to the audio, so a selection past its end
      // measures as empty. Re-measuring would loop; it can never become valid.
      if (!(Number.isFinite(result.startSeconds) && Number.isFinite(result.endSeconds) &&
          result.endSeconds > result.startSeconds)) {
        rejectCutPreview(preview, 'invalid-time');
        return null;
      }

      // Always prefer the bridge result — it uses Wavesurfer's native
      // pixelsPerSecond which is exact, unlike DOM-snapshot interpolation.
      preview.timeRange = result;
      if (helper.state.cutPreview === preview) {
        updatePreviewElement();
      }

      return result;
    });

    preview.timeRangeRequest = request;
    if (captureTarget) preview.targetRequest = request;
    return request;
  }


  async function ensurePreviewTimeRange(preview) {
    return preview.timeRange ||
      await (preview.timeRangeRequest || refreshPreviewTimeRange(preview, { force: true }));
  }


  function updatePreviewElement() {
    const preview = helper.state.cutPreview;
    if (!preview || !(preview.element instanceof HTMLElement)) {
      return;
    }

    preview.element.style.left = preview.leftPx + 'px';
    preview.element.style.width = Math.max(CUT_PREVIEW_MIN_WIDTH, preview.rightPx - preview.leftPx) + 'px';

    // Only trust the bridge-derived time range (Wavesurfer's native
    // pixelsPerSecond). No local DOM-snapshot fallback — until the bridge
    // answers, show "no time" rather than a wrong time.
    const timeRange = preview.timeRange;
    if (!timeRange && !preview.timeRangeRequest && !preview.failureReason) {
      void refreshPreviewTimeRange(preview);
    }
    const duration = timeRange ? timeRange.endSeconds - timeRange.startSeconds : null;
    const safetyMargin = getPreviewCommitSafetySeconds(preview);
    const requiredDuration = CUT_PREVIEW_MIN_SECONDS + safetyMargin;
    const label = preview.element.querySelector('[data-babel-helper-cut-label]');
    const tooShort = Boolean(preview.failureReason) || Number.isFinite(duration) && duration < requiredDuration;
    preview.element.style.background = tooShort
      ? 'rgba(239, 68, 68, 0.18)'
      : 'rgba(14, 165, 233, 0.16)';
    preview.element.style.borderColor = tooShort ? 'rgba(220, 38, 38, 0.95)' : 'rgba(2, 132, 199, 0.95)';

    if (label instanceof HTMLElement) {
      const labelText = preview.failureReason === 'partial-cut'
        ? `Cut may be half-done (${preview.failureDetails.reason}; ${preview.failureDetails.rollbackReason}). Check with Undo before continuing.`
        : preview.failureReason
          ? "Can't cut: " + preview.failureReason + '. Select again.'
          : Number.isFinite(duration) ? duration.toFixed(2) + 's' : '';
      label.textContent = labelText;
      label.style.display = labelText ? 'block' : 'none';
      label.dataset.tone = tooShort ? 'danger' : 'neutral';
    }
  }


  helper.clearCutPreview = function clearCutPreview() {
    const preview = helper.state.cutPreview;
    helper.stopSelectionLoop();
    if (preview && preview.zoomObserver) {
      preview.zoomObserver.disconnect();
    }

    if (preview && preview.element && preview.element.isConnected) {
      preview.element.remove();
    }

    if (preview && preview.hostMarker) {
      const host = api.site.getWaveformHostFromContainer(preview.container);
      if (
        host instanceof HTMLElement &&
        host.getAttribute(api.loop.SELECTION_LOOP_HOST_ATTR) === preview.hostMarker
      ) {
        host.removeAttribute(api.loop.SELECTION_LOOP_HOST_ATTR);
      }
    }

    helper.state.cutPreview = null;
    helper.state.cutCommitPending = false;
    helper.state.timelineEdgeClickDraft = null;
    helper.state.cutDraft = null;
  };


  helper.resetCutState = function resetCutState() {
    helper.state.smartSplitClickDraft = null;
    helper.state.smartSplitClickContext = null;
    helper.state.cutLastContainer = null;
    helper.clearCutPreview();
  };


  function cancelCutPreviewIfZoomChanged() {
    const preview = helper.state.cutPreview;
    if (!preview || !preview.zoomSignature || !(preview.container instanceof HTMLElement)) {
      return false;
    }

    if (api.site.getLaneZoomSignature(preview.container) === preview.zoomSignature) {
      return false;
    }

    helper.clearCutPreview();
    return true;
  }


  function startCutPreviewZoomWatcher(preview) {
    const zoomSlider = api.site.getZoomSliderElement();
    if (!(zoomSlider instanceof HTMLElement) || typeof MutationObserver !== 'function') {
      return;
    }

    const observer = new MutationObserver(() => {
      if (helper.state.cutPreview !== preview || helper.state.cutCommitPending) {
        return;
      }

      if (preview.zoomSignature && api.site.getLaneZoomSignature(preview.container) !== preview.zoomSignature) {
        helper.clearCutPreview();
      }
    });

    observer.observe(zoomSlider, {
      attributes: true,
      attributeFilter: ['aria-valuenow', 'style']
    });

    preview.zoomObserver = observer;
  }


  function createPreviewFromDraft(draft, clientX) {
    const localX = api.site.clamp(clientX - draft.containerRect.left, draft.regionLeftPx, draft.regionRightPx);
    const startX = api.site.clamp(draft.startClientX - draft.containerRect.left, draft.regionLeftPx, draft.regionRightPx);
    const leftPx = Math.min(startX, localX);
    const rightPx = Math.max(startX, localX);

    const preview = document.createElement('div');
    preview.setAttribute(CUT_PREVIEW_ATTR, 'true');
    preview.tabIndex = -1;
    preview.style.position = 'absolute';
    preview.style.top = '0';
    preview.style.height = '100%';
    preview.style.boxSizing = 'border-box';
    preview.style.border = '2px solid rgba(2, 132, 199, 0.95)';
    preview.style.borderRadius = '3px';
    preview.style.pointerEvents = 'auto';
    preview.style.cursor = 'default';
    preview.style.zIndex = '6';
    preview.style.touchAction = 'none';

    for (const side of ['left', 'right']) {
      const handle = document.createElement('div');
      handle.setAttribute(CUT_PREVIEW_HANDLE_ATTR, side);
      handle.style.position = 'absolute';
      handle.style[side] = '0';
      handle.style.top = '0';
      handle.style.width = '8px';
      handle.style.height = '100%';
      handle.style.cursor = 'ew-resize';
      preview.appendChild(handle);
    }

    const label = document.createElement('div');
    label.setAttribute('data-babel-helper-cut-label', 'true');
    applyComponent(label, 'badge', { accent: 'white' });
    label.style.position = 'absolute';
    label.style.left = '50%';
    label.style.top = '4px';
    label.style.transform = 'translateX(-50%)';
    label.style.pointerEvents = 'none';
    label.style.whiteSpace = 'nowrap';

    preview.appendChild(label);
    draft.container.appendChild(preview);
    themeRoot(label, 'white');
    // The pointer gesture owns the timeline now. Without an explicit focus
    // transfer preventDefault leaves Slate focused and S must remain typing.
    preview.focus({ preventScroll: true });
    api.site.rememberCutContainer(draft.container);

    const zoomSignature = api.site.getLaneZoomSignature(draft.container);
    const hostMarker = api.loop.ensureSelectionHostMarker(draft.container);

    helper.state.cutPreview = {
      pointerId: draft.pointerId,
      sourceRegion: draft.sourceRegion,
      container: draft.container,
      containerRect: draft.containerRect,
      regionLeftPx: draft.regionLeftPx,
      regionRightPx: draft.regionRightPx,
      leftPx,
      rightPx,
      element: preview,
      zoomSignature,
      hostMarker,
      host: api.site.getWaveformHostFromContainer(draft.container),
      selectionTarget: null,
      targetRequest: null,
      failureReason: '',
      isCurrentTask: captureL0TaskGuard({ includeAudioVariant: true }),
      timeRange: null,
      timeRangeRequest: null,
      dragMode: 'create',
      dragStartClientX: draft.startClientX
    };

    helper.state.cutDraft = null;
    startCutPreviewZoomWatcher(helper.state.cutPreview);
    // Rendering eagerly requests the bridge time conversion, so it is ready
    // when the drag ends.
    updatePreviewElement();
  }


  function resetPreviewCreateAnchor(preview, clientX) {
    const minWidth = CUT_PREVIEW_MIN_WIDTH;
    const anchorPx = api.site.clamp(
      clientX - preview.containerRect.left,
      preview.regionLeftPx,
      preview.regionRightPx
    );
    let leftPx = anchorPx;
    let rightPx = Math.min(preview.regionRightPx, anchorPx + minWidth);

    if (rightPx - leftPx < minWidth) {
      leftPx = Math.max(preview.regionLeftPx, rightPx - minWidth);
    }

    preview.leftPx = leftPx;
    preview.rightPx = rightPx;
    preview.dragStartClientX = preview.containerRect.left + anchorPx;
    preview.dragMode = 'create';
    preview.timeRange = null;
    preview.timeRangeRequest = null;
  }


  function applyAnchoredPreviewBounds(preview, anchorPx, currentPx) {
    const minWidth = CUT_PREVIEW_MIN_WIDTH;
    const normalizedAnchor = api.site.clamp(anchorPx, preview.regionLeftPx, preview.regionRightPx);
    const normalizedCurrent = api.site.clamp(currentPx, preview.regionLeftPx, preview.regionRightPx);

    if (normalizedCurrent <= normalizedAnchor) {
      preview.rightPx = normalizedAnchor;
      preview.leftPx = Math.min(normalizedCurrent, normalizedAnchor - minWidth);
      preview.leftPx = Math.max(preview.regionLeftPx, preview.leftPx);
      return;
    }

    preview.leftPx = normalizedAnchor;
    preview.rightPx = Math.max(normalizedCurrent, normalizedAnchor + minWidth);
    preview.rightPx = Math.min(preview.regionRightPx, preview.rightPx);
  }


  function beginPreviewDrag(event) {
    if (event.button !== 0) {
      if (event.button === 1) {
        const previewElement = getPreviewHostFromEvent(event);
        if (previewElement instanceof HTMLElement && helper.state.cutPreview) {
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }

      return false;
    }

    const previewElement = getPreviewHostFromEvent(event);
    const preview = helper.state.cutPreview;
    if (!(previewElement instanceof HTMLElement) || !preview) {
      return false;
    }
    previewElement.focus({ preventScroll: true });

    const previewRect = previewElement.getBoundingClientRect();
    const localX = event.clientX - previewRect.left;
    const nearLeftEdge = localX <= CUT_PREVIEW_HANDLE_HIT_WIDTH;
    const nearRightEdge = localX >= previewRect.width - CUT_PREVIEW_HANDLE_HIT_WIDTH;

    preview.pointerId = typeof event.pointerId === 'number' ? event.pointerId : 1;
    helper.stopSelectionLoop();
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      resetPreviewCreateAnchor(preview, event.clientX);
      updatePreviewElement();
    } else {
      preview.dragStartClientX = event.clientX;
      preview.originLeftPx = preview.leftPx;
      preview.originRightPx = preview.rightPx;
      preview.dragMode = nearLeftEdge && !nearRightEdge
        ? 'resize-left'
        : nearRightEdge ? 'resize-right' : 'locked';
    }

    event.preventDefault();
    event.stopPropagation();
    return true;
  }


  function updatePreviewDrag(event) {
    const preview = helper.state.cutPreview;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : 1;
    if (!preview || preview.pointerId !== pointerId || !preview.dragMode) {
      return false;
    }

    const dx = event.clientX - preview.dragStartClientX;
    // Invalidate the cached bridge time range so a fresh request fires for the
    // new pixel bounds.  The bridge will be queried on the next
    // updatePreviewElement call.
    preview.timeRange = null;
    preview.timeRangeRequest = null;
    const minWidth = CUT_PREVIEW_MIN_WIDTH;
    if (preview.dragMode === 'create') {
      const currentX = api.site.clamp(
        event.clientX - preview.containerRect.left,
        preview.regionLeftPx,
        preview.regionRightPx
      );
      const startX = api.site.clamp(
        preview.dragStartClientX - preview.containerRect.left,
        preview.regionLeftPx,
        preview.regionRightPx
      );
      const anchorLeft = Math.min(startX, currentX);
      const anchorRight = Math.max(startX, currentX);
      preview.leftPx = anchorLeft;
      preview.rightPx = Math.max(anchorLeft + minWidth, anchorRight);
      preview.rightPx = Math.min(preview.rightPx, preview.regionRightPx);
    } else if (preview.dragMode === 'resize-left') {
      applyAnchoredPreviewBounds(preview, preview.originRightPx, preview.originLeftPx + dx);
    } else if (preview.dragMode === 'resize-right') {
      applyAnchoredPreviewBounds(preview, preview.originLeftPx, preview.originRightPx + dx);
    } else if (preview.dragMode === 'locked') {
      // Absorb preview-body drags so they do not fall through to Babel.
    } else {
      return false;
    }

    updatePreviewElement();
    event.preventDefault();
    event.stopPropagation();
    return true;
  }


  function endPreviewDrag(event) {
    const preview = helper.state.cutPreview;
    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : 1;
    if (!preview || preview.pointerId !== pointerId || !preview.dragMode) {
      return false;
    }

    preview.dragMode = null;
    // Force a fresh bridge request for the final selection bounds so the label
    // and subsequent operations use accurate Wavesurfer-derived time.
    void refreshPreviewTimeRange(preview, { force: true });
    event.preventDefault();
    event.stopPropagation();
    return true;
  }


  function getTimelineLaneFromEvent(event) {
    if (!event) {
      return null;
    }

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    let sourceRegion = null;
    let container = null;

    for (const node of path) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      if (node.hasAttribute(CUT_PREVIEW_ATTR)) {
        return null;
      }

      if (!sourceRegion && api.site.isRegionHandle(node)) {
        sourceRegion = api.site.getOwningRegionBody(node);
      }

      if (!sourceRegion && api.site.isRegionBody(node)) {
        sourceRegion = node;
      }

      if (!container && sourceRegion instanceof HTMLElement && sourceRegion.parentElement instanceof HTMLElement) {
        container = sourceRegion.parentElement;
      }

      if (!container && api.site.getRegionElements(node).length) {
        container = node;
      }

      if (
        !container &&
        node.parentElement instanceof HTMLElement &&
        api.site.getRegionElements(node.parentElement).length
      ) {
        container = node.parentElement;
      }
    }

    if (container instanceof HTMLElement) {
      return {
        container,
        sourceRegion: sourceRegion instanceof HTMLElement ? sourceRegion : null
      };
    }

    for (const candidate of api.site.discoverWaveformContainers()) {
      const rect = candidate.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left <= event.clientX &&
        event.clientX <= rect.right &&
        rect.top <= event.clientY &&
        event.clientY <= rect.bottom
      ) {
        return {
          container: candidate,
          sourceRegion: null
        };
      }
    }

    return null;
  }


  function getRegionDraft(event) {
    if (
      event.button !== 0 ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return null;
    }

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    let sourceRegion = null;
    let container = null;

    for (const node of path) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      if (node.hasAttribute(CUT_PREVIEW_ATTR)) {
        return null;
      }

      if (api.site.getRegionHandleElement(node)) {
        return null;
      }

      if (!sourceRegion && api.site.isRegionBody(node)) {
        sourceRegion = node;
        if (node.parentElement instanceof HTMLElement) {
          container = node.parentElement;
        }
      }

      if (!container && api.site.getRegionElements(node).length) {
        container = node;
      }

      if (
        !container &&
        helper.state.cutLastContainer instanceof HTMLElement &&
        (node === helper.state.cutLastContainer || helper.state.cutLastContainer.contains(node))
      ) {
        container = helper.state.cutLastContainer;
      }
    }

    if (!(container instanceof HTMLElement)) {
      const lane = getTimelineLaneFromEvent(event);
      if (lane) {
        container = lane.container;
        sourceRegion = lane.sourceRegion;
      }
    }

    if (!(container instanceof HTMLElement)) {
      return null;
    }

    const containerRect = container.getBoundingClientRect();
    if (containerRect.width <= 0) {
      return null;
    }

    api.site.rememberCutContainer(container);

    return {
      pointerId: typeof event.pointerId === 'number' ? event.pointerId : 1,
      sourceRegion,
      container,
      containerRect,
      regionLeftPx: 0,
      regionRightPx: containerRect.width,
      startClientX: api.site.clamp(event.clientX, containerRect.left, containerRect.right)
    };
  }




  function collectOverlapPlan(bounds, cutLeftPx, cutRightPx) {
    const tolerance = 1;
    const overlapping = bounds.filter((entry) => entry.rightPx > cutLeftPx + tolerance && entry.leftPx < cutRightPx - tolerance);
    let trimLeft = null;
    let trimRight = null;
    let splitRegion = null;
    const toDelete = [];

    for (const entry of overlapping) {
      const coversLeft = entry.leftPx < cutLeftPx - tolerance && entry.rightPx > cutLeftPx + tolerance;
      const coversRight = entry.leftPx < cutRightPx - tolerance && entry.rightPx > cutRightPx + tolerance;

      if (coversLeft && coversRight) {
        splitRegion = entry;
      } else if (coversLeft) {
        trimLeft = entry;
      } else if (coversRight) {
        trimRight = entry;
      } else {
        // Overlapping without covering either cut edge means fully inside.
        toDelete.push(entry);
      }
    }

    return { overlapping, toDelete, trimLeft, trimRight, splitRegion };
  }




  // A preview belongs to its mounted task, even while native callbacks settle.
  helper.commitCutPreview = async function commitCutPreview(options) {
    const preview = helper.state.cutPreview;
    if (!preview || helper.state.cutCommitPending) return false;
    if (preview.failureReason) return false;
    if (!preview.isCurrentTask?.() || !isPreviewHostCurrent(preview)) {
      return rejectCutPreview(preview, 'stale-selection-source');
    }
    helper.stopSelectionLoop();
    if (cancelCutPreviewIfZoomChanged()) return false;
    const isCurrentTarget = () => helper.state.cutPreview === preview &&
      preview.isCurrentTask() && isPreviewHostCurrent(preview);
    const previewElement = preview.element instanceof HTMLElement ? preview.element : null;
    const originalOpacity = previewElement?.style.opacity;
    helper.state.cutCommitPending = true;
    helper.state.cutCommitFailure = null;
    const ownedReceipts = [];
    let targetOptions = null;
    let uncertainMutation = false;
    const fail = async reason => {
      let rollbackReason = uncertainMutation ? 'native-command-receipt-unavailable' : '';
      while (ownedReceipts.length && !rollbackReason) {
        if (!isCurrentTarget()) {
          rollbackReason = 'stale-selection-source';
          break;
        }
        const receipt = ownedReceipts[ownedReceipts.length - 1];
        let result;
        try {
          result = await helper.undoTranscriptWithNativeBridge({
            ...targetOptions,
            expectedHistoryRevision: receipt.historyRevision,
            expectedHistoryToken: receipt.historyToken
          });
        } catch {
          rollbackReason = 'native-undo-failed';
          break;
        }
        const undo = result?.verification || result;
        if (!result?.ok || undo?.commandInvoked !== true ||
            undo.previousHistoryRevision !== receipt.historyRevision ||
            undo.previousHistoryToken !== receipt.historyToken ||
            undo.historyRevision !== receipt.previousHistoryRevision ||
            undo.historyToken !== receipt.previousHistoryToken) {
          rollbackReason = result?.reason || 'native-undo-receipt-mismatch';
          break;
        }
        ownedReceipts.pop();
      }
      const partial = uncertainMutation || ownedReceipts.length > 0;
      preview.failureDetails = { reason, partial, unconfirmed: uncertainMutation, rollbackReason };
      helper.state.cutCommitFailure = { ...preview.failureDetails,
        reviewActionId: targetOptions?.expectedReviewActionId };
      return rejectCutPreview(preview, partial ? 'partial-cut' : reason);
    };
    const mutate = async (method, payload) => {
      const previous = ownedReceipts[ownedReceipts.length - 1];
      let result;
      try {
        result = await helper[method]({ ...targetOptions,
          ...(previous ? { expectedHistoryRevision: previous.historyRevision,
            expectedHistoryToken: previous.historyToken } : {}),
          ...payload });
      } catch {
        uncertainMutation = true;
        return { ok: false, reason: 'native-command-failed' };
      }
      const receipt = result?.verification || result;
      if (receipt?.commandInvoked === false && !result?.ok) return result;
      const validPrevious = Number.isInteger(receipt?.previousHistoryRevision) &&
        receipt.previousHistoryRevision >= 0 && typeof receipt.previousHistoryToken === 'string' &&
        receipt.previousHistoryToken && (!previous ||
          receipt.previousHistoryRevision === previous.historyRevision &&
          receipt.previousHistoryToken === previous.historyToken);
      if (receipt?.commandInvoked === true && validPrevious) {
        if (receipt.historyRevision === receipt.previousHistoryRevision + 1 &&
            typeof receipt.historyToken === 'string' && receipt.historyToken &&
            receipt.historyToken !== receipt.previousHistoryToken) {
          // The first receipt starts after any pending user typing was flushed.
          // Failed verification still owns this exact native history command.
          ownedReceipts.push(receipt);
          return result;
        }
      }
      uncertainMutation = true;
      return { ...result, ok: false, reason: result?.reason || 'native-command-receipt-unavailable' };
    };
    try {
      // Never commit a cached conversion: the page bridge must revalidate the
      // captured host, recording and audio source and return that lane's turns.
      if (preview.targetRequest) await preview.targetRequest;
      const leftPx = preview.leftPx, rightPx = preview.rightPx;
      const timeRange = await refreshPreviewTimeRange(preview, { force: true });
      if (!isCurrentTarget()) return await fail('stale-selection-source');
      if (preview.leftPx !== leftPx || preview.rightPx !== rightPx) {
        return await fail('selection-moved');
      }
      if (!timeRange) return false;
      const duration = timeRange.endSeconds - timeRange.startSeconds;
      if (duration < CUT_PREVIEW_MIN_SECONDS + getPreviewCommitSafetySeconds(preview)) return false;
      const selectionTarget = preview.selectionTarget;
      if (!selectionTarget?.processedRecordingId || !Array.isArray(timeRange.bounds)) {
        return await fail('selection-target-unavailable');
      }
      if (timeRange.bounds.some(entry => entry.processedRecordingId !== selectionTarget.processedRecordingId ||
          !entry.annotationId || !Number.isFinite(entry.leftPx) || !Number.isFinite(entry.rightPx))) {
        return await fail('invalid-selection-regions');
      }
      const plan = collectOverlapPlan(timeRange.bounds, leftPx, rightPx);
      if (!plan.overlapping.length) return await fail('no-overlapping-segments');
      const smartSplitPlan = plan.splitRegion && plan.overlapping.length === 1
        ? api.split.buildSmartSplitPlanForRegion(plan.splitRegion,
          (leftPx + rightPx) / 2, preview.container, selectionTarget)
        : null;
      if (plan.splitRegion && !smartSplitPlan) return await fail('ambiguous-selection-segment');
      const textParts = plan.splitRegion && options?.smartSplit
        ? api.split.getSmartSplitTextParts(smartSplitPlan) : null;
      if (plan.splitRegion && options?.smartSplit && !textParts) {
        return await fail('invalid-split-plan');
      }
      targetOptions = {
        selectionTarget,
        processedRecordingId: selectionTarget.processedRecordingId,
        expectedReviewActionId: selectionTarget.reviewActionId
      };
      if (previewElement) {
        previewElement.style.pointerEvents = 'none';
        previewElement.style.opacity = '0.72';
      }
      let nativeSplit = null;
      if (plan.splitRegion) {
        if (!isCurrentTarget() || !smartSplitPlan.sourceRow.isConnected) {
          return await fail('stale-selection-source');
        }
        const result = await mutate('splitSegmentAtTime', {
          annotationId: plan.splitRegion.annotationId,
          startSeconds: smartSplitPlan.sourceRange.startSeconds,
          endSeconds: smartSplitPlan.sourceRange.endSeconds,
          splitSeconds: timeRange.startSeconds,
          sourceText: smartSplitPlan.sourceText,
          ...(textParts ? { texts: [textParts.firstText, textParts.secondText] } : {})
        });
        if (!result?.ok) return await fail(result?.reason || 'native-split-failed');
        nativeSplit = result.verification || result;
        if (!nativeSplit?.leftAnnotationId || !nativeSplit?.rightAnnotationId ||
            nativeSplit.leftAnnotationId === nativeSplit.rightAnnotationId ||
            nativeSplit.leftAnnotationId === plan.splitRegion.annotationId ||
            nativeSplit.rightAnnotationId === plan.splitRegion.annotationId) {
          return await fail('invalid-native-split-identities');
        }
      }
      for (const entry of plan.toDelete) {
        if (!isCurrentTarget()) return await fail('stale-selection-source');
        const result = await mutate('deleteSegmentWithNativeAction', {
          annotationId: entry.annotationId,
          startSeconds: entry.startSeconds, endSeconds: entry.endSeconds
        });
        if (!result?.ok) return await fail(result?.reason || 'native-delete-failed');
      }
      const boundaries = [
        { annotationId: nativeSplit?.leftAnnotationId || plan.trimLeft?.annotationId,
          startSeconds: nativeSplit ? nativeSplit.leftStartSeconds : plan.trimLeft?.startSeconds,
          endSeconds: nativeSplit ? nativeSplit.leftEndSeconds : plan.trimLeft?.endSeconds,
          side: 'right', targetSeconds: timeRange.startSeconds },
        { annotationId: nativeSplit?.rightAnnotationId || plan.trimRight?.annotationId,
          startSeconds: nativeSplit ? nativeSplit.rightStartSeconds : plan.trimRight?.startSeconds,
          endSeconds: nativeSplit ? nativeSplit.rightEndSeconds : plan.trimRight?.endSeconds,
          side: 'left', targetSeconds: timeRange.endSeconds }
      ];
      for (const boundary of boundaries) {
        if (!boundary.annotationId) continue;
        if (!isCurrentTarget()) return await fail('stale-selection-source');
        const result = await mutate('setSegmentBoundaryTime', boundary);
        if (!result?.ok) return await fail(result?.reason || 'native-trim-failed');
      }
      if (!isCurrentTarget()) return await fail('stale-selection-source');
      helper.clearCutPreview();
      return true;
    } catch {
      return await fail('native-cut-failed');
    } finally {
      helper.state.cutCommitPending = false;
      if (helper.state.cutPreview === preview && previewElement) {
        previewElement.style.pointerEvents = 'auto';
        previewElement.style.opacity = originalOpacity;
      }
    }
  };


  function isSessionReadonly() {
    return typeof helper.runtime?.isSessionInteractive === 'function' && !helper.runtime.isSessionInteractive();
  }


  // Matched in order: a binding shared by trimAll and trimCurrent trims all.
  const TIMELINE_HOTKEYS = [
    ['timeline.autoSegment', 'autoSegmentVisibleSilences', 'auto-segmentation'],
    ['timeline.transcribe', 'transcribeCurrentSegmentWithL0', 'segment-transcription'],
    ['timeline.insert', 'autoInsertSegmentAtCaret', 'auto-insert-segment'],
    ['timeline.trimAll', 'trimAllSegmentsToAudio', 'all'],
    ['timeline.trimCurrent', 'trimCurrentSegmentToAudio', 'current']
  ];


  function runTimelineHotkey(event, method, scope) {
    event.preventDefault();
    event.stopPropagation();
    if (method === 'autoInsertSegmentAtCaret') {
      helper.state.autoInsertSegmentHotkeyHandledAt = Date.now();
    }
    void helper[method]();
    return {
      handled: true,
      analyticsType: 'hotkey:trim',
      analyticsData: {
        scope
      }
    };
  }


  helper.handleCutPreviewKeyup = function handleCutPreviewKeyup(event) {
    if (isSessionReadonly()) {
      return false;
    }

    if (!matchesShortcut(helper.config.shortcuts, 'timeline.insert', event, helper.state.rightShiftPressed)) {
      return false;
    }

    const lastHandledAt = Number(helper.state.autoInsertSegmentHotkeyHandledAt) || 0;
    if (Date.now() - lastHandledAt < 700) {
      event.preventDefault();
      event.stopPropagation();
      return {
        handled: true,
        analyticsType: 'hotkey:trim',
        analyticsData: {
          scope: 'auto-insert-segment',
          deduped: true
        }
      };
    }

    return runTimelineHotkey(event, 'autoInsertSegmentAtCaret', 'auto-insert-segment');
  };


  helper.handleCutPreviewKeydown = function handleCutPreviewKeydown(event) {
    if (isSessionReadonly()) {
      return false;
    }

    for (const [action, method, scope] of TIMELINE_HOTKEYS) {
      if (matchesShortcut(helper.config.shortcuts, action, event, helper.state.rightShiftPressed)) {
        return runTimelineHotkey(event, method, scope);
      }
    }

    if (!helper.state.cutPreview) {
      if (matchesShortcut(helper.config.shortcuts, 'preview.loop', event, helper.state.rightShiftPressed)) {
        api.loop.setSelectionLoopDebug('no-preview-key');
      }
      return false;
    }

    if (cancelCutPreviewIfZoomChanged()) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    const cancel = matchesShortcut(helper.config.shortcuts, 'preview.cancel', event, helper.state.rightShiftPressed);
    const smartSplit = matchesShortcut(helper.config.shortcuts, 'preview.commitLeft', event, helper.state.rightShiftPressed);
    const split = matchesShortcut(helper.config.shortcuts, 'preview.commit', event, helper.state.rightShiftPressed);
    const loop = matchesShortcut(helper.config.shortcuts, 'preview.loop', event, helper.state.rightShiftPressed);


    if (helper.state.cutCommitPending) {
      if (
        cancel || smartSplit || split || loop ||
        // The default busy guard also absorbs modified S/L, but must not
        // retain those keys after the corresponding action is rebound.
        (event.key.toLowerCase() === 's' &&
          (helper.config.shortcuts?.['preview.commitLeft'] === undefined ||
            helper.config.shortcuts?.['preview.commit'] === undefined)) ||
        (event.key.toLowerCase() === 'l' &&
          helper.config.shortcuts?.['preview.loop'] === undefined) ||
        event.key === 'Delete' ||
        (event.altKey && !event.ctrlKey && !event.metaKey)
      ) {
        event.preventDefault();
        event.stopPropagation();
        return true;
      }

      return false;
    }

    if (cancel) {
      helper.clearCutPreview();
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (smartSplit || split) {
      event.preventDefault();
      event.stopPropagation();
      if (smartSplit) void helper.commitCutPreview({ smartSplit: true });
      else void helper.commitCutPreview();
      return true;
    }

    if (loop) {
      event.preventDefault();
      event.stopPropagation();
      void helper.startSelectionLoop();
      return true;
    }

    if (
      event.key === 'Delete' ||
      (event.altKey && !event.ctrlKey && !event.metaKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    return false;
  };


  function handlePointerDown(event) {
    if (isSessionReadonly() || helper.state.cutCommitPending) {
      return;
    }

    api.site.captureTimelineSegmentTarget(event);
    api.split.captureSmartSplitClickDraft(event);

    const timelineEdgeClickDraft = api.edge.getAltClickTimelineEdgeDraft(event);
    if (timelineEdgeClickDraft) {
      helper.state.timelineEdgeClickDraft = timelineEdgeClickDraft;
      api.edge.suppressAltTimelineEdgeEvent(event);
    } else {
      helper.state.timelineEdgeClickDraft = null;
    }

    if (beginPreviewDrag(event)) {
      return;
    }

    const draft = getRegionDraft(event);
    if (!draft) {
      return;
    }

    if (helper.state.cutPreview) {
      helper.clearCutPreview();
    }

    helper.state.cutDraft = draft;
    event.preventDefault();
    event.stopPropagation();
  }


  function handlePointerMove(event) {
    if (isSessionReadonly() || helper.state.cutCommitPending) {
      return;
    }

    if (updatePreviewDrag(event)) {
      return;
    }

    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : 1;
    const timelineEdgeClickDraft = helper.state.timelineEdgeClickDraft;
    if (timelineEdgeClickDraft && timelineEdgeClickDraft.pointerId === pointerId) {
      const currentX = api.site.clamp(
        event.clientX,
        timelineEdgeClickDraft.containerRect.left,
        timelineEdgeClickDraft.containerRect.right
      );
      const currentY = api.site.clamp(
        event.clientY,
        timelineEdgeClickDraft.containerRect.top,
        timelineEdgeClickDraft.containerRect.bottom
      );
      const movedEnoughForTimelineEdgeClick =
        Math.abs(currentX - timelineEdgeClickDraft.startClientX) >= CUT_PREVIEW_DRAG_THRESHOLD ||
        Math.abs(currentY - timelineEdgeClickDraft.startClientY) >= CUT_PREVIEW_DRAG_THRESHOLD;
      if (!movedEnoughForTimelineEdgeClick) {
        api.edge.suppressAltTimelineEdgeEvent(event);
        return;
      }

      helper.state.timelineEdgeClickDraft = null;
    }

    const draft = helper.state.cutDraft;
    if (!draft || draft.pointerId !== pointerId) {
      return;
    }

    const currentX = api.site.clamp(event.clientX, draft.containerRect.left, draft.containerRect.right);
    if (Math.abs(currentX - draft.startClientX) < CUT_PREVIEW_DRAG_THRESHOLD) {
      return;
    }

    createPreviewFromDraft(draft, currentX);
    event.preventDefault();
    event.stopPropagation();
  }


  function handlePointerEnd(event) {
    if (isSessionReadonly() || helper.state.cutCommitPending) {
      return;
    }

    if (endPreviewDrag(event)) {
      return;
    }

    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : 1;
    {
      const draft = helper.state.timelineEdgeClickDraft;
      if (draft && draft.pointerId === pointerId) {
        helper.state.timelineEdgeClickDraft = null;
        const currentX = api.site.clamp(event.clientX, draft.containerRect.left, draft.containerRect.right);
        const currentY = api.site.clamp(event.clientY, draft.containerRect.top, draft.containerRect.bottom);
        // A cancelled pointer (scroll, palm rejection, lost capture) is not a click.
        const wasClick =
          event.type !== 'pointercancel' &&
          Math.abs(currentX - draft.startClientX) < CUT_PREVIEW_DRAG_THRESHOLD &&
          Math.abs(currentY - draft.startClientY) < CUT_PREVIEW_DRAG_THRESHOLD;
        if (wasClick) {
          helper.state.cutDraft = null;
          void helper.adjustNearestTimelineSegmentEdgeFromAltClick(draft, event);
        }
        api.edge.suppressAltTimelineEdgeEvent(event);
        return;
      }
    }

    const draft = helper.state.cutDraft;
    if (draft && draft.pointerId === pointerId) {
      helper.state.cutDraft = null;
      event.preventDefault();
      event.stopPropagation();
    }
  }


  function handleAltTimelineEdgeMouseEvent(event) {
    if (api.edge.isAltTimelineEdgeClickEvent(event) && getTimelineLaneFromEvent(event)) {
      api.edge.suppressAltTimelineEdgeEvent(event);
    }
  }


  helper.bindCutPreview = function bindCutPreview() {
    if (helper.state.cutListenersBound) {
      return;
    }

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('pointermove', handlePointerMove, true);
    document.addEventListener('pointerup', handlePointerEnd, true);
    document.addEventListener('pointercancel', handlePointerEnd, true);
    document.addEventListener('mousedown', handleAltTimelineEdgeMouseEvent, true);
    document.addEventListener('mouseup', handleAltTimelineEdgeMouseEvent, true);
    document.addEventListener('click', api.split.handleSmartSplitClick, true);
    helper.state.cutListenersBound = true;
  };


  helper.unbindCutPreview = function unbindCutPreview() {
    if (!helper.state.cutListenersBound) {
      return;
    }

    document.removeEventListener('pointerdown', handlePointerDown, true);
    document.removeEventListener('pointermove', handlePointerMove, true);
    document.removeEventListener('pointerup', handlePointerEnd, true);
    document.removeEventListener('pointercancel', handlePointerEnd, true);
    document.removeEventListener('mousedown', handleAltTimelineEdgeMouseEvent, true);
    document.removeEventListener('mouseup', handleAltTimelineEdgeMouseEvent, true);
    document.removeEventListener('click', api.split.handleSmartSplitClick, true);
    helper.state.cutListenersBound = false;
  };


  helper.bindNativeTimelineDoubleClickBlocker = function bindNativeTimelineDoubleClickBlocker() {
    if (helper.state.nativeTimelineDoubleClickBlockerBound) {
      return;
    }

    document.addEventListener('dblclick', handleTimelineDoubleClick, true);
    helper.state.nativeTimelineDoubleClickBlockerBound = true;
  };


  helper.unbindNativeTimelineDoubleClickBlocker = function unbindNativeTimelineDoubleClickBlocker() {
    if (!helper.state.nativeTimelineDoubleClickBlockerBound) {
      return;
    }

    document.removeEventListener('dblclick', handleTimelineDoubleClick, true);
    helper.state.nativeTimelineDoubleClickBlockerBound = false;
  };

  return { ensurePreviewTimeRange, getTimelineLaneFromEvent, CUT_PREVIEW_ATTR };
}

export function registerTimelineInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled, isTypingInTextControl } = input;

  // Keys a text control owns while typing; the timeline must not take them.
  function isTypedKey(event) {
    return event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      (isTypingInTextControl(event) && (
        (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) ||
        matchesShortcut(helper.config.shortcuts, 'preview.commitLeft', event, helper.state.rightShiftPressed) ||
        matchesShortcut(helper.config.shortcuts, 'preview.commit', event, helper.state.rightShiftPressed) ||
        matchesShortcut(helper.config.shortcuts, 'preview.loop', event, helper.state.rightShiftPressed)
      ));
  }

  function recordTimelineHotkey(event, result) {
    if (!helper.analytics) return;
    const analyticsType = typeof result === 'object' && typeof result.analyticsType === 'string'
      ? result.analyticsType
      : 'hotkey:cut-preview';
    const analyticsData = typeof result === 'object' && result.analyticsData && typeof result.analyticsData === 'object'
      ? result.analyticsData
      : {};
    helper.analytics.record(analyticsType, {
      key: event.key,
      code: event.code,
      ...analyticsData
    });
  }

  hooks.on('keydown', (event) => {
    if (isTypedKey(event)) return false;
    const timelineHotkeyResult =
      isFeatureEnabled('timelineSelection') &&
        typeof helper.handleCutPreviewKeydown === 'function'
        ? helper.handleCutPreviewKeydown(event)
        : false;
    if (timelineHotkeyResult) {
      recordTimelineHotkey(event, timelineHotkeyResult);
      return true;
    }
  }, 10);
  hooks.on('capture', (event) => {
    if (isTypedKey(event)) return false;
    if (
      helper.runtime.isSessionInteractive() &&
      isFeatureEnabled('timelineSelection') &&
      typeof helper.handleCutPreviewKeydown === 'function' &&
      (
        matchesShortcut(helper.config.shortcuts, 'timeline.insert', event, helper.state.rightShiftPressed) ||
        matchesShortcut(helper.config.shortcuts, 'timeline.trimCurrent', event, helper.state.rightShiftPressed) ||
        matchesShortcut(helper.config.shortcuts, 'timeline.trimAll', event, helper.state.rightShiftPressed) ||
        matchesShortcut(helper.config.shortcuts, 'timeline.autoSegment', event, helper.state.rightShiftPressed) ||
        matchesShortcut(helper.config.shortcuts, 'timeline.transcribe', event, helper.state.rightShiftPressed) ||
        (helper.state.cutPreview && (
          matchesShortcut(helper.config.shortcuts, 'preview.commitLeft', event, helper.state.rightShiftPressed) ||
          matchesShortcut(helper.config.shortcuts, 'preview.commit', event, helper.state.rightShiftPressed) ||
          matchesShortcut(helper.config.shortcuts, 'preview.loop', event, helper.state.rightShiftPressed)
        ))
      )
    ) {
      const timelineHotkeyResult = helper.handleCutPreviewKeydown(event);
      if (timelineHotkeyResult) {
        event.stopImmediatePropagation();
        recordTimelineHotkey(event, timelineHotkeyResult);
        return true;
      }
    }
  }, 20);
  hooks.on('keyup', (event) => {
    const timelineHotkeyResult =
      helper.runtime.isSessionInteractive() &&
        isFeatureEnabled('timelineSelection') &&
        typeof helper.handleCutPreviewKeyup === 'function'
        ? helper.handleCutPreviewKeyup(event)
        : false;
    if (timelineHotkeyResult) {
      event.stopImmediatePropagation();
      recordTimelineHotkey(event, timelineHotkeyResult);
    }
  }, 10);
}
