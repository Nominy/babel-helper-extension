import { readBabelAnnotationBindings, readBabelTrackBindings, readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';
import type { WAVEFORM_COMPAT_CHECKS } from '../../core/compat/waveform';
import { parseTimeValue } from '../../hooks/parsing';
import { MAGNIFIER_BRIDGE_READY_EVENT, queryWaveformLane } from '../../site/waveform-query';
import {
  WAVEFORM_SCALE_SELECTOR, buildLensOptions, collectRegistryCandidates, findExactWaveCandidate, getCandidateContainer,
  getDecodedAudioChannelsForTrim, getDecodedAudioForPeaks, getRawExportPeaks, getRegionsContainer, getRegionsPlugin,
  getSliderNumericProp, getSourcePixelsPerSecond, getSourceRenderMetrics, getTrackIdFromTrack, getTrackPropsForHost,
  getWaveformScaleLane, getZoomSliderElement, getZoomToolbarElement, hasDecodedTrimAudio, isMagnifierScope, isRegionBody,
  isUsableWaveCandidate, isVisibleWaveHost, isWaveformScaleSlider, readWaveformLane
} from '../../site/waveform-resolvers';
import { fail, pass, type CompatProbe, type CompatProbeContext, type CompatProbeOutcome } from './types';

/**
 * Probes for the timeline and waveform features. Each one resolves Babel's lanes with the
 * resolvers the MAIN magnifier bridge itself uses (site/waveform-resolvers.ts), so a pass
 * means the bridge resolves the same lanes for this task. Nothing here changes the task:
 * listeners are added and removed at once, the bridge round trip and page-service call
 * are read-only, and lens options are built for a detached element.
 */

/** Babel's players, bindings and fibers are untyped page objects. */
type Native = any;
type Lane = { trackId: string; wave: Native; host: HTMLElement | null; visible: boolean };

// Mirrors the bridge protocol in site/page-waveforms.ts (handleRequest / respond).
const REQUEST_EVENT = 'babel-helper-magnifier-request';
const RESPONSE_EVENT = 'babel-helper-magnifier-response';
// Bound for the bridge script Helper injects when a waveform feature starts.
const BRIDGE_DEADLINE = 15_000;
const REPLACED = 'The task reloaded during the check. Run it again.';
const NO_VISIBLE_LANE = 'No waveform is showing. Show a speaker track and run the check again.';
// Babel events the selection loop subscribes to on every player (startLoop).
const LOOP_EVENTS = ['timeupdate', 'finish', 'seeking', 'interaction', 'pause', 'destroy', 'load', 'error'] as const;
const LOOP_METHODS = ['on', 'un', 'play', 'pause', 'getCurrentTime', 'getMediaElement', 'getDuration'] as const;
// Babel events the magnifier and minimap follow on every player (getVisualSource).
const SOURCE_EVENTS = ['decode', 'load', 'redraw', 'destroy'] as const;
const LABEL_TOOLTIP_SELECTOR = '.wavesurfer-region-label-tooltip';
// Bound for a lane that is still (re)loading its audio when the check starts (e.g. a denoise switch).
const LANE_DEADLINE = 30_000;
// Player events after which decoded audio, peaks or region DOM may have arrived.
const LANE_EVENTS = ['ready', 'decode', 'redraw', 'redrawcomplete'] as const;

const ignore = (): void => {};
let requestCounter = 0;

/** A pass whose region DOM could not be seen yet; `debug` says what stays unproven. */
const passUnproven = (detail: string, debug: string): CompatProbeOutcome => ({ status: 'pass', detail, debug });

/** Babel's current recordings with their players and wave hosts, or a failure. */
function readLanes(context: CompatProbeContext): Lane[] | CompatProbeOutcome {
  const playback: Native = context.playback;
  if (!playback.isCurrent()) return fail(REPLACED);
  return playback.waveTracks
    .filter(({ trackId }: Native) => playback.recordingTracks.some((track: Native) => track.id === trackId))
    .map(({ trackId, wave }: Native) => {
      const host = getCandidateContainer(wave);
      return { trackId: String(trackId), wave, host, visible: isVisibleWaveHost(host) };
    });
}

function visibleLanes(context: CompatProbeContext): Lane[] | CompatProbeOutcome {
  const lanes = readLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  const visible = lanes.filter(lane => lane.visible);
  return visible.length ? visible : fail(NO_VISIBLE_LANE);
}

/** Subscribes `listener` to `event` and removes it at once; false when Babel gives no disposer. */
function disposerFor(target: Native, event: string): boolean {
  const off = target.on(event, ignore);
  if (typeof off === 'function') { off(); return true; }
  target.un?.(event, ignore);
  return false;
}

/**
 * The bridge's reply to a read-only `waveform-lanes` request, sent the same way isolated
 * features send theirs; null when it never answered.
 */
async function requestBridgeLanes(context: CompatProbeContext): Promise<Native | null> {
  const windowRef: Native = context.windowRef;
  const id = `compat-waveform-lanes-${++requestCounter}`;
  let reply: { result: Native } | undefined;
  let sent = false;
  const outcome = await context.waitFor<{ result: Native } | null>(() => {
    if (reply || sent || !windowRef.__babelHelperMagnifierBridge) return reply;
    sent = true;
    windowRef.dispatchEvent(new CustomEvent(REQUEST_EVENT, { detail: { id, operation: 'waveform-lanes', payload: {} } }));
    return reply;
  }, BRIDGE_DEADLINE, () => null, wake => {
    const onResponse = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.id !== id || detail.progress) return;
      reply = { result: detail.result ?? null };
      wake();
    };
    windowRef.addEventListener(RESPONSE_EVENT, onResponse, true);
    windowRef.addEventListener(MAGNIFIER_BRIDGE_READY_EVENT, wake);
    return [
      () => windowRef.removeEventListener(RESPONSE_EVENT, onResponse, true),
      () => windowRef.removeEventListener(MAGNIFIER_BRIDGE_READY_EVENT, wake)
    ];
  });
  return outcome ? outcome.result : null;
}

const BRIDGE_SILENT = fail('Helper’s waveform tools didn’t load.', `No magnifier bridge reply within ${BRIDGE_DEADLINE / 1000} seconds.`);

/**
 * Annotations of each visible lane that overlap its scrolled viewport: Babel renders
 * regions only inside the viewport, so only these must have region elements now.
 */
function regionLanes(context: CompatProbeContext, lanes: Lane[]) {
  const annotations: Native[] = (readBabelAnnotationBindings(context.documentRef) as Native)?.annotations ?? [];
  return lanes.map(lane => {
    const container = getRegionsContainer(lane.host);
    const scroll = lane.host!.shadowRoot!.querySelector('[part="scroll"]') as HTMLElement | null;
    const pixelsPerSecond = getSourcePixelsPerSecond(lane.wave);
    const start = (scroll?.scrollLeft ?? 0) / pixelsPerSecond;
    const end = start + (scroll?.clientWidth ?? 0) / pixelsPerSecond;
    const inView = annotations.filter(turn => turn.type === 'transcription' && turn.processedRecordingId === lane.trackId &&
      turn.startTimeInSeconds < end && turn.endTimeInSeconds > start).length;
    const regions = container ? Array.from(container.children).filter(isRegionBody) as HTMLElement[] : [];
    return { lane, container, inView, regions };
  });
}

const laneHasAudio = (lane: Lane): boolean => hasDecodedTrimAudio(getDecodedAudioChannelsForTrim(lane.wave)) ||
  (getRawExportPeaks(lane.wave)?.length ?? 0) > 1 || Boolean(getDecodedAudioForPeaks(lane.wave));

/**
 * Visible lanes once each has audio data and draws the segments in its view. A lane may still
 * be loading when the check starts (startup, a denoise switch), so wait for the player's own
 * events and region DOM changes, bounded; at the deadline the current lanes are returned and
 * each probe reports what is still missing.
 */
async function settledLanes(context: CompatProbeContext): Promise<Lane[] | CompatProbeOutcome> {
  const initial = visibleLanes(context);
  if (!Array.isArray(initial)) return initial;
  const settled = (): Lane[] | undefined => {
    const lanes = visibleLanes(context);
    if (!Array.isArray(lanes)) return undefined;
    const rendered = regionLanes(context, lanes).every(entry => !(entry.inView > 0 && !entry.regions.length));
    return lanes.every(laneHasAudio) && rendered ? lanes : undefined;
  };
  return context.waitFor<Lane[] | CompatProbeOutcome>(settled, LANE_DEADLINE, () => visibleLanes(context), wake => {
    const releases: Array<() => void> = [];
    for (const lane of initial) {
      for (const event of LANE_EVENTS) {
        const off = lane.wave.on?.(event, wake);
        releases.push(typeof off === 'function' ? off : () => lane.wave.un?.(event, wake));
      }
      if (lane.host?.shadowRoot) {
        const observer = new (context.windowRef as Native).MutationObserver(wake);
        observer.observe(lane.host.shadowRoot, { childList: true, subtree: true });
        releases.push(() => observer.disconnect());
      }
    }
    return releases;
  });
}

/**
 * Lane discovery shared by every waveform tool: each recording's player renders into an
 * open shadow host that maps back to the same recording through Babel's track props, the
 * bridge's exact-lane resolver picks that player for every visible host, the regions
 * plugin is reachable, and the injected bridge answers for this task.
 */
async function probeWaveformSite(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = readLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  for (const { trackId, wave, host } of lanes) {
    const root = host?.shadowRoot;
    if (!host || !root?.querySelector('[part="wrapper"]') || !root.querySelector('[part="scroll"]')) {
      return fail('Helper couldn’t find a waveform on the page.', `No open wave host with wrapper and scroll parts for ${trackId}.`);
    }
    if (typeof wave.getWrapper !== 'function' || (wave.getWrapper()?.getRootNode() as ShadowRoot | undefined)?.host !== host) {
      return fail('Helper couldn’t find a waveform on the page.', `wave.getWrapper() is not inside the renderer host for ${trackId}.`);
    }
    const propsTrackId = getTrackIdFromTrack(getTrackPropsForHost(host)?.track);
    if (propsTrackId !== trackId) {
      return fail('Helper couldn’t match a waveform to its speaker.', `Track props on the host give ${propsTrackId}, expected ${trackId}.`);
    }
    const plugin: Native = getRegionsPlugin(wave);
    if (!plugin || typeof plugin.on !== 'function' || typeof plugin.un !== 'function') {
      return fail('Helper couldn’t read the segments on a waveform.', `No regions plugin with getRegions/on/un for ${trackId}.`);
    }
  }
  const visible = lanes.filter(lane => lane.visible);
  if (!visible.length) return fail(NO_VISIBLE_LANE);
  for (const { trackId, wave, host } of visible) {
    if (!isUsableWaveCandidate(wave, host)) {
      return fail('Helper couldn’t measure a waveform.', `isUsableWaveCandidate rejected ${trackId} (duration ${wave.getDuration?.()}).`);
    }
    if (findExactWaveCandidate(host)?.value !== wave) {
      return fail('Helper couldn’t tell which audio a waveform shows.', `findExactWaveCandidate did not resolve ${trackId} uniquely.`);
    }
  }
  if (!(readBabelAnnotationBindings(context.documentRef) as Native)?.annotations) {
    return fail('Helper couldn’t read the segments on the timeline.', 'readBabelAnnotationBindings returned no annotations.');
  }
  const reply = await requestBridgeLanes(context);
  if (!reply) return BRIDGE_SILENT;
  if (!reply.ok || reply.reviewActionId !== context.reviewActionId) {
    return fail(REPLACED, `Bridge reports task ${reply.reviewActionId || 'none'}.`);
  }
  const bridged = new Set((reply.lanes ?? []).map((lane: Native) => lane?.trackId));
  const missing = visible.filter(lane => !bridged.has(lane.trackId)).map(lane => lane.trackId);
  if (missing.length || bridged.has(undefined)) {
    return fail('Helper’s waveform tools can’t see every waveform.', `Bridge lanes ${JSON.stringify(reply.lanes)}; missing ${missing.join(', ')}.`);
  }
  return pass(`${lanes.length} waveforms ready.`);
}

/**
 * Timeline selection and the tools built on it (trim, split, auto-segment, insert, edge
 * adjustment): the isolated lane query answered by MAIN, the segment layer and its time
 * tooltips, the selection-target binding and the page service the timestamp bridge
 * validates selections through. Segment commits are covered by `segment-edits`.
 */
async function probeTimelineSelection(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = await settledLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  // Lane queries answer only once the bridge (and its responder) is installed.
  if (!await requestBridgeLanes(context)) return BRIDGE_SILENT;
  for (const { trackId, host } of lanes) {
    const lane = queryWaveformLane(host!);
    const expected = readWaveformLane(host);
    if (!lane || lane.trackId !== trackId || !(lane.pixelsPerSecond > 0) || lane.pixelsPerSecond !== expected?.pixelsPerSecond) {
      return fail('Helper couldn’t read a waveform’s speaker and scale.', `Lane query for ${trackId} returned ${JSON.stringify(lane)}.`);
    }
  }
  const transcript: Native = readBabelTranscriptBindings(context.documentRef);
  if (!transcript || transcript.reviewActionId !== context.reviewActionId || !Array.isArray(transcript.annotations) ||
      !lanes.every(lane => transcript.tracks?.filter((track: Native) => track.id === lane.trackId).length === 1)) {
    return fail('Helper couldn’t link the timeline to the transcript.', 'Transcript bindings lack this task, its annotations or one track per lane.');
  }
  const services = (context.windowRef as Native).BabelMods?.unsafe?.services;
  let validation: Native;
  try { validation = services?.invoke('page.magnifier', 'validateSelectionTarget', { hostMarker: '' }); }
  catch (error) { validation = { error: String(error) }; }
  if (validation?.ok !== false || validation.reason !== 'missing-selection-host') {
    return fail('Helper couldn’t check timeline selections before editing.', `page.magnifier.validateSelectionTarget returned ${JSON.stringify(validation)}.`);
  }
  const shown = regionLanes(context, lanes);
  const noLayer = shown.find(entry => !entry.container);
  if (noLayer) return fail('Helper couldn’t find the segment layer on a waveform.', `No regions-container for ${noLayer.lane.trackId}.`);
  const regions = shown.flatMap(entry => entry.regions);
  if (shown.some(entry => entry.inView > 0) && !regions.length) {
    return fail('Helper couldn’t find segments on the timeline.', 'Annotations overlap the viewport but no [part~="region"] element is rendered.');
  }
  const unreadable = regions.find(region => ['start', 'end'].some(side =>
    !Number.isFinite(parseTimeValue(region.querySelector(`.wavesurfer-region-tooltip-${side}`)?.textContent ?? ''))));
  if (unreadable) {
    return fail('Helper couldn’t read segment times on the timeline.', `Region ${unreadable.getAttribute('part')} lacks readable start/end tooltips.`);
  }
  if (!regions.length) {
    return passUnproven('Timeline selection is ready.', 'No segment in view: region time tooltips are unverified.');
  }
  return pass('Timeline selection is ready.');
}

/** startLoop: one exact player per visible host, its transport and media, and a disposer for every loop event. */
function probeSelectionLoop(context: CompatProbeContext): CompatProbeOutcome {
  const lanes = visibleLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  const playback: Native = context.playback;
  if (playback.reviewActionId !== context.reviewActionId) return fail(REPLACED);
  for (const { trackId, host } of lanes) {
    const wave: Native = findExactWaveCandidate(host)?.value;
    if (!wave) return fail('Helper couldn’t find the audio behind a waveform.', `findExactWaveCandidate failed for ${trackId}.`);
    const missing = LOOP_METHODS.filter(name => typeof wave[name] !== 'function');
    if (missing.length) return fail('Helper can’t control playback for looping.', `Player lacks ${missing.join(', ')}.`);
    const duration = Number(wave.getDuration());
    if (!(duration > 0) || !Number.isFinite(Number(wave.getCurrentTime()))) {
      return fail('Helper can’t read the player’s position for looping.', `Duration ${duration}, time ${wave.getCurrentTime()}.`);
    }
    const media = wave.getMediaElement();
    if (typeof media?.addEventListener !== 'function' || typeof media.removeEventListener !== 'function' ||
        typeof media.seeking !== 'boolean') {
      return fail('Helper can’t follow seeking for looping.', 'Media element lacks add/removeEventListener or seeking.');
    }
    const events = LOOP_EVENTS.filter(event => !disposerFor(wave, event));
    if (events.length) return fail('Helper can’t stop listening to the player after a loop.', `on() returned no disposer for ${events.join(', ')}.`);
  }
  return pass('Selection looping is ready.');
}

/** Trim, outward pass, silence runs and speech islands read decoded samples, else exported peaks. */
async function probeWaveformAudio(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = await settledLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  for (const { trackId, wave } of lanes) {
    if (!hasDecodedTrimAudio(getDecodedAudioChannelsForTrim(wave)) && !((getRawExportPeaks(wave)?.length ?? 0) > 1)) {
      return fail('Helper couldn’t read the audio behind a waveform.', `No decoded channels or exported peaks for ${trackId}.`);
    }
  }
  return pass('Silence detection is ready.');
}

/** Zoom defaults: Babel's slider, its toolbar zoom callback and the readiness events waitForZoomReady uses. */
function probeTimelineZoom(context: CompatProbeContext): CompatProbeOutcome {
  const lanes = readLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  const slider = getZoomSliderElement(context.documentRef);
  if (!slider) return fail('Helper couldn’t find Babel’s zoom slider.');
  const [min, max, now] = ['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(name => Number(slider.getAttribute(name)));
  if (!(max > min) || !Number.isFinite(now)) return fail('Helper couldn’t read Babel’s zoom slider.', `min ${min}, max ${max}, now ${now}.`);
  if (typeof (context.playback as Native).setZoom !== 'function') return fail('Helper can’t set Babel’s zoom.', 'Playback bindings lack setZoom.');
  const players: Native[] = collectRegistryCandidates(slider).map(record => record.value);
  if (players.length !== lanes.length) return fail('Helper couldn’t find every waveform to zoom.', `${players.length} of ${lanes.length} players.`);
  for (const wave of players) {
    if (typeof wave.getDecodedData !== 'function' || !disposerFor(wave, 'ready') || !disposerFor(wave, 'destroy')) {
      return fail('Helper can’t tell when a waveform is ready to zoom.', 'Player lacks getDecodedData or ready/destroy disposers.');
    }
  }
  return pass('Timeline zoom is ready.');
}

/** Waveform height unlock: one height slider per shown track, its React limits, its lane heading and Babel's track control. */
function probeWaveformScale(context: CompatProbeContext): CompatProbeOutcome {
  const bindings: Native = readBabelTrackBindings(context.documentRef);
  if (!bindings || bindings.reviewActionId !== context.reviewActionId || typeof bindings.isCurrent !== 'function') {
    return fail('Helper couldn’t read Babel’s track controls.', 'readBabelTrackBindings returned no current task.');
  }
  const shown = bindings.tracks.filter((track: Native) => !track.collapsed);
  if (!shown.length) return fail(NO_VISIBLE_LANE);
  const sliders = Array.from(context.documentRef.querySelectorAll<HTMLElement>(WAVEFORM_SCALE_SELECTOR)).filter(isWaveformScaleSlider);
  for (const track of shown) {
    if (typeof track.adjustVerticalZoom !== 'function' || !Number.isFinite(track.verticalZoom)) {
      return fail('Helper can’t change waveform height.', `Track ${track.id} lacks adjustVerticalZoom or verticalZoom.`);
    }
    const slider = sliders.find(candidate => getTrackIdFromTrack(getTrackPropsForHost(candidate)?.track) === track.id);
    if (!slider) return fail('Helper couldn’t find a waveform height slider.', `No height slider resolves to track ${track.id}.`);
    const limits = ['min', 'max', 'step'].map(name => getSliderNumericProp(slider, name, NaN));
    if (!limits.every(Number.isFinite)) return fail('Helper couldn’t read a height slider’s range.', `Slider props min/max/step: ${limits.join(', ')}.`);
    const heading = getWaveformScaleLane(slider).heading?.textContent?.replace(/\s+/g, ' ').trim();
    if (heading !== track.label) {
      return fail('Helper couldn’t tell which speaker a height slider belongs to.', `Lane heading "${heading}" for track "${track.label}".`);
    }
  }
  return pass('Waveform height is ready.');
}

/** Player hooks the magnifier and minimap observe (getVisualSource). */
function sourceEventsIssue(wave: Native): string {
  if (typeof wave.on !== 'function' || typeof wave.un !== 'function') return 'Player lacks on/un.';
  const events = SOURCE_EVENTS.filter(event => !disposerFor(wave, event));
  return events.length ? `on() returned no disposer for ${events.join(', ')}.` : '';
}

/** ensureLens/updateLens: shadow parts, the player factory, renderer fields and lens options from Babel's track props. */
async function probeMagnifier(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = await settledLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  for (const { trackId, wave, host } of lanes) {
    if (!isMagnifierScope(host!.shadowRoot)) {
      return fail('Helper couldn’t find the parts of a waveform the magnifier follows.', `Missing regions-container/hover/wrapper/scroll for ${trackId}.`);
    }
    if (typeof wave.constructor?.create !== 'function') return fail('Helper can’t draw the magnified waveform.', 'wave.constructor.create is missing.');
    const renderer = wave.renderer;
    if (typeof renderer?.getHeight !== 'function' || typeof renderer.reRender !== 'function' || !('audioData' in renderer) ||
        typeof wave.setOptions !== 'function' || !wave.options || typeof wave.options !== 'object') {
      return fail('Helper can’t draw the magnified waveform.', 'Renderer lacks getHeight/reRender/audioData or player lacks setOptions/options.');
    }
    if (!getDecodedAudioForPeaks(wave)) return fail('Helper couldn’t read the audio behind a waveform.', `No decoded data for ${trackId}.`);
    const options = buildLensOptions(wave, context.documentRef.createElement('div'), 3, getSourceRenderMetrics(wave, host));
    if (!(options.height > 0) || !(options.minPxPerSec > 0) || !(options.duration > 0)) {
      return fail('Helper couldn’t size the magnified waveform.', `Lens options height ${options.height}, minPxPerSec ${options.minPxPerSec}, duration ${options.duration}.`);
    }
    const issue = sourceEventsIssue(wave);
    if (issue) return fail('Helper can’t follow waveform redraws.', issue);
  }
  return passUnproven('The magnifier is ready.', 'Creating the lens player itself is only exercised on the first drag.');
}

/** Minimap: its toolbar slot, seeking, and the peaks and viewport getMinimapData reads. */
async function probeMinimap(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = await settledLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  if (!getZoomToolbarElement(context.documentRef)) {
    return fail('Helper couldn’t find the toolbar the minimap goes in.', 'Zoom slider has no .flex.items-center.justify-start.gap-2 ancestor.');
  }
  if (typeof (context.playback as Native).seekToTime !== 'function') return fail('Helper can’t seek from the minimap.', 'Playback bindings lack seekToTime.');
  for (const { trackId, wave } of lanes) {
    if (typeof wave.setTime !== 'function' || !Number.isFinite(Number(wave.getCurrentTime?.()))) {
      return fail('Helper can’t follow playback on the minimap.', `Player ${trackId} lacks setTime or a finite getCurrentTime.`);
    }
    // computeMinimapPeaksRaw: exported peaks first, else channel 0 of the decoded audio.
    const peaks = (getRawExportPeaks(wave)?.length ?? 0) || (getDecodedAudioForPeaks(wave)?.getChannelData?.(0)?.length ?? 0);
    if (!(peaks > 0)) return fail('Helper couldn’t read a waveform’s shape.', `No exported peaks or decoded samples for ${trackId}.`);
    const issue = sourceEventsIssue(wave);
    if (issue) return fail('Helper can’t follow waveform redraws.', issue);
  }
  return pass('The minimap is ready.');
}

/**
 * Babel appends each segment's label tooltip to document.body (start/end tooltips go into
 * the region inside the shadow root), so Helper's document stylesheet reaches its span.
 */
async function probeRegionLabelTooltip(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = await settledLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  if (lanes.some(lane => lane.host!.shadowRoot!.querySelector(LABEL_TOOLTIP_SELECTOR))) {
    return fail('Babel moved segment tooltips where Helper’s style can’t reach them.', 'Label tooltip found inside a wave host shadow root.');
  }
  const regions = regionLanes(context, lanes).flatMap(entry => entry.regions);
  const tooltips = Array.from(context.documentRef.querySelectorAll<HTMLElement>(LABEL_TOOLTIP_SELECTOR));
  if (!regions.length && !tooltips.length) {
    return passUnproven('Segment tooltips are ready.', 'No segment in view: label tooltips are unverified.');
  }
  if (!tooltips.length) return fail('Helper couldn’t find Babel’s segment tooltips.', `${regions.length} regions but no ${LABEL_TOOLTIP_SELECTOR} in the document.`);
  if (!tooltips.every(tooltip => tooltip.querySelector(':scope > span'))) {
    return fail('Helper couldn’t find the text in Babel’s segment tooltips.', 'A label tooltip has no direct span child.');
  }
  return pass('Segment tooltips are ready.');
}

/** The dblclick blocker matches region and region-handle part tokens through open shadow roots. */
async function probeTimelineDoubleClick(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const lanes = await settledLanes(context);
  if (!Array.isArray(lanes)) return lanes;
  const shown = regionLanes(context, lanes);
  if (shown.some(entry => entry.inView > 0 && !entry.regions.length)) {
    return fail('Helper couldn’t find segments on the timeline.', 'Annotations overlap the viewport but no [part~="region"] element is rendered.');
  }
  if (!shown.some(entry => entry.regions.length)) {
    return passUnproven('Timeline double-click is ready.', 'No segment in view: region parts are unverified.');
  }
  return pass('Timeline double-click is ready.');
}

export const WAVEFORM_COMPAT_PROBES: Record<keyof typeof WAVEFORM_COMPAT_CHECKS, CompatProbe> = {
  'waveform-site': probeWaveformSite,
  'timeline-selection': probeTimelineSelection,
  'selection-loop': probeSelectionLoop,
  'waveform-audio': probeWaveformAudio,
  'timeline-zoom': probeTimelineZoom,
  'waveform-scale': probeWaveformScale,
  magnifier: probeMagnifier,
  minimap: probeMinimap,
  'region-label-tooltip': probeRegionLabelTooltip,
  'timeline-double-click': probeTimelineDoubleClick
};
