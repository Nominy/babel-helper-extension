// @ts-nocheck
import {
  readBabelPlaybackBindings, readBabelTrackBindings, findBabelEditorFiber,
  cropErrorDiffContext, cropAlignedErrorDiffContext, readErrorTaskState, subscribeErrorTaskState, sameErrorTaskIdentity,
  ERROR_TASK_CHANGE_EVENT, ERROR_TASK_CANCEL_EVENT
} from '@nominy/babel-babel-runtime';

const styles = `
[data-babel-error-focus] { height: 100%; min-height: 0; }
[data-babel-error-focus] > div { padding: 12px; gap: 12px; --tx-text-size: 15px !important; }
[data-babel-error-focus] > div > div:has(> [data-babel-error-panel]) { height: auto; flex: 0 0 auto; }
[data-babel-error-panel], [data-babel-error-panel] > div { height: auto; min-height: 0; }
[data-babel-error-panel] [data-transcript-scroll] { overflow: visible; }
[data-babel-error-panel] button:has(svg.lucide-undo2),
[data-babel-error-panel] button:has(svg.lucide-redo2),
[data-babel-error-panel] button[aria-label="Jump back 5 seconds"],
[data-babel-error-panel] button[aria-label="Jump forward 5 seconds"] { display: none; }
[data-babel-error-panel] > div > div > div:first-child > div > div:last-child:not(:has(button)) { display: none; }
[data-babel-error-panel] [data-annotation-id] { border: 0; }
[data-babel-error-panel] mark { scroll-margin: 24px; }
[data-babel-error-status] { display: flex; align-items: center; gap: 8px; margin: 6px 0; font-size: 12px; }
[data-babel-error-track="hidden"] { height: 0; overflow: hidden; visibility: hidden; pointer-events: none; }
`;

/** The aligned diff context as Babel's segment/loop interval. */
const alignedSpan = alignment => ({ start: alignment.contextStartSeconds, end: alignment.contextEndSeconds });

/** Resolve only Babel's explicit real-audio diff target, never a DOM highlight or playhead. */
export function resolveErrorCategorizationFocus(props) {
  const diff = props.playerBar?.props?.diff;
  if (props.projectCategory !== 'error-categorization' || !diff || diff.source !== 'real') return null;
  const id = props.focusSegmentId;
  if (typeof id !== 'string' || !id || diff.segmentId !== id || props.features?.editing !== false) {
    throw new Error('Error focus requires Babel’s matching read-only diff and focusSegmentId.');
  }
  const annotation = props.annotations.find(turn => turn.id === id);
  if (!annotation || !props.transcriptionChunkProcessedRecordings.some(track => track.processedRecordingId === annotation.processedRecordingId)) {
    throw new Error('The error’s focused segment or speaker is missing from the current task.');
  }
  const start = annotation.startTimeInSeconds, end = annotation.endTimeInSeconds;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new Error('The focused error segment has no valid native audio interval.');
  }
  return { annotationId: id, trackId: annotation.processedRecordingId, reviewActionId: props.reviewActionId, start, end };
}

/** A presentation boundary only: the workbench's complete model, audio owners and
 * questionnaire stay mounted and retain their native callbacks and state. */
export function createNativeErrorFocus(report) {
  let React, Context, released = false;
  const listeners = new Set();
  const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  const enabled = () => !released;

  function FocusWorkbench({ nativeType, nativeProps, render }) {
    const active = React.useSyncExternalStore(subscribe, enabled, enabled);
    const selection = React.useMemo(() => {
      if (!active) return { focus: null };
      try {
        const base = resolveErrorCategorizationFocus(nativeProps);
        if (!base) return { focus: null };
        const diff = nativeProps.playerBar.props.diff;
        return { focus: { ...base, diff, identity: { reviewActionId: base.reviewActionId,
          diffId: diff.id || '', annotationId: base.annotationId, trackId: base.trackId } } };
      }
      catch (error) { return { focus: null, error: error.message }; }
    }, [active, nativeProps.projectCategory, nativeProps.focusSegmentId, nativeProps.reviewActionId,
      nativeProps.annotations, nativeProps.transcriptionChunkProcessedRecordings,
      nativeProps.playerBar?.props?.diff, nativeProps.features?.editing]);
    React.useEffect(() => {
      // This error's data can't be focused: Babel's full workbench stays as is.
      if (selection.error) report({ boundary: 'error-categorization-focus', state: 'fallback', reason: selection.error });
      else if (selection.focus) report({ boundary: 'error-categorization-focus', state: 'installed' });
    }, [selection]);
    React.useEffect(() => {
      if (!selection.focus) return;
      document.dispatchEvent(new CustomEvent(ERROR_TASK_CHANGE_EVENT));
      return () => { queueMicrotask(() => document.dispatchEvent(new CustomEvent(ERROR_TASK_CHANGE_EVENT))); };
    }, [selection.focus]);
    // Keep this subtree shape stable across focus/category changes: no lost answers,
    // audio reinitialization, or task state resets when the target changes.
    return React.createElement(Context.Provider, { value: selection.focus },
      React.createElement('div', selection.focus
        ? { 'data-babel-error-focus': selection.focus.annotationId, style: { height: '100%', minHeight: 0 } }
        : { style: { display: 'contents' } },
      React.createElement('style', null, selection.focus ? styles : ''), render(nativeType, nativeProps)));
  }

  function useTaskState(focus) {
    const state = React.useSyncExternalStore(subscribeErrorTaskState, readErrorTaskState, readErrorTaskState);
    return sameErrorTaskIdentity(state?.identity, focus?.identity) ? state : null;
  }
  function ErrorTaskStatus() {
    const focus = React.useContext(Context), state = useTaskState(focus);
    if (!focus) return null;
    const message = state?.message || (document.documentElement.hasAttribute('data-babel-gold-drafting-extension-id')
      ? 'Waiting for Gold Drafting audio alignment…' : 'Enable Gold Drafting for precise diff audio alignment.');
    return React.createElement('p', { 'data-babel-error-status': '', role: 'status' }, message,
      (state?.phase === 'aligning' || state?.phase === 'drafting') && React.createElement('button', {
        type: 'button', onClick: () => document.dispatchEvent(new CustomEvent(ERROR_TASK_CANCEL_EVENT))
      }, 'Cancel'));
  }

  function FocusDiffText({ nativeType, render, ...nativeProps }) {
    const focus = React.useContext(Context), state = useTaskState(focus), alignment = state?.alignment;
    const diff = React.useMemo(() => focus && nativeProps.diff === focus.diff
      ? alignment ? cropAlignedErrorDiffContext(nativeProps.diff, alignment) : cropErrorDiffContext(nativeProps.diff, 10)
      : nativeProps.diff, [focus, nativeProps.diff, alignment]);
    return render(nativeType, diff === nativeProps.diff ? nativeProps : { ...nativeProps, diff,
      ...(nativeProps.segment && alignment ? { segment: alignedSpan(alignment) } : {}) });
  }

  function FocusLoop({ nativeType, nativeProps, render }) {
    const focus = React.useContext(Context), state = useTaskState(focus), alignment = state?.alignment;
    React.useLayoutEffect(() => {
      if (!focus) return;
      const change = nativeProps.onLoopChange;
      focus.setLoop = change;
      return () => { if (focus.setLoop === change) delete focus.setLoop; };
    }, [focus, nativeProps.onLoopChange]);
    React.useEffect(() => {
      if (alignment) nativeProps.onLoopChange(alignedSpan(alignment));
    }, [focus, alignment?.contextStartSeconds, alignment?.contextEndSeconds, nativeProps.onLoopChange]);
    return render(nativeType, nativeProps);
  }

  function FocusPlaybackToolbar({ nativeType, nativeProps, render }) {
    const focus = React.useContext(Context), state = useTaskState(focus), alignment = state?.alignment;
    const replay = React.useCallback(() => {
      const binding = readBabelPlaybackBindings();
      if (!alignment || !binding || !binding.isCurrent() || binding.reviewActionId !== focus.reviewActionId ||
          !binding.seekToTime || !binding.togglePlayPause || !focus.setLoop) throw new Error('The aligned native playback owner is unavailable.');
      focus.setLoop(alignedSpan(alignment));
      binding.seekToTime(alignment.contextStartSeconds);
      if (!binding.waves.some(wave => wave.isPlaying())) binding.togglePlayPause();
    }, [focus, alignment?.contextStartSeconds, alignment?.contextEndSeconds]);
    return render(nativeType, alignment ? { ...nativeProps, onReplaySegment: replay } : nativeProps);
  }

  function FocusPanel({ nativeType, nativeProps, render }) {
    const focus = React.useContext(Context);
    const turns = React.useMemo(() => {
      if (!focus) return null;
      const target = nativeProps.annotations.find(turn => turn.id === focus.annotationId);
      if (!target || target.processedRecordingId !== focus.trackId) {
        throw new Error('The focused error segment no longer belongs to this native panel.');
      }
      return [target];
    }, [focus, nativeProps.annotations]);
    const original = nativeProps.renderTranscript;
    const renderTranscript = React.useCallback((_visibleTurns, actions) => {
      const element = original(turns, actions);
      if (!React.isValidElement(element) || !Array.isArray(element.props.turns)) {
        throw new Error('Error focus requires Babel’s native transcript element.');
      }
      return React.cloneElement(element, { hideTimestamps: true });
    }, [original, turns]);
    return React.createElement('div', focus
      ? { 'data-babel-error-panel': '', style: { minHeight: 0 } }
      : { style: { display: 'contents' } },
    React.createElement(ErrorTaskStatus), render(nativeType, focus ? { ...nativeProps, renderTranscript, hideTimestamps: true, toolbarExtra: undefined } : nativeProps));
  }

  function FocusTrack({ nativeType, nativeProps, render }) {
    const focus = React.useContext(Context);
    const hidden = focus && nativeProps.track.id !== focus.trackId;
    // Do not remove the other waveform's ref: Babel waits for every audio owner.
    // Zero height + visibility retains its width for native waveform initialization.
    return React.createElement('div', {
      'data-babel-error-track': focus ? hidden ? 'hidden' : 'focused' : undefined,
      'data-babel-error-track-id': focus ? nativeProps.track.id : undefined,
      'aria-hidden': hidden ? true : undefined,
      inert: hidden ? '' : undefined,
      style: focus ? undefined : { display: 'contents' }
    }, render(nativeType, focus && !hidden ? { ...nativeProps, collapsed: false } : nativeProps));
  }

  function FocusScrollbar({ nativeType, nativeProps, render }) {
    const focus = React.useContext(Context), owner = React.useRef(null);
    const [width, setWidth] = React.useState(0);
    const [ready, setReady] = React.useState(null);
    const task = useTaskState(focus), alignment = task?.alignment, lastSeek = React.useRef(null);
    React.useLayoutEffect(() => {
      owner.current = { focus, props: nativeProps };
      return () => { owner.current = null; };
    });
    React.useLayoutEffect(() => {
      const viewport = nativeProps.scrollContainerRef.current;
      if (!focus || !viewport) return;
      setWidth(viewport.clientWidth);
      const observer = new ResizeObserver(() => setWidth(viewport.clientWidth));
      observer.observe(viewport);
      return () => observer.disconnect();
    }, [focus, nativeProps.scrollContainerRef]);
    React.useEffect(() => {
      setReady(null);
      if (!focus || nativeProps.duration <= 0) return;
      const binding = readBabelPlaybackBindings();
      if (!binding || binding.reviewActionId !== focus.reviewActionId || !binding.setZoom ||
          binding.waves.length !== binding.recordingTracks.length ||
          !binding.waves.every(wave => typeof wave.getDecodedData === 'function')) {
        report({ boundary: 'error-categorization-focus', state: 'unsupported',
          reason: 'The current native waveform/zoom owners are unavailable for focused audio.' });
        return;
      }
      const stops = [];
      let live = true, published = false;
      const onReady = () => {
        if (!live || released || published || !binding.isCurrent() ||
            !binding.waves.every(wave => wave.getDecodedData())) return;
        published = true;
        for (const stop of stops.splice(0)) stop();
        // Commit readiness with Babel's own ready counters. Its initial seek runs
        // in a passive effect and must finish before we position the viewport.
        setReady({ focus, binding });
      };
      for (const wave of binding.waves) if (!wave.getDecodedData()) stops.push(wave.on('ready', onReady));
      onReady();
      return () => {
        live = false;
        for (const stop of stops) stop();
      };
    }, [focus, nativeProps.duration]);
    React.useEffect(() => {
      if (!focus || ready?.focus !== focus) return;
      const binding = readBabelTrackBindings();
      if (!binding || binding.reviewActionId !== focus.reviewActionId || !binding.isCurrent() ||
          !binding.tracks.some(track => track.id === focus.trackId)) throw new Error('The focused speaker’s native mute controls are unavailable.');
      const changes = [];
      for (const track of binding.tracks) {
        const muted = track.id !== focus.trackId;
        if (track.muted !== muted) { changes.push({ id: track.id, before: track.muted, muted }); track.toggleMuted(); }
      }
      document.dispatchEvent(new CustomEvent(ERROR_TASK_CHANGE_EVENT));
      return () => {
        // Restore only our own changes while the SAME native diff/audio still owns
        // this view. New tasks and subsequent manual mute changes take precedence.
        if (!binding.isCurrent() || findBabelEditorFiber()?.memoizedProps.playerBar?.props?.diff !== focus.diff) return;
        const current = readBabelTrackBindings();
        if (!current?.isCurrent()) return;
        for (const change of changes) {
          const track = current.tracks.find(track => track.id === change.id);
          if (track?.muted === change.muted) track.toggleMuted();
        }
      };
    }, [focus, ready]);
    React.useEffect(() => {
      if (!focus || !alignment || ready?.focus !== focus || !ready.binding.isCurrent()) return;
      const waves = ready.binding.waves;
      if (!waves.every(wave => typeof wave.setOptions === 'function' && typeof wave.options?.autoCenter === 'boolean')) {
        throw new Error('The native waveform centering controls are unavailable.');
      }
      const changes = [];
      for (const wave of waves) if (wave.options.autoCenter) {
        wave.setOptions({ autoCenter: false });
        const change = { wave, options: wave.options, live: true };
        change.stop = wave.on('destroy', () => { change.live = false; });
        changes.push(change);
      }
      return () => {
        for (const change of changes) {
          change.stop();
          // setOptions replaces the shared WaveSurfer/renderer options object.
          // A different object or value belongs to a later native owner.
          if (change.live && change.wave.options === change.options && change.wave.options.autoCenter === false) {
            change.wave.setOptions({ autoCenter: true });
          }
        }
      };
    }, [focus, ready, !!alignment]);
    React.useEffect(() => {
      if (!focus || ready?.focus !== focus || width <= 0 || !ready.binding.isCurrent()) return;
      const { binding } = ready;
      const start = alignment?.contextStartSeconds ?? focus.start, end = alignment?.contextEndSeconds ?? focus.end;
      const zoom = Math.min(2000, Math.max(10, width / ((end - start) * (alignment ? 1.25 : 1))));
      if (alignment && (lastSeek.current?.focus !== focus || lastSeek.current?.time !== alignment.contextStartSeconds)) {
        if (!binding.seekToTime) throw new Error('The native aligned seek command is unavailable.');
        binding.seekToTime(alignment.contextStartSeconds);
        lastSeek.current = { focus, time: alignment.contextStartSeconds };
      }
      binding.setZoom([zoom]);
      // Native slider bounds and array callback remain authoritative. Queue behind
      // its next-frame zoom commit, after the initial native ready/seek effects.
      const frame = requestAnimationFrame(() => {
        const current = owner.current;
        if (!released && binding.isCurrent() && current?.focus === focus &&
            current.props.scrollContainerRef.current?.isConnected) {
          const scroll = Math.max(0, Math.min(nativeProps.duration * zoom - width, (start + end) / 2 * zoom - width / 2));
          current.props.onScroll(scroll);
        }
      });
      return () => cancelAnimationFrame(frame);
    }, [focus, width, ready, alignment?.contextStartSeconds, alignment?.contextEndSeconds]);
    return render(nativeType, nativeProps);
  }

  return {
    setReact(namespace) { React = namespace; },
    wrap(render) {
      return function(type, props, ...rest) {
        if (!React || typeof type !== 'function' || !props) return render(type, props, ...rest);
        let wrapper;
        if (typeof props.reviewActionId === 'string' && Array.isArray(props.annotations) &&
            Array.isArray(props.transcriptionChunkProcessedRecordings) && Object.hasOwn(props, 'projectId')) wrapper = FocusWorkbench;
        else if (Array.isArray(props.annotations) && props.saveState && typeof props.onSave === 'function' &&
            typeof props.renderTranscript === 'function') wrapper = FocusPanel;
        else if (props.track && typeof props.waveformRef === 'function' && typeof props.spectrogramRef === 'function' &&
            typeof props.onToggleCollapse === 'function' && typeof props.onToggleMute === 'function') wrapper = FocusTrack;
        else if (props.diff?.source === 'real' && !Object.hasOwn(props, 'reviewActionId')) wrapper = FocusDiffText;
        else if (typeof props.reviewActionId === 'string' && typeof props.onZoomChange === 'function' &&
            typeof props.onSpeedChange === 'function' && Object.hasOwn(props, 'onReplaySegment')) wrapper = FocusPlaybackToolbar;
        else if (props.scrollContainerRef && typeof props.onLoopChange === 'function' &&
            typeof props.onLoopClear === 'function') wrapper = FocusLoop;
        else if (props.scrollContainerRef && typeof props.onScroll === 'function' &&
            typeof props.duration === 'number' && typeof props.zoomValue === 'number') wrapper = FocusScrollbar;
        if (!wrapper) return render(type, props, ...rest);
        if (!Context) Context = React.createContext(null);
        // Workbench consumers read playerBar.props.diff before this child renders.
        // Preserve the native comparison element's public props at that boundary.
        if (wrapper === FocusDiffText) return render(wrapper, { ...props, nativeType: type, render }, ...rest);
        return render(wrapper, { nativeType: type, nativeProps: props, render }, ...rest);
      };
    },
    release() {
      if (released) return;
      released = true;
      for (const listener of listeners) listener();
      listeners.clear();
    }
  };
}
