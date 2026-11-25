import assert from 'node:assert/strict';
import { nativeFactorySource, nativeWaveModuleId } from './native-factory-source.mjs';

const exports = {};
const require = () => { throw new Error('Unexpected captured native dependency'); };
require.d = (target, entries) => { for (const [key, get] of Object.entries(entries)) Object.defineProperty(target, key, { get }); };
new Function(`return (${nativeFactorySource(nativeWaveModuleId)})`)()({}, exports, require);
export const NativeWave = exports.A;
const NativePlayer = Object.getPrototypeOf(NativeWave);

export class Clock {
  now = 0;
  next = 0;
  timers = new Map();
  setTimeout(callback, delay) { const id = ++this.next; this.timers.set(id, { at: this.now + delay, callback }); return id; }
  clearTimeout(id) { this.timers.delete(id); }
  advance(milliseconds) {
    this.now += milliseconds;
    for (const [id, timer] of [...this.timers]) if (timer.at <= this.now && this.timers.delete(id)) timer.callback();
  }
  get deadline() { return this.timers.size ? Math.min(...[...this.timers.values()].map(timer => timer.at)) : null; }
}

// Only the browser's resource selection, media clock and asynchronous seeks are
// modeled. Captured WaveSurfer loading, transport, accessors and events run intact.
export class BrowserAudio extends EventTarget {
  #src = '';
  #position = 0;
  #at = 0;
  #rate = 1;
  #volume = 1;
  #muted = false;
  #paused = true;
  #duration = NaN;
  #ready = 0;
  #seeking = false;
  pendingSeek = null;
  rejectEmptySeek = false;
  removed = false;
  loadCalls = 0;
  deferTransport = false;
  activeListeners = new Map();
  constructor(clock) { super(); this.clock = clock; }
  addEventListener(name, callback, options) {
    super.addEventListener(name, callback, options);
    if (!this.activeListeners.has(name)) this.activeListeners.set(name, new Set());
    this.activeListeners.get(name).add(callback);
  }
  removeEventListener(name, callback, options) { super.removeEventListener(name, callback, options); this.activeListeners.get(name)?.delete(callback); }
  emit(name) {
    const dispatch = () => this.dispatchEvent(new Event(name));
    if (this.deferTransport && ['play', 'pause', 'playing'].includes(name)) queueMicrotask(dispatch);
    else dispatch();
  }
  get src() { return this.#src; }
  set src(value) { this.#src = String(value); this.selectResource(); }
  get currentSrc() { return this.#ready ? this.#src : ''; }
  get currentTime() {
    return this.#position + (!this.#paused && !this.#seeking && this.#ready >= 3 ? (this.clock.now - this.#at) * this.#rate / 1000 : 0);
  }
  set currentTime(value) {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite seek');
    if (!this.#ready) {
      if (this.rejectEmptySeek) throw new DOMException('Metadata unavailable', 'InvalidStateError');
      this.#position = value;
      return;
    }
    this.#position = value;
    this.#at = this.clock.now;
    this.pendingSeek = value;
    this.#seeking = true;
    this.emit('seeking');
  }
  get playbackRate() { return this.#rate; }
  set playbackRate(value) {
    if (!Number.isFinite(value) || value <= 0) throw new DOMException('Unsupported rate', 'NotSupportedError');
    this.#position = this.currentTime;
    this.#at = this.clock.now;
    this.#rate = value;
    this.emit('ratechange');
  }
  get volume() { return this.#volume; }
  set volume(value) { this.#volume = value; this.emit('volumechange'); }
  get muted() { return this.#muted; }
  set muted(value) { this.#muted = Boolean(value); this.emit('volumechange'); }
  get paused() { return this.#paused; }
  get seeking() { return this.#seeking; }
  get ended() { return false; }
  get duration() { return this.#duration; }
  get readyState() { return this.#ready; }
  canPlayType() { return 'probably'; }
  removeAttribute(name) { if (name.toLowerCase() === 'src') { this.#src = ''; this.selectResource(); } }
  setAttribute(name, value) { if (name.toLowerCase() === 'src') { this.#src = value; this.selectResource(); } }
  selectResource() {
    this.#position = 0; this.#at = this.clock.now; this.#paused = true;
    this.#ready = 0; this.#duration = NaN; this.#seeking = false; this.pendingSeek = null;
    this.#rate = 1; this.#volume = 1; this.#muted = false;
    this.emit('emptied');
  }
  metadata(duration = 90) {
    this.#position = 0; this.#duration = duration; this.#ready = 1;
    this.#rate = 1; this.#volume = 1; this.#muted = false;
    this.emit('durationchange'); this.emit('loadedmetadata');
  }
  completeSeek(position = this.pendingSeek, notify = true) {
    assert.notEqual(position, null, 'Browser has an outstanding seek');
    this.pendingSeek = null; this.#position = position; this.#at = this.clock.now;
    this.#seeking = false; this.#ready = 4;
    if (notify) this.emit('seeked');
  }
  play() {
    if (this.#paused) {
      this.#paused = false; this.#at = this.clock.now;
      this.emit('play'); if (this.#ready >= 3) this.emit('playing');
    }
    return Promise.resolve();
  }
  pause() {
    const wasPaused = this.#paused;
    this.#position = this.currentTime; this.#at = this.clock.now; this.#paused = true;
    if (!wasPaused) this.emit('pause');
  }
  waitForData() { this.#position = this.currentTime; this.#at = this.clock.now; this.#ready = 2; this.emit('waiting'); }
  resume() { this.#at = this.clock.now; this.#ready = 4; this.emit('playing'); }
  canPlay() { this.#ready = 4; this.emit('canplay'); }
  load() { this.loadCalls++; this.selectResource(); }
  remove() { this.removed = true; }
}

export function createNativeWave(media) {
  const wave = new NativePlayer({ media });
  Object.setPrototypeOf(wave, NativeWave.prototype);
  Object.assign(wave, {
    subscriptions: [], mediaSubscriptions: [], reactiveCleanups: [], plugins: [], decodedData: null, stopAtPosition: null,
    options: { media, sampleRate: 48000 },
    timer: { start() {}, stop() {}, destroy() {} }, renderer: { renderProgress() {}, render() {}, destroy() {} }
  });
  wave.initPlayerEvents();
  return wave;
}
