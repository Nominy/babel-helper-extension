/** Speaker lanes one denoising session binds, mixes and installs: 1 through this many native tracks. */
export const AUDIO_ENHANCEMENT_MAX_TRACKS = 8;

export function isAudioEnhancementTrackCount(count: number): boolean {
  return Number.isSafeInteger(count) && count >= 1 && count <= AUDIO_ENHANCEMENT_MAX_TRACKS;
}

export interface MixedAudioTrack {
  bytes: ArrayBuffer;
  blob: Blob;
}

export type AudioWorkerRequest =
  | { id: number; type: 'mix'; strength: number; tracks: { original: Blob; enhanced: Blob }[] }
  | { id: number; type: 'encode'; sampleRate: number; channels: Float32Array[] };

export type AudioWorkerResponse =
  | { id: number; type: 'mix'; tracks: MixedAudioTrack[] }
  | { id: number; type: 'encode'; bytes: ArrayBuffer }
  | { id: number; type: 'error'; message: string };
