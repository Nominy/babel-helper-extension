// @ts-nocheck
import {
  invalidateRegion, invalidateNativeTimeline, readNativeRegionState,
  releaseNativeRegionState, releaseNativeRegionView, scrollIntoView,
  updateVisibleNotches, virtualAppendRegion
} from './native-render-algorithms';
import { createPitchPreservingMedia } from './pitch-preserving-media';
import { isNativeEligibilityPredicate, readNativeTrackInit } from './native-active-query';
import { methods, nativeWaveClassKind } from './native-wave-classes';

const identifier = '[A-Za-z_$][\\w$]*';
// Inspect only the small method being replaced. No source is executed or rewritten.
function source(callback) {
  const text = Function.prototype.toString.call(callback);
  let compact = '', quote = '', escaped = false;
  for (const character of text) {
    if (quote) {
      compact += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = '';
    } else if (character === '"' || character === "'" || character === '`') {
      quote = character;
      compact += character;
    } else if (!/\s/.test(character)) compact += character;
  }
  return compact
    .replace(/\(([A-Za-z_$][\w$]*)\)=>/g, '$1=>').replace(/;}/g, '}').replace(/\+\.05/g, '+0.05');
}
/** soundstretch -speech sequence, seek window and overlap (ms), with the exhaustive overlap search. */
const SPEECH_STRETCH = Object.freeze({ sequenceMs: 40, seekWindowMs: 15, overlapMs: 8, quickSeek: false });
// [rate, seconds] onset delay of Babel's resample + SoundTouch chain with SPEECH_STRETCH at 32 kHz,
// measured like Babel's own table for its music defaults (88-130 ms there).
const SPEECH_DELAY = [[0.25, 0.0281], [0.5, 0.0401], [0.75, 0.0448], [1.25, 0.0561], [1.5, 0.0575], [2, 0.0562], [3, 0.0589], [4, 0.0433]];
function speechProcessingDelay(rate) {
  if (rate === 1) return 0;
  const next = SPEECH_DELAY.findIndex(([at]) => rate <= at);
  if (next === 0) return SPEECH_DELAY[0][1];
  if (next < 0) return SPEECH_DELAY.at(-1)[1];
  const [r0, d0] = SPEECH_DELAY[next - 1], [r1, d1] = SPEECH_DELAY[next];
  return d0 + (rate - r0) / (r1 - r0) * (d1 - d0);
}
function ownMethod(owner, key, replacement) {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  if (descriptor && !descriptor.configurable && (!descriptor.writable || !('value' in descriptor))) return null;
  if (!descriptor && !Object.isExtensible(owner)) return null;
  Object.defineProperty(owner, key, descriptor && !descriptor.configurable
    ? { ...descriptor, value: replacement }
    : { configurable: true, writable: true, enumerable: descriptor?.enumerable ?? false, value: replacement });
  return () => {
    const current = Object.getOwnPropertyDescriptor(owner, key);
    if (!current || current.value !== replacement || current.writable !== true ||
        current.configurable !== (descriptor?.configurable ?? true) ||
        current.enumerable !== (descriptor?.enumerable ?? false)) return false;
    if (descriptor) Object.defineProperty(owner, key, descriptor);
    else delete owner[key];
    return true;
  };
}
/** Run `call` while `array.filter` is a one-shot replacement that receives its own restore. */
function withOwnFilter(array, replacement, call, unwritable = () => {}) {
  if (!Array.isArray(array) || array.filter !== Array.prototype.filter) return call();
  const restore = ownMethod(array, 'filter', function(predicate, thisArg) { return replacement.call(this, predicate, thisArg, restore); });
  if (!restore) { unwritable(); return call(); }
  try { return call(); }
  finally { restore(); }
}

function timelineContract(callback) {
  const text = source(callback);
  const match = text.match(new RegExp(`^updateVisibleNotches\\((${identifier}),(${identifier}),(${identifier})\\)\\{this\\.notchElements\\.forEach\\(\\((${identifier}),(${identifier})\\)=>\\{let(${identifier})=`));
  if (!match) return false;
  const [, left, right, container, notch, element, visible] = match;
  return text === `updateVisibleNotches(${left},${right},${container}){this.notchElements.forEach((${notch},${element})=>{let${visible}=${notch}.start>=${left}&&${notch}.start+${notch}.width<${right};${visible}!==${notch}.wasVisible&&(${notch}.wasVisible=${visible},${visible}?${container}.appendChild(${element}):${element}.remove())})}`;
}
function signalSetContract(callback) {
  return new RegExp(`^set\\((${identifier})\\)\\{Object\\.is\\((${identifier}),\\1\\)\\|\\|\\(\\2=\\1,(${identifier})\\.forEach\\((${identifier})=>\\4\\(\\2\\)\\)\\)\\}$`).test(source(callback));
}
function scrollContract(callback) {
  const text = source(callback);
  const match = text.match(new RegExp(`^scrollIntoView\\((${identifier}),(${identifier})=(?:!1|false)\\)\\{let\\{scrollLeft:(${identifier}),scrollWidth:(${identifier}),clientWidth:(${identifier})\\}=this\\.scrollContainer,(${identifier})=\\1\\*\\4,(${identifier})=\\3\\+\\5,(${identifier})=\\5/2;`));
  if (!match) return false;
  const [, , playing, left, , , position, right, half] = match;
  const delta = text.match(new RegExp(`;let(${identifier})=${position}-${left}-${half};`))?.[1];
  if (!delta) return false;
  return text.slice(match[0].length) === `if(this.isDragging)${position}+30>${right}?this.scrollContainer.scrollLeft+=30:${position}-30<${left}&&(this.scrollContainer.scrollLeft-=30);else{(${position}<${left}||${position}>${right})&&(this.scrollContainer.scrollLeft=${position}-(this.options.autoCenter?${half}:0));let${delta}=${position}-${left}-${half};${playing}&&this.options.autoCenter&&${delta}>0&&(this.scrollContainer.scrollLeft+=${delta})}}`;
}
function viewportContract(callback) {
  const text = source(callback);
  const match = text.match(new RegExp(`^virtualAppend\\((${identifier}),(${identifier}),(${identifier})\\)\\{let(${identifier})=\\(\\)=>\\{if\\(!this\\.wavesurfer\\)return;let(${identifier})=this\\.wavesurfer\\.getWidth\\(\\),(${identifier})=this\\.wavesurfer\\.getScroll\\(\\),(${identifier})=\\2\\.clientWidth,(${identifier})=this\\.wavesurfer\\.getDuration\\(\\),(${identifier})=Math\\.round\\(\\1\\.start/\\8\\*\\7\\),(${identifier})=`));
  if (!match) return false;
  const [, region, container, element, update, width, left, totalWidth, duration, start, visible] = match;
  const listeners = text.match(new RegExp(`let(${identifier})=this\\.wavesurfer\\.on\\("scroll",${update}\\),(${identifier})=this\\.wavesurfer\\.on\\("zoom",${update}\\),(${identifier})=this\\.wavesurfer\\.on\\("resize",${update}\\);`));
  if (!listeners) return false;
  const [, scroll, zoom, resize] = listeners;
  return text.slice(match[0].length) === `${start}+(Math.round((${region}.end-${region}.start)/${duration}*${totalWidth})||1)>${left}&&${start}<${left}+${width};${visible}&&!${element}.parentElement?${container}.appendChild(${element}):!${visible}&&${element}.parentElement&&${element}.remove()};setTimeout(()=>{if(!this.wavesurfer||!${region}.element)return;${update}();let${scroll}=this.wavesurfer.on("scroll",${update}),${zoom}=this.wavesurfer.on("zoom",${update}),${resize}=this.wavesurfer.on("resize",${update});this.subscriptions.push(${scroll},${zoom},${resize}),${region}.once("remove",()=>{${scroll}(),${zoom}(),${resize}()})},0)}`;
}
function eventContract(callback) {
  const text = source(callback);
  const match = text.match(new RegExp(`^(${identifier})=>\\{let(${identifier})=this\\.regions\\.filter\\((${identifier})=>`));
  if (!match) return false;
  const [, time, next, region] = match;
  const rest = text.slice(match[0].length);
  const ending = rest.match(new RegExp(`;${next}\\.forEach\\((${identifier})=>\\{(${identifier})\\.includes\\(\\1\\)\\|\\|this\\.emit\\("region-in",\\1\\)\\}\\),\\2\\.forEach\\((${identifier})=>\\{${next}\\.includes\\(\\3\\)\\|\\|this\\.emit\\("region-out",\\3\\)\\}\\),\\2=${next}\\}$`));
  return !!ending && rest === `${region}.start<=${time}&&(${region}.end===${region}.start?${region}.start+0.05:${region}.end)>=${time})${ending[0]}`;
}
/** Babel's track initializer forwards each wave tick to `handlers.onTimeUpdate`. */
function forwardsTimeUpdate(callback) {
  if (typeof callback !== 'function') return false;
  const match = source(callback).match(new RegExp(`^(${identifier})=>(${identifier})\\?\\.onTimeUpdate\\?\\.\\(\\1\\)$`));
  return !!match && match[1] !== match[2];
}

export function createNativeWaveAdapters(report) {
  let released = false, trackInit = null;
  const notices = new Map(), namespaces = new WeakMap(), classes = new WeakMap(), callbacks = new WeakMap(), refs = new WeakSet();
  // Restores for adapted track-initializer refs; one per mounted workbench.
  const adaptedRefs = new Set<() => void>();
  const instances = new WeakMap(), owned = new Set();
  const notify = (boundary, state, reason) => {
    if (notices.get(boundary) === 'unsupported' || notices.get(boundary) === state) return;
    notices.set(boundary, state);
    report({ boundary, state, ...(reason ? { reason } : {}) });
  };
  const unsupported = (boundary, reason) => notify(boundary, 'unsupported', reason);
  function record(instance) {
    let state = instances.get(instance);
    if (state) return state;
    state = { instance, releases: [], regions: new Map(), live: true };
    instances.set(instance, state); owned.add(state);
    state.release = (destroyed = false) => {
      if (!state.live) return;
      state.live = false;
      state.destroyed = destroyed;
      for (const dispose of state.releases.reverse()) dispose();
      for (const dispose of state.regions.values()) dispose();
      state.regions.clear(); owned.delete(state);
    };
    if (typeof instance.on === 'function') state.releases.push(instance.on('destroy', () => state.release(true)));
    return state;
  }
  function disableIndex(state, reason) {
    state.indexSupported = false;
    state.releaseViewport?.();
    unsupported('wave-regions-index', reason);
  }
  function bindRegion(state, region) {
    if (!region || state.regions.has(region) || !state.indexSupported) return;
    if (!methods(region, ['setOptions', 'once'])) {
      disableIndex(state, 'Native region mutation lifecycle changed'); return;
    }
    const original = region.setOptions;
    const restore = ownMethod(region, 'setOptions', function(...args) {
      const start = this.start, end = this.end, id = this.id;
      try { return Reflect.apply(original, this, args); }
      finally { if (this.start !== start || this.end !== end || this.id !== id) invalidateRegion(this); }
    });
    if (!restore) { disableIndex(state, 'Region setOptions is not locally writable'); return; }
    const remove = region.once('remove', () => { restore(); state.regions.delete(region); });
    state.regions.set(region, () => { remove(); restore(); });
  }
  function bindRegions(plugin) {
    if (instances.has(plugin)) return;
    trackInit?.regions.push(plugin);
    if (!Array.isArray(plugin.regions) || !methods(plugin, ['on', 'onInit', 'getRegions', 'virtualAppend'])) {
      unsupported('wave-regions-index', 'Regions instance lacks its native owned array or lifecycle'); return;
    }
    const state = record(plugin);
    state.indexSupported = true;
    // Index listeners are installed before native mutations and released with this instance.
    readNativeRegionState(plugin);
    state.releases.push(() => releaseNativeRegionState(plugin));
    for (const region of plugin.regions) bindRegion(state, region);
    state.releases.push(plugin.on('region-initialized', region => bindRegion(state, region)));
    state.releases.push(plugin.on('region-created', region => bindRegion(state, region)));
    const virtualAppend = plugin.virtualAppend;
    if (state.indexSupported && viewportContract(virtualAppend)) {
      const restore = ownMethod(plugin, 'virtualAppend', function(region, container, element) {
        if (released || !state.live) return Reflect.apply(virtualAppend, this, arguments);
        return virtualAppendRegion(this, region, container, element);
      });
      if (restore) {
        state.releaseViewport = () => {
          const entries = releaseNativeRegionView(plugin);
          const ours = restore();
          if (ours && !state.destroyed && !plugin.isDestroyed) {
            // Re-establish the real deferred append/listeners for every still-live region.
            for (const entry of entries) if (entry.region.element === entry.element && !entry.region.isRemoved) virtualAppend.call(plugin, entry.region, entry.container, entry.element);
          }
        };
        state.releases.push(state.releaseViewport);
        notify('wave-regions-viewport', 'installed');
      } else unsupported('wave-regions-viewport', 'Region viewport method is not locally writable');
    } else unsupported('wave-regions-viewport', 'Native virtualAppend contract changed');
    const onInit = plugin.onInit;
    const restoreInit = ownMethod(plugin, 'onInit', function(...args) {
      if (released || !state.live || !methods(this.wavesurfer, ['on'])) return Reflect.apply(onInit, this, args);
      const wave = this.wavesurfer, on = wave.on;
      const restoreOn = ownMethod(wave, 'on', function(name, callback, ...options) {
        if (name === 'timeupdate') {
          if (eventContract(callback)) {
            const native = callback;
            callback = function(time) {
              const call = () => Reflect.apply(native, this, arguments);
              if (released || !state.live || !state.indexSupported) return call();
              return withOwnFilter(plugin.regions, function(predicate, thisArg, restore) {
                restore();
                return readNativeRegionState(plugin).eventIndex.query(time, time, true).filter(predicate, thisArg);
              }, call);
            };
            notify('wave-regions-events', 'installed');
          } else unsupported('wave-regions-events', 'Native timeupdate interval callback changed');
        }
        return Reflect.apply(on, this, [name, callback, ...options]);
      });
      if (!restoreOn) unsupported('wave-regions-events', 'Wave event registration is not locally writable');
      try { return Reflect.apply(onInit, this, args); }
      finally { restoreOn?.(); }
    });
    if (restoreInit) state.releases.push(restoreInit);
    else unsupported('wave-regions-events', 'Regions initialization is not locally writable');
  }
  function bindTimeline(plugin) {
    if (instances.has(plugin)) return;
    if (!(plugin.notchElements instanceof Map) || !timelineContract(plugin.updateVisibleNotches)) {
      unsupported('wave-timeline', 'Native visible-notch method changed'); return;
    }
    const state = record(plugin);
    const original = plugin.updateVisibleNotches, init = plugin.initTimeline;
    const restore = ownMethod(plugin, 'updateVisibleNotches', function(left, right, container) {
      if (released || !state.live) return Reflect.apply(original, this, arguments);
      return updateVisibleNotches(this, left, right, container);
    });
    const restoreInit = ownMethod(plugin, 'initTimeline', function(...args) {
      invalidateNativeTimeline(this);
      return Reflect.apply(init, this, args);
    });
    if (!restore || !restoreInit) {
      restore?.(); restoreInit?.(); state.release();
      unsupported('wave-timeline', 'Timeline methods are not locally writable'); return;
    }
    state.releases.push(restore, restoreInit, () => invalidateNativeTimeline(plugin));
    notify('wave-timeline', 'installed');
  }
  function bindPauseClock(wave, state) {
    const playing = wave.isPlayingSignal, clock = wave.currentTimeSignal;
    if (!methods(playing, ['set', 'subscribe']) || !methods(clock, ['set', 'subscribe']) ||
        typeof playing.value !== 'boolean' || typeof clock.value !== 'number' ||
        wave.wavesurferState?.isPlaying !== playing || wave.wavesurferState?.currentTime !== clock ||
        !signalSetContract(playing.set) || !signalSetContract(clock.set) ||
        !methods(wave, ['getCurrentTime']) || source(wave.getCurrentTime) !== 'getCurrentTime(){returnthis.media.currentTime}') {
      unsupported('wave-pause-clock', 'Native reactive playback clock contract changed'); return;
    }
    const original = playing.set;
    const restore = ownMethod(playing, 'set', function(value) {
      if (!released && state.live && this === playing && value === false && playing.value === true) {
        // Native RAF ticks emit live time without updating this signal. Refresh it
        // before pause effects read the cached clock, including direct media pauses.
        clock.set(wave.getCurrentTime());
      }
      return Reflect.apply(original, this, arguments);
    });
    if (restore) { state.releases.push(restore); notify('wave-pause-clock', 'installed'); }
    else unsupported('wave-pause-clock', 'Native playback signal is not locally writable');
  }
  // Native loadedmetadata now publishes duration. The shared clock still emits
  // seeking without seeked; settle only that missing completion event.
  function completeStreamingSeek(wave, state, media) {
    if (!media?.pcm || !media.clock || !methods(media, ['on', 'emit'])) return null;
    const release = media.on('seeking', () => queueMicrotask(() => {
      // Streaming seeks complete synchronously; settle after every 'seeking' listener ran.
      if (!released && state.live && wave.getMediaElement() === media) media.emit('seeked');
    }));
    return release;
  }
  // Babel keeps pitch at other speeds by resampling, then pitch-correcting through a
  // fresh SoundTouchNode per play/seek, connected from the media's gain node. Its
  // automatic music sequences (about 90-125 ms) smear speech; use SoundTouch's own
  // speech tuning (soundstretch -speech) with the exhaustive overlap search.
  function tuneSoundTouchForSpeech(media) {
    const gain = methods(media, ['getGainNode']) ? media.getGainNode() : null;
    if (!methods(gain, ['connect'])) return null;
    const connect = gain.connect;
    return ownMethod(gain, 'connect', function(target) {
      const result = Reflect.apply(connect, this, arguments);
      if (!released && target?.constructor?.processorName === 'soundtouch-processor' && methods(target, ['setStretchParameters'])) {
        target.setStretchParameters(SPEECH_STRETCH);
      }
      return result;
    });
  }
  // The streaming clock subtracts SoundTouch's latency from the shown and paused
  // position at other speeds. Babel's table matches the music defaults; the speech
  // tuning answers sooner, so the shared clock gets the matching table.
  function calibrateSpeechDelay(media) {
    const clock = media?.clock;
    if (!methods(clock, ['setProcessingDelay']) || typeof clock.processingDelay !== 'function') return null;
    const native = clock.processingDelay;
    clock.setProcessingDelay(speechProcessingDelay);
    return () => { if (clock.processingDelay === speechProcessingDelay) clock.setProcessingDelay(native); };
  }
  function bindNativeMedia(wave, state) {
    let media = null, releases = [];
    const releaseMedia = () => { for (const release of releases.splice(0)) release?.(); };
    const adopt = () => {
      const next = wave.getMediaElement?.();
      if (released || !state.live || next === media) return;
      releaseMedia();
      media = next;
      const tuned = tuneSoundTouchForSpeech(media);
      releases = [completeStreamingSeek(wave, state, media), tuned, tuned ? calibrateSpeechDelay(media) : null];
    };
    state.releases.push(wave.on('ready', adopt), releaseMedia);
  }
  function bindWave(wave) {
    if (instances.has(wave)) return;
    const state = record(wave), renderer = wave.renderer;
    if (trackInit) bindTrackTime(wave, trackInit);
    bindPauseClock(wave, state);
    if (methods(wave, ['on', 'getMediaElement'])) bindNativeMedia(wave, state);
    if (!renderer || !methods(renderer, ['scrollIntoView']) || !scrollContract(renderer.scrollIntoView) || !renderer.scrollContainer || !renderer.options) {
      unsupported('wave-scroll', 'Native renderer scroll method changed'); return;
    }
    const original = renderer.scrollIntoView;
    const restore = ownMethod(renderer, 'scrollIntoView', function(progress, playing) {
      if (released || !state.live) return Reflect.apply(original, this, arguments);
      return scrollIntoView(this, progress, playing);
    });
    if (restore) { state.releases.push(restore); notify('wave-scroll', 'installed'); }
    else unsupported('wave-scroll', 'Renderer scroll method is not locally writable');
  }
  function adaptClass(value) {
    if (typeof value !== 'function') return value;
    const createDescriptor = Object.getOwnPropertyDescriptor(value, 'create');
    const prototype = Object.getOwnPropertyDescriptor(value, 'prototype')?.value;
    if (typeof createDescriptor?.value !== 'function' || !prototype) return value;
    if (classes.has(value)) return classes.get(value);
    const bind = { regions: bindRegions, timeline: bindTimeline, wave: bindWave }[nativeWaveClassKind(prototype)] ?? null;
    if (!bind) return value;
    const pitchPlayer = bind === bindWave &&
      methods(prototype, ['loadAudio', 'loadBlob', 'getMediaElement', 'setMediaElement', 'setPlaybackRate']);
    function instantiate(args, make) {
      const options = args[0];
      // Current native factories omit backend/media and use the HTML default.
      // Retain source/seek intent for that path as well as explicit backends.
      const media = !released && pitchPlayer && options && !options.media &&
        (options.backend === undefined || options.backend === 'MediaElement' || options.backend === 'WebAudio')
        ? createPitchPreservingMedia(options.container?.ownerDocument || document) : null;
      const input = media ? [{ ...options, backend: 'MediaElement', media: media.element }, ...args.slice(1)] : args;
      try {
        const result = make(input);
        media?.bind(result);
        if (!released) {
          bind(result);
          if (media) instances.get(result).pitchMedia = media;
        }
        return result;
      } catch (error) {
        media?.dispose();
        throw error;
      }
    }
    const create = (...args) => instantiate(args, input => Reflect.apply(value.create, value, input));
    const facade = new Proxy(value, {
      get(target, key, receiver) { return key === 'create' ? create : Reflect.get(target, key, receiver); },
      construct(target, args, newTarget) {
        return instantiate(args, input => Reflect.construct(target, input, newTarget === facade ? target : newTarget));
      }
    });
    classes.set(value, facade);
    return facade;
  }
  function adaptImport(namespace) {
    if (released || !namespace || !['object', 'function'].includes(typeof namespace)) return namespace;
    if (typeof namespace === 'function') return adaptClass(namespace);
    if (namespaces.has(namespace)) return namespaces.get(namespace);
    const replacements = new Map();
    for (const key of Object.keys(namespace)) {
      const value = namespace[key], facade = adaptClass(value);
      if (value !== facade) replacements.set(key, facade);
    }
    if (!replacements.size) return namespace;
    // A separate target also supports webpack's non-configurable export getters.
    const facade = Object.create(Object.getPrototypeOf(namespace));
    for (const key of Reflect.ownKeys(namespace)) {
      const descriptor = Object.getOwnPropertyDescriptor(namespace, key);
      Object.defineProperty(facade, key, { configurable: true, enumerable: descriptor.enumerable, get: () => replacements.has(key) ? replacements.get(key) : namespace[key] });
    }
    namespaces.set(namespace, facade);
    return facade;
  }
  /** Index the active-region query of the handler the track initializer forwards
   * this wave's ticks to, using only the regions plugin registered on that wave. */
  function indexActiveQuery(wave, scope, forward) {
    const plugins = scope.regions.filter(plugin => plugin.wavesurfer === wave);
    if (plugins.length !== 1) {
      unsupported('wave-active-query', 'Native track regions plugin is not registered on its wave');
      return null;
    }
    const [plugin] = plugins, query = scope.query;
    return function(time) {
      const call = () => Reflect.apply(forward, this, arguments);
      if (released || !instances.get(plugin)?.indexSupported) return call();
      const array = plugin.regions, hoisted = query.predicateSource === null;
      let matched = false;
      const result = withOwnFilter(array, function(predicate, thisArg, restore) {
        // A hoisted predicate is not part of the handler's source: judge the function that runs.
        if (this !== array || typeof predicate !== 'function' || (hoisted
          ? !isNativeEligibilityPredicate(predicate)
          : Function.prototype.toString.call(predicate) !== query.predicateSource)) {
          return Array.prototype.filter.call(this, predicate, thisArg);
        }
        matched = true;
        restore();
        const candidates = readNativeRegionState(plugin).index.query(time, time, true);
        // Evaluate Babel's actual exclusion predicate, including its closure,
        // against the current tail. The inclusive end rule belongs only to it.
        let last;
        for (let index = array.length - 1; index >= 0; index--) {
          if (predicate.call(thisArg, array[index], index, array)) { last = array[index]; break; }
        }
        if (last && !candidates.includes(last)) candidates.push(last);
        return candidates.filter(predicate, thisArg);
      }, call, () => unsupported('wave-active-query', 'Native regions filter is not locally writable'));
      if (hoisted && !matched) unsupported('wave-active-query', 'Native region eligibility predicate changed');
      return result;
    };
  }
  /** Waves created by a track initializer: wrap its `timeupdate` forwarder while it registers. */
  function bindTrackTime(wave, scope) {
    const on = wave.on;
    if (typeof on !== 'function') return;
    scope.waves++;
    const restore = ownMethod(wave, 'on', function(name, callback, ...options) {
      if (name === 'timeupdate' && forwardsTimeUpdate(callback)) {
        const indexed = indexActiveQuery(wave, scope, callback);
        if (indexed) { scope.indexed++; callback = indexed; }
      }
      return Reflect.apply(on, this, [name, callback, ...options]);
    });
    if (restore) scope.restores.push(restore);
    else unsupported('wave-active-query', 'Wave event registration is not locally writable');
  }
  /** Babel's track initializer passes its per-track handlers to the compiled wave creation
   * function; only the initializer's source exposes them. */
  function adaptCallback(callback) {
    if (typeof callback !== 'function') return callback;
    if (callbacks.has(callback)) return callbacks.get(callback);
    if (released) return callback;
    const query = readNativeTrackInit(callback);
    let adapted = callback;
    if (query === null) unsupported('wave-active-query', 'Native active-region query changed');
    else if (query) {
      adapted = function() {
        if (released) return Reflect.apply(callback, this, arguments);
        const outer = trackInit, scope = { query, regions: [], restores: [], waves: 0, indexed: 0 };
        trackInit = scope;
        try { return Reflect.apply(callback, this, arguments); }
        finally {
          trackInit = outer;
          for (const restore of scope.restores) restore();
          if (scope.indexed) notify('wave-active-query', 'installed');
          else if (scope.waves) unsupported('wave-active-query', 'Native track time forwarding changed');
        }
      };
    }
    callbacks.set(callback, adapted);
    return adapted;
  }
  /** The compiled workbench (2026-12-09) keeps its track initializer in a ref, `useRef(init)`, which an
   * effect re-assigns (`ref.current = init`) and the track effects call (`ref.current(track)`).
   * Inspect each ref once, at mount; only a track initializer's ref reads back adapted callbacks. */
  function adaptRef(ref) {
    if (released || refs.has(ref)) return ref;
    refs.add(ref);
    const descriptor = Object.getOwnPropertyDescriptor(ref, 'current');
    if (!descriptor || !('value' in descriptor) || adaptCallback(descriptor.value) === descriptor.value) return ref;
    if (!descriptor.configurable) {
      unsupported('wave-active-query', 'Native track initializer ref is not locally writable');
      return ref;
    }
    let value = descriptor.value;
    const get = () => adaptCallback(value);
    Object.defineProperty(ref, 'current', { configurable: true, enumerable: descriptor.enumerable, get, set: next => { value = next; } });
    adaptedRefs.add(() => {
      if (Object.getOwnPropertyDescriptor(ref, 'current')?.get !== get) return;
      Object.defineProperty(ref, 'current', { configurable: true, enumerable: descriptor.enumerable, writable: true, value });
    });
    return ref;
  }
  return {
    adaptImport, adaptCallback, adaptRef,
    release() {
      if (released) return;
      released = true;
      for (const state of [...owned]) state.release();
      for (const restore of adaptedRefs) restore();
      adaptedRefs.clear();
    }
  };
}
