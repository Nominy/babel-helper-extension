import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeFactoryOptions } from './fixtures/native-factory-source.mjs';

const { fixture, audioBuffer } = nativeFactoryOptions.skip ? {} : await import('./fixtures/native-streaming.mjs');

const { readNativeStreamingSource } = await importBundle({
  entryPoints: ['src/content/native-streaming-source.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent'
});
async function prepare(binding, ctx, value, channelCount = binding.original.channels.length) {
  ctx.decoded = audioBuffer(Array.from({ length: channelCount }, () => new Float32Array(binding.pcm.totalFrames).fill(value)));
  return binding.prepare(new ArrayBuffer(8));
}

test('captured native src clearing releases the transport; nonempty replacement is forbidden', nativeFactoryOptions, async () => {
  const { clock, entries: [{ pcm, media }] } = await fixture();
  assert.throws(() => { media.src = 'blob:replacement'; }, /source cannot change/);
  assert.equal(clock.members.size, 1);
  media.removeAttribute('src');
  assert.equal(media.released, true);
  assert.equal(media.src, '');
  assert.equal(clock.members.size, 0);
  assert.equal(pcm.controller.signal.aborted, true);
  assert.equal(media.pannerNode.disconnects, 1);
});

test('both native tracks commit, render and roll back with selected scheduler samples and original transport state', nativeFactoryOptions, async () => {
  const { ctx, clock, entries } = await fixture({ tracks: 2 });
  const bindings = entries.map(({ wave }) => readNativeStreamingSource(wave));
  const originals = bindings.map(binding => binding.original.channels);
  const nodes = entries.map(({ media }) => [media.gainNode, media.muteNode, media.pannerNode]);
  entries[0].media.muted = true;
  entries[1].media.volume = 0.3;
  entries[1].media.pannerNode.pan.value = -0.7;
  clock.seek(1.25);
  clock.setRate(1.5);
  const selected = [await prepare(bindings[0], ctx, 0.25), await prepare(bindings[1], ctx, -0.5)];
  const undo = bindings.map((binding, index) => binding.apply(selected[index]));
  for (let index = 0; index < entries.length; index++) {
    await entries[index].wave.load(bindings[index].src, selected[index].peaks, selected[index].duration);
    // WaveSurfer's captured decoder normalizes supplied peaks; it must never get
    // an audible channel view. Explicit renderer writes exercise this ownership too.
    selected[index].peaks[0].fill(1);
    assert.equal(bindings[index].pcm.channels[0][0], index === 0 ? 0.25 : -0.5);
    assert.equal(bindings[index].media.src, bindings[index].src);
    assert.equal(bindings[index].media.released, false);
    assert.equal(bindings[index].pcm.controller.signal.aborted, false);
    assert.deepEqual([entries[index].media.gainNode, entries[index].media.muteNode, entries[index].media.pannerNode], nodes[index]);
  }
  assert.equal(clock.members.size, 2);
  assert.equal(clock.currentTime, 1.25);
  assert.equal(clock.rate, 1.5);
  assert.equal(entries[0].media.muted, true);
  assert.equal(entries[1].media.volume, 0.3);
  assert.equal(entries[1].media.pannerNode.pan.value, -0.7);
  clock.play();
  for (let index = 0; index < entries.length; index++) {
    const source = entries[index].media.sources[0];
    assert.equal(source.buffer.getChannelData(0)[0], index === 0 ? 0.25 : -0.5);
    assert.equal(source.started.offset, 0.25);
    assert.equal(source.playbackRate.value, 1.5);
    assert.equal(source.connections[0], nodes[index][2]);
  }
  clock.pause();
  undo.reverse().forEach(restore => restore());
  bindings.forEach((binding, index) => assert.equal(binding.pcm.channels, originals[index]));
  clock.play();
  entries.forEach(({ media }, index) => assert.equal(media.sources[0].buffer.getChannelData(0)[0], (index + 1) / 16));
  clock.pause();
  assert.equal(clock.members.size, 2);
});

test('ordinary media and old WebAudio are not streaming, recognizably unsupported streaming fails closed', () => {
  assert.equal(readNativeStreamingSource({ getMediaElement: () => ({ src: 'audio.wav', currentTime: 0 }) }), null);
  assert.equal(readNativeStreamingSource({ getMediaElement: () => ({ buffer: {}, audioContext: {}, gainNode: {} }) }), null);
  assert.throws(() => readNativeStreamingSource({ getMediaElement: () => ({ pcm: {} }) }), /contract is missing/);
});

test('native offset and partial streams reject before PCM mutation', nativeFactoryOptions, async () => {
  for (const kind of ['offset', 'partial']) {
    const { entries: [{ wave, media, pcm }] } = await fixture();
    const original = pcm.channels;
    if (kind === 'offset') media.offset = 0.2;
    if (kind === 'partial') { pcm.complete = false; pcm.framesAvailable--; }
    assert.throws(() => readNativeStreamingSource(wave), /offset|finish downloading/);
    assert.equal(pcm.channels, original);
    assert.equal(media.released, false);
  }
});

function rangeServer(t) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const pending = [];
  globalThis.fetch = async (_url, { signal }) => {
    let stream;
    const body = new ReadableStream({
      start(controller) { stream = controller; },
      pull: () => new Promise(resolve => pending.push(bytes => {
        if (!signal.aborted) stream.enqueue(bytes);
        resolve();
      }))
    }, { highWaterMark: 0 });
    signal.addEventListener('abort', () => stream.error(new DOMException('aborted', 'AbortError')), { once: true });
    return new Response(body, { status: 206 });
  };
  t.after(() => prior ? Object.defineProperty(globalThis, 'fetch', prior) : delete globalThis.fetch);
  return pending;
}

test('a finished seek-ahead reader cannot block enhancement after the full download completes', nativeFactoryOptions, async t => {
  rangeServer(t);
  const { ctx, clock, entries: [{ wave, pcm }] } = await fixture();
  // Babel leaves this reader in pcm.ahead after its loop exits on a complete stream.
  await pcm.fetchAhead(32000);
  assert.ok(pcm.ahead && pcm.ahead.filled < pcm.totalFrames && !pcm.ahead.controller.signal.aborted);
  const binding = readNativeStreamingSource(wave);
  const selected = await prepare(binding, ctx, 0.5);
  binding.apply(selected);
  assert.equal(pcm.channels, selected.channels);
  clock.play();
  assert.equal(binding.media.sources[0].buffer.getChannelData(0)[0], 0.5);
  clock.pause();
});

test('a seek-ahead read pending when the download completes cannot overwrite committed audio', nativeFactoryOptions, async t => {
  const pending = rangeServer(t);
  const { ctx, entries: [{ wave, pcm }] } = await fixture();
  pcm.complete = false;
  pcm.framesAvailable = 16000;
  const reader = pcm.fetchAhead(32000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 1, 'Babel is awaiting range bytes');
  pcm.complete = true;
  pcm.framesAvailable = pcm.totalFrames;
  const binding = readNativeStreamingSource(wave);
  const selected = await prepare(binding, ctx, 0.75);
  binding.apply(selected);
  assert.equal(pcm.ahead.controller.signal.aborted, true);
  pending.shift()(new Uint8Array(new Float32Array(4000).fill(0.0625).buffer));
  await reader;
  assert.equal(pcm.channels, selected.channels);
  assert.ok(selected.channels[0].subarray(32000, 36000).every(sample => sample === 0.75), 'Original range bytes were not appended');
});

test('decode uses the native-rate context and retained byte copy, rejecting every timing mismatch', nativeFactoryOptions, async () => {
  const { ctx, entries: [{ wave, pcm }] } = await fixture({ channelCount: 2 });
  const binding = readNativeStreamingSource(wave);
  const input = new ArrayBuffer(16);
  const original = pcm.channels;
  for (const [rate, channels, frames] of [[48000, 2, pcm.totalFrames], [32000, 1, pcm.totalFrames], [32000, 2, pcm.totalFrames - 1]]) {
    ctx.decoded = audioBuffer(Array.from({ length: channels }, () => new Float32Array(frames)), rate);
    await assert.rejects(binding.prepare(input), /sample rate, channel count or frame count/);
    assert.equal(pcm.channels, original);
  }
  const source = await prepare(binding, ctx, 0.125);
  assert.equal(source.channels.length, 2);
  assert.equal(ctx.inputs[0].byteLength, input.byteLength);
  assert.notEqual(ctx.inputs[0], input);
  assert.notEqual(source.peaks[0].buffer, source.channels[0].buffer);
});

test('stale identities, outside channel ownership and running clocks reject commit and restore', nativeFactoryOptions, async () => {
  const { ctx, clock, entries: [{ wave, media, pcm }] } = await fixture();
  const binding = readNativeStreamingSource(wave);
  const source = await prepare(binding, ctx, 0.4);
  const original = pcm.channels;
  clock.play();
  assert.throws(() => binding.apply(source), /pause the shared/);
  assert.equal(pcm.channels, original);
  clock.pause();
  const restore = binding.apply(source);
  const another = await prepare(binding, ctx, 0.6);
  binding.apply(another);
  assert.throws(restore, /newer replacement/);
  assert.equal(pcm.channels, another.channels);
  pcm.channels = original;
  assert.equal(binding.isCurrent(), false);
  assert.throws(() => binding.apply(source), /ownership changed/);
  pcm.channels = another.channels;
  wave.media = {};
  assert.throws(binding.assertCurrent, /source or transport ownership/);
  wave.media = media;
  clock.members.delete(media);
  assert.throws(binding.assertCurrent, /source or transport ownership/);
});

test('identity or completion changes during decode reject before committing', nativeFactoryOptions, async () => {
  for (const kind of ['media', 'complete', 'format']) {
    const { ctx, entries: [{ wave, pcm }] } = await fixture();
    const binding = readNativeStreamingSource(wave);
    const original = pcm.channels;
    let finish;
    ctx.decodeAudioData = () => new Promise(resolve => { finish = resolve; });
    const pending = binding.prepare(new ArrayBuffer(8));
    if (kind === 'media') wave.media = {};
    if (kind === 'complete') pcm.complete = false;
    if (kind === 'format') pcm.format = { ...pcm.format };
    finish(audioBuffer([new Float32Array(pcm.totalFrames)]));
    await assert.rejects(pending, /ownership changed|finish downloading/);
    assert.equal(pcm.channels, original);
  }
});

test('prepared sources are bound to one PCM owner and original samples survive feature restoration', nativeFactoryOptions, async () => {
  const { ctx, entries } = await fixture({ tracks: 2 });
  const [first, second] = entries.map(({ wave }) => readNativeStreamingSource(wave));
  const selected = await prepare(first, ctx, 0.5);
  assert.throws(() => second.apply(selected), /not prepared for this/);
  first.apply(selected);
  first.apply(first.original);
  assert.equal(first.pcm.channels, first.original.channels);
  first.original.peaks[0].fill(-1);
  assert.equal(first.pcm.channels[0][0], 1 / 16);
});

test('a failed second-track commit can restore the first without touching either native transport', nativeFactoryOptions, async () => {
  const { ctx, clock, entries } = await fixture({ tracks: 2 });
  const [first, second] = entries.map(({ wave }) => readNativeStreamingSource(wave));
  const selected = [await prepare(first, ctx, 0.5), await prepare(second, ctx, -0.25)];
  const restoreFirst = first.apply(selected[0]);
  second.pcm.complete = false;
  assert.throws(() => second.apply(selected[1]), /finish downloading/);
  restoreFirst();
  assert.equal(first.pcm.channels, first.original.channels);
  assert.equal(second.pcm.channels, second.original.channels);
  assert.equal(clock.members.size, 2);
  entries.forEach(({ media, pcm }) => {
    assert.equal(media.released, false);
    assert.equal(pcm.controller.signal.aborted, false);
    assert.equal(media.src, pcm.url);
  });
});

test('renderer normalization of over-range peaks cannot alter native playback samples', nativeFactoryOptions, async () => {
  const { ctx, clock, entries: [{ wave, media }] } = await fixture();
  const binding = readNativeStreamingSource(wave);
  const selected = await prepare(binding, ctx, 2);
  binding.apply(selected);
  await wave.load(binding.src, selected.peaks, selected.duration);
  assert.equal(selected.peaks[0][0], 1);
  assert.equal(selected.channels[0][0], 2);
  clock.play();
  assert.equal(media.sources[0].buffer.getChannelData(0)[0], 2);
  clock.pause();
});
