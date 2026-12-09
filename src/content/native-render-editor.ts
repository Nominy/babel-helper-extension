// @ts-nocheck
import { NativeIntervalIndex, NativeRenderPlayhead } from './native-render-algorithms';
import { bindNativeSlateHistory, useNativeSlateBeforeInput } from './native-transcript';
import { createNativeWaveAdapters } from './native-render-wave';
import { createNativeErrorFocus } from './native-error-focus';
import { createNativeLoadingScreen } from './native-loading-screen';

const ownFunctions = (value, keys) => keys.every(key => Object.hasOwn(value, key) && typeof value[key] === 'function');
const objectLike = value => value !== null && (typeof value === 'object' || typeof value === 'function');
const sameIssues = (left, right) => Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
  left.every((value, index) => Object.is(value, right[index]));
/** Babel filters each row's `issues` into a new array on every transcript render. */
function sameRowProps(left, right) {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) &&
    (Object.is(left[key], right[key]) || key === 'issues' && sameIssues(left.issues, right.issues)));
}
/** Copy of a module namespace with selected exports replaced. */
export function facade(namespace, overrides) {
  const result = Object.create(Object.getPrototypeOf(namespace));
  for (const key of Reflect.ownKeys(namespace)) {
    const descriptor = Object.getOwnPropertyDescriptor(namespace, key);
    Object.defineProperty(result, key, Object.hasOwn(overrides, key)
      ? { value: overrides[key], enumerable: descriptor.enumerable, configurable: true }
      : { ...descriptor, configurable: true });
  }
  return result;
}
function isTurn(props) {
  return props && objectLike(props.turn) && objectLike(props.handlers) && objectLike(props.vocabulary) &&
    Array.isArray(props.issues) && typeof props.playhead?.subscribe === 'function' &&
    typeof props.playhead?.getTime === 'function';
}
const timedWords = value => Array.isArray(value) &&
  value.every(word => typeof word?.startTime === 'number' && typeof word?.endTime === 'number');
/** React's own `react/compiler-runtime` (2026-12-09; previously the standalone polyfill):
 * `c(size)` returns the current component's dispatcher memo cache. */
const isCompilerRuntime = namespace => ownFunctions(namespace, ['c']) &&
  /\.useMemoCache\(/.test(Function.prototype.toString.call(namespace.c));
/** React Compiler memo cache of the row: its timed words are the output slot after the
 * four dependency slots [content, start, end, vocabulary], in the compiler's order. */
function cachedWords(caches, props) {
  const dependencies = [typeof props.turn.content === 'string' ? props.turn.content : '',
    props.turn.startTimeInSeconds ?? 0, props.turn.endTimeInSeconds ?? 0, props.vocabulary];
  const matches = [];
  for (const cache of caches) {
    for (let index = 0; index + 4 < cache.length; index++) {
      if (!dependencies.some(dependency => Object.is(dependency, cache[index]))) continue;
      const remaining = [...dependencies];
      for (let slot = index; slot < index + 4; slot++) {
        const at = remaining.findIndex(dependency => Object.is(dependency, cache[slot]));
        if (at < 0) break;
        remaining.splice(at, 1);
      }
      if (!remaining.length) matches.push(cache[index + 4]);
    }
  }
  return matches;
}

/** These facades belong to one executing native factory, never the shared modules. */
export function createNativeEditorAdapter(report: (status: { boundary: string; state: string; reason?: string }) => void = () => {}) {
  const reported = new Set(), imports = new WeakMap(), components = new WeakMap(), editables = new WeakMap();
  const bridges = new WeakMap(), liveBridges = new Set();
  let React, scope = null, released = false;
  const notice = (boundary, state, reason) => {
    const key = `${boundary}:${state}`;
    if (!reported.has(key)) { reported.add(key); report({ boundary, state, ...(reason ? { reason } : {}) }); }
  };
  const wave = createNativeWaveAdapters(report);
  const errorFocus = createNativeErrorFocus(report);
  const loading = createNativeLoadingScreen(report);

  function bridgeFor(playhead) {
    let bridge = bridges.get(playhead);
    if (bridge?.owned()) return bridge;
    bridge = { clock: new NativeRenderPlayhead(), records: new WeakMap(), rows: new Set(), count: 0, dispose: null,
      nativeSubscribe: playhead.subscribe, nativeGetTime: playhead.getTime, playhead };
    bridges.set(playhead, bridge);
    bridge.owned = () => !released && bridge.nativeSubscribe === playhead.subscribe && bridge.nativeGetTime === playhead.getTime;
    bridge.time = () => bridge.nativeGetTime.call(playhead);
    bridge.record = words => {
      let record = bridge.records.get(words);
      if (record) return record;
      const index = new NativeIntervalIndex(words, word => word.startTime, word => word.endTime);
      record = {
        snapshot: () => index.first(bridge.time())?.order ?? -1,
        subscribe(listener) {
          if (!bridge.owned()) {
            notice('turn-playhead', 'unsupported', 'Native playhead methods changed ownership');
            return playhead.subscribe(listener);
          }
          bridge.clock.update(bridge.time());
          const stop = bridge.clock.subscribeWords(words, listener);
          const row = { listener, fallback: null };
          bridge.rows.add(row);
          if (++bridge.count === 1) liveBridges.add(bridge);
          if (!bridge.dispose) bridge.dispose = bridge.nativeSubscribe.call(playhead, () => bridge.clock.update(bridge.time()));
          // Close the render-to-subscribe gap using the original clock.
          bridge.clock.update(bridge.time());
          return () => {
            stop();
            row.fallback?.();
            bridge.rows.delete(row);
            if (--bridge.count === 0) {
              bridge.dispose?.();
              bridge.dispose = null;
              liveBridges.delete(bridge);
              bridge.clock.index = null;
            }
          };
        }
      };
      bridge.records.set(words, record);
      return record;
    };
    return bridge;
  }

  function scopedTurn(type) {
    const known = components.get(type);
    if (known) return known;
    function NativeTurn(props) {
      // One unconditional wrapper hook; native hooks retain their exact order.
      const state = React.useRef(null);
      if (!state.current) state.current = {};
      const previous = scope;
      const supported = isTurn(props);
      if (!released && supported) {
        const prior = state.current.rowProps;
        if (prior && prior.issues !== props.issues && sameIssues(prior.issues, props.issues)) props = { ...props, issues: prior.issues };
        state.current.rowProps = props;
      }
      scope = { supported, props, state: state.current, caches: [] };
      if (!supported) notice('turn-playhead', 'unsupported', 'Native component props changed ownership or shape');
      try {
        const result = type(props);
        if (!released && supported && !scope.wordStoreMatched && !state.current.wordUnsupported) {
          state.current.wordUnsupported = true;
          notice('turn-playhead', 'unsupported', 'Native timed-word cache or matching playhead subscription was not observed');
        }
        return result;
      }
      finally { scope = previous; }
    }
    const wrapped = React.memo(NativeTurn, sameRowProps);
    components.set(type, wrapped);
    notice('turn-memo', 'installed');
    return wrapped;
  }

  function adaptJsx(namespace) {
    const overrides = {};
    for (const name of ['jsx', 'jsxs', 'jsxDEV']) {
      if (typeof namespace[name] !== 'function') continue;
      const native = namespace[name];
      const render = function(type, props, ...rest) {
        if (!React) return native(type, props, ...rest);
        if (objectLike(type) && (editables.has(type) || !released && typeof props?.onDOMBeforeInput === 'function' &&
          typeof props.renderElement === 'function' && typeof props.renderLeaf === 'function')) {
          let Editable = editables.get(type);
          if (!Editable) {
            Editable = React.forwardRef(function NativeEditable(next, ref) {
              const handler = useNativeSlateBeforeInput(React, next.onDOMBeforeInput);
              return native(type, { ...next, ref, onDOMBeforeInput: next.onDOMBeforeInput ? handler : undefined });
            });
            editables.set(type, Editable);
            notice('slate-beforeinput', 'installed');
          }
          return native(Editable, props, ...rest);
        }
        if (typeof type !== 'function') return native(type, props, ...rest);
        const known = components.get(type);
        if (!known && (released || !isTurn(props))) return native(type, props, ...rest);
        const child = native(known || scopedTurn(type), props, ...rest);
        return namespace.jsx('div', { className: 'babel-helper-native-turn', children: child }, rest[0]);
      };
      overrides[name] = loading.wrap(errorFocus.wrap(render));
    }
    loading.setJsx(namespace);
    return facade(namespace, overrides);
  }

  function adaptCompilerRuntime(namespace) {
    const cache = namespace.c;
    return facade(namespace, { c(size) {
      const slots = cache(size);
      if (scope?.supported) scope.caches.push(slots);
      return slots;
    } });
  }

  function adaptReact(namespace) {
    React = namespace;
    errorFocus.setReact(namespace);
    loading.setReact(namespace);
    return facade(namespace, {
      // The compiled workbench's track initializer lives in a ref (2026-12-09), not a useCallback.
      useRef(initial) {
        const ref = namespace.useRef(initial);
        return typeof initial === 'function' ? wave.adaptRef(ref) : ref;
      },
      useSyncExternalStore(subscribe, snapshot, serverSnapshot) {
        const current = scope;
        if (!released && current?.supported && !current.state.wordUnsupported && subscribe === current.props.playhead.subscribe) {
          current.wordStoreMatched = true;
          const words = cachedWords(current.caches, current.props);
          if (words.length !== 1 || !timedWords(words[0])) {
            current.state.wordUnsupported = true;
            notice('turn-playhead', 'unsupported', 'Native row cache no longer holds one timed-word list');
            return namespace.useSyncExternalStore(subscribe, snapshot, serverSnapshot);
          }
          const record = bridgeFor(current.props.playhead).record(words[0]);
          if (Object.is(snapshot(), record.snapshot()) && (!serverSnapshot || Object.is(serverSnapshot(), record.snapshot()))) {
            notice('turn-playhead', 'installed');
            return namespace.useSyncExternalStore(record.subscribe, record.snapshot, serverSnapshot ? record.snapshot : undefined);
          }
          current.state.wordUnsupported = true;
          // A numeric snapshot that disagrees only for this row's words is data: the row keeps
          // Babel's own playhead store. Any other snapshot shape is a contract change.
          const numeric = typeof snapshot() === 'number' && (!serverSnapshot || typeof serverSnapshot() === 'number');
          notice('turn-playhead', numeric ? 'fallback' : 'unsupported', numeric
            ? 'Native word snapshot disagrees with first half-open interval'
            : 'Native word snapshot is no longer a word index');
        }
        return namespace.useSyncExternalStore(subscribe, snapshot, serverSnapshot);
      }
    });
  }

  function adaptHistory(namespace, moduleId) {
    const keys = Object.keys(namespace);
    const apis = keys.map(key => namespace[key]).filter(value => objectLike(value) && ownFunctions(value, ['isHistoryEditor', 'withNewBatch']));
    if (apis.length !== 1) return namespace;
    const functions = keys.filter(key => typeof namespace[key] === 'function');
    const key = typeof namespace.withHistory === 'function' ? 'withHistory' : functions.length === 1 ? functions[0] : null;
    if (!key) { notice('slate-history', 'unsupported', 'Cannot identify the unique native withHistory export'); return namespace; }
    const original = namespace[key], api = apis[0];
    // Editors mount only while a row is edited; this proves the wrap exists at task load.
    // `moduleId/export` lets the startup check confirm Babel creates every editor through it.
    notice('slate-history-import', 'installed', `${moduleId}/${key}`);
    return facade(namespace, { [key]: function(...args) {
      const editor = original.apply(this, args);
      if (api.isHistoryEditor(editor)) {
        bindNativeSlateHistory(editor, api);
        notice('slate-history', 'installed');
      } else notice('slate-history', 'unsupported', 'Native withHistory did not return a history editor');
      return editor;
    } });
  }

  return {
    adaptImport(namespace, moduleId) {
      if (!objectLike(namespace)) return namespace;
      if (imports.has(namespace)) return imports.get(namespace);
      if (released) return namespace;
      let result;
      if (ownFunctions(namespace, ['useMemo', 'useSyncExternalStore', 'memo', 'forwardRef'])) result = adaptReact(namespace);
      else if (isCompilerRuntime(namespace)) result = adaptCompilerRuntime(namespace);
      else if (ownFunctions(namespace, ['jsx', 'jsxs'])) result = adaptJsx(namespace);
      else {
        result = adaptHistory(namespace, moduleId);
        const loader = result === namespace ? loading.override(namespace) : null;
        if (loader) result = facade(namespace, loader);
      }
      result = wave.adaptImport(result);
      imports.set(namespace, result);
      return result;
    },
    release() {
      if (released) return;
      released = true;
      for (const bridge of liveBridges) {
        bridge.dispose?.();
        bridge.dispose = null;
        // Existing fibers keep their type and native local/history hooks. Hand
        // subscriptions back to the original store until their next render.
        for (const row of bridge.rows) row.fallback = bridge.playhead.subscribe(row.listener);
      }
      liveBridges.clear();
      wave.release();
      errorFocus.release();
      loading.release();
    }
  };
}
