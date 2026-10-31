import { ENHANCEMENT_COMPAT_CHECKS } from './enhancement';
import { WAVEFORM_COMPAT_CHECKS } from './waveform';
import { defineCompatChecks } from './types';

/** Playback, waveform, listening and denoising checks. Probes: src/content/compat/audio-probes.ts. */
export const AUDIO_COMPAT_CHECKS = defineCompatChecks({
  playback: {
    title: 'Playback',
    impact: 'Play, seek and speed shortcuts may not work.',
    phase: 'audio'
  },
  'waveform-hooks': {
    title: 'Waveform',
    impact: 'The waveform may scroll and play less smoothly on long tasks.',
    phase: 'audio'
  },
  'playback-speed': {
    title: 'Playback speed',
    impact: 'Speed shortcuts may not change the speed.',
    phase: 'audio'
  },
  'speaker-tracks': {
    title: 'Speaker lanes',
    impact: 'Speaker shortcuts may not show, hide or mute lanes.',
    phase: 'audio'
  },
  'streaming-audio': {
    title: 'Audio download',
    impact: 'Denoising won’t work on this task.',
    phase: 'audio',
    // Denoising stays off on read-only tasks.
    writable: true
  },
  'listening-progress': {
    title: 'Listening progress',
    impact: 'Babel tracks listening on its own, which can be slower.',
    phase: 'audio'
  },
  'isolated-audio-switch': {
    title: 'Audio switching',
    impact: 'Switching to denoised audio may fail.',
    phase: 'audio',
    writable: true
  },
  'isolated-transport': {
    title: 'Speaker sync',
    impact: 'The two speaker tracks may play out of sync.',
    phase: 'audio'
  },
  'isolated-listening': {
    title: 'Listening credit',
    impact: 'Babel may not count all the audio you listen to.',
    phase: 'audio'
  },
  ...WAVEFORM_COMPAT_CHECKS,
  ...ENHANCEMENT_COMPAT_CHECKS
});
