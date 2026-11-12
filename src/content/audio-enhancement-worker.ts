import { errorMessage } from '../core/error-message';
import { createWav, mixEnhancementWav } from './audio-enhancement-mix';
import { isAudioEnhancementTrackCount, type AudioWorkerRequest, type AudioWorkerResponse, type MixedAudioTrack } from './audio-enhancement-worker-protocol';

const scope = globalThis as unknown as {
  addEventListener(type: 'message', listener: (event: MessageEvent<AudioWorkerRequest>) => void): void;
  postMessage(message: AudioWorkerResponse, transfer: ArrayBuffer[]): void;
};

/** Only native decoded channel copies enter here; native AudioBuffers never transfer. */
function encodeDecodedWav(sampleRate: number, channels: Float32Array[]): ArrayBuffer {
  const frames = channels[0]?.length ?? 0;
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0 || !frames ||
      channels.length > 65535 || channels.some(channel => !(channel instanceof Float32Array) || channel.length !== frames)) {
    throw new Error('Native decoded audio has an invalid source clock or channels.');
  }
  const view = createWav(3, channels.length, sampleRate, frames);
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (const channel of channels) {
      view.setFloat32(offset, channel[frame], true);
      offset += 4;
    }
  }
  return view.buffer;
}

async function handle(request: AudioWorkerRequest): Promise<void> {
  try {
    if (request.type === 'encode') {
      const bytes = encodeDecodedWav(request.sampleRate, request.channels);
      scope.postMessage({ id: request.id, type: 'encode', bytes }, [bytes]);
      return;
    }
    if (request.type !== 'mix' || !isAudioEnhancementTrackCount(request.tracks.length) ||
        !Number.isInteger(request.strength) || request.strength <= 0 || request.strength >= 100) {
      throw new Error('Audio worker received an invalid mix request.');
    }
    const tracks: MixedAudioTrack[] = [];
    // Blobs are immutable structured-clone references. Read one lane at a time
    // here, not on the UI thread, and retain no extra endpoint cache afterwards.
    for (const track of request.tracks) {
      const [original, enhanced] = await Promise.all([track.original.arrayBuffer(), track.enhanced.arrayBuffer()]);
      const bytes = mixEnhancementWav(original, enhanced, request.strength);
      tracks.push({ bytes, blob: new Blob([bytes], { type: 'audio/wav' }) });
    }
    scope.postMessage({ id: request.id, type: 'mix', tracks }, tracks.map(track => track.bytes));
  } catch (error) {
    scope.postMessage({ id: request.id, type: 'error', message: errorMessage(error) }, []);
  }
}

scope.addEventListener('message', event => { void handle(event.data); });
