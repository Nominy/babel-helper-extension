// @ts-nocheck
/**
 * How the waveform theme bridge finds each Babel lane: the WaveSurfer instance behind a
 * registry track, its shadow-root host, the lane frame carrying Babel's border colours and
 * the regions plugin. MAIN only. The bridge (page.ts) themes what these resolve; the startup
 * compatibility check resolves the same lanes without writing anything.
 */

const MAX_LANE_ROOT_HOPS = 6;
const MAX_PLUGINS = 16;

/** A native turn's speaker control: Babel's Select trigger. It carries no recording id; the turn's identity does. */
export const NATIVE_SPEAKER_CELL_SELECTOR = 'section[data-annotation-id] button[id^="speaker-"]';
/** Helper's Classic/Tiling speaker cell. */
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
  return typeof value === 'string' ? value.trim() || null : null;
}

export function isObjectLike(value) {
  return Boolean(value) && (typeof value === 'object' || typeof value === 'function');
}

function isVisibleElement(element) {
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
  for (const read of [() => instance.container, () => instance.renderer.container, () => instance.options.container]) {
    const container = safe(read, null);
    if (container instanceof HTMLElement) {
      return container;
    }
  }

  return null;
}

// `contains` on a missing shadow root throws, which `safe` turns into `false`.
function holds(node, other) {
  return safe(() => node.contains(other), false);
}

function containerMatchesHost(host, container) {
  if (!(host instanceof HTMLElement) || !(container instanceof HTMLElement)) {
    return false;
  }

  return (
    holds(host, container) ||
    holds(container, host) ||
    holds(safe(() => host.shadowRoot, null), container) ||
    holds(safe(() => container.shadowRoot, null), host) ||
    safe(() => host.getRootNode().host, null) === container ||
    safe(() => container.getRootNode().host, null) === host
  );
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
function getLaneRoot(host) {
  let current = safe(() => host.parentElement, null);
  for (let hops = 0; current instanceof HTMLElement && hops < MAX_LANE_ROOT_HOPS; hops += 1) {
    const style = safe(() => current.style, null);
    if (style && (readStyleValue(style, 'border-left-color') || readStyleValue(style, 'border-right-color'))) {
      return current;
    }

    current = safe(() => current.parentElement, null);
  }

  return null;
}

export function getRegionsPlugin(instance) {
  const plugins = safe(() => instance.plugins, null);
  const candidates = Array.isArray(plugins) ? plugins.slice(0, MAX_PLUGINS) : [safe(() => plugins.regions, null)];
  return candidates.find((plugin) => isObjectLike(plugin) && typeof safe(() => plugin.getRegions, null) === 'function') || null;
}

/**
 * Babel's palette position for a recording: `(speaker === null ? sortedIndex : speaker - 1)`,
 * where `sortedIndex` is its place after a stable sort by speaker with unnumbered recordings
 * last. The binding keeps Babel's unsorted order. Null when the native speaker is neither a
 * positive integer nor null.
 */
function nativePaletteIndex(recordingTracks, position) {
  const { speaker } = recordingTracks[position];
  if (speaker !== null) return Number.isInteger(speaker) && speaker > 0 ? speaker - 1 : null;
  let sortedIndex = 0;
  for (let index = 0; index < recordingTracks.length; index++) {
    if (recordingTracks[index].speaker !== null || index < position) sortedIndex++;
  }
  return sortedIndex;
}

/**
 * The lane a registry track's WaveSurfer instance draws: its host, lane frame, recording
 * position, palette position and label, media and regions plugin. Null when the instance
 * cannot be themed.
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
    paletteIndex: nativePaletteIndex(bindings.recordingTracks, position),
    label: normalizeColor(bindings.recordingTracks[position].label),
    media,
    source: media?.currentSrc || media?.src || instance.options?.url || '',
    decoded: safe(() => instance.getDecodedData(), null),
    regionsPlugin: getRegionsPlugin(instance)
  };
}
