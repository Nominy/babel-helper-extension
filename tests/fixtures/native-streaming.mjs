import ts from 'typescript';
import { nativeFactorySource, nativeFactoryExports, nativeEmitterModuleId, nativePcmModuleId, nativePcmStream, nativeStreamingModuleId, nativeWaveModuleId } from './native-factory-source.mjs';
import { nativeCapture } from './native-render-capture.mjs';

const capture = nativeCapture(nativeStreamingModuleId);
// Babel's streaming playback module imports its WAV/PCM codec helpers (errors, header parsing, sample conversion).
const pcmImport = capture.one(node => ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) &&
  node.initializer.arguments.length === 1 && ts.isNumericLiteral(node.initializer.arguments[0]) &&
  Number(node.initializer.arguments[0].text) === nativePcmModuleId);
function nativeClass(...methods) {
  const node = capture.one(node => ts.isClassDeclaration(node) &&
    methods.every(name => node.members.some(member => member.name?.getText(capture.ast) === name)));
  const parent = node.heritageClauses?.[0]?.types[0]?.expression;
  const bindings = capture.bindings([[pcmImport.name, nativeFactoryExports(nativePcmModuleId)],
    ...parent ? [[parent.expression, nativeFactoryExports(nativeEmitterModuleId)]] : []]);
  return capture.evaluate(node, bindings, { setInterval: () => 1, clearInterval() {} });
}
export const Clock = nativeClass('setBounds', 'coveredUntil', 'broadcast');
export const Pcm = nativeClass('open', 'requestFrom', 'appendAhead');
export const Media = nativeClass('joinClock', 'onTransportReset', 'startSegment');
const Wave = new Function('AudioBuffer', `
  const exports = {};
  (${nativeFactorySource(nativeWaveModuleId)})({}, exports, {
    d(target, definitions) {
      for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get });
    }
  });
  return exports.A;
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
    }, 44, frames, new Uint8Array(interleaved.buffer), { cancel() {} }, ...nativePcmStream());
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
