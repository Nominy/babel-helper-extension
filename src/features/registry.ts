import type { FeatureModule } from '../core/types';
import type { FeatureCompat } from '../core/compat';
import { CLASSIC_LAYOUTS_AVAILABLE } from '../core/editor-mode';
import { formatShortcut, type ShortcutSettings } from '../core/shortcuts';
import { DEFAULT_PLAYBACK_REWIND_MS, formatPlaybackRewind } from '../core/rewind-amount';
import { createAudioEnhancementFeature } from './audio-enhancement-feature';
import { createBaselineResetFeature } from './baseline-reset-feature';
import { createCustomLinterFeature } from './custom-linter/feature';
import { createHotkeysHelpFeature } from './hotkeys-help-feature';
import {
  createHideInlineIssuesFeature, createHidePlayControlsFeature, createNativeMergeGapsFeature, createNativeSegmentClickSeekFeature,
  createNativeTagDropdownKeyboardFeature, createWavesurferTooltipEllipsisFeature
} from './page-switch-features';
import { createMagnifierFeature } from './magnifier-feature';
import { createMinimapFeature } from './minimap-feature';
import { createNativeFindReplaceFeature } from './native-find-replace-feature';
import { createQuickRegionAutocompleteFeature } from './quick-region-autocomplete-feature';
import { createRowActionsFeature } from './row-actions-feature';
import { createPlayedRowHighlightFeature } from './played-row-highlight-feature';

export type HotkeysHelpRow = [shortcut: string, description: string];
export type FeatureSettingsLike = Record<string, boolean | undefined>;

export type FeatureRegistration = {
  id: string;
  /**
   * Startup compatibility checks covering every Babel internal this feature uses at runtime
   * (src/core/compat/*, probes in src/content/compat/*), or `{ none: why }` when it uses none.
   */
  compat: FeatureCompat;
  setting: {
    key: string;
    defaultEnabled: boolean;
    label: string;
    description: string;
  };
  createModule?: () => FeatureModule;
  moduleOrder?: number;
  hotkeysHelp?: (featureSettings: FeatureSettingsLike, shortcuts?: ShortcutSettings, playbackRewindMs?: number) => HotkeysHelpRow[];
  hotkeysHelpOrder?: number;
};

function defineFeature<TRegistration extends FeatureRegistration>(registration: TRegistration): TRegistration {
  return registration;
}

export const FEATURE_REGISTRATIONS = [
  defineFeature({
    id: 'audio-enhancement',
    compat: ['streaming-audio', 'isolated-audio-switch', 'denoise-players', 'denoise-source', 'denoise-mix', 'denoise-controls'],
    setting: {
      key: 'audioEnhancement',
      defaultEnabled: true,
      label: 'Denoise audio',
      description: 'Clean up task audio with ZipEnhancer via Gold Drafting. Remote processing uploads the Original audio.'
    },
    moduleOrder: 5,
    createModule: createAudioEnhancementFeature
  }),
  defineFeature({
    id: 'baseline-reset',
    compat: ['baseline-reset', 'annotation-transaction'],
    setting: {
      key: 'baselineReset',
      defaultEnabled: true,
      label: 'Reset to L1/L0',
      description: 'Restore all segments to the L1 or L0 version. Asks first; Undo works.'
    },
    moduleOrder: 6,
    createModule: createBaselineResetFeature
  }),
  defineFeature({
    id: 'hotkeys-help',
    compat: ['hotkeys-dialog'],
    setting: {
      key: 'hotkeysHelp',
      defaultEnabled: true,
      label: 'Hotkeys help',
      description: 'Adds Helper shortcuts to Babel\'s shortcuts list.'
    },
    moduleOrder: 10,
    createModule: createHotkeysHelpFeature
  }),
  defineFeature({
    id: 'row-actions',
    compat: ['segment-edits', 'segment-menu', 'text-editing', 'lint-warnings', 'playback'],
    setting: {
      key: 'rowActions',
      defaultEnabled: true,
      label: 'Segment shortcuts',
      description: 'Delete, move between, and merge segments; accept warnings.'
    },
    moduleOrder: 20,
    createModule: createRowActionsFeature,
    hotkeysHelpOrder: 30,
    hotkeysHelp: (featureSettings, shortcuts, playbackRewindMs = DEFAULT_PLAYBACK_REWIND_MS) => {
      const rows: HotkeysHelpRow[] = [];
      const add = (id: string, description: string) => rows.push([formatShortcut(shortcuts, id), description]);
      if (featureSettings.speakerWorkflowHotkeys) {
        for (let speaker = 1; speaker <= 9; speaker++) add(`speaker.${speaker}`, `Switch to Speaker ${speaker}`);
        add('speaker.reset', 'Show and unmute all speakers, select All Tracks');
      }
      if (CLASSIC_LAYOUTS_AVAILABLE) add('tiling.rotate', 'Rotate speakers between tiling panes');
      add('playback.rewind', `Rewind ${formatPlaybackRewind(playbackRewindMs)}`);
      if (featureSettings.playbackSpeedHotkeys) {
        add('playback.faster', 'Increase playback speed');
        add('playback.slower', 'Decrease playback speed');
      }
      add('row.previous', 'Go to previous segment');
      add('row.next', 'Go to next segment');
      add('ghost.lane', 'Switch ghost cursor lane');
      rows.push(['Alt + Click word', 'Play from that word']);
      add('row.mergePrevious', 'Merge with previous segment');
      add('row.mergeNext', 'Merge with next segment');
      add('row.delete', 'Delete current segment when not typing');
      add('warnings.acceptAll', 'Accept all linter warnings');
      return rows;
    }
  }),
  defineFeature({
    id: 'native-merge-across-gaps',
    compat: ['merge-across-gaps', 'annotation-transaction', 'segment-edits'],
    setting: {
      key: 'nativeMergeAcrossGaps',
      defaultEnabled: true,
      label: 'Merge across gaps',
      description: 'Merge neighboring segments even across gaps over 2 seconds.'
    },
    moduleOrder: 21,
    createModule: createNativeMergeGapsFeature
  }),
  defineFeature({
    id: 'native-find-replace',
    compat: ['find-replace', 'annotation-transaction'],
    setting: {
      key: 'nativeFindReplace',
      defaultEnabled: true,
      label: 'Replace text',
      description: 'Run your saved find-and-replace rules from the toolbar button.'
    },
    moduleOrder: 22,
    createModule: createNativeFindReplaceFeature
  }),
  defineFeature({
    id: 'hide-inline-issues',
    compat: ['inline-issues'],
    setting: {
      key: 'hideInlineIssues',
      defaultEnabled: true,
      label: 'Hide inline issues',
      description: 'Hide the issue panel under the active segment. Highlights stay.'
    },
    moduleOrder: 23,
    createModule: createHideInlineIssuesFeature
  }),
  defineFeature({
    id: 'hide-play-controls',
    compat: ['play-controls'],
    setting: {
      key: 'hidePlayControls',
      defaultEnabled: false,
      label: 'Hide play buttons',
      description: 'Take the back, play and forward buttons off the toolbar, for small screens. Shortcuts keep working.'
    },
    moduleOrder: 24,
    createModule: createHidePlayControlsFeature
  }),
  defineFeature({
    id: 'playback-speed-hotkeys',
    compat: ['playback-speed'],
    setting: {
      key: 'playbackSpeedHotkeys',
      defaultEnabled: true,
      label: 'Playback speed shortcuts',
      description: 'Speed up or slow down playback from the keyboard.'
    }
  }),
  defineFeature({
    id: 'speaker-workflow-hotkeys',
    compat: ['speaker-tracks'],
    setting: {
      key: 'speakerWorkflowHotkeys',
      defaultEnabled: true,
      label: 'Speaker shortcuts',
      description: 'Switch speakers from the keyboard.'
    }
  }),
  defineFeature({
    id: 'selected-number-to-skaz',
    compat: ['text-editing'],
    setting: {
      key: 'selectedNumberToSkaz',
      defaultEnabled: true,
      label: 'Number to SKAZ',
      description:
        'Select a number and type a digit, or use the shortcut, to write `digits {СКАЗ: words}`.'
    },
    hotkeysHelpOrder: 40,
    hotkeysHelp: (_featureSettings, shortcuts) => [
      ['Digit', 'Replace selection with `digit {СКАЗ: original}`'],
      [formatShortcut(shortcuts, 'number.convert'), 'Auto-convert selected digits into `digits {СКАЗ: words}`']
    ]
  }),
  defineFeature({
    id: 'text-move',
    compat: ['text-editing', 'annotation-transaction'],
    setting: {
      key: 'textMove',
      defaultEnabled: true,
      label: 'Move text',
      description: 'Move text between neighboring segments.'
    },
    hotkeysHelpOrder: 20,
    hotkeysHelp: (_featureSettings, shortcuts) => [
      [formatShortcut(shortcuts, 'text.previous'), 'Move text before caret to previous segment'],
      [formatShortcut(shortcuts, 'text.next'), 'Move text after caret to next segment']
    ]
  }),
  defineFeature({
    id: 'quick-region-autocomplete',
    compat: ['quick-region-autocomplete', 'text-editing'],
    setting: {
      key: 'quickRegionAutocomplete',
      defaultEnabled: true,
      label: 'Tag autocomplete everywhere',
      description:
        'Babel\'s tag suggestions in quick region and row editors too.'
    },
    moduleOrder: 80,
    createModule: createQuickRegionAutocompleteFeature
  }),
  defineFeature({
    id: 'native-tag-dropdown-keyboard',
    compat: ['tag-dropdown-keyboard'],
    setting: {
      key: 'nativeTagDropdownKeyboard',
      defaultEnabled: true,
      label: 'Tag menu keyboard',
      description: 'Use Up, Down, and Enter in the tag menu without losing your selection.'
    },
    moduleOrder: 85,
    createModule: createNativeTagDropdownKeyboardFeature
  }),
  defineFeature({
    id: 'disable-native-arrow-seek',
    compat: ['arrow-seek'],
    setting: {
      key: 'disableNativeArrowSeek',
      defaultEnabled: true,
      label: 'Turn off arrow-key jumps',
      description: 'Left and Right only move the caret.'
    }
  }),
  defineFeature({
    id: 'disable-native-segment-click-seek',
    compat: ['segment-click-seek'],
    setting: {
      key: 'disableNativeSegmentClickSeek',
      defaultEnabled: true,
      label: 'Turn off click-to-play',
      description: 'Clicking a segment doesn\'t restart playback.'
    },
    moduleOrder: 9,
    createModule: createNativeSegmentClickSeekFeature
  }),
  defineFeature({
    id: 'disable-native-timeline-double-click',
    compat: ['timeline-double-click'],
    setting: {
      key: 'disableNativeTimelineDoubleClick',
      defaultEnabled: true,
      label: 'Turn off timeline double-click',
      description: 'Double-clicking the timeline doesn\'t jump to the segment start.'
    }
  }),
  defineFeature({
    id: 'focus-toggle',
    compat: ['text-editing', 'playback'],
    setting: {
      key: 'focusToggle',
      defaultEnabled: true,
      label: 'Focus toggle',
      description: 'One key to pause and leave the editor, then come back.'
    },
    hotkeysHelpOrder: 10,
    hotkeysHelp: (featureSettings, shortcuts) => [
      [
        formatShortcut(shortcuts, 'focus.toggle'),
        'Pause and blur / resume and restore cursor' +
        (featureSettings.proportionalCursorRestore ? ' (proportional to playback position)' : '')
      ]
    ]
  }),
  defineFeature({
    id: 'timeline-selection',
    compat: ['waveform-site', 'timeline-selection', 'selection-loop', 'waveform-audio', 'segment-edits'],
    setting: {
      key: 'timelineSelection',
      defaultEnabled: true,
      label: 'Timeline selection',
      description: 'Alt + Drag to preview a cut, plus timeline shortcuts.'
    },
    hotkeysHelpOrder: 60,
    hotkeysHelp: (_featureSettings, shortcuts) => [
      ['Alt + Drag', 'Select a timeline cut preview'],
      [formatShortcut(shortcuts, 'timeline.insert'), 'Insert a segment at the ghost cursor'],
      [formatShortcut(shortcuts, 'timeline.autoSegment'), 'Automatically segment the timeline'],
      [formatShortcut(shortcuts, 'timeline.transcribe'), 'Transcribe the current segment'],
      [formatShortcut(shortcuts, 'timeline.trimCurrent'), 'Trim silence in the current segment'],
      [formatShortcut(shortcuts, 'timeline.trimAll'), 'Trim silence in all visible segments'],
      [formatShortcut(shortcuts, 'preview.cancel'), 'Cancel cut preview'],
      [formatShortcut(shortcuts, 'preview.commitLeft'), 'Smart split / commit cut preview from the left'],
      ['Shift + Ctrl/Cmd + Click', 'Split and move words'],
      [formatShortcut(shortcuts, 'preview.commit'), 'Commit cut preview'],
      [formatShortcut(shortcuts, 'preview.loop'), 'Toggle cut preview loop']
    ]
  }),
  defineFeature({
    id: 'audio-trim-outward-pass',
    compat: ['waveform-site', 'waveform-audio', 'segment-edits'],
    setting: {
      key: 'audioTrimOutwardPass',
      defaultEnabled: true,
      label: 'Trim outward',
      description:
        'Let trimming widen a segment when it can\'t shrink.'
    }
  }),
  defineFeature({
    id: 'timeline-zoom-defaults',
    compat: ['waveform-site', 'timeline-zoom'],
    setting: {
      key: 'timelineZoomDefaults',
      defaultEnabled: true,
      label: 'Remember zoom',
      description: 'Reuse your last timeline zoom on each task.'
    }
  }),
  defineFeature({
    id: 'waveform-scale-unlock',
    compat: ['waveform-site', 'waveform-scale'],
    setting: {
      key: 'waveformScaleUnlock',
      defaultEnabled: true,
      label: 'Bigger waveform scale',
      description:
        'Allow waveform scale above 20x.'
    }
  }),
  defineFeature({
    id: 'magnifier',
    compat: ['waveform-site', 'magnifier'],
    setting: {
      key: 'magnifier',
      defaultEnabled: true,
      label: 'Magnifier',
      description: 'Zoom in on the waveform while dragging segment edges.'
    },
    moduleOrder: 60,
    createModule: createMagnifierFeature,
    hotkeysHelpOrder: 65,
    hotkeysHelp: () => [['Drag segment edge', 'Magnify waveform 3x']]
  }),
  defineFeature({
    id: 'minimap',
    compat: ['waveform-site', 'minimap'],
    setting: {
      key: 'minimap',
      defaultEnabled: true,
      label: 'Minimap',
      description: 'A small map of the whole timeline.'
    },
    moduleOrder: 70,
    createModule: createMinimapFeature
  }),
  defineFeature({
    id: 'custom-linter',
    compat: ['linter-bridge', 'linter-state', 'lint-warnings'],
    setting: {
      key: 'customLinter',
      defaultEnabled: true,
      label: 'Custom linter',
      description: 'Extra checks shown with Babel\'s own warnings.'
    },
    moduleOrder: 90,
    createModule: createCustomLinterFeature,
    hotkeysHelpOrder: 50,
    hotkeysHelp: (_featureSettings, shortcuts) => [
      [formatShortcut(shortcuts, 'lint.current'), 'Auto-fix lint issues in current row'],
      [formatShortcut(shortcuts, 'lint.all'), 'Auto-fix lint issues in all rows']
    ]
  }),
  defineFeature({
    id: 'proportional-cursor-restore',
    compat: ['text-editing', 'playback'],
    setting: {
      key: 'proportionalCursorRestore',
      defaultEnabled: true,
      label: 'Smart cursor return',
      description:
        'After Focus toggle, put the cursor near where playback is.'
    }
  }),
  defineFeature({
    id: 'played-row-highlight',
    compat: ['playback'],
    setting: {
      key: 'playedRowHighlight',
      defaultEnabled: true,
      label: 'Mark each speaker\'s last played segment',
      description: 'For every speaker, the segment that played last is shaded (in Tiling, a stronger tint of its speaker\'s colour) until it is the active segment.'
    },
    moduleOrder: 91,
    createModule: createPlayedRowHighlightFeature
  }),
  defineFeature({
    id: 'wavesurfer-tooltip-ellipsis',
    compat: ['region-label-tooltip'],
    setting: {
      key: 'wavesurferTooltipEllipsis',
      defaultEnabled: true,
      label: 'Short timeline labels',
      description:
        'Cut long labels on the timeline with an ellipsis.'
    },
    moduleOrder: 100,
    createModule: createWavesurferTooltipEllipsisFeature
  }),
  defineFeature({
    id: 'extended-diff-view',
    compat: ['extended-diff', 'extended-diff-lanes'],
    setting: {
      key: 'extendedDiffView',
      defaultEnabled: true,
      label: 'Detailed feedback',
      description:
        'Show more detail in feedback: text, punctuation, tags, segments, and timing.'
    }
  }),
  defineFeature({
    id: 'appeal-helper',
    compat: ['extended-diff', 'appeal'],
    setting: {
      key: 'appealHelper',
      defaultEnabled: true,
      label: 'Appeal helper',
      description:
        'In feedback, pick the reviewer’s changes you dispute: Helper suggests the style-guide point and a wording and opens the "Разбор проверки L2" form filled in. Picked changes are sent to reviewgen.ovh; you send the form.'
    }
  }),
  defineFeature({
    id: 'fault-report',
    compat: ['fault-report'],
    setting: {
      key: 'faultReport',
      defaultEnabled: true,
      label: 'Faulty task',
      description:
        'In Classic and Tiling, a row’s menu marks the task as faulty with a cause. After you leave the task, Helper offers the "Брак в задании" form filled in; you send it.'
    }
  }),
  defineFeature({
    id: 'word-lookup',
    compat: ['transcript', 'lookup-panel'],
    setting: {
      key: 'wordLookup',
      defaultEnabled: true,
      label: 'Word lookup',
      description:
        'Select a word or name in a segment and press the shortcut: a "Справка" panel opens on the left of the task with what to write instead, by the project’s rules. Enter replaces the selection and closes the panel; Tab picks another suggestion. The selection and its sentence are sent to reviewgen.ovh and from there to Yandex Speller, Wikipedia and a language model; nothing is sent until you ask.'
    },
    hotkeysHelpOrder: 45,
    hotkeysHelp: (_featureSettings, shortcuts) => [
      [formatShortcut(shortcuts, 'lookup.selection'), 'Look up the selected word; Enter replaces it with the suggestion']
    ]
  }),
  defineFeature({
    id: 'ai-commas',
    compat: ['transcript', 'text-editing'],
    setting: {
      key: 'aiCommas',
      defaultEnabled: true,
      label: 'Fix commas (AI)',
      description:
        'Put the caret in a segment and press the shortcut: the segment’s text goes through Gold Drafting to OpenRouter on your own key and comes back with its commas corrected; nothing else changes. Babel’s Undo takes the change back. Needs Gold Drafting with an OpenRouter key; nothing is sent until you ask.'
    },
    hotkeysHelpOrder: 46,
    hotkeysHelp: (_featureSettings, shortcuts) => [
      [formatShortcut(shortcuts, 'commas.fix'), 'Send the segment to the comma check; only commas change']
    ]
  }),
  defineFeature({
    id: 'feedback-draft-restore',
    compat: ['linter-bridge', 'feedback-draft'],
    setting: {
      key: 'feedbackDraftRestore',
      defaultEnabled: true,
      label: 'Keep feedback drafts',
      description:
        'Keep your L2 ratings and comments after a reload.'
    }
  }),
  defineFeature({
    id: 'community-center',
    compat: { none: 'Projects page only: the card goes into Babel\'s projects list when it is found, and nowhere otherwise.' },
    setting: {
      key: 'communityCenter',
      defaultEnabled: true,
      label: 'Карточка «Центр сообщества»',
      description: 'Показывать карточку «Центр сообщества Babel Helper» на странице Projects.'
    }
  }),
  defineFeature({
    id: 'ready-chime',
    compat: { none: 'Plays a short sound when Helper\'s own loading screen releases the task; reads nothing from Babel.' },
    setting: {
      key: 'readyChime',
      defaultEnabled: true,
      label: 'Sound when the task is ready',
      description: 'A short, quiet chime when the task has finished loading behind Helper\'s loading screen.'
    }
  }),
  defineFeature({
    id: 'send-diagnostics',
    compat: { none: 'Sends failed startup check ids and reason codes, and the class and place of Helper\'s own errors, from Helper\'s background; reads nothing from Babel.' },
    setting: {
      key: 'sendDiagnostics',
      defaultEnabled: true,
      label: 'Send anonymous check failures (no task data)',
      description: 'When a startup check fails, send its check name and error code with the Helper, Gold and Chrome versions, at most once a day. When Helper itself runs into an error, send the kind of error and the place in Helper\'s code, never its text. No task ids, links, text or audio.'
    }
  })
] as const;

const REGISTRATIONS: readonly FeatureRegistration[] = FEATURE_REGISTRATIONS;

/** Registrations with a module whose setting `isWanted`, in module order. */
export function getModuleRegistrations(isWanted: (key: string) => boolean): readonly FeatureRegistration[] {
  return REGISTRATIONS.filter((entry) => entry.createModule && isWanted(entry.setting.key))
    .sort((left, right) => (left.moduleOrder || 0) - (right.moduleOrder || 0));
}

export function getRegisteredFeatureModules(featureSettings: FeatureSettingsLike): FeatureModule[] {
  return getModuleRegistrations((key) => Boolean(featureSettings[key]))
    .flatMap((entry) => (entry.createModule ? [entry.createModule()] : []));
}

export function getRegisteredHotkeysHelpRows(
  featureSettings: FeatureSettingsLike,
  shortcuts?: ShortcutSettings,
  playbackRewindMs?: number
): HotkeysHelpRow[] {
  return [
    [formatShortcut(shortcuts, 'appearance.toggle'), 'Toggle Website Appearance editor'],
    ...REGISTRATIONS.filter((entry) => entry.hotkeysHelp && featureSettings[entry.setting.key])
      .sort((left, right) => (left.hotkeysHelpOrder || 0) - (right.hotkeysHelpOrder || 0))
      .flatMap((entry) => entry.hotkeysHelp?.(featureSettings, shortcuts, playbackRewindMs) ?? [])
  ];
}
