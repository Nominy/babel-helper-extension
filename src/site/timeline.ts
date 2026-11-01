// @ts-nocheck
import { parseTimeValue } from '../hooks/parsing';
import { queryWaveformLane } from './waveform-query';
import { getRegionsContainer, getVisibleWaveHosts, getZoomSliderElement, isRegionBody, isRegionHandle, isVisibleWaveHost, parsePixels } from './waveform-resolvers';
import * as rowTime from './row-time';
import { createMagnifierBridgeClient } from '../services/bridge-client-service';

const NOTCH_SELECTOR = '[part~="timeline-notch-primary"], [part~="timeline-notch-secondary"]';

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function closestElement(element, predicate) {
  for (let current = element instanceof HTMLElement ? element : null; current instanceof HTMLElement; current = current.parentElement) {
    if (predicate(current)) {
      return current;
    }
  }

  return null;
}

const getRegionHandleElement = element => closestElement(element, isRegionHandle);
const getOwningRegionBody = element => closestElement(element, isRegionBody);

function getRegionElements(container) {
  return container instanceof HTMLElement ? Array.from(container.children).filter(isRegionBody) : [];
}

/** The nearest ancestor holding the timeline notches, else the container's root node. */
function getWaveformScope(container) {
  const scope = closestElement(container, element => element.querySelectorAll(NOTCH_SELECTOR).length >= 2);
  if (scope) {
    return scope;
  }

  const root = typeof container?.getRootNode === 'function' ? container.getRootNode() : null;
  return typeof root?.querySelector === 'function' ? root : null;
}

function getWaveformHostFromContainer(container) {
  if (!(container instanceof HTMLElement) || typeof container.getRootNode !== 'function') {
    return null;
  }

  const root = container.getRootNode();
  return root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : null;
}

function isVisibleWaveformContainer(container) {
  return container instanceof HTMLElement && container.isConnected &&
    isVisibleWaveHost(getWaveformHostFromContainer(container));
}

// React fibers and WaveSurfer instances are MAIN-world expandos this isolated script
// cannot see; the MAIN magnifier bridge resolves the lane (see waveform-query.ts).
function getWaveformLane(container) {
  const host = getWaveformHostFromContainer(container);
  return host ? queryWaveformLane(host) : null;
}

/** The lane's processed recording ID, the speaker key transcript rows carry. */
function getSpeakerKeyForContainer(container) {
  return getWaveformLane(container)?.trackId || '';
}

function getWaveformPixelsPerSecond(container) {
  return getWaveformLane(container)?.pixelsPerSecond || 0;
}

export function createTimelineSiteApi(helper: any) {
  helper.state.currentTimelineTarget = null;

  const callSelectionBridge = createMagnifierBridgeClient('cut-loop-request-');

  function isFeatureEnabled(featureKey) {
    return typeof helper.isFeatureEnabled === 'function' ? helper.isFeatureEnabled(featureKey) : true;
  }

  function getRegionTimeText(region, selector) {
    const tooltip = region.querySelector(selector);
    if (!(tooltip instanceof HTMLElement)) {
      return '';
    }

    return helper.normalizeText(tooltip) ||
      (typeof tooltip.textContent === 'string' ? tooltip.textContent.replace(/\s+/g, ' ').trim() : '');
  }

  function getRegionTimeTexts(region) {
    return {
      startText: getRegionTimeText(region, '.wavesurfer-region-tooltip-start'),
      endText: getRegionTimeText(region, '.wavesurfer-region-tooltip-end')
    };
  }

  const getRowTimeLabels = row => rowTime.getRowTimeLabels(helper, row);
  const getRowTimeRange = row => helper.getRowTimeRange(row);
  const findRowByTimeRange = (startSeconds, endSeconds, options) =>
    rowTime.findRowByTimeRange(helper, startSeconds, endSeconds, options);
  const findRowByTimeLabels = (startText, endText, options) =>
    rowTime.findRowByTimeLabels(helper, startText, endText, options);

  function getZoomSliderSignature() {
    const slider = getZoomSliderElement();
    if (!(slider instanceof HTMLElement)) {
      return '';
    }

    const numericValue = Number(slider.getAttribute('aria-valuenow'));
    if (Number.isFinite(numericValue)) {
      return 'slider:' + numericValue;
    }

    const label = parseTimeValue(helper.normalizeText(slider.querySelector('div')));
    return Number.isFinite(label) ? 'slider-label:' + Math.round(label * 1000) / 1000 : '';
  }

  function getWaveformWrapperWidth(container) {
    const wrapper = getWaveformScope(container)?.querySelector('[part="wrapper"]');
    if (!(wrapper instanceof HTMLElement)) {
      return null;
    }

    const styleWidth = parsePixels(wrapper.style.width || '');
    if (Number.isFinite(styleWidth) && styleWidth > 0) {
      return styleWidth;
    }

    const rect = wrapper.getBoundingClientRect();
    return rect.width > 0 ? rect.width : null;
  }

  function getLaneZoomSignature(container) {
    const zoomSliderSignature = getZoomSliderSignature();
    if (zoomSliderSignature) {
      return zoomSliderSignature;
    }

    const wrapperWidth = getWaveformWrapperWidth(container);
    if (wrapperWidth > 0) {
      return 'wrapper:' + Math.round(wrapperWidth * 10) / 10;
    }

    const timeScale = getLaneTimeScale(container);
    if (timeScale?.secondsPerPx > 0) {
      return 'scale:' + Math.round(timeScale.secondsPerPx * 1000000) / 1000000;
    }

    const regionSecondsPerPx = getLaneSecondsPerPixelFromRegions(container);
    return regionSecondsPerPx > 0 ? 'region-scale:' + Math.round(regionSecondsPerPx * 1000000) / 1000000 : '';
  }

  function getLaneTimeScale(container) {
    const scope = getWaveformScope(container);
    if (!scope) {
      return null;
    }

    const points = Array.from(scope.querySelectorAll(NOTCH_SELECTOR))
      .map((notch) => {
        const seconds = parseTimeValue(helper.normalizeText(notch));
        const leftPx = notch instanceof HTMLElement ? parsePixels(notch.style.left || '') : null;
        return Number.isFinite(seconds) && Number.isFinite(leftPx) ? { seconds, leftPx } : null;
      })
      .filter(Boolean)
      .sort((left, right) => left.leftPx - right.leftPx);

    if (points.length >= 2) {
      const first = points[0];
      const last = points[points.length - 1];
      const dx = last.leftPx - first.leftPx;
      const dt = last.seconds - first.seconds;
      if (dx !== 0 && dt > 0) {
        const secondsPerPx = dt / dx;
        return {
          secondsPerPx,
          offsetSeconds: first.seconds - first.leftPx * secondsPerPx
        };
      }
    }

    const hover = scope.querySelector('[part="hover"]');
    if (!(hover instanceof HTMLElement)) {
      return null;
    }

    const hoverSeconds = parseTimeValue(helper.normalizeText(hover.querySelector('[part="hover-label"]')));
    const hoverPx = Number((hover.style.transform || '').match(/translateX\((-?\d+(?:\.\d+)?)px\)/i)?.[1]);
    if (Number.isFinite(hoverSeconds) && Number.isFinite(hoverPx)) {
      const secondsPerPx = getLaneSecondsPerPixelFromRegions(container);
      if (secondsPerPx > 0) {
        return {
          secondsPerPx,
          offsetSeconds: hoverSeconds - hoverPx * secondsPerPx
        };
      }
    }

    return null;
  }

  function getLaneSecondsPerPixelFromRegions(container) {
    const ratios = getRegionElements(container)
      .map((region) => {
        const { startText, endText } = getRegionTimeTexts(region);
        const start = parseTimeValue(startText);
        const end = parseTimeValue(endText);
        const width = region.getBoundingClientRect().width;
        return Number.isFinite(start) && Number.isFinite(end) && end > start && width > 0
          ? (end - start) / width
          : null;
      })
      .filter((value) => Number.isFinite(value) && value > 0)
      .sort((left, right) => left - right);

    if (!ratios.length) {
      return null;
    }

    const middle = Math.floor(ratios.length / 2);
    return ratios.length % 2 === 1 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2;
  }

  function discoverWaveformContainers() {
    const containers = new Set();
    const lastContainer = helper.state.cutLastContainer;
    if (lastContainer instanceof HTMLElement) {
      if (isVisibleWaveformContainer(lastContainer)) {
        containers.add(lastContainer);
      } else if (lastContainer.isConnected) {
        helper.state.cutLastContainer = null;
      }
    }

    for (const host of getVisibleWaveHosts()) {
      const container = getRegionsContainer(host);
      if (isVisibleWaveformContainer(container)) {
        containers.add(container);
      }
    }

    return Array.from(containers);
  }

  function rememberCutContainer(container) {
    if (container instanceof HTMLElement && container.isConnected) {
      helper.state.cutLastContainer = container;
    }
  }

  function findRegionEntryForRow(row, container) {
    if (!(row instanceof HTMLElement) || !(container instanceof HTMLElement)) {
      return null;
    }

    const labels = getRowTimeLabels(row);
    const speakerKey = helper.getRowSpeakerKey(row);
    const snapshot = collectRegionSnapshot(container);
    if (!labels || !snapshot) {
      return null;
    }

    const exactMatch = snapshot.bounds.find(
      (entry) => entry.startText === labels.startText && entry.endText === labels.endText
    );
    if (exactMatch) {
      return exactMatch;
    }

    const rowRange = getRowTimeRange(row);
    if (!rowRange || (speakerKey && getSpeakerKeyForContainer(container) !== speakerKey)) {
      return null;
    }

    let best = null;
    let bestScore = -Infinity;
    for (const entry of snapshot.bounds) {
      const startSeconds = parseTimeValue(entry.startText);
      const endSeconds = parseTimeValue(entry.endText);
      if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
        continue;
      }

      const score = rowTime.scoreTimeRangeMatch(startSeconds, endSeconds, rowRange.startSeconds, rowRange.endSeconds);
      if (score > bestScore) {
        best = entry;
        bestScore = score;
      }
    }

    return best;
  }

  function rememberTimelineSegmentTarget(row, container, entry, speakerKey) {
    if (!(row instanceof HTMLElement) || !entry) {
      return;
    }

    helper.state.currentTimelineTarget = {
      row,
      rowIdentity: helper.getRowIdentity(row),
      speakerKey: typeof speakerKey === 'string' ? speakerKey : helper.getRowSpeakerKey(row),
      startText: entry.startText || '',
      endText: entry.endText || '',
      container: container instanceof HTMLElement ? container : null
    };
    helper.setCurrentRow(row);
  }

  helper.resolveTimelineSegmentTargetRow = function resolveTimelineSegmentTargetRow() {
    const target = helper.state.currentTimelineTarget;
    if (!target || typeof target !== 'object') {
      return null;
    }

    if (
      target.row instanceof HTMLElement &&
      target.row.isConnected &&
      (!target.rowIdentity || helper.rowMatchesIdentity(target.row, target.rowIdentity))
    ) {
      return target.row;
    }

    if (target.rowIdentity) {
      const byIdentity = helper.findRowByIdentity(target.rowIdentity);
      if (byIdentity instanceof HTMLElement) {
        target.row = byIdentity;
        return byIdentity;
      }
    }

    if (target.startText && target.endText) {
      const byLabels = findRowByTimeLabels(target.startText, target.endText, {
        speakerKey: target.speakerKey || ''
      });
      if (byLabels instanceof HTMLElement) {
        target.row = byLabels;
        target.rowIdentity = helper.getRowIdentity(byLabels);
        return byLabels;
      }
    }

    return null;
  };

  function captureTimelineSegmentTarget(event) {
    if (!event || event.button !== 0) {
      return;
    }

    let sourceRegion = null;
    let container = null;
    for (const node of typeof event.composedPath === 'function' ? event.composedPath() : []) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      if (!sourceRegion) {
        sourceRegion = isRegionHandle(node) ? getOwningRegionBody(node) : isRegionBody(node) ? node : null;
      }

      if (!container && sourceRegion?.parentElement instanceof HTMLElement) {
        container = sourceRegion.parentElement;
      }

      if (!container && getRegionElements(node).length) {
        container = node;
      }
    }

    if (!sourceRegion || !container) {
      return;
    }

    const entry = collectRegionSnapshot(container)?.bounds.find((candidate) => candidate.region === sourceRegion);
    if (!entry?.startText || !entry.endText) {
      return;
    }

    const speakerKey = getSpeakerKeyForContainer(container);
    const row = findRowByTimeLabels(entry.startText, entry.endText, { speakerKey });
    if (row instanceof HTMLElement) {
      rememberTimelineSegmentTarget(row, container, entry, speakerKey);
    }
  }

  function findCurrentSegmentTarget() {
    const row =
      helper.resolveTimelineSegmentTargetRow() ||
      helper.getCurrentActionRow({ allowFallback: false });
    if (!(row instanceof HTMLElement)) {
      return null;
    }

    const speakerKey = helper.getRowSpeakerKey(row);
    const labels = getRowTimeLabels(row);
    const rememberedTarget = helper.state.currentTimelineTarget;
    const containers = discoverWaveformContainers();
    // Without labels no region entry can match, so there is no target at all.
    if (!labels) {
      return null;
    }

    if (
      rememberedTarget?.row === row &&
      rememberedTarget.container instanceof HTMLElement &&
      rememberedTarget.container.isConnected
    ) {
      containers.unshift(rememberedTarget.container);
    }

    const container =
      containers.find((candidate) => !speakerKey || getSpeakerKeyForContainer(candidate) === speakerKey) || null;
    return {
      row,
      speakerKey,
      container,
      entry: (container && findRegionEntryForRow(row, container)) || labels
    };
  }

  function collectAllSegmentTargets() {
    const containers = discoverWaveformContainers();
    const containerKeys = new Map();
    const getContainerKey = (container) => {
      if (!containerKeys.has(container)) {
        containerKeys.set(container, getSpeakerKeyForContainer(container));
      }
      return containerKeys.get(container);
    };
    const targets = [];
    for (const row of helper.getTranscriptRows()) {
      const speakerKey = helper.getRowSpeakerKey(row);
      const labels = getRowTimeLabels(row);
      if (!labels || !getRowTimeRange(row)) {
        continue;
      }

      const container =
        containers.find((candidate) => !speakerKey || getContainerKey(candidate) === speakerKey) || null;
      targets.push({
        row,
        speakerKey,
        container,
        entry: (container && findRegionEntryForRow(row, container)) || labels
      });
    }

    return targets;
  }

  function collectRegionSnapshot(container) {
    const containerRect = container instanceof HTMLElement ? container.getBoundingClientRect() : null;
    if (!containerRect || containerRect.width <= 0) {
      return null;
    }

    const bounds = getRegionElements(container)
      .map((region) => {
        const rect = region.getBoundingClientRect();
        return {
          region,
          rect,
          leftPx: rect.left - containerRect.left,
          rightPx: rect.right - containerRect.left,
          ...getRegionTimeTexts(region)
        };
      })
      .sort((left, right) => left.leftPx - right.leftPx);

    return bounds.length ? { containerRect, bounds } : null;
  }

  // Load the MAIN bridge now: lane queries answer only once it is installed.
  void callSelectionBridge.inject();

  return { isFeatureEnabled, getWaveformHostFromContainer, clamp, isRegionHandle, isRegionBody, getRegionHandleElement, getOwningRegionBody, getZoomSliderElement, callSelectionBridge, getWaveformPixelsPerSecond, getLaneZoomSignature, rememberCutContainer, getRegionElements, discoverWaveformContainers, getRowTimeLabels, getRowTimeRange, getSpeakerKeyForContainer, findRowByTimeLabels, findRowByTimeRange, rememberTimelineSegmentTarget, findRegionEntryForRow, isVisibleWaveformContainer, getLaneTimeScale, collectRegionSnapshot, findCurrentSegmentTarget, collectAllSegmentTargets, captureTimelineSegmentTarget };
}
