// @ts-nocheck
import { errorMessage } from '../../core/error-message';
import {
  findBabelEditorFiber, readBabelClassicInput, readBabelTranscriptBindings, subscribeBabelEditorCommits
} from '@nominy/babel-babel-runtime';
import type { EDITOR_COMPAT_CHECKS } from '../../core/compat/editor';
import {
  BABEL_DIFF_SWITCH_SELECTOR, BABEL_PLAY_ALL_SELECTOR, BABEL_PLAY_CONTROLS_SELECTORS, BABEL_ROW_ACTION_LABELS,
  BABEL_TRANSCRIPT_ROW_SELECTOR, CLASSIC_ROW_SELECTOR
} from '../../core/babel-editor-contract';
import { getActiveEditorMode } from '../../core/editor-mode';
import { NATIVE_FIND_REPLACE_ATTRIBUTE } from '../../core/native-compatibility';
import { RECOVERED_EDITOR_BRIDGE_EVENTS } from '../../core/window-bridge';
import { hasNativeArrowSeekContract } from '../../features/native-arrow-navigation';
import { SEGMENT_CLICK_SEEK_HANDLER_KEYS } from '../../features/page-switch-features';
import { readQuickRegionVocabulary } from '../../features/quick-region-autocomplete/vocabulary';
import { readNativeRowIdentityIndex, readNativeSessionState, readTurnIdentity, readTurnState } from '../../site/editor-control';
import { resolveNativeAnnotationTransaction } from '../native-annotation-transaction';
import { discardBaselineReset, inspectBaselineRegions, prepareBaselineReset } from '../native-baseline-reset';
import { resolveErrorCategorizationFocus } from '../native-error-focus';
import { inspectNativeReplacement } from '../native-find-replace';
import {
  findNativeRowMenuOwner, inspectNativeMergePolicy, installedMergeLease, readNativeRowMenuLabels
} from '../native-merge-policy';
import { findNativePickerInsertion, missingNativeTagPickerContract } from '../native-tag-dropdown-keyboard';
import {
  findNativeDescendant, findNativeStartEdit, missingNativeSlateHistoryContract, NATIVE_SLATE_HISTORY, readNativeTurn
} from '../native-transcript';
import { assignable } from './assignable';
import { boundaryStates, readEditorImportSource, readEditorSources, readRenderLease } from './render-lease';
import { babelAppealRows } from '../../core/appeal';
import { readReviewLevel } from '../fault-request';
import { findTranscriptCard } from '../../site/transcript-card';
import { fail, pass, skip, type CompatProbe } from './types';

const SESSION_ATTRIBUTE = 'data-babel-helper-native-session';
// Render boundaries report during the first commits after the task shows.
const BOUNDARY_DEADLINE = 10_000;
// Helper's own bridges and policies attach right after Babel's session publication.
const HELPER_DEADLINE = 10_000;
const MODE_LABELS = { native: 'standard', classic: 'Classic', tiling: 'Tiling' };
const RECONNECT = 'Helper isn’t connected to this page. Reload the page.';
const TASK_CHANGED = 'The task changed during the check. Run it again.';

const working = status => status?.state === 'installed' || status?.state === 'fallback';
/** Polls `evaluate(false)` until it decides, then `evaluate(true)` gives the verdict at the deadline. */
const untilFinal = (context, deadline, evaluate) => context.waitFor(() => evaluate(false), deadline, () => evaluate(true));

/** Babel's editor module source, recorded by the render lease; '' when Helper missed it. */
const editorSource = windowRef => readEditorSources(windowRef).join('\n');

/** Current transcript bindings for this task, or an outcome explaining why not. */
function taskBindings(context) {
  let binding;
  try { binding = readBabelTranscriptBindings(context.documentRef); }
  catch (error) { return { result: fail('Helper couldn’t read the transcript.', errorMessage(error)) }; }
  if (!binding) return { result: fail('Helper couldn’t find the transcript.') };
  if (binding.reviewActionId !== context.reviewActionId) return { result: fail(TASK_CHANGED) };
  return { binding, editor: findBabelEditorFiber(context.documentRef) };
}

const transcriptionCount = binding => binding.annotations.filter(turn => turn.type === 'transcription').length;
/** The mode this document actually runs (fixed at page load), falling back to the selected one. */
const activeMode = context => getActiveEditorMode(context.windowRef) ?? context.mode;
/** Babel's own transcript renders in the standard editor, and for error tasks in every mode. */
const nativeTranscriptShown = (mode, editor) =>
  mode === 'native' || editor?.memoizedProps?.projectCategory === 'error-categorization';

function firstRow(documentRef) {
  for (const row of documentRef.querySelectorAll(BABEL_TRANSCRIPT_ROW_SELECTOR)) {
    if (row.getAttribute('data-annotation-id')) return row;
  }
  return null;
}

/** Waits (bounded) for a mounted transcript row; null only when the task has no segments. */
function waitForRow(context, binding, onTimeout) {
  if (!transcriptionCount(binding)) return Promise.resolve(null);
  return context.waitFor(() => firstRow(context.documentRef) ?? undefined, BOUNDARY_DEADLINE, onTimeout);
}

/** Helper's own MAIN-world call into the recovered-editor bridge (same path as the popup tools). */
function callEditorBridge(windowRef, operation, payload) {
  const id = `compat-${operation}-${Date.now().toString(36)}`;
  let result = null;
  const listen = event => { if (event.detail?.id === id) result = event.detail.result ?? null; };
  windowRef.addEventListener(RECOVERED_EDITOR_BRIDGE_EVENTS.response, listen, true);
  try {
    windowRef.dispatchEvent(new CustomEvent(RECOVERED_EDITOR_BRIDGE_EVENTS.request, { detail: { id, operation, payload } }));
  } finally {
    windowRef.removeEventListener(RECOVERED_EDITOR_BRIDGE_EVENTS.response, listen, true);
  }
  return result;
}

const nativeEditor: CompatProbe = async context => {
  const lease = readRenderLease(context.windowRef);
  if (!lease) {
    return fail(RECONNECT, 'The render lease is missing: Helper was installed, updated or reloaded after this page opened, ' +
      'or its document_start install failed.');
  }
  const active = getActiveEditorMode(context.windowRef);
  // Classic/Tiling mismatches are reported by the classic-editor check.
  if (context.mode === 'native' && active && active !== 'native') {
    return fail(`This page opened in the ${MODE_LABELS[active]} editor. Reload the page to switch.`,
      `active=${active} selected=${context.mode}`);
  }
  const evaluate = final => {
    const states = boundaryStates(lease);
    const broken = [...states].filter(([boundary, status]) => status.state === 'unsupported' && !boundary.startsWith('wave-'))
      .map(([boundary, status]) => `${boundary}${status.reason ? ` (${status.reason})` : ''}`);
    if (broken.length) return fail('Helper couldn’t connect to Babel’s editor.', broken.join('; '));
    if (!working(states.get('editor-imports')) || !active) {
      return final ? fail('Helper didn’t recognize Babel’s editor.', 'No editor-imports boundary or editor mode was published.') : undefined;
    }
    const { binding, editor, result } = taskBindings(context);
    if (result) return result;
    const required = ['slate-history-import'];
    if (nativeTranscriptShown(active, editor) && transcriptionCount(binding)) required.push('turn-memo', 'turn-playhead');
    const missing = required.filter(boundary => !working(states.get(boundary)));
    if (missing.length) {
      return final ? fail('Helper couldn’t finish connecting to Babel’s editor.', `Not reported: ${missing.join(', ')}`) : undefined;
    }
    // Every Slate editor Babel creates must get the wrapped history: proven from source
    // for rows not yet edited, and directly for any editor already mounted.
    const historyGap = missingNativeSlateHistoryContract(editorSource(context.windowRef), states.get('slate-history-import').reason);
    if (historyGap) return fail('Helper can’t change text in the segment you edit.', `slate history: ${historyGap}`);
    let unbound = 0;
    findNativeDescendant(editor, fiber => {
      const slate = fiber.memoizedProps?.editor;
      if (slate && Array.isArray(slate.children) && typeof slate.insertData === 'function' &&
          typeof slate[NATIVE_SLATE_HISTORY]?.withNewBatch !== 'function') unbound++;
      return false;
    });
    if (unbound) return fail('Helper can’t change text in the segment you edit.', `${unbound} mounted editor(s) without history`);
    const fallback = [...states].filter(([, status]) => status.state === 'fallback').map(([boundary]) => boundary);
    return pass(context.readOnly ? 'Editor ready (read-only).' : 'Editor ready.',
      fallback.length ? `Babel’s own rendering kept for: ${fallback.join(', ')}` : undefined);
  };
  return untilFinal(context, BOUNDARY_DEADLINE, evaluate);
};

const editorCommits: CompatProbe = context => {
  let release;
  try { release = subscribeBabelEditorCommits(() => {}, context.documentRef); }
  catch (error) { return fail('Helper can’t follow changes in Babel’s editor.', errorMessage(error)); }
  release();
  return pass('Following editor changes.');
};

const transcript: CompatProbe = context => {
  const { binding, result } = taskBindings(context);
  if (result) return result;
  if (binding.readOnly) return skip('Read-only task.');
  const missing = [];
  if (!Array.isArray(binding.annotations)) missing.push('segments');
  if (!binding.controller) missing.push('editing controls');
  if (!binding.history) missing.push('Undo history');
  if (missing.length) return fail(`Helper couldn’t reach ${missing.join(' and ')}.`);
  return pass(`${binding.annotations.length} segments ready.`);
};

const helperBridges: CompatProbe = context => {
  const { windowRef, documentRef } = context;
  const evaluate = final => {
    let session = null;
    try { session = JSON.parse(documentRef.documentElement.getAttribute(SESSION_ATTRIBUTE) || 'null'); } catch { /* unreadable */ }
    if (session?.href === windowRef.location.href && session.status === 'error') {
      return fail('Helper lost track of Babel’s editor. Reload the page.', session.error);
    }
    const editorBridge = windowRef.__babelHelperRecoveredEditorBridge;
    const missing = [];
    if (typeof editorBridge?.getEditorSnapshot !== 'function') missing.push('transcript editor');
    if (!windowRef.__babelHelperPlaybackBridge) missing.push('playback controls');
    if (session?.href !== windowRef.location.href || session.status !== 'ready' || session.reviewActionId !== context.reviewActionId) {
      missing.push('task session');
    }
    if (!missing.length) return pass('Connected.');
    return final ? fail('Helper isn’t fully connected. Reload the page.', missing.join(', ')) : undefined;
  };
  return untilFinal(context, HELPER_DEADLINE, evaluate);
};

/** The editor-control protocol every row feature uses, read-only, plus what its writes resolve. */
const textEditing: CompatProbe = async context => {
  const { documentRef } = context;
  const session = await context.waitFor(() => readNativeSessionState(documentRef) ?? undefined, HELPER_DEADLINE, () => null);
  if (!session) return fail('Helper can’t read the task from Babel’s editor.', 'The editor-control session request had no answer.');
  if (session.reviewActionId !== context.reviewActionId) return fail(TASK_CHANGED);
  const index = readNativeRowIdentityIndex(documentRef);
  if (!index || index.reviewActionId !== context.reviewActionId) {
    return fail('Helper can’t read the segment list.', 'The editor-control identities request failed.');
  }
  const { binding, result } = taskBindings(context);
  if (result) return result;
  const row = await waitForRow(context, binding, () => null);
  if (!row) {
    return transcriptionCount(binding) ? fail('Helper couldn’t find the segments on the page.') : pass('No segments yet.');
  }
  const annotationId = row.getAttribute('data-annotation-id');
  const identity = readTurnIdentity(row);
  if (identity?.annotationId !== annotationId || identity.reviewActionId !== context.reviewActionId) {
    return fail('Helper can’t identify segments.', `identity request failed for ${annotationId}`);
  }
  const state = readTurnState(row);
  if (!state || typeof state.text !== 'string') return fail('Helper can’t read segment text.', `read request failed for ${annotationId}`);
  if (row.getAttribute('data-babel-classic-row') === 'true') {
    const owned = readBabelClassicInput(annotationId, documentRef);
    const input = owned?.input;
    const missing = ['read', 'select', 'replace', 'page', 'rects', 'offsetAtPoint', 'batchNative']
      .filter(name => typeof input?.[name] !== 'function');
    if (owned?.row !== row || missing.length) {
      return fail('Helper’s Classic text box isn’t connected.', owned ? `missing: ${missing.join(', ')}` : 'no Classic input');
    }
    return pass('Ready.');
  }
  const turn = readNativeTurn(annotationId, binding);
  if (!turn) return fail('Helper can’t find this segment in Babel’s editor.', `readNativeTurn(${annotationId}) returned null`);
  if (context.readOnly) return pass('Ready (read-only).');
  const handlers = binding.transcript?.handlers;
  const missing = [];
  if (typeof handlers?.onChangeText !== 'function') missing.push('handlers.onChangeText');
  if (typeof handlers?.onActivate !== 'function') missing.push('handlers.onActivate');
  if (turn.editor) {
    for (const name of ['apply', 'insertData', 'deleteFragment', 'onChange']) {
      if (typeof turn.editor[name] !== 'function') missing.push(`editor.${name}`);
    }
  } else {
    if (typeof findNativeStartEdit(annotationId) !== 'function') missing.push('onStartEdit');
    if (!row.querySelector('[role="textbox"][aria-label="Edit turn text"]') && !row.querySelector('[data-offset]')) {
      missing.push('text offsets');
    }
  }
  return missing.length ? fail('Helper can’t edit segment text.', missing.join(', ')) : pass('Ready.');
};

const classicEditor: CompatProbe = async context => {
  const lease = readRenderLease(context.windowRef);
  if (!lease) return fail(RECONNECT, 'The render lease is missing.');
  const active = getActiveEditorMode(context.windowRef);
  if (active !== context.mode) {
    return fail(`This page opened in the ${MODE_LABELS[active] ?? 'standard'} editor. Reload the page to switch.`,
      `active=${active} selected=${context.mode} (the ${context.mode} entry may have failed to register)`);
  }
  const { binding, editor, result } = taskBindings(context);
  if (result) return result;
  if (nativeTranscriptShown(active, editor)) return pass('Error tasks use Babel’s own editor.');
  const boundary = context.mode === 'classic' ? 'classic-transcript' : 'tiling-transcript';
  const evaluate = final => {
    const status = boundaryStates(lease).get(boundary);
    if (status?.state === 'unsupported') return fail(`Helper couldn’t start the ${MODE_LABELS[context.mode]} editor.`, status.reason);
    const rows = [...context.documentRef.querySelectorAll(CLASSIC_ROW_SELECTOR)];
    const ready = working(status) && (rows.length || !transcriptionCount(binding));
    if (!ready) {
      return final ? fail(`The ${MODE_LABELS[context.mode]} editor didn’t finish loading.`,
        `${boundary}=${status?.state ?? 'absent'}, rows=${rows.length}`) : undefined;
    }
    const unowned = rows.filter(row => readBabelClassicInput(row.getAttribute('data-annotation-id'), context.documentRef)?.row !== row);
    if (unowned.length) return fail('Some Classic text boxes aren’t connected.', `${unowned.length} of ${rows.length} rows`);
    // Tiling has no speaker names on screen: each pane carries Babel's track colour (colors.progress).
    const uncoloured = [...context.documentRef.querySelectorAll('[data-babel-tiling-pane]')]
      .filter(pane => !pane.style?.getPropertyValue('--babel-tiling-speaker'));
    if (uncoloured.length) return fail('Tiling can’t show the speakers’ colours.', `${uncoloured.length} panes have no track colour`);
    if (context.mode === 'tiling') {
      // Tiling takes Babel's toolbar out of the panel and shows it beside the Diff View switch.
      if (!context.documentRef.querySelector('[data-babel-tiling-toolbar]')) {
        return fail('Tiling couldn’t take over Babel’s toolbar.', 'the panel is not a card with a [toolbar, transcript] column');
      }
      if (context.documentRef.querySelector(BABEL_DIFF_SWITCH_SELECTOR) &&
          !context.documentRef.querySelector('[data-babel-tiling-toolbar-slot] [data-babel-tiling-toolbar]')) {
        return fail('Tiling couldn’t move the toolbar next to Diff View.', 'the Diff View row has no slot holding the toolbar');
      }
    }
    return pass('Ready.');
  };
  return untilFinal(context, BOUNDARY_DEADLINE, evaluate);
};

const annotationTransaction: CompatProbe = context => {
  const { binding, editor, result } = taskBindings(context);
  if (result) return result;
  if (binding.readOnly) return skip('Read-only task.');
  try { resolveNativeAnnotationTransaction(editor, binding); }
  catch (error) { return fail('Helper can’t make undoable changes to segments.', errorMessage(error)); }
  return pass('Ready.');
};

const segmentEdits: CompatProbe = context => {
  const { binding, result } = taskBindings(context);
  if (result) return result;
  if (binding.readOnly) return skip('Read-only task.');
  const missing = ['onCreateAnnotation', 'onDeleteAnnotation', 'onMergeAnnotations', 'onChangeAnnotationTime']
    .filter(name => typeof binding.panel?.[name] !== 'function').map(name => `panel.${name}`);
  if (typeof binding.controller?.split !== 'function') missing.push('controller.split');
  if (!Array.isArray(binding.history?.undoStack) || typeof binding.history?.undo !== 'function') missing.push('history');
  if (!Array.isArray(binding.tracks) || binding.tracks.some(track => typeof track?.id !== 'string' || typeof track.label !== 'string')) {
    missing.push('tracks');
  }
  if (binding.pendingTextById != null && typeof binding.pendingTextById !== 'object') missing.push('pendingTextById');
  return missing.length ? fail('Helper can’t change segments.', missing.join(', ')) : pass('Ready.');
};

const segmentMenu: CompatProbe = async context => {
  const { binding, result } = taskBindings(context);
  if (result) return result;
  if (binding.readOnly) return skip('Read-only task.');
  // Babel shows no row menu for the only segment of a task whose segments are locked.
  if ((binding.panel?.lockSegments || binding.transcript?.lockSegments) && transcriptionCount(binding) <= 1) {
    return skip('Segments are locked on this task.');
  }
  const row = await waitForRow(context, binding, () => null);
  if (!row) return transcriptionCount(binding) ? fail('Helper couldn’t find the segments on the page.') : pass('No segments yet.');
  const trigger = row.querySelector('button[aria-haspopup="menu"]');
  if (!trigger) return fail('Helper can’t find the segment menu button.', 'button[aria-haspopup="menu"] missing in row');
  const menu = findNativeRowMenuOwner(trigger);
  if (!menu) return fail('Helper can’t find Babel’s segment menu.', 'No row menu owner above the trigger.');
  const labels = readNativeRowMenuLabels(menu);
  const missing = [BABEL_ROW_ACTION_LABELS.deleteSegment, BABEL_ROW_ACTION_LABELS.mergePrevious, BABEL_ROW_ACTION_LABELS.mergeNext]
    .filter(label => !labels.includes(label));
  return missing.length ? fail('Babel’s segment menu changed.', `Missing items: ${missing.join(', ')}`) : pass('Ready.');
};

const mergeAcrossGaps: CompatProbe = async context => {
  const { binding, editor, result } = taskBindings(context);
  if (result) return result;
  if (binding.readOnly) return skip('Read-only task.');
  const nativeMenus = context.mode === 'native';
  const evaluate = final => {
    let lease;
    try { lease = installedMergeLease(); }
    catch (error) { return fail('Merge across gaps didn’t start. Reload the page.', errorMessage(error)); }
    let summary;
    try {
      // Without the page's policy, inspect directly so the cause is known.
      summary = lease ? lease.policy.inspect() : inspectNativeMergePolicy(binding, editor);
    } catch (error) { return fail('Helper can’t merge segments across gaps.', errorMessage(error)); }
    if (!lease) return final ? fail('Merge across gaps didn’t start. Reload the page.', 'The page has no merge policy.') : undefined;
    const locked = Boolean(binding.panel?.lockSegments || binding.transcript?.lockSegments);
    if (nativeMenus && summary.turns && !locked && !summary.menus) {
      return final ? fail('Helper couldn’t find the segment menus.', 'No row menus mounted.') : undefined;
    }
    return pass('Ready.');
  };
  return untilFinal(context, HELPER_DEADLINE, evaluate);
};

const findReplace: CompatProbe = async context => {
  const { documentRef, windowRef } = context;
  const enabled = await context.waitFor(
    () => documentRef.documentElement.getAttribute(NATIVE_FIND_REPLACE_ATTRIBUTE) === 'true' || undefined, HELPER_DEADLINE, () => false);
  if (!enabled) return fail('Find and replace didn’t start. Reload the page.', `${NATIVE_FIND_REPLACE_ATTRIBUTE} not set`);
  try { inspectNativeReplacement(); }
  catch (error) {
    const cause = errorMessage(error);
    if (cause === 'native-find-replace-read-only') return skip('Read-only task.');
    if (cause === 'native-find-replace-unsupported-mode') return skip('Not available on this task.');
    return fail('Helper can’t run replacement rules on this task.', cause);
  }
  const status = callEditorBridge(windowRef, 'native-replacement-status', null);
  if (status?.ok !== true || typeof status.sessionId !== 'string' || !Number.isSafeInteger(status.segmentCount)) {
    return fail('Find and replace isn’t connected. Reload the page.', status ? status.error ?? JSON.stringify(status) : 'No bridge response.');
  }
  return pass('Ready.');
};

const BASELINE_SKIPS = {
  'baseline-read-only': 'Read-only task.',
  'baseline-segments-locked': 'Segments are locked on this task.',
  'baseline-mode-unsupported': 'Not available on this task.',
  'baseline-assessment-unsupported': 'Not available on this task.',
  'baseline-unavailable': 'This task has no earlier version.',
  'baseline-actions-ambiguous': 'This task has no single earlier version.'
};

// tRPC error codes Babel's client may report without an HTTP status (same mapping tRPC uses).
const TRPC_HTTP_STATUS = {
  BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, METHOD_NOT_SUPPORTED: 405, TIMEOUT: 408,
  CONFLICT: 409, PRECONDITION_FAILED: 412, PAYLOAD_TOO_LARGE: 413, UNPROCESSABLE_CONTENT: 422, TOO_MANY_REQUESTS: 429,
  CLIENT_CLOSED_REQUEST: 499, INTERNAL_SERVER_ERROR: 500, NOT_IMPLEMENTED: 501, BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503, GATEWAY_TIMEOUT: 504
};

/**
 * 'unreachable' for transport failures (no status: fetch TypeError/abort), timeouts, 429 and 5xx;
 * 'changed' for any other 4xx (renamed/removed endpoint, rejected input); null for Helper's own reasons.
 */
function classifyBaselineQueryFailure(result) {
  if (result.reason === 'baseline-load-cancelled') return 'unreachable';
  const status = result.httpStatus ?? TRPC_HTTP_STATUS[result.code];
  if (status === undefined) return String(result.reason).startsWith('baseline-') ? null : 'unreachable';
  return status >= 500 || status === 429 || status === 408 || status === 499 ? 'unreachable' : 'changed';
}

const baselineReset: CompatProbe = async context => {
  if (!context.documentRef.querySelector(BABEL_PLAY_ALL_SELECTOR)) {
    return fail('Helper can’t find Babel’s player toolbar for the reset button.', `${BABEL_PLAY_ALL_SELECTOR} missing`);
  }
  try { inspectBaselineRegions(context.reviewActionId); }
  catch (error) {
    const cause = errorMessage(error);
    if (BASELINE_SKIPS[cause]) return skip(BASELINE_SKIPS[cause]);
    return fail(cause === 'baseline-task-changed' ? TASK_CHANGED : 'Helper can’t reset this task.', cause);
  }
  // Babel's own query client loads the version list and the earlier transcript (reads only).
  const prepared = await prepareBaselineReset({ expectedReviewActionId: context.reviewActionId });
  if (prepared.ok) {
    discardBaselineReset({ token: prepared.token });
    return pass('Ready.');
  }
  if (BASELINE_SKIPS[prepared.reason]) return skip(BASELINE_SKIPS[prepared.reason]);
  if (prepared.reason === 'baseline-task-changed') return fail(TASK_CHANGED);
  const failure = classifyBaselineQueryFailure(prepared);
  const cause = [prepared.reason, prepared.httpStatus, prepared.code].filter(part => part !== undefined).join(' · ');
  if (failure === 'unreachable') return skip('Couldn’t reach Babel to check this. It will be checked next time.', cause);
  if (failure === 'changed') return fail('Babel’s earlier-version data changed.', cause);
  return fail('Helper can’t reset this task.', prepared.reason);
};

const quickRegionAutocomplete: CompatProbe = context => {
  const { result } = taskBindings(context);
  if (result) return result;
  if (!readQuickRegionVocabulary(context.documentRef)) {
    return fail('Helper can’t read Babel’s tag list.', 'transcript.vocabulary.bracketTypes or transcript.tagOptions missing');
  }
  const source = editorSource(context.windowRef);
  if (!source) return fail(RECONNECT, 'Babel’s editor source was not recorded.');
  if (!/placeholder:"Enter text for this region/.test(source)) {
    return fail('Babel’s region text box changed.', 'placeholder "Enter text for this region" not found');
  }
  return pass('Ready.');
};

const tagDropdownKeyboard: CompatProbe = context => {
  const { editor, result } = taskBindings(context);
  if (result) return result;
  if (!nativeTranscriptShown(activeMode(context), editor)) return pass('The Classic tag menu is Helper’s own.');
  const source = editorSource(context.windowRef);
  if (!source) return fail(RECONNECT, 'Babel’s editor source was not recorded.');
  const missing = missingNativeTagPickerContract(source);
  if (missing.length) return fail('Babel’s tag menu changed.', `Changed: ${missing.join(', ')}`);
  // A turn being edited mounts the live controller; check it too.
  const owner = findNativeDescendant(editor, fiber => Boolean(fiber.memoizedProps?.insertion));
  if (owner) {
    const insertion = findNativePickerInsertion(owner);
    if (!insertion || !Array.isArray(insertion.wrap.options) || typeof insertion.tags.highlighted !== 'number') {
      return fail('Babel’s tag menu changed.', 'The mounted picker controller has an unexpected shape.');
    }
  }
  return pass('Ready.');
};

const arrowSeek: CompatProbe = context => {
  const source = editorSource(context.windowRef);
  if (!source) return fail(RECONNECT, 'Babel’s editor source was not recorded.');
  return hasNativeArrowSeekContract(source, moduleId => readEditorImportSource(context.windowRef, moduleId)) ? pass('Ready.')
    : fail('Babel’s arrow-key shortcuts changed.', 'Bubbling window keydown listener with ArrowLeft/ArrowRight seek not found.');
};

const segmentClickSeek: CompatProbe = context => {
  const { binding, result } = taskBindings(context);
  if (result) return result;
  const handlers = binding.transcript?.handlers;
  const unwritable = SEGMENT_CLICK_SEEK_HANDLER_KEYS.filter(key =>
    typeof handlers?.[key] !== 'function' || !assignable(handlers, key));
  if (unwritable.length) return fail('Helper can’t stop clicks from seeking.', `handlers: ${unwritable.join(', ')}`);
  const waves = context.playback?.waves ?? [];
  if (!waves.length || waves.some(wave => typeof wave?.seekTo !== 'function' || !assignable(wave, 'seekTo'))) {
    return fail('Helper can’t stop clicks from seeking.', 'wave.seekTo unavailable or not replaceable');
  }
  return pass('Ready.');
};

const errorFocus: CompatProbe = context => {
  const editor = findBabelEditorFiber(context.documentRef);
  const props = editor?.memoizedProps;
  if (props?.reviewActionId !== context.reviewActionId) return fail(TASK_CHANGED);
  if (props.projectCategory !== 'error-categorization') return skip('Not an error task.');
  let focus;
  try { focus = resolveErrorCategorizationFocus(props); }
  catch { return skip('This error has no audio to focus.'); }
  if (!focus) return pass('No error to focus here.');
  const lease = readRenderLease(context.windowRef);
  if (!lease) return fail(RECONNECT, 'The render lease is missing.');
  const playback = context.playback;
  if (typeof playback?.setZoom !== 'function' || playback.waves.length !== playback.recordingTracks.length ||
      !playback.waves.every(wave => typeof wave.getDecodedData === 'function')) {
    return fail('Helper can’t zoom to the error.', 'setZoom or decoded audio unavailable');
  }
  const evaluate = final => {
    const status = boundaryStates(lease).get('error-categorization-focus');
    if (status?.state === 'unsupported') return fail('Helper can’t focus this error.', status.reason);
    if (working(status)) return pass('Ready.');
    return final ? fail('Helper didn’t focus this error.', 'error-categorization-focus not reported') : undefined;
  };
  return untilFinal(context, BOUNDARY_DEADLINE, evaluate);
};

/** src/content/native-loading-screen.ts reports the boundary when Babel's editor imports its loader component. */
const loadingScreen: CompatProbe = context => {
  const lease = readRenderLease(context.windowRef);
  if (!lease) return fail(RECONNECT, 'The render lease is missing.');
  return working(boundaryStates(lease).get('loading-screen')) ? pass('Ready.')
    : fail('Helper couldn’t attach to Babel’s loading screen.',
      'No editor import is a single component with Babel’s full-screen loader markup.');
};

const playControls: CompatProbe = context => {
  const missing = BABEL_PLAY_CONTROLS_SELECTORS.filter(selector => !context.documentRef.querySelector(selector));
  return missing.length ? fail('Helper can’t find Babel’s play buttons.', `No match: ${missing.join(' | ')}`)
    : pass('Play buttons can be hidden.');
};

/** What a faulty-task mark records: Babel's review level of the task and the row's ID. */
const faultReport: CompatProbe = context => {
  if (readReviewLevel(context.documentRef) === null) {
    return fail('Helper can’t read this task’s review level.', 'The workbench’s reviewActionLevel is not a whole number.');
  }
  const { binding, result } = taskBindings(context);
  if (result) return result;
  if (transcriptionCount(binding) && !babelAppealRows(binding.annotations).length) {
    return fail('Helper can’t number this task’s segments.', 'No transcription annotation has id, processedRecordingId and both bounds.');
  }
  return pass('Ready.');
};

/** The lookup panel is the left column of Babel's transcript card, found as the feature finds it. */
const lookupPanel: CompatProbe = context => findTranscriptCard(context.documentRef)
  ? pass('Ready.')
  : fail('Helper can’t find the card around the transcript.',
    'The parent of the transcript column ([data-transcript-scroll] → wrapper → column) is not a flex row.');

export const EDITOR_COMPAT_PROBES: Record<keyof typeof EDITOR_COMPAT_CHECKS, CompatProbe> = {
  'native-editor': nativeEditor,
  'editor-commits': editorCommits,
  transcript,
  'helper-bridges': helperBridges,
  'text-editing': textEditing,
  'classic-editor': classicEditor,
  'annotation-transaction': annotationTransaction,
  'segment-edits': segmentEdits,
  'segment-menu': segmentMenu,
  'merge-across-gaps': mergeAcrossGaps,
  'find-replace': findReplace,
  'baseline-reset': baselineReset,
  'play-controls': playControls,
  'fault-report': faultReport,
  'lookup-panel': lookupPanel,
  'quick-region-autocomplete': quickRegionAutocomplete,
  'tag-dropdown-keyboard': tagDropdownKeyboard,
  'arrow-seek': arrowSeek,
  'segment-click-seek': segmentClickSeek,
  'error-focus': errorFocus,
  'loading-screen': loadingScreen
};
