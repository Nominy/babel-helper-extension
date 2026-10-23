interface NativeWave {
  stopAtPosition?: number | null;
  play(start?: number, end?: number): Promise<void>;
  pause(): void;
  setSrc(url: string, blob?: Blob): void;
  setTime(seconds: number): void;
  on(event: string, callback: () => void): () => void;
}

type TransportKind = 'play' | 'pause';
interface TransportRequest {
  element: HTMLAudioElement;
  kind: TransportKind;
  active: boolean;
  grouped: boolean;
}
const transportBatches = new WeakMap<Document, Map<TransportKind, Set<TransportRequest>>>();

function requestTransport(documentRef: Document, element: HTMLAudioElement, kind: TransportKind) {
  let batches = transportBatches.get(documentRef);
  if (!batches) transportBatches.set(documentRef, batches = new Map());
  let pending = batches.get(kind);
  if (!pending) {
    const batch = pending = new Set<TransportRequest>();
    batches.set(kind, batch);
    queueMicrotask(() => {
      batches!.delete(kind);
      let first: HTMLAudioElement | null = null, grouped = false;
      for (const request of batch) {
        if (!request.active) continue;
        if (first && first !== request.element) grouped = true;
        first = request.element;
      }
      if (grouped) for (const request of batch) request.grouped = request.active;
      batch.clear();
    });
  }
  const request = { element, kind, active: true, grouped: false };
  pending.add(request);
  return request;
}

export interface PitchPreservingMedia {
  element: HTMLAudioElement;
  bind(wave: NativeWave): void;
  isGroupedTransport(kind: TransportKind): boolean;
  dispose(): void;
}

// Playback, clocks and events belong to the browser. Only source-transition intent
// is retained here: an unloaded element cannot always accept a seek immediately.
export function createPitchPreservingMedia(documentRef: Document = document): PitchPreservingMedia {
  const element = documentRef.createElement('audio');
  element.preload = 'auto';
  element.preservesPitch = true;
  const view = documentRef.defaultView;
  const schedule = view ? view.setTimeout.bind(view) : globalThis.setTimeout.bind(globalThis);
  const cancel = view ? view.clearTimeout.bind(view) : globalThis.clearTimeout.bind(globalThis);
  const urls = view?.URL || URL;
  const restores: (() => boolean)[] = [];
  const listeners: [string, EventListener][] = [];
  const transportRequests = new Set<TransportRequest>();
  let disposed = false, wave: NativeWave | null = null, unbind: (() => void) | null = null;
  let pendingTime: number | null = null, seekIntent = 0, changingSource = false;
  let deadline: number | null = null, waiting = false;
  let selectedRate = element.playbackRate, selectedVolume = element.volume, selectedMuted = element.muted;
  let ownedBlob: string | null = null, settingSource = false, requestedTime: number | null = null;

  function beginTransport(kind: TransportKind) {
    const request = requestTransport(documentRef, element, kind);
    transportRequests.add(request);
    return request;
  }
  function finishTransport(request: TransportRequest | null) {
    if (!request) return;
    request.active = false;
    transportRequests.delete(request);
  }
  function clearTransport(kind?: TransportKind) {
    for (const request of transportRequests) if (!kind || request.kind === kind) finishTransport(request);
  }

  function own(owner: object, key: string, descriptor: PropertyDescriptor) {
    const previous = Object.getOwnPropertyDescriptor(owner, key);
    Object.defineProperty(owner, key, { configurable: true, enumerable: previous?.enumerable ?? false, ...descriptor });
    const installed = Object.getOwnPropertyDescriptor(owner, key)!;
    restores.push(() => {
      const current = Object.getOwnPropertyDescriptor(owner, key);
      if (!current || current.get !== installed.get || current.set !== installed.set ||
          current.value !== installed.value || current.writable !== installed.writable ||
          current.enumerable !== installed.enumerable || current.configurable !== installed.configurable) return false;
      if (previous) Object.defineProperty(owner, key, previous);
      else delete (owner as Record<string, unknown>)[key];
      return true;
    });
  }
  function accessor(key: string): PropertyDescriptor {
    let owner: object | null = element;
    while (owner) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, key);
      if (descriptor?.get && descriptor?.set) return descriptor;
      owner = Object.getPrototypeOf(owner);
    }
    throw new TypeError(`Native audio accessor missing: ${key}`);
  }
  const time = accessor('currentTime'), source = accessor('src');
  const rate = accessor('playbackRate'), volume = accessor('volume'), muted = accessor('muted');
  const removeAttribute = element.removeAttribute, setAttribute = element.setAttribute, load = element.load;
  const nativeTime = () => time.get!.call(element) as number;
  function clearDeadline() {
    if (deadline !== null) cancel(deadline);
    deadline = null;
  }
  function armDeadline() {
    clearDeadline();
    const end = wave?.stopAtPosition;
    if (disposed || !wave || !Number.isFinite(end) || end == null || element.paused || element.ended || element.seeking) return;
    const remaining = end - nativeTime();
    if (remaining <= 0) { wave.pause(); return; }
    if (waiting || element.readyState < 3 || !(element.playbackRate > 0)) return;
    // This is one media-clock deadline, not a polling clock. If buffering or timer
    // rounding beats the media clock, native progress/playing events re-arm it.
    deadline = schedule(() => {
      deadline = null;
      if (!disposed && wave && wave.stopAtPosition === end && !element.paused &&
          !element.seeking && nativeTime() >= end) wave.pause();
    }, Math.min(2147483647, Math.ceil(remaining / element.playbackRate * 1000) + 1));
  }
  function retainSourceIntent() {
    if (disposed) return;
    if (!changingSource) {
      if (pendingTime === null) pendingTime = nativeTime();
      changingSource = true;
    }
    clearDeadline();
    waiting = true;
  }
  function restoreSelection() {
    rate.set!.call(element, selectedRate);
    volume.set!.call(element, selectedVolume);
    muted.set!.call(element, selectedMuted);
    element.preservesPitch = true;
  }
  function applyPendingTime() {
    if (disposed || pendingTime === null || element.readyState === 0) return;
    const intent = seekIntent;
    const duration = element.duration;
    const target = Number.isFinite(duration) ? Math.min(pendingTime, duration) : pendingTime;
    if (Math.abs(nativeTime() - target) > 0.000001) {
      try { time.set!.call(element, target); }
      catch (error) {
        if ((error as DOMException).name === 'InvalidStateError') return;
        throw error;
      }
    }
    if (intent === seekIntent && !element.seeking && Math.abs(nativeTime() - target) <= 0.000001) pendingTime = null;
  }
  own(element, 'currentTime', {
    get() { return time.get!.call(this); },
    set(value: number) {
      if (disposed) { time.set!.call(this, value); return; }
      const previous = pendingTime;
      const intent = ++seekIntent;
      // Player.setTime clamps to getDuration(), which is zero before metadata.
      // Retain the caller's seconds, not that temporary native clamp. Browser
      // source resets do not call this setter; a genuine seek to zero still wins.
      const target = changingSource && element.readyState === 0 && requestedTime !== null ? requestedTime : value;
      pendingTime = Number.isFinite(target) && target >= 0 ? target : null;
      try { time.set!.call(this, value); }
      catch (error) {
        if ((error as DOMException).name === 'InvalidStateError' && pendingTime !== null && element.readyState === 0) return;
        if (intent === seekIntent) pendingTime = previous;
        throw error;
      }
      if (element.readyState > 0 && !element.seeking && intent === seekIntent) pendingTime = null;
      armDeadline();
    }
  });
  own(element, 'src', {
    get() { return source.get!.call(this); },
    set(value: string) {
      if (!settingSource && ownedBlob && value !== element.src) {
        urls.revokeObjectURL(ownedBlob); ownedBlob = null;
      }
      retainSourceIntent();
      source.set!.call(this, value);
      if (!disposed) restoreSelection();
    }
  });
  own(element, 'playbackRate', {
    get() { return rate.get!.call(this); },
    set(value: number) {
      rate.set!.call(this, value);
      if (!disposed) { selectedRate = rate.get!.call(this); element.preservesPitch = true; armDeadline(); }
    }
  });
  own(element, 'volume', {
    get() { return volume.get!.call(this); },
    set(value: number) { volume.set!.call(this, value); if (!disposed) selectedVolume = volume.get!.call(this); }
  });
  own(element, 'muted', {
    get() { return muted.get!.call(this); },
    set(value: boolean) { muted.set!.call(this, value); if (!disposed) selectedMuted = muted.get!.call(this); }
  });
  own(element, 'removeAttribute', { writable: true, value: function(name: string) {
    if (name.toLowerCase() === 'src') {
      if (!settingSource && ownedBlob) { urls.revokeObjectURL(ownedBlob); ownedBlob = null; }
      retainSourceIntent();
    }
    const result = removeAttribute.call(this, name);
    if (!disposed && name.toLowerCase() === 'src') restoreSelection();
    return result;
  } });
  own(element, 'setAttribute', { writable: true, value: function(name: string, value: string) {
    if (name.toLowerCase() === 'src') {
      if (!settingSource && ownedBlob && value !== element.src) {
        urls.revokeObjectURL(ownedBlob); ownedBlob = null;
      }
      retainSourceIntent();
    }
    setAttribute.call(this, name, value);
    if (!disposed && name.toLowerCase() === 'src') restoreSelection();
  } });
  own(element, 'load', { writable: true, value: function() {
    retainSourceIntent();
    load.call(this);
    if (!disposed) restoreSelection();
  } });
  function listen(name: string, callback: () => void) {
    listeners.push([name, callback]);
    element.addEventListener(name, callback);
  }
  listen('loadedmetadata', () => {
    changingSource = false;
    restoreSelection();
    applyPendingTime();
    armDeadline();
  });
  listen('seeked', () => {
    // The browser has completed its latest seek. While playing, its live clock
    // can already be past the requested point when this queued event arrives.
    // Reapplying that point would create an endless seek/replay loop.
    if (!element.seeking && element.readyState > 0) pendingTime = null;
    armDeadline();
  });
  listen('seeking', clearDeadline);
  listen('playing', () => { waiting = false; armDeadline(); });
  listen('waiting', () => { waiting = true; clearDeadline(); });
  listen('timeupdate', armDeadline);
  listen('ratechange', armDeadline);
  listen('pause', clearDeadline);
  listen('ended', clearDeadline);
  listen('emptied', () => { clearDeadline(); queueMicrotask(() => clearTransport()); });
  listen('abort', clearDeadline);
  listen('error', clearDeadline);

  function dispose() {
    if (disposed) return;
    disposed = true;
    pendingTime = null;
    clearDeadline();
    clearTransport();
    unbind?.(); unbind = null;
    for (const [name, callback] of listeners) element.removeEventListener(name, callback);
    listeners.length = 0;
    element.pause();
    if (ownedBlob) urls.revokeObjectURL(ownedBlob);
    ownedBlob = null;
    removeAttribute.call(element, 'src');
    load.call(element);
    element.remove();
    wave = null;
    const deferred = restores.filter(restore => !restore());
    restores.length = 0;
    // Later destroy listeners may be descriptor owners layered over ours. Their
    // synchronous restoration must finish before our final ownership-only retry.
    if (deferred.length) queueMicrotask(() => { for (const restore of deferred) restore(); });
  }
  return {
    element,
    isGroupedTransport(kind) {
      for (const request of transportRequests) if (request.kind === kind && request.active && request.grouped) return true;
      return false;
    },
    bind(instance) {
      if (disposed) throw new Error('Pitch-preserving media is disposed');
      if (wave === instance) return;
      if (wave) throw new Error('Pitch-preserving media is already bound');
      wave = instance;
      const play = instance.play, pause = instance.pause, setSrc = instance.setSrc, setTime = instance.setTime;
      own(instance, 'play', { writable: true, value: function(this: NativeWave, start?: number, end?: number) {
        const request = element.paused ? beginTransport('play') : null;
        clearDeadline();
        try {
          return play.call(this, start, end)
            .then(value => { if (!disposed) armDeadline(); return value; })
            .finally(() => finishTransport(request));
        } catch (error) { finishTransport(request); throw error; }
      } });
      own(instance, 'pause', { writable: true, value: function(this: NativeWave) {
        const request = !element.paused ? beginTransport('pause') : null;
        try { return pause.call(this); }
        catch (error) { finishTransport(request); throw error; }
      } });
      own(instance, 'setTime', { writable: true, value: function(this: NativeWave, seconds: number) {
        const previous = requestedTime;
        requestedTime = seconds;
        try { return setTime.call(this, seconds); }
        finally { requestedTime = previous; }
      } });
      own(instance, 'setSrc', { writable: true, value: function(this: NativeWave, url: string, blob?: Blob) {
        const before = element.src;
        let result: void;
        settingSource = true;
        try { result = setSrc.call(this, url, blob); }
        finally { settingSource = false; }
        const after = element.src;
        if (before !== after) ownedBlob = blob && after.startsWith('blob:') ? after : null;
        return result;
      } });
      // Register after WaveSurfer's media listeners: its reactive play/pause
      // publications run in microtasks queued by those listeners.
      listen('pause', () => { queueMicrotask(() => clearTransport('pause')); });
      unbind = instance.on('destroy', dispose);
    },
    dispose
  };
}
