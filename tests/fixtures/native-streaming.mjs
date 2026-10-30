import { readFileSync } from 'node:fs';
import { nativeFactorySource } from './native-factory-source.mjs';

const capture = JSON.parse(readFileSync(new URL('./native-streaming-capture.json', import.meta.url), 'utf8'));
export const { Clock, Pcm, Media } = new Function('setInterval', 'clearInterval', `
  const Events = (${capture.events});
  const nl = { Z: Events };
  const n_ = { Play: 'play', Pause: 'pause', Playing: 'playing', Waiting: 'waiting',
    Seeking: 'seeking', TimeUpdate: 'timeupdate', Ended: 'ended' };
  ${Object.values(capture.support).map(text => /^(class|function) /.test(text) ? text : `const ${text};`).join('\n')}
  const Clock = (${capture.clock});
  const Pcm = (${capture.pcm});
  const Media = (${capture.media});
  return { Clock, Pcm, Media };
`)(() => 1, () => {});
const Wave = new Function('AudioBuffer', `
  const exports = {};
  (${nativeFactorySource(99407)})({}, exports, {
    d(target, definitions) {
      for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get });
    }
  });
  return exports.Z;
`)({ prototype: {} });

export function audioBuffer(channels, sampleRate = 32000) {
  return { sampleRate, numberOfChannels: channels.length, length: channels[0].length,
    duration: channels[0].length / sampleRate, getChannelData(index) { return channels[index]; } };
}
function context() {
  const node = () => ({ connections: [], disconnects: 0, connect(target) { this.connections.push(target); },
    disconnect() { this.disconnects++; } });
  return {
    sampleRate: 32000, currentTime: 0, baseLatency: 0, destination: {}, scheduled: [], decoded: null, inputs: [],
    async decodeAudioData(bytes) { this.inputs.push(bytes); return this.decoded; },
    createGain() { return { ...node(), gain: { value: 1 } }; },
    createStereoPanner() { return { ...node(), pan: { value: 0 } }; },
    createBuffer(count, frames, rate) {
      const channels = Array.from({ length: count }, () => new Float32Array(frames));
      return { ...audioBuffer(channels, rate), copyToChannel(samples, index) { channels[index].set(samples); } };
    },
    createBufferSource() {
      const source = { ...node(), buffer: null, playbackRate: { value: 1 },
        start(time, offset) { this.started = { time, offset }; }, stop() { this.stopped = true; } };
      this.scheduled.push(source);
      return source;
    }
  };
}
export async function fixture({ tracks = 1, frames = 96000, channelCount = 1 } = {}) {
  const ctx = context();
  const clock = new Clock(ctx);
  const entries = [];
  for (let track = 0; track < tracks; track++) {
    const interleaved = new Float32Array(frames * channelCount).fill((track + 1) / 16);
    const pcm = new Pcm(`https://audio.example/track-${track}.wav`, {
      sampleRate: ctx.sampleRate, channels: channelCount, bytesPerFrame: 4 * channelCount, encoding: 'float32'
    }, 44, frames, new Uint8Array(interleaved.buffer), { cancel() {} }, new AbortController());
    await pcm.pump();
    const media = new Media(clock, pcm);
    media.joinClock();
    const wave = Object.assign(Object.create(Wave.prototype), {
      listeners: {}, media, mediaSubscriptions: [], decodedData: null,
      options: { media, sampleRate: 8000 }, stopAtPosition: null, abortController: null,
      timer: { start() {}, stop() {} },
      renderer: { render() {}, renderProgress() {} }
    });
    entries.push({ pcm, media, wave });
  }
  return { ctx, clock, entries };
}
