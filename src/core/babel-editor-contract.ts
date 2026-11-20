export const BABEL_EDITOR_CONTRACT_VERSION = 'native-95009-2026-11-09';

/** Helper's Classic/Tiling editor rows and their text inputs. */
export const CLASSIC_ROW_SELECTOR = '[data-babel-classic-row="true"][data-annotation-id]';
export const CLASSIC_INPUT_SELECTOR = 'textarea[data-babel-classic-input="true"]';
export const BABEL_TRANSCRIPT_ROW_SELECTOR = `section[data-annotation-id], ${CLASSIC_ROW_SELECTOR}`;
export const BABEL_ROW_EDITOR_SELECTOR = `[role="textbox"][aria-label="Edit turn text"], [data-slate-editor="true"], ${CLASSIC_INPUT_SELECTOR}`;
/** Babel's play-all toolbar button; Helper mounts toolbar controls beside it. */
export const BABEL_PLAY_ALL_SELECTOR = '[aria-label="Play all tracks"], [aria-label="Pause all tracks"]';
const PLAY_ALL_BUTTON = 'button:is([aria-label="Play all tracks"], [aria-label="Pause all tracks"])';
/** Babel's toolbar transport, siblings in this order: jump back, play/pause all, jump forward
 * (5 or 10 seconds, by project) and the divider that closes the group. */
export const BABEL_PLAY_CONTROLS_SELECTORS = [
  `button[aria-label^="Jump back "]:has(+ ${PLAY_ALL_BUTTON})`,
  PLAY_ALL_BUTTON,
  `${PLAY_ALL_BUTTON} + button[aria-label^="Jump forward "]`,
  `${PLAY_ALL_BUTTON} + button[aria-label^="Jump forward "] + div`
] as const;

const BABEL_ACTIVE_ROW_CLASS_TOKENS = [
  'border-orange-300',
  'bg-white'
] as const;

export const BABEL_ROW_ACTION_LABELS = {
  insertAbove: 'Add Segment Above',
  insertBelow: 'Add Segment Below',
  mergePrevious: 'Merge With Above',
  mergeNext: 'Merge With Below',
  deleteSegment: 'Delete'
} as const;

/** Text that identifies Babel's keyboard-shortcuts dialog; Helper appends its shortcuts there. */
export const BABEL_HOTKEYS_DIALOG_PATTERNS: readonly RegExp[] = [
  /\bkeyboard shortcuts\b/i,
  /\buse these shortcuts to navigate and control the transcription workbench\b/i,
  /\bhotkeys\b/i
];

/** Babel's comparison (diff) mode switch, rendered by its comparison toolbar. */
export const BABEL_DIFF_SWITCH_SELECTOR = '#diff-mode[role="switch"], #show-answer[role="switch"]';

/** A `transcriptionChunkProcessedRecordings` entry as Babel's comparison refers to it. */
export type BabelComparisonRecording = { processedRecordingId: string; speaker: number | null };

/**
 * Babel's comparison names each speaker `speaker-N` in `speakerDiffs[].processedRecordingId` and on
 * its ghost rows: N is the recording's `speaker` number, not a recording ID. Maps every key a
 * comparison may use to its recording ID. A recording ID names itself (Babel's own ghost-row
 * lookup); a number shared by two recordings names neither. Never guess by time, position or label.
 */
export function babelComparisonTracks(recordings: readonly BabelComparisonRecording[]): Map<string, string> {
  const tracks = new Map<string, string>(), shared = new Set<string>();
  for (const { speaker, processedRecordingId } of recordings) {
    if (typeof speaker !== 'number') continue;
    const key = `speaker-${speaker}`;
    if (tracks.has(key)) shared.add(key);
    else tracks.set(key, processedRecordingId);
  }
  for (const key of shared) tracks.delete(key);
  for (const { processedRecordingId } of recordings) tracks.set(processedRecordingId, processedRecordingId);
  return tracks;
}

/**
 * Babel's own rule for a transcript's or a turn's props. Review pages are read-only with
 * `localEdits` ("Read-only: edits are not saved"): their turns, segments and Undo change a local
 * copy that is never saved, so they are editable.
 */
export function isBabelEditBlocked(props: { readOnly?: boolean; localEdits?: boolean } | null | undefined): boolean {
  return Boolean(props?.readOnly) && props?.localEdits !== true;
}

type BabelRowActionName = keyof typeof BABEL_ROW_ACTION_LABELS;

export function getBabelRowActionLabel(actionName: string): string | null {
  return Object.prototype.hasOwnProperty.call(BABEL_ROW_ACTION_LABELS, actionName)
    ? BABEL_ROW_ACTION_LABELS[actionName as BabelRowActionName]
    : null;
}

export function isBabelActiveRowClassList(classList: Iterable<string> | null | undefined): boolean {
  if (!classList) {
    return false;
  }

  const classes = new Set(Array.from(classList));
  return BABEL_ACTIVE_ROW_CLASS_TOKENS.every((token) => classes.has(token));
}
