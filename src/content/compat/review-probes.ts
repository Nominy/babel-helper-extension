import {
  findBabelEditorFiber, inspectFeedbackDraftCommit, readBabelTranscriptBindings, readBabelTurnIdentity, readFeedbackDraftHooks
} from '@nominy/babel-babel-runtime';
import { BABEL_DIFF_SWITCH_SELECTOR, BABEL_HOTKEYS_DIALOG_PATTERNS, CLASSIC_ROW_SELECTOR, babelComparisonTracks } from '../../core/babel-editor-contract';
import type { REVIEW_COMPAT_CHECKS } from '../../core/compat/review';
import {
  getNativeReviewHooks, isLintIssueLike, readStringProp, hasAnnotationText, LINT_ANNOTATION_ID_KEYS
} from '../../features/custom-linter/native-review-hooks';
import { NATIVE_INLINE_ISSUES_SELECTOR, NATIVE_TURN_SELECTOR } from '../../features/page-switch-features';
import { LINTER_BRIDGE_SCRIPT_ATTRIBUTE, readLinterBridgeStatus, type LinterBridgeStatus } from '../../features/custom-linter/bridge-status';
import {
  TRANSCRIPTION_DIFF_PROCEDURE, findCurrentTranscriptionDiffObserver, findEditorQueryObserver,
  getTranscriptionDiffToolbarProps, queryKeyProcedure, readComparisonRecordings, readQueryObserverKey
} from '../native-transcription-diff';
import { missingNativeWarningAssertionContract } from '../native-warning-actions';
import { MAGNIFIER_BRIDGE_READY_EVENT, queryWaveformLane } from '../../site/waveform-query';
import { readWaveformLane } from '../../site/waveform-resolvers';
import { getWaveformOverlayContainer, readTimelineNotchScale } from '../../features/extended-diff-lanes';
import {
  ENABLED_VALUE, THEME_ATTRIBUTE, TRANSCRIPT_MAIN_SELECTOR, TRANSCRIPT_TURNS_SELECTOR, WAVEFORM_THEME_BRIDGE_KEY
} from '../website-appearance-contract';
import {
  NATIVE_SPEAKER_CELL_SELECTOR, isVisibleWaveHost, readWaveHostScroll, resolveWaveLane
} from '../../features/waveform-theme/wave-lanes';
import { readEditorSources } from './render-lease';
import { babelAppealRows } from '../../core/appeal';
import { errorMessage } from '../../core/error-message';
import { findGuideDocument, readGuideDocument } from '../../core/guide-library';
import { fail, pass, skip, type CompatProbe, type CompatProbeContext, type CompatProbeOutcome } from './types';

/** Babel's fibers, hooks and query observers are untyped page objects. */
type Native = any;

const LINTER_BRIDGE_SCRIPT = `script[${LINTER_BRIDGE_SCRIPT_ATTRIBUTE}="true"]`;
// Bounds for native completions that may never arrive.
const LINTER_DEADLINE = 10_000;
const EDITOR_STATE_DEADLINE = 10_000;
const FEEDBACK_LABELS_DEADLINE = 5_000;
const WAVEFORM_BRIDGE_DEADLINE = 10_000;
// Draft-gate releases that mean the gate could not follow Babel's form, not a slow network.
const BROKEN_DRAFT_RELEASES = ['no-definitions-request', 'commit-grace-elapsed', 'error'];
// Babel's dialog trigger reads "Hotkeys" and sits outside the dialog, so text it also matches can't identify the dialog.
const HOTKEYS_TRIGGER_LABEL = 'Hotkeys';
const JSX_TEXT = /children:"((?:[^"\\]|\\.)*)"/g;
// Compiled components declare their cache locals first: `let t,n,l=(0,i.c)(33),{isDiffMode:c,…}=e`.
const DESTRUCTURED_PROPS = /(?:\blet|,)\{([^{}]*)\}=[\w$]+/g;
const DIFF_TOOLBAR_PARAMETERS = /\bfunction\s+[\w$]+\(\{([^{}]*)\}\)/g;
const DIFF_SWITCH_ID = /\bid:"(?:diff-mode|show-answer)"/;
const TURN_SECTION = /\("section",\{[^{}]{0,200}?"data-annotation-id":/;
const TURN_ISSUES = /"data-turn-issues":/;
const SPEAKER_DIFFS = /\.speakerDiffs\b/;
const NO_EDITOR_SOURCE = fail('Helper couldn’t read Babel’s editor code.', 'The render lease recognised no editor factory.');

/** linter-bridge.js's published outcome; still `pending` at the deadline when it neither loaded nor failed. */
function waitForLinterBridge(context: CompatProbeContext): Promise<LinterBridgeStatus> {
  const read = () => readLinterBridgeStatus(context.windowRef, context.documentRef);
  return context.waitFor(() => {
    const status = read();
    return status.state === 'pending' ? undefined : status;
  }, LINTER_DEADLINE, read, wake => {
    const script = context.documentRef.querySelector(LINTER_BRIDGE_SCRIPT);
    if (!script) return [];
    script.addEventListener('load', wake);
    script.addEventListener('error', wake);
    return [() => { script.removeEventListener('load', wake); script.removeEventListener('error', wake); }];
  });
}

function linterBridgeFailure(context: CompatProbeContext, status: LinterBridgeStatus): CompatProbeOutcome {
  if (status.state === 'load-failed') return fail('Helper’s linter didn’t load.', status.reason);
  if (status.state === 'init-failed') return fail('Helper’s linter didn’t start.', `initLinterBridge threw: ${status.reason}`);
  return fail('Helper’s linter didn’t start.', context.documentRef.querySelector(LINTER_BRIDGE_SCRIPT)
    ? 'linter-bridge.js is on the page but never finished starting.'
    : 'linter-bridge.js was never added to the page.');
}

async function probeLinterBridge(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const status = await waitForLinterBridge(context);
  return status.state === 'ready' ? pass('Helper’s linter is connected.') : linterBridgeFailure(context, status);
}

function describeMissingLintState(): string {
  const fiber: Native = findBabelEditorFiber();
  const binding: Native = readBabelTranscriptBindings();
  if (!fiber) return 'No committed editor fiber.';
  if (!binding) return 'readBabelTranscriptBindings() returned null.';
  if (fiber.memoizedProps?.reviewActionId !== binding.reviewActionId) return 'The editor and transcript show different tasks.';
  return 'The editor hooks no longer run annotations → dirty → issues → version → annotations ref (getNativeReviewHooks).';
}

/**
 * The custom linter's committed lint state (`getNativeReviewHooks`, as every lint sync resolves it),
 * the issue dispatch it wraps, and the annotation and issue fields it reads and merges.
 */
async function probeLinterState(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const hooks: Native = await context.waitFor(() => {
    const current: Native = getNativeReviewHooks(findBabelEditorFiber());
    return current?.reviewActionId === context.reviewActionId ? current : undefined;
  }, EDITOR_STATE_DEADLINE, () => null);
  if (!hooks) return fail('Helper couldn’t find Babel’s lint results.', describeMissingLintState());
  const queue = hooks.lintHook.hook.queue;
  const dispatch = Object.getOwnPropertyDescriptor(queue, 'dispatch');
  if (!dispatch || ('value' in dispatch ? !dispatch.writable : typeof dispatch.set !== 'function')) {
    return fail('Helper can’t add its issues to Babel’s list.', 'The lint state queue.dispatch is not assignable.');
  }
  const issues: Native[] = hooks.lintHook.hook.memoizedState;
  const unreadableIssues = issues.filter(issue => !isLintIssueLike(issue));
  if (unreadableIssues.length) {
    return fail('Helper can’t read Babel’s lint issues.',
      `${unreadableIssues.length} of ${issues.length} issues lack string annotationId/reason/severity; merging would drop them.`);
  }
  const annotations: Native[] = hooks.annotationHook.hook.memoizedState;
  const unreadable = annotations.find(annotation => !readStringProp(annotation, LINT_ANNOTATION_ID_KEYS) ||
    !hasAnnotationText(annotation));
  if (unreadable) {
    return fail('Helper can’t read Babel’s segment text.',
      `Annotation fields: ${Object.keys(unreadable).join(', ') || 'none'}.`);
  }
  return pass('Helper’s lint rules are ready.');
}

/**
 * Babel's warnings and accept callback, as Accept all warnings and highlighted-word clearance use
 * them; the callback's contract (`missingNativeWarningAssertionContract`) is the commit Accept all waits for.
 */
async function probeLintWarnings(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const binding: Native = await context.waitFor(() => {
    const current: Native = readBabelTranscriptBindings();
    return current?.reviewActionId === context.reviewActionId ? current : undefined;
  }, EDITOR_STATE_DEADLINE, () => null);
  if (!binding) return fail('Helper couldn’t find Babel’s transcript.', 'readBabelTranscriptBindings() never showed this task.');
  const issues = binding.transcript.lintIssues;
  if (!Array.isArray(issues)) return fail('Helper couldn’t find Babel’s warnings.', 'transcript.lintIssues is not an array.');
  if (!issues.every(isLintIssueLike)) {
    return fail('Helper can’t read Babel’s warnings.', 'transcript.lintIssues entries lack string annotationId/reason/severity.');
  }
  const missing = missingNativeWarningAssertionContract(findBabelEditorFiber(), binding);
  if (missing) return fail('Helper can’t accept warnings for you.', `toggleWarningAssertion contract: ${missing}.`);
  const annotations: Native[] = binding.annotations;
  if (annotations.some(annotation => annotation?.metadata?.assertedWarnings !== undefined &&
      !Array.isArray(annotation.metadata.assertedWarnings))) {
    return fail('Helper can’t read accepted warnings.', 'annotation.metadata.assertedWarnings is not an array.');
  }
  if (annotations.length && !annotations.some(annotation => annotation?.type === 'transcription')) {
    return fail('Helper can’t tell which segments have warnings.', 'No annotation has type "transcription".');
  }
  return pass('Accepting warnings is ready.');
}

/**
 * The stylesheet hides `section[data-annotation-id] [data-turn-issues]`. Issue lists mount only
 * while a turn is edited, so the editor source proves Babel still renders them; live rows prove the turn element.
 */
async function probeInlineIssues(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const sources = readEditorSources(context.windowRef);
  if (!sources.length) return NO_EDITOR_SOURCE;
  if (!sources.some(source => TURN_ISSUES.test(source) && TURN_SECTION.test(source))) {
    return fail('Helper couldn’t find Babel’s inline issue lists.',
      'The editor source no longer renders data-turn-issues inside a section[data-annotation-id] turn.');
  }
  const { documentRef } = context;
  const rows = await context.waitFor(() => documentRef.querySelector(NATIVE_TURN_SELECTOR) ? true : undefined,
    EDITOR_STATE_DEADLINE, () => false);
  if (!rows) return fail('Helper couldn’t find Babel’s segments.', `No ${NATIVE_TURN_SELECTOR} rows rendered.`);
  const mounted = documentRef.querySelector('[data-turn-issues]');
  if (mounted && !documentRef.querySelector(NATIVE_INLINE_ISSUES_SELECTOR)) {
    return fail('Helper couldn’t find Babel’s inline issue lists.', `An issue list is not inside a ${NATIVE_TURN_SELECTOR} row.`);
  }
  return pass('Inline issues can be hidden.');
}

/** Whether an editor component takes the comparison toolbar's props and renders the diff switch. */
function hasDiffToolbarContract(source: string): boolean {
  if (!DIFF_SWITCH_ID.test(source)) return false;
  for (const pattern of [DIFF_TOOLBAR_PARAMETERS, DESTRUCTURED_PROPS]) {
    for (const [, block] of source.matchAll(pattern)) {
      const keys = new Set(block.split(',').map(entry => entry.split(/[:=]/)[0].trim()));
      if (['availableReviewActions', 'onToggleDiffMode', 'onSelectCompareAction'].every(key => keys.has(key)) &&
          ['diffResult', 'referenceLabel', 'hypothesisLabel'].some(key => keys.has(key))) return true;
    }
  }
  return false;
}

function waitForWaveformResponder(context: CompatProbeContext): Promise<boolean> {
  const windowRef: Native = context.windowRef;
  return context.waitFor(() => windowRef.__babelHelperMagnifierBridge ? true : undefined, WAVEFORM_BRIDGE_DEADLINE, () => false, wake => {
    windowRef.addEventListener(MAGNIFIER_BRIDGE_READY_EVENT, wake);
    return [() => windowRef.removeEventListener(MAGNIFIER_BRIDGE_READY_EVENT, wake)];
  });
}

/**
 * The extended diff view reads Babel's comparison toolbar and diff query from the recovered-editor
 * bridge (`getTranscriptionDiffToolbarProps`, `findCurrentTranscriptionDiffObserver`) and patches the
 * query's data. The query is always mounted; the toolbar only on tasks with comparisons and the diff
 * data only once comparison is on, so those are checked against the editor source Babel renders them from.
 */
async function probeExtendedDiff(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const { documentRef, reviewActionId } = context;
  const ownsEditor = () => (findBabelEditorFiber(documentRef) as Native)?.memoizedProps?.reviewActionId === reviewActionId;
  const observer: Native = await context.waitFor(() => ownsEditor() ? findEditorQueryObserver((candidate: Native) =>
    queryKeyProcedure(readQueryObserverKey(candidate)) === TRANSCRIPTION_DIFF_PROCEDURE) ?? undefined : undefined,
  EDITOR_STATE_DEADLINE, () => null);
  if (!observer) {
    return fail('Helper couldn’t find Babel’s comparison data.', `No ${TRANSCRIPTION_DIFF_PROCEDURE} query in the editor hooks.`);
  }
  const query = observer.getCurrentQuery();
  if (typeof query?.setData !== 'function' || !query.state || typeof query.state !== 'object') {
    return fail('Helper can’t update Babel’s comparison.', 'The diff query has no setData/state.');
  }
  // findCurrentTranscriptionDiffObserver matches the selected comparison by this input.
  const input = readQueryObserverKey(observer)?.[1]?.input;
  if (typeof input?.referenceReviewActionId !== 'string' || typeof input.currentReviewActionId !== 'string') {
    return fail('Helper can’t tell which comparison Babel loads.', 'The diff query key has no referenceReviewActionId/currentReviewActionId input.');
  }
  const sources = readEditorSources(context.windowRef);
  if (!sources.length) return NO_EDITOR_SOURCE;
  if (!sources.some(source => SPEAKER_DIFFS.test(source))) {
    return fail('Helper can’t read Babel’s comparison results.', 'The editor no longer reads speakerDiffs from the diff result.');
  }
  let sourceHasToolbar: boolean | undefined;
  function checkToolbar(): CompatProbeOutcome | undefined {
    if (!ownsEditor()) return;
    const toolbar: Native = getTranscriptionDiffToolbarProps();
    if (!toolbar) {
      // On SPA task entry the switch can be present before the committed editor
      // exposes its props. Let the next editor commit settle that disagreement.
      if (documentRef.querySelector(BABEL_DIFF_SWITCH_SELECTOR)) return;
      if (!(sourceHasToolbar ??= sources.some(hasDiffToolbarContract))) return;
    } else {
      if (!toolbar.availableReviewActions.every((action: Native) => typeof action?.id === 'string')) {
        return fail('Helper can’t read Babel’s comparison list.', 'availableReviewActions entries need a string id.');
      }
      const selected = typeof toolbar.selectedCompareActionId === 'string' ? toolbar.selectedCompareActionId : '';
      if (toolbar.isDiffMode === true && !toolbar.isLoading && selected && !findCurrentTranscriptionDiffObserver({ id: selected })) {
        return fail('Helper couldn’t find the comparison Babel is showing.', `No diff query for compare action ${selected}.`);
      }
    }
    return pass('The comparison view is ready.');
  }
  return context.waitFor(checkToolbar, EDITOR_STATE_DEADLINE, () => checkToolbar() ??
    fail('Helper doesn’t recognise Babel’s comparison toolbar.', !ownsEditor()
      ? 'The current task’s editor did not remain mounted while checking its comparison toolbar.'
      : documentRef.querySelector(BABEL_DIFF_SWITCH_SELECTOR)
        ? 'A diff switch is on the page, but no component has the toolbar props getTranscriptionDiffToolbarProps needs.'
        : 'No editor component takes availableReviewActions, onToggleDiffMode, onSelectCompareAction and diffResult, or the diff switch id changed.'));
}

/**
 * What the appeal helper reads besides the comparison itself: the project of the task, its rows in
 * Babel's ID order, and the style guide in the project's Library, fetched and parsed as the helper does.
 */
async function probeAppeal(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const editor: Native = findBabelEditorFiber(context.documentRef);
  const projectId: Native = editor?.memoizedProps?.projectId;
  if (typeof projectId !== 'string' || !projectId) {
    return fail('Helper can’t tell which project this task belongs to.', 'The workbench has no projectId.');
  }
  const annotations: Native = readBabelTranscriptBindings(context.documentRef)?.annotations;
  if (!Array.isArray(annotations)) return fail('Helper can’t read this task’s segments.', 'The task has no annotations list.');
  if (annotations.some((entry: Native) => entry?.type === 'transcription') && !babelAppealRows(annotations).length) {
    return fail('Helper can’t number this task’s segments.', 'No transcription annotation has id, processedRecordingId and both bounds.');
  }
  const toolbar: Native = getTranscriptionDiffToolbarProps();
  if (toolbar?.diffResult && typeof toolbar.diffResult.overallWordErrorRate !== 'number') {
    return fail('Helper can’t read the review’s WER.', 'diffResult has no overallWordErrorRate.');
  }
  const windowRef: Native = context.windowRef;
  const fetchFn = (input: string, init?: RequestInit) => windowRef.fetch(input, init);
  try {
    const ref = await findGuideDocument(fetchFn, projectId);
    if (!ref) return skip('This project’s Library has no style guide.');
    const guide = await readGuideDocument(fetchFn, projectId, ref);
    return pass(`The style guide has ${guide.points.length} points.`);
  } catch (error) {
    return fail('Helper can’t read the project’s style guide.', errorMessage(error));
  }
}

// Timeline notches and the waveform renderer measure the same lane width; allow for rounding.
const SCALE_TOLERANCE = 0.15;
// A zoom redraws the waveform before its timeline: the two scales agree again within this bound.
const SCALE_SETTLE_DEADLINE = 2_000;

/**
 * Where the extended diff view draws overlays: the comparison's speakers name current recordings
 * (`babelComparisonTracks`), and for each rendered lane the lane query names the same recording
 * MAIN resolves (`readWaveformLane`), the overlay layer exists, and the timeline notches give the
 * lane's real time scale (otherwise overlays fall back to a guessed scale).
 */
async function probeExtendedDiffLanes(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  if (!await waitForWaveformResponder(context)) {
    return fail('Helper’s comparison marks can’t tell the speakers apart.',
      `magnifier-bridge.js (the waveform lane responder) did not load within ${WAVEFORM_BRIDGE_DEADLINE / 1000} seconds.`);
  }
  const recordings = readComparisonRecordings();
  if (!recordings) {
    return fail('Helper’s comparison marks can’t tell the speakers apart.',
      'transcriptionChunkProcessedRecordings entries need a processedRecordingId and a speaker number or null.');
  }
  // A comparison is loaded only while Babel's diff switch is on.
  const speakers: Native = getTranscriptionDiffToolbarProps()?.diffResult?.speakerDiffs;
  const tracks = babelComparisonTracks(recordings);
  const unknown = Array.isArray(speakers) && speakers.find((speaker: Native) => !tracks.has(speaker?.processedRecordingId));
  if (unknown) {
    return fail('Helper’s comparison marks can’t tell the speakers apart.',
      `Comparison speaker ${JSON.stringify(unknown.processedRecordingId)} names no current recording.`);
  }
  const playback: Native = context.playback;
  // Identity and overlay failures are final; a scale read mid-zoom is re-read until the deadline.
  const evaluate = (final: boolean): CompatProbeOutcome | undefined => {
    let rendered = 0;
    for (const { wave, trackId } of playback.waveTracks) {
      const host = wave.getWrapper?.()?.getRootNode?.()?.host;
      if (!(host instanceof HTMLElement) || !isVisibleWaveHost(host)) continue;
      rendered += 1;
      const lane = queryWaveformLane(host);
      const expected = readWaveformLane(host);
      if (!lane || !expected || lane.trackId !== trackId || expected.trackId !== trackId) {
        return fail('Helper’s comparison marks can’t tell the speakers apart.',
          `Lane query for ${trackId} returned ${JSON.stringify(lane)}; MAIN resolves ${JSON.stringify(expected)}.`);
      }
      const root = host.shadowRoot!;
      if (!getWaveformOverlayContainer(root)) {
        return fail('Helper can’t draw comparison marks on a waveform.', `Track ${trackId}: no regions layer or wrapper part.`);
      }
      const scale = readTimelineNotchScale(root);
      if (!(scale > 0)) {
        return final ? fail('Helper can’t place comparison marks in time.', `Track ${trackId}: no readable timeline notches.`) : undefined;
      }
      if (expected.pixelsPerSecond > 0 && Math.abs(scale - expected.pixelsPerSecond) / expected.pixelsPerSecond > SCALE_TOLERANCE) {
        return final ? fail('Helper can’t place comparison marks in time.',
          `Track ${trackId}: notches give ${scale.toFixed(2)} px/s, the waveform ${expected.pixelsPerSecond.toFixed(2)} px/s.`) : undefined;
      }
    }
    return rendered ? pass('Comparison marks will line up with the waveforms.')
      : fail('Helper couldn’t find a waveform for comparison marks.', 'No visible wave host.');
  };
  return context.waitFor(() => evaluate(false), SCALE_SETTLE_DEADLINE, () => evaluate(true)!);
}

/**
 * The feedback-draft gate (inside the linter bridge) holds Babel's draft until the form's
 * definitions commit; it finds the editor hooks with `readFeedbackDraftHooks` and releases on
 * `inspectFeedbackDraftCommit`, both checked here as the gate runs them.
 */
async function probeFeedbackDraft(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const status = await waitForLinterBridge(context);
  if (status.state !== 'ready') return linterBridgeFailure(context, status);
  const diagnostics: Native = (status.bridge as Native).debug?.feedbackDraftRestore;
  if (!diagnostics || typeof diagnostics !== 'object') {
    return fail('Helper’s feedback restore didn’t start.', 'The linter bridge has no feedback draft gate.');
  }
  if (diagnostics.effectiveEnabled !== true) return fail('Helper’s feedback restore is off.', 'The draft gate is not enabled.');
  if (diagnostics.lastError) {
    return fail('Helper’s feedback restore hit an error.', `${diagnostics.lastError.stage}: ${diagnostics.lastError.error}`);
  }
  const release = diagnostics.last;
  if (release && BROKEN_DRAFT_RELEASES.includes(release.reason)) {
    return fail('Helper couldn’t hold Babel’s feedback draft.',
      `The draft was released by ${release.reason} (${release.commit?.detail ?? release.commit?.status ?? 'no commit state'}).`);
  }
  const hooks: Native = await context.waitFor(() => {
    const current: Native = readFeedbackDraftHooks();
    return current?.draftMutation && current.definitionsQuery ? current : undefined;
  }, EDITOR_STATE_DEADLINE, () => readFeedbackDraftHooks());
  if (!hooks) return fail('Helper couldn’t find Babel’s editor.', 'readFeedbackDraftHooks() found no editor fiber.');
  if (!hooks.draftMutation) {
    return fail('Helper couldn’t find Babel’s feedback draft.', 'No transcriptionFeedbackForm.getOrCreateDraft mutation in the editor hooks.');
  }
  if (!hooks.definitionsQuery) {
    return fail('Helper couldn’t find Babel’s feedback form.', 'No forms.getFormInputsByStepId query in the editor hooks.');
  }
  if (!hooks.definitions?.length) return pass('Feedback drafts are protected.');
  // The labels ref is written in an effect after the definitions commit; read again at the deadline.
  const commit: Native = await context.waitFor(() => {
    const current: Native = inspectFeedbackDraftCommit();
    return current.status === 'committed' ? current : undefined;
  }, FEEDBACK_LABELS_DEADLINE, () => inspectFeedbackDraftCommit());
  return commit.status === 'committed' ? pass('Feedback drafts are protected.')
    : fail('Helper can’t tell when Babel’s feedback form is ready.', `Form labels: ${commit.detail ?? commit.status}.`);
}

/**
 * Hotkeys help appends Helper's shortcuts to the open dialog whose text matches
 * BABEL_HOTKEYS_DIALOG_PATTERNS. The dialog mounts only when opened, so its text is read from the editor source.
 */
function probeHotkeysDialog(context: CompatProbeContext): CompatProbeOutcome {
  const sources = readEditorSources(context.windowRef);
  if (!sources.length) return NO_EDITOR_SOURCE;
  const patterns = BABEL_HOTKEYS_DIALOG_PATTERNS.filter(pattern => !pattern.test(HOTKEYS_TRIGGER_LABEL));
  const found = sources.some(source => [...source.matchAll(JSX_TEXT)]
    .some(([, text]) => patterns.some(pattern => pattern.test(text))));
  return found ? pass('Helper’s shortcuts will show in Babel’s Hotkeys list.')
    : fail('Helper couldn’t find Babel’s shortcuts list.', 'No editor text matches the shortcuts-dialog patterns.');
}

function readWaveformThemeBridge(windowRef: Window): Native {
  const bridge = (windowRef as Native)[WAVEFORM_THEME_BRIDGE_KEY];
  return typeof bridge?.getConfig === 'function' && bridge.getConfig()?.enabled === true ? bridge : undefined;
}

/** Every lane the waveform theme would recolour, resolved with its own `resolveWaveLane`; null when all hold. */
function missingWaveLane(playback: Native): CompatProbeOutcome | null {
  for (const { wave, trackId } of playback.waveTracks) {
    const lane: Native = resolveWaveLane(wave, trackId, playback);
    if (!lane) {
      return fail('Helper can’t recolour Babel’s waveforms.', `Track ${trackId}: no WaveSurfer instance with setOptions/options/container on its host.`);
    }
    if (lane.paletteIndex === null) {
      const speaker = playback.recordingTracks.find((track: Native) => track.id === trackId)?.speaker;
      return fail('Helper can’t match Babel’s speaker colours.', `Track ${trackId}: speaker ${JSON.stringify(speaker)} is neither a speaker number nor null.`);
    }
    if (!readWaveHostScroll(lane.host)) {
      return fail('Helper can’t recolour Babel’s waveforms.', `Track ${trackId}: the waveform has no wrapper/scroll shadow parts.`);
    }
    if (isVisibleWaveHost(lane.host) && !lane.laneRoot) {
      return fail('Helper can’t recolour Babel’s track frames.', `Track ${trackId}: no lane frame with inline border colours.`);
    }
    const plugin = lane.regionsPlugin;
    if (!plugin || typeof plugin.on !== 'function') {
      return fail('Helper can’t recolour segments on the waveform.', `Track ${trackId}: no regions plugin with on/getRegions.`);
    }
    const regions = plugin.getRegions();
    if (!Array.isArray(regions) || regions.some((region: Native) => !(region?.element instanceof HTMLElement))) {
      return fail('Helper can’t recolour segments on the waveform.', `Track ${trackId}: regions need an element.`);
    }
  }
  return null;
}

/** The speaker column the theme stamps: native speaker controls and Classic rows, both by turn identity. */
function missingSpeakerColumn(context: CompatProbeContext, playback: Native): CompatProbeOutcome | null {
  const trackIds = new Set(playback.recordingTracks.map((track: Native) => track.id));
  const { documentRef } = context;
  if (context.mode === 'native') {
    if (!documentRef.querySelector(NATIVE_TURN_SELECTOR)) return null;
    const cells = Array.from(documentRef.querySelectorAll(NATIVE_SPEAKER_CELL_SELECTOR));
    return cells.some(cell => trackIds.has(readBabelTurnIdentity(cell.closest(NATIVE_TURN_SELECTOR)?.getAttribute('data-annotation-id') ?? '')?.processedRecordingId)) ? null
      : fail('Helper can’t colour the speaker column.', 'No segment’s speaker control maps to a recording through readBabelTurnIdentity.');
  }
  const rows = Array.from(documentRef.querySelectorAll(CLASSIC_ROW_SELECTOR));
  return !rows.length || rows.some(row => trackIds.has(readBabelTurnIdentity(row.getAttribute('data-annotation-id') ?? '')?.processedRecordingId))
    ? null : fail('Helper can’t colour the speaker column.', 'No Classic row maps to a recording through readBabelTurnIdentity.');
}

/**
 * Every appearance group scopes its stylesheet to Babel's transcript area. With colours on, the
 * waveform theme bridge must have started and resolve every lane, regions and speaker column as it themes them.
 */
async function probeWebsiteAppearance(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const { documentRef } = context;
  const scoped = Array.from(documentRef.querySelectorAll(TRANSCRIPT_MAIN_SELECTOR))
    .some(main => main.querySelector(TRANSCRIPT_TURNS_SELECTOR));
  if (!scoped) {
    return fail('Helper couldn’t find Babel’s transcript area.', `No ${TRANSCRIPT_MAIN_SELECTOR} contains ${TRANSCRIPT_TURNS_SELECTOR}.`);
  }
  if (documentRef.documentElement.getAttribute(THEME_ATTRIBUTE) !== ENABLED_VALUE) return pass('Page appearance is ready.');
  const bridge = await context.waitFor(() => readWaveformThemeBridge(context.windowRef), WAVEFORM_BRIDGE_DEADLINE, () => null);
  if (!bridge) {
    return fail('Helper’s waveform colours didn’t start.', 'waveform-theme-bridge.js is not running with colours enabled.');
  }
  const playback: Native = context.playback;
  return missingWaveLane(playback) ?? missingSpeakerColumn(context, playback) ?? pass('Waveform and page colours are ready.');
}

export const REVIEW_COMPAT_PROBES: Record<keyof typeof REVIEW_COMPAT_CHECKS, CompatProbe> = {
  'linter-bridge': probeLinterBridge,
  'linter-state': probeLinterState,
  'lint-warnings': probeLintWarnings,
  'inline-issues': probeInlineIssues,
  'extended-diff': probeExtendedDiff,
  'extended-diff-lanes': probeExtendedDiffLanes,
  appeal: probeAppeal,
  'feedback-draft': probeFeedbackDraft,
  'hotkeys-dialog': probeHotkeysDialog,
  'website-appearance': probeWebsiteAppearance
};
