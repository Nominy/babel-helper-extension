import { defineCompatChecks } from './types';

/** Editor, transcript and segment-editing checks. Probes: src/content/compat/editor-probes.ts. */
export const EDITOR_COMPAT_CHECKS = defineCompatChecks({
  'native-editor': {
    title: 'Editor',
    impact: 'Helper’s editing tools and shortcuts may not work.',
    phase: 'editor'
  },
  'editor-commits': {
    title: 'Editor updates',
    impact: 'Helper won’t notice edits, task changes or playback.',
    phase: 'editor'
  },
  transcript: {
    title: 'Transcript editing',
    impact: 'Find and replace, linting, split/merge and Undo may not work.',
    phase: 'editor',
    writable: true
  },
  'helper-bridges': {
    title: 'Helper connection',
    impact: 'Shortcuts and transcript tools may not respond.',
    phase: 'editor'
  },
  'text-editing': {
    title: 'Text editing',
    impact: 'Shortcuts that move the cursor or change segment text may not work.',
    phase: 'editor'
  },
  'classic-editor': {
    title: 'Classic editor',
    impact: 'The Classic or Tiling editor may not work.',
    phase: 'editor',
    modes: ['classic', 'tiling']
  },
  'annotation-transaction': {
    title: 'Segment changes and Undo',
    impact: 'Changes Helper makes to several segments may not work or undo.',
    phase: 'editor',
    writable: true
  },
  'segment-edits': {
    title: 'Segment actions',
    impact: 'Adding, deleting, merging, splitting and retiming segments may not work.',
    phase: 'editor',
    writable: true
  },
  'segment-menu': {
    title: 'Segment menu',
    impact: 'Segment menu shortcuts may not work.',
    phase: 'editor',
    writable: true
  },
  'merge-across-gaps': {
    title: 'Merge across gaps',
    impact: 'Merging segments more than 2 seconds apart may not work.',
    phase: 'editor',
    writable: true
  },
  'find-replace': {
    title: 'Find and replace',
    impact: 'Replacement rules may not run.',
    phase: 'editor',
    writable: true
  },
  'baseline-reset': {
    title: 'Reset to earlier version',
    impact: 'Resetting the transcript may not work.',
    phase: 'audio',
    writable: true
  },
  'play-controls': {
    title: 'Play buttons',
    impact: 'The toolbar’s play buttons may still show.',
    phase: 'editor'
  },
  'fault-report': {
    title: 'Faulty task',
    impact: 'A faulty-task mark may lack the review level or the segment number.',
    phase: 'editor',
    modes: ['classic', 'tiling']
  },
  'lookup-panel': {
    title: 'Word lookup',
    impact: 'The lookup panel can’t take its place beside the transcript.',
    phase: 'editor'
  },
  'quick-region-autocomplete': {
    title: 'Quick region tags',
    impact: 'Tag suggestions may not appear in the region text box.',
    phase: 'editor',
    writable: true
  },
  'tag-dropdown-keyboard': {
    title: 'Tag menu keys',
    impact: 'Arrow keys and Enter may not work in the tag menu.',
    phase: 'editor',
    writable: true
  },
  'arrow-seek': {
    title: 'Arrow keys in text',
    impact: 'Arrow keys may move the audio instead of the cursor.',
    phase: 'editor'
  },
  'segment-click-seek': {
    title: 'Click without seeking',
    impact: 'Clicking a segment may move the audio.',
    phase: 'audio'
  },
  'error-focus': {
    title: 'Error focus',
    impact: 'Error tasks may not jump to the error.',
    phase: 'audio'
  },
  'loading-screen': {
    title: 'Loading screen',
    impact: 'Loading progress and tips won’t show, and the editor is visible while Helper gets the task ready.',
    phase: 'editor'
  }
});
