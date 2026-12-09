interface StreamingFormat {
  sampleRate: number;
  channels: number;
  bytesPerFrame: number;
  encoding: unknown;
}
interface StreamingPcm {
  format: StreamingFormat;
  channels: Float32Array[];
  totalFrames: number;
  framesAvailable: number;
  complete: boolean;
  error: unknown;
  url: string;
  duration: number;
  ahead: { filled: number; controller: AbortController } | null;
  requestFrom(frame: number): void;
  availableFrom(frame: number): number;
}
interface StreamingClock {
  context: AudioContext;
  paused: boolean;
  members: Set<StreamingMedia>;
  pause(): void;
  seek(time: number): void;
  setRate(rate: number): void;
}
interface StreamingMedia {
  pcm: StreamingPcm;
  clock: StreamingClock;
  context: AudioContext;
  offset: number;
  released: boolean;
  error: unknown;
  src: string;
  currentSrc: string;
  sources: AudioBufferSourceNode[];
  gainNode: GainNode;
  muteNode: GainNode;
  pannerNode: StereoPannerNode;
  onTransportReset(listener: (...args: unknown[]) => void): unknown;
}
export interface PreparedStreamingSource {
  readonly channels: Float32Array[];
  /** Renderer-only samples: WaveSurfer may normalize these in place. */
  readonly peaks: Float32Array[];
  readonly duration: number;
}
export interface NativeStreamingSource {
  readonly media: StreamingMedia;
  readonly pcm: StreamingPcm;
  readonly clock: StreamingClock;
  readonly context: AudioContext;
  readonly src: string;
  readonly original: PreparedStreamingSource;
  readonly current: PreparedStreamingSource;
  isCurrent(): boolean;
  assertCurrent(): void;
  prepare(bytes: ArrayBuffer): Promise<PreparedStreamingSource>;
  /** Caller pauses the shared clock first; restores are ownership checked too. */
  apply(source: PreparedStreamingSource): () => void;
}

function unsupported(reason: string): never {
  throw new Error(`Denoising isn't supported for this audio (${reason}).`);
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
function validChannels(channels: unknown, count: number, frames: number): channels is Float32Array[] {
  return Array.isArray(channels) && channels.length === count &&
    channels.every(channel => channel instanceof Float32Array && channel.length === frames);
}

// Keep rendering memory bounded and independent of audible PCM. Each bucket retains
// its signed largest sample; no renderer receives a view into the scheduler's data.
function waveformPeaks(channels: Float32Array[], sampleRate: number): Float32Array[] {
  const stride = Math.max(1, Math.floor(sampleRate / 8000));
  return channels.map(channel => {
    const peaks = new Float32Array(Math.ceil(channel.length / stride));
    for (let start = 0, bucket = 0; start < channel.length; start += stride, bucket++) {
      let peak = 0;
      const end = Math.min(start + stride, channel.length);
      for (let frame = start; frame < end; frame++) {
        const sample = channel[frame];
        if (!Number.isFinite(sample)) unsupported('decoded PCM contains non-finite samples');
        if (Math.abs(sample) > Math.abs(peak)) peak = sample;
      }
      peaks[bucket] = peak;
    }
    return peaks;
  });
}

interface StreamingEvents {
  on(event: string, listener: (...args: unknown[]) => void): () => void;
}

const DOWNLOAD_FAILED = "Babel couldn't download the audio. Reload the task.";

/**
 * Resolves when every Babel streaming player has its complete Original PCM.
 * Waits on the native PCM `complete` event; a stream error, a released player
 * (`emptied`) or the caller's abort rejects. Non-streaming players resolve now.
 */
export function waitForNativeStreamingDownload(
  waves: { getMediaElement?(): unknown }[], signal?: AbortSignal, onWaiting?: () => void
): Promise<void> {
  const pending: { pcm: StreamingPcm & StreamingEvents; media: StreamingMedia & StreamingEvents }[] = [];
  for (const wave of waves) {
    const value = wave.getMediaElement?.();
    if (!record(value) || !record(value.pcm)) continue;
    const media = value as unknown as StreamingMedia & StreamingEvents;
    const pcm = media.pcm as StreamingPcm & StreamingEvents;
    if (pcm.error) return Promise.reject(new Error(DOWNLOAD_FAILED));
    if (pcm.complete === true && pcm.framesAvailable === pcm.totalFrames) continue;
    if (typeof pcm.on !== 'function' || typeof media.on !== 'function') {
      return Promise.reject(new Error("Denoising isn't supported for this audio (download events unavailable)."));
    }
    pending.push({ pcm, media });
  }
  if (!pending.length) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  onWaiting?.();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const releases: (() => void)[] = [];
  let remaining = pending.length, settled = false;
  const settle = (error?: unknown) => {
    if (settled) return;
    settled = true;
    for (const release of releases) release();
    signal?.removeEventListener('abort', abort);
    if (error) reject(error); else resolve();
  };
  const abort = () => settle(new DOMException('Aborted', 'AbortError'));
  signal?.addEventListener('abort', abort, { once: true });
  for (const { pcm, media } of pending) {
    let done = false;
    releases.push(pcm.on('complete', () => {
      if (done) return;
      done = true;
      if (--remaining === 0) settle();
    }));
    releases.push(pcm.on('error', () => settle(new Error(DOWNLOAD_FAILED))));
    releases.push(media.on('emptied', () => settle(new Error('The audio changed while downloading. Try again.'))));
  }
  return promise;
}

/**
 * Native media/PCM/shared-clock contract verified against streaming module 52854 (editor 72850).
 * Never assign src or call loadBlob: that releases the media, leaves its clock and aborts PCM.
 * Completed PCM requestFrom is inert; media startSegment reads PCM channels directly.
 */
export function readNativeStreamingSource(wave: { getMediaElement?(): unknown }): NativeStreamingSource | null {
  const value = wave.getMediaElement?.();
  if (!record(value) || !('pcm' in value || 'onTransportReset' in value)) return null;
  if (!record(value.pcm) || !record(value.clock) || !record(value.context)) {
    unsupported('native media/PCM/shared-clock contract is missing; refresh the Babel editor');
  }
  const media = value as unknown as StreamingMedia;
  const { pcm, clock, context } = media;
  const format = pcm.format;
  if (!record(format) || !Number.isSafeInteger(format.sampleRate) || format.sampleRate <= 0 ||
      !Number.isSafeInteger(format.channels) || format.channels <= 0 ||
      !((format.encoding === 'pcm16' && format.bytesPerFrame === 2 * format.channels) ||
        (format.encoding === 'float32' && format.bytesPerFrame === 4 * format.channels)) ||
      !Number.isSafeInteger(pcm.totalFrames) || pcm.totalFrames <= 0 ||
      !validChannels(pcm.channels, format.channels, pcm.totalFrames)) {
    unsupported('native PCM format or channel storage is unsupported');
  }
  if (typeof context.decodeAudioData !== 'function' || context.sampleRate !== format.sampleRate ||
      clock.context !== context || !(clock.members instanceof Set) ||
      typeof clock.pause !== 'function' || typeof clock.seek !== 'function' || typeof clock.setRate !== 'function' ||
      typeof media.onTransportReset !== 'function' || typeof pcm.requestFrom !== 'function' ||
      typeof pcm.availableFrom !== 'function' || !Array.isArray(media.sources) ||
      !media.gainNode || !media.muteNode || !media.pannerNode) {
    unsupported('native context, transport or shared-clock ownership is unsupported');
  }
  const slot = Object.getOwnPropertyDescriptor(pcm, 'channels');
  if (!slot || !('value' in slot) || !slot.writable) unsupported('native PCM channel slot is not writable');
  const src = media.src;
  const members = clock.members;
  const { sampleRate, channels: channelCount, bytesPerFrame, encoding } = format;
  const frames = pcm.totalFrames;
  const duration = frames / sampleRate;
  const { gainNode, muteNode, pannerNode } = media;
  let committedChannels = pcm.channels;
  const preparedSources = new WeakSet<PreparedStreamingSource>();

  function assertCurrent(): void {
    if (wave.getMediaElement?.() !== media || media.pcm !== pcm || media.clock !== clock ||
        media.context !== context || clock.context !== context || clock.members !== members || !members.has(media) ||
        media.released !== false || !src || media.src !== src || media.currentSrc !== src || pcm.url !== src ||
        media.gainNode !== gainNode || media.muteNode !== muteNode || media.pannerNode !== pannerNode) {
      unsupported('source or transport ownership changed; select the current recording again');
    }
    if (media.offset !== 0) unsupported('nonzero native track offset is not supported');
    if (pcm.error !== null || media.error !== null) unsupported('native audio stream failed; reload the recording');
    if (pcm.complete !== true || pcm.framesAvailable !== frames) {
      unsupported('wait for the original recording to finish downloading before changing enhancement');
    }
    if (pcm.format !== format || format.sampleRate !== sampleRate || format.channels !== channelCount ||
        format.bytesPerFrame !== bytesPerFrame || format.encoding !== encoding || context.sampleRate !== sampleRate ||
        pcm.totalFrames !== frames || pcm.duration !== duration || pcm.channels !== committedChannels ||
        !validChannels(committedChannels, channelCount, frames)) {
      unsupported('PCM timing, format or channel ownership changed; select the current recording again');
    }
  }
  assertCurrent();

  function makeSource(channels: Float32Array[], lazyPeaks = false): PreparedStreamingSource {
    let peaks = lazyPeaks ? undefined : waveformPeaks(channels, sampleRate);
    const source = Object.freeze({ channels, get peaks() { return peaks ??= waveformPeaks(channels, sampleRate); }, duration });
    preparedSources.add(source);
    return source;
  }
  const original = makeSource(committedChannels, true);
  let current = original;
  function apply(source: PreparedStreamingSource): () => void {
    assertCurrent();
    if (clock.paused !== true || media.sources.length !== 0) {
      unsupported('pause the shared native transport before replacing PCM');
    }
    if (!preparedSources.has(source) || !validChannels(source.channels, channelCount, frames)) {
      unsupported('replacement was not prepared for this native source');
    }
    // Babel keeps the last seek-ahead range reader after the main download
    // completes. A read still awaiting bytes would append Original samples into
    // the newly committed channels; the complete stream no longer needs it.
    if (pcm.ahead && !pcm.ahead.controller.signal.aborted) pcm.ahead.controller.abort();
    const previous = current;
    pcm.channels = source.channels;
    committedChannels = source.channels;
    current = source;
    return () => {
      assertCurrent();
      if (current !== source) unsupported('a newer replacement owns this source; rollback was not applied');
      apply(previous);
    };
  }
  return {
    media, pcm, clock, context, src, original,
    get current() { return current; },
    assertCurrent,
    isCurrent() { try { assertCurrent(); return true; } catch { return false; } },
    async prepare(bytes) {
      assertCurrent();
      // decodeAudioData may detach its input. Retain the caller's successful download.
      const decoded = await context.decodeAudioData(bytes.slice(0));
      assertCurrent();
      if (decoded.sampleRate !== sampleRate || decoded.numberOfChannels !== channelCount ||
          decoded.length !== frames || decoded.duration !== duration) {
        unsupported('replacement sample rate, channel count or frame count differs from the original recording');
      }
      const channels = Array.from({ length: channelCount }, (_, index) => decoded.getChannelData(index));
      if (!validChannels(channels, channelCount, frames)) unsupported('decoded channel storage is invalid');
      return makeSource(channels);
    },
    apply
  };
}
