// @ts-nocheck
import { createNativeEditorAdapter } from './native-render-editor';
import { createClassicControls } from './classic-controls';
import { createClassicRuntime, createClassicViewBoundary, classicAutocomplete, classicOrderedRows, assertClassicTranscript } from '../classic/runtime';
import { createClassicScrollPolicy, isClassicNativeFollowEffect } from './classic-scroll';
import { createSplitLayout, indexSplitComparison } from './split-layout';
import { flushBabelClassicInputs } from '@nominy/babel-babel-runtime';
import { revealSplitRow } from '../core/split-layout';
import { getClassicTranscriptScrollTop, scrollTranscriptTo } from '../services/transcript-scroll';
import { isSplitEditorMode, type SplitEditorMode } from '../core/editor-mode';
import { createClassicTagPanel } from './classic-tag-panel';
import { showHelperNotice } from '../ui/helper-notice';

const objectLike = value => value !== null && (typeof value === 'object' || typeof value === 'function');
const emptyIssues = Object.freeze([]);
function sameCollection(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
    return true;
  }
  if (left instanceof Set && right instanceof Set) {
    if (left.size !== right.size) return false;
    for (const value of left) if (!right.has(value)) return false;
    return true;
  }
  return false;
}
function facade(namespace, overrides) {
  const result = Object.create(Object.getPrototypeOf(namespace));
  for (const key of Reflect.ownKeys(namespace)) {
    const descriptor = Object.getOwnPropertyDescriptor(namespace, key);
    Object.defineProperty(result, key, Object.hasOwn(overrides, key)
      ? { value: overrides[key], enumerable: descriptor.enumerable, configurable: true }
      : { ...descriptor, configurable: true });
  }
  return result;
}

/** Only the current workbench's transcript callback is replaced. The original
 * panel still owns track filtering, action dialogs, save, Undo and all gates. */
export function createClassicEditorAdapter(report, nativeRequire, mode: 'classic' | SplitEditorMode = 'classic') {
  const native = createNativeEditorAdapter(report), imports = new WeakMap();
  const split = isSplitEditorMode(mode);
  const orientation = mode === 'split-vertical' ? 'vertical' : 'horizontal';
  const label = split ? `Split (${orientation})` : 'Classic';
  const boundary = split ? 'split-transcript' : 'classic-transcript';
  let React, jsx, nativeJsx, ReactDOM, Context, ViewBoundary, SplitLayout, controls, runtime, portals, released = false, unsupportedReported = false;
  const workbenches = new WeakMap(), panels = new WeakMap();
  const ghostTracks = new WeakMap(), indexedComparisons = new WeakSet();
  let panelScope = null;
  const scrollPolicies = new Set();
  const unsupported = error => {
    if (unsupportedReported) return;
    unsupportedReported = true;
    const reason = error instanceof Error ? error.message : String(error);
    report({ boundary, state: 'unsupported', reason });
  };
  const fail = reason => {
    const error = new Error(reason);
    unsupported(error);
    throw error;
  };
  // The user's action raced a task, permission or segment change: it doesn't happen,
  // the adapter keeps working, and the user is told plainly.
  const refuse = (text: string) => {
    showHelperNotice(text);
    return null;
  };
  function revealJumpTarget(annotation) {
    if (!split) return true;
    const id = typeof annotation === 'string' ? annotation : annotation?.id;
    if (typeof id !== 'string') return false;
    const row = document.querySelector(`[data-babel-classic-row][data-annotation-id="${CSS.escape(id)}"]`);
    if (!row) return true;
    if (!revealSplitRow(row)) return false;
    const viewport = row.closest('[data-transcript-scroll]');
    if (viewport) {
      const top = getClassicTranscriptScrollTop(viewport, row);
      if (top !== null) scrollTranscriptTo(viewport, top);
    }
    return true;
  }
  function ensureContext() {
    if (!React || !jsx) return fail('Classic requires the live React and JSX imports');
    if (!Context) Context = React.createContext(null);
    if (!ViewBoundary) ViewBoundary = createClassicViewBoundary(React, jsx, unsupported, label);
  }
  function getPortalRoot() {
    if (!portals) {
      portals = document.createElement('div');
      portals.setAttribute('data-babel-classic-portals', '');
      document.body.appendChild(portals);
    }
    return portals;
  }
  function ready() {
    if (runtime) return runtime;
    ensureContext();
    // 91284 is the verified ReactDOM namespace in both captures and the native
    // fixture. Do not enumerate/probe arbitrary require or tRPC proxy members.
    ReactDOM = nativeRequire(91284);
    if (!objectLike(ReactDOM) || !Object.hasOwn(ReactDOM, 'createPortal') || !Object.hasOwn(ReactDOM, 'flushSync') ||
        typeof ReactDOM.createPortal !== 'function' || typeof ReactDOM.flushSync !== 'function') return fail('Classic requires the live ReactDOM portal/flush contract');
    controls = {
      ...createClassicControls(React, () => React.useContext(Context)),
      TagPanel: createClassicTagPanel(React, {
        useContext: () => React.useContext(Context),
        portal: child => ReactDOM.createPortal(child, getPortalRoot())
      })
    };
    SplitLayout = createSplitLayout(React, jsx, ReactDOM.flushSync);
    runtime = createClassicRuntime({ React, jsx, ReactDOM, nativeRequire, controls,
      useAutocomplete: () => {
        const context = React.useContext(Context);
        if (!context?.autocomplete) return fail('Classic TTS input has no current vocabulary owner');
        return context.autocomplete;
      },
      portalRoot: getPortalRoot
    });
    return runtime;
  }
  function useStableCollection(value) {
    const previous = React.useRef(value);
    if (!sameCollection(previous.current, value)) previous.current = value;
    return previous.current;
  }
  function ClassicRowHost({ turn, handlers, readOnly, index, issueIndex }) {
    const context = React.useContext(Context), transcript = context.transcriptProps, panel = context.panelProps;
    const actions = transcript.renderActions(turn), actionProps = actions?.props;
    const owner = React.useRef({ context, turn, handlers, readOnly });
    React.useLayoutEffect(() => { owner.current = { context, turn, handlers, readOnly }; });
    React.useLayoutEffect(() => () => { owner.current = null; }, []);
    const owned = (write = true) => {
      const state = owner.current;
      if (released || !state || !state.context.taskOwner.current || state.context.reviewActionId !== state.context.taskOwner.current.reviewActionId) return refuse('The task changed. Try again.');
      if (write && (state.readOnly || state.context.panelProps.readOnly || state.context.panelProps.assessment?.isAssessmentReadOnly)) return refuse('This task is read-only.');
      const current = state.context.annotationById.get(turn.id);
      if (!current || current.processedRecordingId !== state.turn.processedRecordingId) return refuse('That segment changed. Try again.');
      return state;
    };
    const mutation = key => (...args) => {
      const state = owned();
      if (!state) return;
      const fn = state.handlers[key];
      if (typeof fn !== 'function') return fail(`Classic requires the current ${key} handler`);
      return fn(...args);
    };
    const action = key => (...args) => {
      const state = owned();
      if (!state) return;
      const current = state.context.transcriptProps.renderActions(state.turn)?.props;
      if (typeof current?.[key] !== 'function') return fail(`Classic row action ${key} is not available for this segment`);
      return current[key](...args);
    };
    const annotation = context.annotationById.get(turn.id);
    if (!annotation) return fail('Classic row is absent from the authoritative panel annotations');
    const track = context.trackById.get(turn.processedRecordingId);
    if (!track?.colors && !panel.trackColorsMap?.[turn.processedRecordingId]) return fail('Classic row has no current track colors');
    const warnings = issueIndex.get(turn.id)?.warnings ?? emptyIssues, errors = issueIndex.get(turn.id)?.errors ?? emptyIssues;
    const seek = handlers.onSeek;
    if (typeof seek !== 'function') return fail('Classic requires the current annotation seek handler');
    const regionRowRef = panel.regionRowRefs(turn.id);
    const colors = panel.trackColorsMap[turn.processedRecordingId] ?? track.colors;
    const lowConfidenceIndices = useStableCollection(transcript.lowConfidence.getLowConfidenceIndices(turn.id));
    const acknowledgedIndices = useStableCollection(transcript.lowConfidence.getAcknowledgedIndices(turn.id));
    const reviewer = panel.showReviewers ? panel.getReviewerForAnnotation?.(turn.startTimeInSeconds ?? 0) : undefined;
    // Keep the captured subtree/context stable on unrelated playback commits.
    // Event callbacks resolve the latest committed owner, not this render snapshot.
    return React.useMemo(() => {
    // Native handler collections change on playback commits. Controls must read
    // the committed owner even when this row's visual subtree needs no render.
    const rowContext = { ...context, annotation: turn, annotationId: turn.id,
      get transcriptProps() { return owner.current?.context.transcriptProps; } };
    const rowProps = {
      annotation: turn, index, isActive: transcript.activeIds.has(turn.id), isPlaying: Boolean(panel.playingState[turn.processedRecordingId]),
      colors, tracks: panel.tracks,
      regionRowRef, onSeek: (...args) => owned(false)?.handlers.onSeek(...args),
      onLabelChange: mutation('onChangeText'), onTrackChange: mutation('onChangeSpeaker'), onTimeChange: mutation('onChangeTime'),
      onDelete: action('onDelete'), onMergeAbove: action('onMergeAbove'), onMergeBelow: action('onMergeBelow'),
      canMergeAbove: !readOnly && Boolean(actionProps?.canMergeAbove), canMergeBelow: !readOnly && Boolean(actionProps?.canMergeBelow),
      onInsertRegionAbove: action('onInsertAbove'), onInsertRegionBelow: action('onInsertBelow'),
      isReadOnly: readOnly, isRTL: transcript.isRTL, hideTimestamps: transcript.hideTimestamps, lockSegments: transcript.lockSegments,
      linterErrors: errors, lintWarnings: warnings, lintVersion: transcript.lintVersion,
      assertedWarningKeys: panel.assertedWarningKeys, answeredPromptKeys: panel.answeredPromptKeys,
      onToggleAssertion: mutation('onConfirmWarnings'), onAnswerSignalPrompt: mutation('onAnswerPrompt'),
      onJumpToAnnotation: id => {
        if (!revealJumpTarget(id)) return;
        return owned(false)?.handlers.onJumpTo(id);
      },
      resolveJumpTarget: id => {
        const target = owner.current?.context.annotationById.get(id);
        if (!target) return null;
        const seconds = target.startTimeInSeconds;
        return { timeLabel: seconds == null ? '--:--' : `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toFixed(2).padStart(5, '0')}`, preview: String(target.content ?? '').slice(0, 80) };
      },
      onApplyLintFix: (id, edits) => {
        const state = owned();
        if (!state) return;
        if (id !== state.turn.id || typeof state.turn.content !== 'string') return refuse('That segment changed. Try again.');
        return mutation('onChangeText')(id, runtime.applyLintFix(state.turn.content, edits));
      },
      diffMode: Boolean(transcript.diffMap), annotationDiffMap: transcript.diffMap,
      lowConfidenceIndices, acknowledgedIndices,
      onAcknowledgeWord: mutation('onKeepWord'),
      projectId: context.workbenchProps.projectId, settingsProjectId: context.workbenchProps.settingsProjectId,
      showReviewers: panel.showReviewers, reviewer,
      reviewerColorMap: panel.reviewerColorMap, isTtsProject: panel.isTtsProject,
      ttsTranscriptWords: transcript.machineWords, onSeekToTime: time => {
        const state = owned(false);
        if (!state) return;
        if (typeof state.handlers.onPlayFrom !== 'function') return fail('Classic TTS requires the current word playback handler');
        return state.handlers.onPlayFrom(state.turn, time);
      },
      classicAutocomplete: context.autocomplete, classicActions: actions
    };
    return jsx.jsx(Context.Provider, { value: rowContext, children: jsx.jsx(runtime.view.Row, rowProps) });
    }, [turn, readOnly, index, transcript.activeIds.has(turn.id),
      transcript.editingId === turn.id, Boolean(panel.playingState[turn.processedRecordingId]),
      colors, panel.tracks, regionRowRef, Boolean(actions), Boolean(actionProps?.canMergeAbove),
      Boolean(actionProps?.canMergeBelow), transcript.isRTL, transcript.hideTimestamps, transcript.lockSegments,
      errors, warnings, transcript.lintVersion, panel.assertedWarningKeys, panel.answeredPromptKeys,
      Boolean(transcript.diffMap), transcript.diffMap?.get(turn.id), lowConfidenceIndices, acknowledgedIndices,
      context.workbenchProps.projectId, context.workbenchProps.settingsProjectId, panel.showReviewers,
      reviewer, panel.reviewerColorMap, panel.isTtsProject, transcript.machineWords, context.autocomplete,
      context.reviewActionId, context.taskOwner, context.flushSync]);
  }
  function ClassicTranscriptHost(props) {
    ready();
    const parent = React.useContext(Context);
    assertClassicTranscript(props);
    if (!parent?.panelProps || !parent.workbenchProps || !parent.taskOwner) return fail('Classic transcript is missing the live workbench/panel context');
    const autocomplete = React.useMemo(() => classicAutocomplete(props), [props.vocabulary, props.tagOptions, props.isRTL]);
    const annotationById = React.useMemo(() => new Map(parent.panelProps.annotations.map(annotation => [annotation.id, annotation])), [parent.panelProps.annotations]);
    const trackById = React.useMemo(() => new Map(parent.panelProps.tracks.map(track => [track.id, track])), [parent.panelProps.tracks]);
    const context = { ...parent, transcriptProps: props, autocomplete, annotationById, trackById, flushSync: ReactDOM.flushSync };
    const issues = React.useRef(new Map());
    const issueIndex = React.useMemo(() => {
      const map = new Map();
      for (const issue of props.lintIssues) {
        if (!map.has(issue.annotationId)) map.set(issue.annotationId, { errors: [], warnings: [] });
        map.get(issue.annotationId)[issue.severity === 'error' ? 'errors' : 'warnings'].push(issue);
      }
      for (const [id, group] of map) {
        const previous = issues.current.get(id);
        if (previous && sameCollection(previous.errors, group.errors)) group.errors = previous.errors;
        if (previous && sameCollection(previous.warnings, group.warnings)) group.warnings = previous.warnings;
      }
      issues.current = map;
      return map;
    }, [parent.panelProps.linterErrors, parent.panelProps.lintWarnings, props.lintVersion,
      parent.panelProps.assertedWarningKeys, parent.panelProps.answeredPromptKeys,
      Array.isArray(parent.panelProps.linterErrors) && Array.isArray(parent.panelProps.lintWarnings) ? null : props.lintIssues]);
    const ordered = React.useMemo(() => classicOrderedRows(props.turns, props.ghosts), [props.turns, props.ghosts]);
    const table = runtime.view.Table, panel = parent.panelProps;
    const headers = props.hideTimestamps ? [] : ['ID', 'Speaker', 'Start (mm:ss)', 'End (mm:ss)'];
    if (panel.showReviewers) headers.push('Reviewer');
    headers.push('Text', 'Linter');
    if (!props.lockSegments || props.turns.length > 1) headers.push('Actions');
    const renderTable = (rows, setSurface) =>
      jsx.jsx('div', { ref: setSurface, 'data-babel-classic-surface': '', 'data-hide-timestamps': props.hideTimestamps ? '' : undefined,
        'data-show-reviewers': panel.showReviewers ? '' : undefined,
        children: jsx.jsxs(table.iA, { noWrapper: true, children: [
          jsx.jsx(table.xD, { className: 'sticky top-0 z-10 bg-white', children: jsx.jsx(table.SC, { className: 'hover:bg-white', children: headers.map((label, index) => jsx.jsx(table.ss, { className: '!px-2 !py-1 text-xs', children: label }, index)) }) }),
          jsx.jsx(table.RM, { children: rows.length ? rows.map(row => row.turn
            ? jsx.jsx(ClassicRowHost, { turn: row.turn, handlers: props.handlers, readOnly: Boolean(props.readOnly || panel.readOnly || panel.assessment?.isAssessmentReadOnly), index: row.index, issueIndex }, `${parent.reviewActionId}:${row.turn.id}`)
            : jsx.jsx(runtime.view.GhostRow, { modifiedSegment: row.ghost, isRTL: props.isRTL, showAsAdded: props.ghostsAsAdded, showReviewers: panel.showReviewers, hideActions: props.lockSegments && props.turns.length <= 1 }, `ghost-${row.ghost.segmentInfo.annotationId}`))
            : jsx.jsx(table.SC, { children: jsx.jsx(table.pj, { colSpan: headers.length, className: 'py-4 text-center text-sm', children: 'No transcriptions yet. Click and drag on the waveform above to create a region, then add your transcription text.' }) }) })
        ] }) });
    const content = split ? jsx.jsx(SplitLayout, {
      reviewActionId: parent.reviewActionId, tracks: panel.tracks, rows: ordered, orientation,
      visibility: parent.visibility, setVisibility: parent.setVisibility, renderTable,
      activeRegionByTrack: panel.activeRegionByTrack, playingState: panel.playingState, ghostTracks
    }) : renderTable(ordered, parent.scroll.setSurface);
    return jsx.jsx(Context.Provider, { value: context, children:
      jsx.jsx(runtime.view.TooltipProvider, { delayDuration: 0, children: content }) });
  }
  function workbenchFor(type) {
    let wrapper = workbenches.get(type);
    if (!wrapper) {
      wrapper = function ClassicWorkbenchContext({ nativeType, nativeProps }) {
        ensureContext();
        const owner = React.useRef(nativeProps);
        owner.current = nativeProps;
        React.useLayoutEffect(() => () => { owner.current = null; }, []);
        const value = { workbenchProps: nativeProps, reviewActionId: nativeProps.reviewActionId, taskOwner: owner };
        return jsx.jsx(Context.Provider, { value, children: nativeJsx.jsx(nativeType, nativeProps) });
      };
      workbenches.set(type, wrapper);
    }
    return wrapper;
  }
  function ClassicNativePanel({ nativeType, scroll, splitFilter, ...nativeProps }) {
    React.useLayoutEffect(() => {
      scrollPolicies.add(scroll);
      return () => { scroll.release(); scrollPolicies.delete(scroll); };
    }, [scroll]);
    React.useLayoutEffect(() => { scroll.setPlaying(Boolean(nativeProps.isAnyPlaying)); });
    const jumpToIssue = React.useCallback(annotation => {
      if (revealJumpTarget(annotation)) return nativeProps.onJumpToIssue(annotation);
    }, [nativeProps.onJumpToIssue]);
    const previous = panelScope;
    panelScope = { scroll, playing: Boolean(nativeProps.isAnyPlaying), splitFilter };
    try { return nativeType(split ? { ...nativeProps, onJumpToIssue: jumpToIssue } : nativeProps); }
    finally { panelScope = previous; }
  }
  function panelFor(type) {
    let wrapper = panels.get(type);
    if (!wrapper) {
      wrapper = function ClassicPanelContext({ nativeType, nativeProps }) {
        ensureContext();
        const parent = React.useContext(Context);
        const scrollRef = React.useRef(null);
        if (!scrollRef.current) scrollRef.current = createClassicScrollPolicy();
        const scroll = scrollRef.current;
        // The native Select exposes pane visibility while its own annotation
        // filter stays at 'all'. Every row therefore keeps one native owner.
        const [selection, setSelection] = React.useState({ task: parent.reviewActionId, trackId: null });
        const visibility = selection.task === parent.reviewActionId && nativeProps.tracks.some(track => track.id === selection.trackId)
          ? selection.trackId : null;
        const setVisibility = React.useCallback(trackId => {
          if (released || !parent.taskOwner.current || parent.taskOwner.current.reviewActionId !== parent.reviewActionId ||
              (trackId !== null && !nativeProps.tracks.some(track => track.id === trackId))) return false;
          if (!flushBabelClassicInputs()) return false;
          const active = document.activeElement, pane = active?.closest?.('[data-babel-split-pane]');
          if (trackId !== null && pane && pane.dataset.babelSplitPane !== trackId) active.blur();
          ReactDOM.flushSync(() => setSelection({ task: parent.reviewActionId, trackId }));
          return true;
        }, [parent.reviewActionId, parent.taskOwner, nativeProps.tracks]);
        const splitFilter = split ? { value: visibility ?? 'all', onValueChange: value => setVisibility(value === 'all' ? null : value) } : null;
        const original = nativeProps.renderTranscript;
        const renderTranscript = React.useCallback((...args) => {
          const element = original(...args);
          return jsx.jsx(ViewBoundary, { children: jsx.jsx(ClassicTranscriptResult, { nativeElement: element }) });
        }, [original]);
        const value = { ...parent, panelProps: nativeProps, scroll, visibility, setVisibility };
        return jsx.jsx(Context.Provider, { value, children: jsx.jsx(ClassicNativePanel, {
          ...nativeProps, renderTranscript, nativeType, scroll, splitFilter
        }) });
      };
      panels.set(type, wrapper);
    }
    return wrapper;
  }
  function ProjectTranscriptPanel({ nativeType, nativeProps }) {
    ensureContext();
    const parent = React.useContext(Context);
    // Error categorization owns textOverrideFor and its Human/Machine highlights.
    // Keep the entire native panel, not just read-only Classic rows. A separate
    // child also lets project transitions unmount Classic's hooks and inputs.
    if (parent?.workbenchProps.projectCategory === 'error-categorization') {
      return nativeJsx.jsx(nativeType, nativeProps);
    }
    if (!unsupportedReported) report({ boundary, state: 'installed' });
    return jsx.jsx(panelFor(nativeType), { nativeType, nativeProps });
  }
  function ClassicTranscriptResult({ nativeElement }) {
    if (!React.isValidElement(nativeElement)) return fail('Current renderTranscript did not return its native transcript element');
    return jsx.jsx(ClassicTranscriptHost, nativeElement.props);
  }
  return {
    adaptImport(namespace, moduleId) {
      if (!objectLike(namespace) || released) return namespace;
      if (imports.has(namespace)) return imports.get(namespace);
      const adapted = native.adaptImport(namespace, moduleId);
      let result = adapted;
      if (Object.hasOwn(namespace, 'useContext') && Object.hasOwn(namespace, 'createContext') && Object.hasOwn(namespace, 'useMemo')) React = namespace;
      if (Object.hasOwn(namespace, 'useEffect') && Object.hasOwn(namespace, 'createContext')) {
        result = facade(adapted, {
          useEffect(callback, dependencies) {
            const scope = panelScope;
            if (scope && isClassicNativeFollowEffect(callback, dependencies)) {
              // Resume must reveal the current filtered row even when its ID
              // did not change while paused.
              return adapted.useEffect(() => { if (!released) scope.scroll.follow(dependencies[0]); },
                [dependencies[0], dependencies[1], scope.playing]);
            }
            return adapted.useEffect(callback, dependencies);
          }
        });
      }
      if (Object.hasOwn(namespace, 'jsx') && Object.hasOwn(namespace, 'jsxs') && typeof namespace.jsx === 'function' && typeof namespace.jsxs === 'function') {
        jsx = namespace;
        nativeJsx = adapted;
        const override = {};
        for (const name of ['jsx', 'jsxs']) override[name] = function(type, props, key) {
          if (!released && split && Array.isArray(props?.diffResult?.speakerDiffs) &&
              !indexedComparisons.has(props.diffResult)) {
            indexSplitComparison(props.diffResult, ghostTracks);
            indexedComparisons.add(props.diffResult);
          }
          const scope = panelScope;
          if (!released && scope?.splitFilter && typeof props?.onValueChange === 'function' &&
              Array.isArray(props.children) && props.children.some(child => Array.isArray(child?.props?.children) &&
                child.props.children.some(option => option?.props?.value === 'all'))) {
            return adapted[name](type, { ...props, ...scope.splitFilter }, key);
          }
          if (!released && props && typeof type === 'function') {
            if (typeof props.reviewActionId === 'string' && Array.isArray(props.annotations) && Array.isArray(props.transcriptionChunkProcessedRecordings) && Object.hasOwn(props, 'projectId')) {
              return adapted[name](workbenchFor(type), { nativeType: type, nativeProps: props }, key);
            }
            if (Array.isArray(props.annotations) && props.saveState && typeof props.onSave === 'function' && typeof props.renderTranscript === 'function') {
              return adapted[name](ProjectTranscriptPanel, { nativeType: type, nativeProps: props }, key);
            }
          }
          return adapted[name](type, props, key);
        };
        result = facade(adapted, override);
      }
      imports.set(namespace, result);
      return result;
    },
    release() {
      if (released) return;
      released = true;
      controls?.release();
      for (const scroll of scrollPolicies) scroll.release();
      scrollPolicies.clear();
      native.release();
      portals?.remove();
    }
  };
}
