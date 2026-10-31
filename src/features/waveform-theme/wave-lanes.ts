// @ts-nocheck
/**
 * How the waveform theme bridge finds each Babel lane: the WaveSurfer instance behind a
 * registry track, its shadow-root host, the lane frame carrying Babel's border colours and
 * the regions plugin. MAIN only. The bridge (page.ts) themes what these resolve; the startup
 * compatibility check resolves the same lanes without writing anything.
 */

const MAX_LANE_ROOT_HOPS = 6;
const MAX_PLUGINS = 16;

/** Native speaker column selects; their value is the turn's recording (track) id. */
export const NATIVE_SPEAKER_SELECT_SELECTOR = 'section[data-annotation-id] select[id^="speaker-"]';
/** Helper's Classic/Split rows and their speaker cell. */
export const CLASSIC_ROW_SELECTOR = '[data-babel-classic-row="true"][data-annotation-id]';
export const CLASSIC_SPEAKER_SELECTOR = '[data-babel-classic-speaker="true"]';

export function safe(callback, fallbackValue) {
  try {
    const value = callback();
    return value == null ? fallbackValue : value;
  } catch (error) {
    return fallbackValue;
  }
}

export function normalizeColor(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function isObjectLike(value) {
  return Boolean(value) && (typeof value === 'object' || typeof value === 'function');
}

export function isVisibleElement(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected) {
    return false;
  }

  const style = safe(() => window.getComputedStyle(element), null);
  if (style && (style.display === 'none' || style.visibility === 'hidden')) {
    return false;
  }

  const rect = safe(() => element.getBoundingClientRect(), null);
  return Boolean(rect) && rect.width > 0 && rect.height > 0;
}

/** The WaveSurfer host's `[part="scroll"]`, when its shadow root has both `wrapper` and `scroll` parts. */
export function readWaveHostScroll(host) {
  if (!(host instanceof HTMLElement)) {
    return null;
  }

  const shadowRoot = safe(() => host.shadowRoot, null);
  if (!shadowRoot || typeof shadowRoot.querySelector !== 'function') {
    return null;
  }

  const wrapper = safe(() => shadowRoot.querySelector('[part="wrapper"]'), null);
  const scroll = safe(() => shadowRoot.querySelector('[part="scroll"]'), null);
  return wrapper instanceof HTMLElement && scroll instanceof HTMLElement ? scroll : null;
}

export function isVisibleWaveHost(host) {
  // Shadow-part probing first: getComputedStyle/getBoundingClientRect flush style and
  // layout, so plain page divs must be rejected before any measurement happens.
  const scroll = readWaveHostScroll(host);
  return Boolean(scroll) && isVisibleElement(host) && isVisibleElement(scroll);
}

function getInstanceContainer(instance) {
  const direct = safe(() => instance.container, null);
  if (direct instanceof HTMLElement) {
    return direct;
  }

  const rendererContainer = safe(() => instance.renderer.container, null);
  if (rendererContainer instanceof HTMLElement) {
    return rendererContainer;
  }

  const optionContainer = safe(() => instance.options.container, null);
  if (optionContainer instanceof HTMLElement) {
    return optionContainer;
  }

  return null;
}

function containerMatchesHost(host, container) {
  if (!(host instanceof HTMLElement) || !(container instanceof HTMLElement)) {
    return false;
  }

  if (host === container || safe(() => host.contains(container), false) || safe(() => container.contains(host), false)) {
    return true;
  }

  const hostShadow = safe(() => host.shadowRoot, null);
  if (hostShadow && safe(() => hostShadow.contains(container), false)) {
    return true;
  }

  const containerShadow = safe(() => container.shadowRoot, null);
  if (containerShadow && safe(() => containerShadow.contains(host), false)) {
    return true;
  }

  const hostRoot = safe(() => host.getRootNode(), null);
  if (hostRoot && hostRoot.host === container) {
    return true;
  }

  const containerRoot = safe(() => container.getRootNode(), null);
  return Boolean(containerRoot && containerRoot.host === host);
}

function isThemableInstance(value, host) {
  // Wavesurfer signals: setOptions plus getDuration, an options bag, and a container that
  // resolves back to this host. Dashboard-side objects that merely expose setOptions must
  // never be adopted, so an unresolvable container is a rejection, not a pass.
  if (!isObjectLike(value) || typeof value.setOptions !== 'function' || typeof value.getDuration !== 'function') {
    return false;
  }

  if (!isObjectLike(safe(() => value.options, null))) {
    return false;
  }

  const container = getInstanceContainer(value);
  return Boolean(container) && containerMatchesHost(host, container);
}

export function readStyleValue(style, property) {
  const value = safe(() => style.getPropertyValue(property), '');
  return typeof value === 'string' ? value : '';
}

// The lane root is the app's frame node: a flex row carrying inline
// `border-left: 2.5px solid <progress>` / `border-right`. Reading the inline style bag
// never flushes layout, so this stays free next to the host probe. There is deliberately
// no fallback: a generic ancestor can be shared by several lanes, and stamping one lane's
// identity onto a shared node would be worse than leaving the frame unthemed.
export function getLaneRoot(host) {
  let current = safe(() => host.parentElement, null);
  let hops = 0;

  while (current instanceof HTMLElement && hops < MAX_LANE_ROOT_HOPS) {
    const style = safe(() => current.style, null);
    if (style && (readStyleValue(style, 'border-left-color') || readStyleValue(style, 'border-right-color'))) {
      return current;
    }

    current = safe(() => current.parentElement, null);
    hops += 1;
  }

  return null;
}

export function getRegionsPlugin(instance) {
  const plugins = safe(() => instance.plugins, null);
  const candidates = [];

  if (Array.isArray(plugins)) {
    for (const plugin of plugins) {
      if (candidates.length >= MAX_PLUGINS) {
        break;
      }
      candidates.push(plugin);
    }
  } else if (isObjectLike(plugins)) {
    candidates.push(safe(() => plugins.regions, null));
  }

  for (const plugin of candidates) {
    if (isObjectLike(plugin) && typeof safe(() => plugin.getRegions, null) === 'function') {
      return plugin;
    }
  }

  return null;
}

/**
 * The lane a registry track's WaveSurfer instance draws: its host, lane frame, recording
 * position and label, media and regions plugin. Null when the instance cannot be themed.
 */
export function resolveWaveLane(instance, trackId, bindings) {
  const position = bindings.recordingTracks.findIndex((track) => track.id === trackId);
  if (position < 0) return null;
  const container = getInstanceContainer(instance);
  const wrapper = safe(() => instance.getWrapper(), null);
  const wrapperHost = safe(() => wrapper.getRootNode().host, null);
  const host = wrapperHost instanceof HTMLElement ? wrapperHost : container;
  if (!host || !isThemableInstance(instance, host)) return null;
  const media = safe(() => instance.getMediaElement(), null);
  return {
    host,
    laneRoot: getLaneRoot(host),
    trackId,
    laneIndex: position + 1,
    label: normalizeColor(bindings.recordingTracks[position].label),
    media,
    source: media?.currentSrc || media?.src || instance.options?.url || '',
    decoded: safe(() => instance.getDecodedData(), null),
    regionsPlugin: getRegionsPlugin(instance)
  };
}
