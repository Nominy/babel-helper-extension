import { defineCompatChecks } from './types';

/** Timeline and waveform tool checks. Probes: src/content/compat/waveform-probes.ts. */
export const WAVEFORM_COMPAT_CHECKS = defineCompatChecks({
  'waveform-site': {
    title: 'Waveform tools',
    impact: 'Selection, trimming, zoom, the magnifier and the minimap may not work.',
    phase: 'audio'
  },
  'timeline-selection': {
    title: 'Timeline selection',
    impact: 'Selecting audio on the timeline and acting on it may not work.',
    phase: 'audio'
  },
  'selection-loop': {
    title: 'Selection loop',
    impact: 'Looping a selected stretch of audio may not work.',
    phase: 'audio'
  },
  'waveform-audio': {
    title: 'Silence detection',
    impact: 'Trimming, extending and auto-segmenting by silence may not work.',
    phase: 'audio'
  },
  'timeline-zoom': {
    title: 'Timeline zoom',
    impact: 'Your saved timeline zoom may not be applied.',
    phase: 'audio'
  },
  'waveform-scale': {
    title: 'Waveform height',
    impact: 'Waveform height beyond Babel’s limit may not work.',
    phase: 'audio'
  },
  magnifier: {
    title: 'Magnifier',
    impact: 'The magnifier may not appear while you drag a segment edge.',
    phase: 'audio'
  },
  minimap: {
    title: 'Minimap',
    impact: 'The minimap may not appear or follow playback.',
    phase: 'audio'
  },
  'region-label-tooltip': {
    title: 'Segment tooltips',
    impact: 'Long segment tooltips may not be shortened.',
    phase: 'audio'
  },
  'timeline-double-click': {
    title: 'Timeline double-click',
    impact: 'Double-clicking a segment on the timeline may still trigger Babel’s action.',
    phase: 'audio'
  }
});
