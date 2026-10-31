// @ts-nocheck
import { readBabelPlaybackBindings } from '@nominy/babel-babel-runtime';

/**
 * Resolvers for Babel's waveform lanes, shared by the MAIN-world magnifier bridge
 * (site/page-waveforms.ts) and the startup compatibility probes, so a probe pass means
 * the bridge resolves the same lanes. Fiber and WaveSurfer reads work only in MAIN;
 * the selector helpers at the end are DOM-only and also serve isolated features.
 */

function safe(callback, fallbackValue) {
  try {
    const value = callback();
    return value == null ? fallbackValue : value;
  } catch (error) {
    return fallbackValue;
  }
}

export function parsePixels(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const match = value.match(/(-?\d+(?:\.\d+)?)px/i);
  if (!match) {
    return null;
  }

  const numeric = Number(match[1]);
  return Number.isFinite(numeric) ? numeric : null;
}

export function scoreCandidate(value) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
    return 0;
  }

  let score = 0;
  if (typeof value.zoom === 'function') score += 4;
  if (typeof value.getDuration === 'function') score += 4;
  if (typeof value.exportPeaks === 'function') score += 3;
  if (typeof value.setOptions === 'function') score += 2;
  if (typeof value.setTime === 'function') score += 2;
  if (typeof value.getCurrentTime === 'function') score += 2;
  if (typeof value.registerPlugin === 'function') score += 2;
  if (typeof value.play === 'function') score += 1;
  if (typeof value.pause === 'function') score += 1;
  if (value.options && typeof value.options === 'object') score += 3;
  if (value.renderer && typeof value.renderer === 'object') score += 1;
  if (value.plugins && typeof value.plugins === 'object') score += 1;
  if (value.regions && typeof value.regions === 'object') score += 1;
  if (value.container instanceof HTMLElement) score += 1;
  if (value.constructor && typeof value.constructor.create === 'function') score += 2;
  return score;
}

export function isVisibleElement(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected) {
    return false;
  }

  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false;
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function isVisibleWaveHost(host) {
  if (!(host instanceof HTMLElement) || !isVisibleElement(host) || !(host.shadowRoot instanceof ShadowRoot)) {
    return false;
  }

  const wrapper = host.shadowRoot.querySelector('[part="wrapper"]');
  const scroll = host.shadowRoot.querySelector('[part="scroll"]');
  return Boolean(
    wrapper instanceof HTMLElement &&
      scroll instanceof HTMLElement &&
      isVisibleElement(scroll)
  );
}

export function getVisibleWaveHosts(documentRef = document) {
  return Array.from(documentRef.querySelectorAll('div')).filter((element) => isVisibleWaveHost(element));
}

export function getElementSearchSeeds(host) {
  if (!(host instanceof HTMLElement)) {
    return [];
  }

  const seeds = [];
  let current = host;
  let depth = 0;

  while (current instanceof HTMLElement && depth < 8) {
    seeds.push({
      value: current,
      path: depth === 0 ? 'host' : 'host^' + depth
    });

    if (current.parentElement instanceof HTMLElement) {
      current = current.parentElement;
      depth += 1;
      continue;
    }

    const root = current.getRootNode();
    if (root instanceof ShadowRoot && root.host instanceof HTMLElement && root.host !== current) {
      current = root.host;
      depth += 1;
      continue;
    }

    break;
  }

  return seeds;
}

export function getReactInternalValue(element, prefix) {
  if (!(element instanceof HTMLElement)) {
    return null;
  }

  for (const name of safe(() => Object.getOwnPropertyNames(element), [])) {
    if (typeof name === 'string' && name.indexOf(prefix) === 0) {
      return safe(() => element[name], null);
    }
  }

  return null;
}

export function getReactFiber(element) {
  return getReactInternalValue(element, '__reactFiber$');
}

export function getDuration(wave) {
  return safe(() => wave.getDuration(), 0) || safe(() => wave.options.duration, 0) || 0;
}

export function getWaveRenderWidth(wave, wrapper, pixelsPerSecondOverride) {
  const duration = getDuration(wave);
  const fallbackPixelsPerSecond = Number(pixelsPerSecondOverride);
  const candidateWidths = [];

  if (wrapper instanceof HTMLElement) {
    candidateWidths.push(Number(wrapper.scrollWidth) || 0);
    candidateWidths.push(parsePixels(wrapper.style.width || '') || 0);
    candidateWidths.push(safe(() => wrapper.getBoundingClientRect().width, 0) || 0);
  }

  if (duration > 0 && Number.isFinite(fallbackPixelsPerSecond) && fallbackPixelsPerSecond > 0) {
    candidateWidths.push(fallbackPixelsPerSecond * duration);
  }

  for (const width of candidateWidths) {
    if (Number.isFinite(width) && width > 0) {
      return width;
    }
  }

  return 0;
}

export function getSourcePixelsPerSecond(wave) {
  const duration = getDuration(wave);
  if (!(duration > 0)) {
    return 0;
  }

  const rendererWrapper =
    safe(() => (wave && wave.renderer ? wave.renderer.wrapper : null), null);
  const rendererWidth = getWaveRenderWidth(wave, rendererWrapper, null);

  if (rendererWidth > 0) {
    return rendererWidth / duration;
  }

  const container = wave.container instanceof HTMLElement ? wave.container : null;
  const scope = container && container.shadowRoot ? container.shadowRoot : null;
  const wrapper = scope && scope.querySelector ? scope.querySelector('[part="wrapper"]') : null;
  const width = getWaveRenderWidth(wave, wrapper, null);

  if (width > 0) {
    return width / duration;
  }

  const optionValue = Number(wave.options && wave.options.minPxPerSec);
  return Number.isFinite(optionValue) && optionValue > 0 ? optionValue : 0;
}

export function getCandidateContainer(value) {
  // Native 99407 renders its shadow tree on renderer.container, not on
  // options.container (the outer React ref that may contain another lane).
  const container = value?.renderer?.container;
  return container instanceof HTMLElement ? container : null;
}

export function isUsableWaveCandidate(value, host) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
    return false;
  }

  if (typeof value.getDuration !== 'function' || typeof value.setOptions !== 'function' ||
      typeof value.getWrapper !== 'function') return false;

  const container = getCandidateContainer(value);
  if (container !== host) {
    return false;
  }

  const duration = getDuration(value);
  if (!(duration > 0)) {
    return false;
  }

  const pixelsPerSecond = getSourcePixelsPerSecond(value);
  if (!(pixelsPerSecond > 0)) {
    return false;
  }

  return true;
}

export function collectRegistryCandidates(host) {
  if (!(host instanceof HTMLElement)) return [];
  const bindings = readBabelPlaybackBindings();
  if (!bindings?.isCurrent()) return [];
  return bindings.waveTracks.filter(({ trackId }) =>
    bindings.recordingTracks.some(track => track.id === trackId)
  ).map(({ wave, trackId }) => ({
    value: wave,
    trackId,
    path: 'native.tracks[' + JSON.stringify(trackId) + '].wavesurfer',
    depth: 0,
    score: scoreCandidate(wave) + 10
  }));
}

/** The one current native recording rendered on `host`, or null when none or several match. */
export function findExactWaveCandidate(host) {
  if (!(host instanceof HTMLElement)) return null;
  let match = null;
  for (const record of collectRegistryCandidates(host)) {
    const wave = record.value;
    if (!isUsableWaveCandidate(wave, host) || typeof wave.getWrapper !== 'function' ||
        wave.getWrapper()?.getRootNode()?.host !== host) continue;
    if (match) return null;
    match = record;
  }
  return match;
}

/** Plain lane facts for the isolated world, which cannot read fibers or WaveSurfer instances. */
export function readWaveformLane(host) {
  const record = findExactWaveCandidate(host);
  if (!record) return null;
  const pixelsPerSecond = getSourcePixelsPerSecond(record.value);
  return { trackId: String(record.trackId), pixelsPerSecond: pixelsPerSecond > 0 ? pixelsPerSecond : 0 };
}

export function getRegionsPlugin(wave) {
  return Object.values(safe(() => wave.plugins, null) || {}).find(plugin => typeof plugin?.getRegions === 'function') || null;
}

function findTrackFiber(startFiber) {
  let current = startFiber;
  let depth = 0;

  while (current && typeof current === 'object' && depth < 20) {
    const props = safe(() => current.memoizedProps, null);
    if (props && typeof props === 'object' && props.track) {
      return current;
    }

    current = safe(() => current.return, null);
    depth += 1;
  }

  return null;
}

export function getTrackPropsForHost(host) {
  if (!(host instanceof HTMLElement)) {
    return null;
  }

  for (const seed of getElementSearchSeeds(host)) {
    const fiber = getReactFiber(seed.value);
    const trackFiber = findTrackFiber(fiber);
    const props = safe(() => trackFiber.memoizedProps, null);
    if (props && typeof props === 'object') {
      return props;
    }
  }

  return null;
}

export function getTrackIdFromTrack(track) {
  if (!track || typeof track !== 'object') {
    return null;
  }

  if (track.processedRecordingId != null) {
    return String(track.processedRecordingId);
  }

  return track.id != null ? String(track.id) : null;
}

export function getTrackLabelFromTrack(track) {
  if (!track || typeof track !== 'object') {
    return '';
  }

  for (const key of ['label', 'trackLabel', 'name', 'speakerName', 'title']) {
    const value = track[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  return '';
}

function getSourceCanvasMetrics(wave) {
  const container = getCandidateContainer(wave);
  const scope = container && container.shadowRoot ? container.shadowRoot : null;
  const canvas =
    scope && typeof scope.querySelector === 'function'
      ? scope.querySelector('[part="canvases"] canvas')
      : null;

  const cssHeight =
    canvas instanceof HTMLCanvasElement
      ? parsePixels(canvas.style.height || '') || safe(() => canvas.getBoundingClientRect().height, 0)
      : 0;
  const intrinsicHeight =
    canvas instanceof HTMLCanvasElement && Number.isFinite(canvas.height) ? canvas.height : 0;

  return {
    cssHeight: cssHeight > 0 ? cssHeight : 0,
    intrinsicHeight: intrinsicHeight > 0 ? intrinsicHeight : 0,
    pixelRatio:
      cssHeight > 0 && intrinsicHeight > 0 ? intrinsicHeight / cssHeight : window.devicePixelRatio || 1
  };
}

export function getSourceRenderMetrics(sourceWave, host) {
  const optionHeight = Number(safe(() => sourceWave.options.height, 0));
  const rendererHeight = Number(
    safe(() => {
      const renderer = sourceWave && sourceWave.renderer;
      if (!renderer || typeof renderer.getHeight !== 'function') {
        return 0;
      }

      return renderer.getHeight();
    }, 0)
  );
  const canvasMetrics = getSourceCanvasMetrics(sourceWave);
  const trackProps = getTrackPropsForHost(host);
  const trackHeight = Number(trackProps && trackProps.defaultTrackHeight);
  const hostHeight = safe(() => host.getBoundingClientRect().height, 0);

  const renderHeight =
    (rendererHeight > 0 && rendererHeight) ||
    (canvasMetrics.cssHeight > 0 && canvasMetrics.cssHeight) ||
    (optionHeight > 0 && optionHeight) ||
    (trackHeight > 0 && trackHeight) ||
    (hostHeight > 0 && hostHeight) ||
    1;

  return {
    renderHeight,
    rendererHeight: rendererHeight > 0 ? rendererHeight : null,
    optionHeight: optionHeight > 0 ? optionHeight : null,
    canvasCssHeight: canvasMetrics.cssHeight > 0 ? canvasMetrics.cssHeight : null,
    canvasIntrinsicHeight: canvasMetrics.intrinsicHeight > 0 ? canvasMetrics.intrinsicHeight : null,
    pixelRatio:
      Number.isFinite(canvasMetrics.pixelRatio) && canvasMetrics.pixelRatio > 0
        ? canvasMetrics.pixelRatio
        : 1,
    verticalZoom: Number(trackProps && trackProps.verticalZoom) || null,
    defaultTrackHeight: trackHeight > 0 ? trackHeight : null
  };
}

export function buildLensOptions(sourceWave, mount, scale, sourceMetrics) {
  const options =
    sourceWave && sourceWave.options && typeof sourceWave.options === 'object'
      ? Object.assign({}, sourceWave.options)
      : {};

  delete options.container;
  delete options.plugins;
  delete options.media;
  delete options.url;

  options.container = mount;
  options.interact = false;
  options.dragToSeek = false;
  options.autoScroll = false;
  options.autoCenter = false;
  options.hideScrollbar = true;
  options.height =
    Number(sourceMetrics && sourceMetrics.renderHeight) > 0
      ? Number(sourceMetrics.renderHeight)
      : Math.max(1, Number(safe(() => sourceWave.options.height, 0)) || 1);
  options.minPxPerSec = Math.max(1, (getSourcePixelsPerSecond(sourceWave) || 1) * scale);
  options.duration = getDuration(sourceWave);

  delete options.peaks;

  return options;
}

export function normalizeExportPeaksChannels(exported) {
  if (!exported) {
    return [];
  }

  if (Array.isArray(exported) && exported.length) {
    const first = exported[0];
    if (ArrayBuffer.isView(first) || Array.isArray(first)) {
      return exported;
    }
  }

  if (ArrayBuffer.isView(exported) || Array.isArray(exported)) {
    return [exported];
  }

  return [];
}

export function getRawExportPeaks(wave) {
  if (!wave || typeof wave.exportPeaks !== 'function') {
    return null;
  }

  const exported = safe(() => wave.exportPeaks(), null);
  const channels = normalizeExportPeaksChannels(exported);
  if (!channels.length) {
    return null;
  }

  const lengths = channels.map((ch) => (ch && ch.length ? ch.length : 0));
  const maxLen = Math.max(0, ...lengths);
  if (!(maxLen > 0)) {
    return null;
  }

  const merged = new Array(maxLen);
  for (let i = 0; i < maxLen; i += 1) {
    let max = 0;
    for (const ch of channels) {
      if (!ch || !ch.length) {
        continue;
      }
      const v = Math.abs(Number(ch[i]) || 0);
      if (v > max) {
        max = v;
      }
    }
    merged[i] = max;
  }

  return merged;
}

export function getDecodedAudioForPeaks(wave) {
  return (
    safe(() => wave.getDecodedData(), null) ||
    safe(() => wave.decodedData, null) ||
    safe(() => wave.renderer && wave.renderer.audioData, null)
  );
}

export function getDecodedAudioChannelsForTrim(wave) {
  const audio = getDecodedAudioForPeaks(wave);
  if (!audio || typeof audio.getChannelData !== 'function') {
    return null;
  }

  const channelCount = Math.max(1, Number(audio.numberOfChannels) || 1);
  const channels = [];
  for (let index = 0; index < channelCount; index += 1) {
    const channel = safe(() => audio.getChannelData(index), null);
    if (channel && channel.length) {
      channels.push(channel);
    }
  }

  return channels.length ? { audio, channels } : null;
}

/** Whether decoded samples back trim, extend and silence detection (they fall back to exported peaks). */
export function hasDecodedTrimAudio(decoded) {
  return Boolean(decoded && decoded.audio.length > 1 && decoded.audio.duration > 0);
}

export const ZOOM_SLIDER_SELECTOR =
  '[role="slider"][data-orientation="horizontal"][aria-valuemin="10"][aria-valuemax="2000"]';
export const ZOOM_TOOLBAR_SELECTOR = '.flex.items-center.justify-start.gap-2';
export const WAVEFORM_SCALE_SELECTOR = '[role="slider"][data-orientation="vertical"]';
export const WAVEFORM_SCALE_DEFAULT_MIN = 0.3;

export function getZoomSliderElement(documentRef = document) {
  const slider = documentRef.querySelector(ZOOM_SLIDER_SELECTOR);
  return slider instanceof HTMLElement ? slider : null;
}

/** The zoom toolbar row the minimap mounts into. */
export function getZoomToolbarElement(documentRef = document) {
  const toolbar = getZoomSliderElement(documentRef)?.closest(ZOOM_TOOLBAR_SELECTOR);
  return toolbar instanceof HTMLElement ? toolbar : null;
}

export function getSliderNumericProp(slider, propName, fallbackValue) {
  if (!(slider instanceof HTMLElement)) {
    return fallbackValue;
  }

  let node = getReactFiber(slider);
  let depth = 0;
  while (node && typeof node === 'object' && depth < 40) {
    const props = safe(() => node.memoizedProps, null);
    const numeric = Number(props && typeof props === 'object' ? props[propName] : NaN);
    if (Number.isFinite(numeric)) {
      return numeric;
    }

    node = safe(() => node.return, null);
    depth += 1;
  }

  return fallbackValue;
}

export function isWaveformScaleSlider(slider) {
  if (!(slider instanceof HTMLElement)) {
    return false;
  }

  if (slider.getAttribute('data-orientation') !== 'vertical') {
    return false;
  }

  const min = Number(slider.getAttribute('aria-valuemin'));
  return Number.isFinite(min) && Math.abs(min - WAVEFORM_SCALE_DEFAULT_MIN) < 0.01;
}

/** The lane around a waveform height slider and its speaker heading. */
export function getWaveformScaleLane(slider) {
  const lane = slider.closest('div.flex.h-full') || slider.closest('div');
  const heading = lane?.querySelector('h3');
  return {
    lane: lane instanceof HTMLElement ? lane : slider.parentElement,
    heading: heading instanceof HTMLElement ? heading : null
  };
}

export function getRegionPartTokens(element) {
  const part = element instanceof Element ? element.getAttribute('part') : '';
  return part ? part.split(/\s+/).filter(Boolean) : [];
}

export function isRegionHandle(element) {
  if (!(element instanceof HTMLElement)) {
    return false;
  }

  const tokens = getRegionPartTokens(element);
  return (
    tokens.includes('region-handle') ||
    tokens.includes('region-handle-left') ||
    tokens.includes('region-handle-right')
  );
}

export function isRegionBody(element) {
  if (!(element instanceof HTMLElement)) {
    return false;
  }

  return getRegionPartTokens(element).includes('region');
}

/** The element holding a wave host's region elements. */
export function getRegionsContainer(host) {
  const root = host instanceof HTMLElement ? host.shadowRoot : null;
  if (!root) return null;
  const container =
    root.querySelector('[part="regions-container"]') ||
    (() => {
      const region = root.querySelector('[part~="region"]');
      return region instanceof HTMLElement ? region.parentElement : null;
    })();
  return container instanceof HTMLElement ? container : null;
}

/** A waveform scope the magnifier can follow: regions, hover, wrapper and scroll parts. */
export function isMagnifierScope(scope) {
  if (!scope || typeof scope.querySelector !== 'function') {
    return false;
  }

  return Boolean(
    scope.querySelector('[part="regions-container"]') &&
    scope.querySelector('[part="hover"]') &&
    scope.querySelector('[part="wrapper"]') &&
    scope.querySelector('[part="scroll"]')
  );
}
