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
  const numeric = Number(typeof value === 'string' ? value.match(/(-?\d+(?:\.\d+)?)px/i)?.[1] : NaN);
  return Number.isFinite(numeric) ? numeric : null;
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
  if (!isVisibleElement(host) || !(host.shadowRoot instanceof ShadowRoot)) {
    return false;
  }

  const wrapper = host.shadowRoot.querySelector('[part="wrapper"]');
  const scroll = host.shadowRoot.querySelector('[part="scroll"]');
  return wrapper instanceof HTMLElement && isVisibleElement(scroll);
}

export function getVisibleWaveHosts(documentRef = document) {
  return Array.from(documentRef.querySelectorAll('div')).filter(isVisibleWaveHost);
}

function getReactFiber(element) {
  if (!(element instanceof HTMLElement)) {
    return null;
  }

  const name = safe(() => Object.getOwnPropertyNames(element), []).find(key => key.startsWith('__reactFiber$'));
  return name ? safe(() => element[name], null) : null;
}

export function getDuration(wave) {
  return safe(() => wave.getDuration(), 0) || safe(() => wave.options.duration, 0) || 0;
}

export function getWaveRenderWidth(wave, wrapper, pixelsPerSecondOverride) {
  const wrapperWidth = wrapper instanceof HTMLElement
    ? [Number(wrapper.scrollWidth), parsePixels(wrapper.style.width || ''), safe(() => wrapper.getBoundingClientRect().width, 0)]
      .find(width => Number.isFinite(width) && width > 0)
    : undefined;
  if (wrapperWidth) {
    return wrapperWidth;
  }

  const pixelsPerSecond = Number(pixelsPerSecondOverride);
  const duration = getDuration(wave);
  const width = duration > 0 && Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond * duration : 0;
  return Number.isFinite(width) && width > 0 ? width : 0;
}

export function getSourcePixelsPerSecond(wave) {
  const duration = getDuration(wave);
  if (!(duration > 0)) {
    return 0;
  }

  const rendererWidth = getWaveRenderWidth(wave, safe(() => wave.renderer.wrapper, null), null);
  if (rendererWidth > 0) {
    return rendererWidth / duration;
  }

  const container = wave.container instanceof HTMLElement ? wave.container : null;
  const width = getWaveRenderWidth(wave, container?.shadowRoot?.querySelector('[part="wrapper"]'), null);
  if (width > 0) {
    return width / duration;
  }

  const optionValue = Number(wave.options?.minPxPerSec);
  return Number.isFinite(optionValue) && optionValue > 0 ? optionValue : 0;
}

export function getCandidateContainer(value) {
  // Native 99407 renders its shadow tree on renderer.container, not on
  // options.container (the outer React ref that may contain another lane).
  const container = value?.renderer?.container;
  return container instanceof HTMLElement ? container : null;
}

export function isUsableWaveCandidate(value, host) {
  return Boolean(value) && (typeof value === 'object' || typeof value === 'function') &&
    typeof value.getDuration === 'function' && typeof value.setOptions === 'function' &&
    typeof value.getWrapper === 'function' &&
    getCandidateContainer(value) === host && getDuration(value) > 0 && getSourcePixelsPerSecond(value) > 0;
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
    path: 'native.tracks[' + JSON.stringify(trackId) + '].wavesurfer'
  }));
}

/** The one current native recording rendered on `host`, or null when none or several match. */
export function findExactWaveCandidate(host) {
  if (!(host instanceof HTMLElement)) return null;
  let match = null;
  for (const record of collectRegistryCandidates(host)) {
    const wave = record.value;
    if (!isUsableWaveCandidate(wave, host) || wave.getWrapper()?.getRootNode()?.host !== host) continue;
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

/** The first object memoizedProps up a fiber's return chain (at most `maxDepth` fibers) that `accept` approves. */
function findFiberProps(fiber, maxDepth, accept) {
  let current = fiber;
  for (let depth = 0; current && typeof current === 'object' && depth < maxDepth; depth += 1) {
    const props = safe(() => current.memoizedProps, null);
    if (props && typeof props === 'object' && accept(props)) {
      return props;
    }

    current = safe(() => current.return, null);
  }

  return null;
}

/** Track props from the fiber of the host or one of its first eight ancestors, crossing shadow roots. */
export function getTrackPropsForHost(host) {
  let current = host instanceof HTMLElement ? host : null;
  for (let depth = 0; current instanceof HTMLElement && depth < 8; depth += 1) {
    const props = findFiberProps(getReactFiber(current), 20, candidate => candidate.track);
    if (props) {
      return props;
    }

    const parent = current.parentElement;
    const root = parent instanceof HTMLElement ? null : current.getRootNode();
    current = parent instanceof HTMLElement ? parent : root instanceof ShadowRoot && root.host !== current ? root.host : null;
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

/** Only the drawn height matters: renderer, canvas CSS, option, track default, then host height. */
export function getSourceRenderMetrics(sourceWave, host) {
  const canvas = getCandidateContainer(sourceWave)?.shadowRoot?.querySelector('[part="canvases"] canvas');
  const heightReaders = [
    () => sourceWave.renderer.getHeight(),
    () => canvas instanceof HTMLCanvasElement ? parsePixels(canvas.style.height || '') || canvas.getBoundingClientRect().height : 0,
    () => sourceWave.options.height,
    () => getTrackPropsForHost(host)?.defaultTrackHeight,
    () => host.getBoundingClientRect().height
  ];
  for (const readHeight of heightReaders) {
    const height = Number(safe(readHeight, 0));
    if (height > 0) {
      return { renderHeight: height };
    }
  }

  return { renderHeight: 1 };
}

export function buildLensOptions(sourceWave, mount, scale, sourceMetrics) {
  const { plugins, media, url, peaks, ...options } =
    sourceWave?.options && typeof sourceWave.options === 'object' ? sourceWave.options : {};
  const renderHeight = Number(sourceMetrics?.renderHeight);
  return {
    ...options,
    container: mount,
    interact: false,
    dragToSeek: false,
    autoScroll: false,
    autoCenter: false,
    hideScrollbar: true,
    height: renderHeight > 0 ? renderHeight : Math.max(1, Number(safe(() => sourceWave.options.height, 0)) || 1),
    minPxPerSec: Math.max(1, (getSourcePixelsPerSecond(sourceWave) || 1) * scale),
    duration: getDuration(sourceWave)
  };
}

/** Per-sample maximum magnitude across the exported peak channels (a bare array is one channel). */
export function getRawExportPeaks(wave) {
  if (typeof wave?.exportPeaks !== 'function') {
    return null;
  }

  const exported = safe(() => wave.exportPeaks(), null);
  const isChannel = value => ArrayBuffer.isView(value) || Array.isArray(value);
  const channels = Array.isArray(exported) && isChannel(exported[0]) ? exported : isChannel(exported) ? [exported] : [];
  const length = Math.max(0, ...channels.map(channel => channel?.length || 0));
  if (!(length > 0)) {
    return null;
  }

  const merged = new Array(length);
  for (let index = 0; index < length; index += 1) {
    let max = 0;
    for (const channel of channels) {
      const value = Math.abs(Number(channel?.[index]) || 0);
      if (value > max) {
        max = value;
      }
    }
    merged[index] = max;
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

const ZOOM_SLIDER_SELECTOR =
  '[role="slider"][data-orientation="horizontal"][aria-valuemin="10"][aria-valuemax="2000"]';
const ZOOM_TOOLBAR_SELECTOR = '.flex.items-center.justify-start.gap-2';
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
  const props = findFiberProps(getReactFiber(slider), 40, candidate => Number.isFinite(Number(candidate[propName])));
  return props ? Number(props[propName]) : fallbackValue;
}

export function isWaveformScaleSlider(slider) {
  const min = slider instanceof HTMLElement && slider.getAttribute('data-orientation') === 'vertical'
    ? Number(slider.getAttribute('aria-valuemin'))
    : NaN;
  return Number.isFinite(min) && Math.abs(min - WAVEFORM_SCALE_DEFAULT_MIN) < 0.01;
}

/** The lane around a waveform height slider and its speaker heading. */
export function getWaveformScaleLane(slider) {
  // The slider is now a sibling of the h-full label column. A higher h-full
  // ancestor can contain every speaker, so it is not a lane ownership boundary.
  const lane = slider.closest('div.flex.self-stretch');
  const heading = lane?.querySelector('h3');
  return {
    lane: lane instanceof HTMLElement ? lane : null,
    heading: heading instanceof HTMLElement ? heading : null
  };
}

function getRegionPartTokens(element) {
  const part = element instanceof HTMLElement ? element.getAttribute('part') : '';
  return part ? part.split(/\s+/) : [];
}

export function isRegionHandle(element) {
  return getRegionPartTokens(element).some(token => /^region-handle(?:-left|-right)?$/.test(token));
}

export function isRegionBody(element) {
  return getRegionPartTokens(element).includes('region');
}

/** The element holding a wave host's region elements. */
export function getRegionsContainer(host) {
  const root = host instanceof HTMLElement ? host.shadowRoot : null;
  if (!root) return null;
  let container = root.querySelector('[part="regions-container"]');
  if (!container) {
    const region = root.querySelector('[part~="region"]');
    container = region instanceof HTMLElement ? region.parentElement : null;
  }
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
