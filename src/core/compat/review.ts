import { defineCompatChecks } from './types';

/** Linter, review/feedback-page and page-chrome checks. Probes: src/content/compat/review-probes.ts. */
export const REVIEW_COMPAT_CHECKS = defineCompatChecks({
  'linter-bridge': {
    title: 'Linter connection',
    impact: 'Helper’s lint rules and feedback restore won’t run.',
    phase: 'editor',
    routes: ['task', 'review']
  },
  'linter-state': {
    title: 'Linter',
    impact: 'Helper’s lint issues won’t appear in Babel’s issue list.',
    phase: 'editor',
    routes: ['task', 'review']
  },
  'lint-warnings': {
    title: 'Warning actions',
    impact: 'Accepting warnings may not work.',
    phase: 'editor',
    writable: true
  },
  'inline-issues': {
    title: 'Inline issues',
    impact: 'Issue lists may still show under each segment.',
    phase: 'editor',
    modes: ['native']
  },
  'extended-diff': {
    title: 'Comparison view',
    impact: 'The extended diff view won’t show.',
    phase: 'editor',
    routes: ['task', 'review']
  },
  'extended-diff-lanes': {
    title: 'Comparison marks',
    impact: 'Comparison marks may sit on the wrong speaker or time.',
    phase: 'audio',
    routes: ['task', 'review']
  },
  appeal: {
    title: 'Appeal helper',
    impact: 'The appeal helper may miss segment numbers, the WER or the style guide’s points.',
    phase: 'editor',
    routes: ['review']
  },
  'feedback-draft': {
    title: 'Feedback drafts',
    impact: 'Feedback you typed may be lost when the page reloads.',
    phase: 'editor'
  },
  'hotkeys-dialog': {
    title: 'Shortcuts list',
    impact: 'Helper’s shortcuts won’t appear in Babel’s Hotkeys list.',
    phase: 'editor'
  },
  'website-appearance': {
    title: 'Website appearance',
    impact: 'Waveform and page colours may not apply.',
    phase: 'audio',
    routes: ['task', 'review']
  }
});
