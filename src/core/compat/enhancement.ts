import { defineCompatChecks } from './types';

/** Denoising (audioEnhancement) checks. Probes: src/content/compat/enhancement-probes.ts. */
export const ENHANCEMENT_COMPAT_CHECKS = defineCompatChecks({
  'denoise-players': {
    title: 'Denoising players',
    impact: 'Denoising won’t work on this task.',
    phase: 'audio',
    writable: true
  },
  'denoise-source': {
    title: 'Denoising source audio',
    impact: 'Denoising won’t work on this task.',
    phase: 'audio',
    writable: true
  },
  'denoise-mix': {
    title: 'Denoising mix',
    impact: 'Only fully denoised or original audio will play, not a mix like 90%.',
    phase: 'editor',
    writable: true
  },
  'denoise-controls': {
    title: 'Denoising controls',
    impact: 'The denoising panel won’t appear in Babel’s toolbar.',
    phase: 'editor'
  }
});
