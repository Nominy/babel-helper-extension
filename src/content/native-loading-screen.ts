// @ts-nocheck
import {
  LOADING_CONTINUE_EVENT, LOADING_SCREEN_ATTRIBUTE, LOADING_SCREEN_EVENT, LOADING_SCREEN_MARK, LOADING_TIP_LABELS,
  LOADING_TIP_SHOWN_ATTRIBUTE, LOADING_TIP_SHOWN_EVENT, parseLoadingScreenState
} from '../core/loading-screen';

const TIP_MS = 8000;
// A tip counts as seen once it has been up this long; one that flashed by as loading ended does not.
const TIP_READ_MS = 2500;
// Babel's task loader: a full-screen centred box around its animation, with no props.
const LOADER_MARKUP = 'flex h-screen w-full items-center justify-center';
// Babel's own theme tokens; its utility classes exist only for what Babel itself uses.
const token = name => `hsl(var(--${name}))`;
const STYLES = {
  // Clipped to Babel's full-screen box: a short window never gets a page scrollbar from the caption.
  screen: { position: 'relative', overflow: 'hidden' },
  hold: { position: 'fixed', inset: 0, zIndex: 2147483000, background: token('background') },
  // Babel's animation is 8rem tall and centred; the caption fills the space below it. In a short
  // window the tip is what gives way, so the stage and Continue now stay in view.
  caption: { position: 'absolute', left: 0, right: 0, top: 'calc(50% + 5rem)', bottom: 0, display: 'flex', flexDirection: 'column',
    alignItems: 'center', gap: '0.625rem', padding: '0 1.5rem 0.75rem', textAlign: 'center' },
  stage: { flex: 'none', margin: 0, fontSize: '0.875rem', color: token('muted-foreground'), fontVariantNumeric: 'tabular-nums' },
  track: { flex: 'none', width: '15rem', maxWidth: '100%', height: '3px', borderRadius: '2px', background: token('muted'), overflow: 'hidden' },
  fill: { height: '100%', borderRadius: '2px', background: token('primary'), transition: 'width 300ms ease' },
  tipSpace: { flex: '0 1 auto', minHeight: 0, marginTop: '1.25rem', overflow: 'hidden' },
  // Room for two lines, so a one-line tip does not move what is below it.
  tip: { maxWidth: '34rem', minHeight: '4.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem' },
  category: { fontSize: '0.6875rem', fontWeight: 600, letterSpacing: '0.12em', textTransform: 'uppercase', color: token('primary') },
  text: { margin: 0, fontSize: '0.9375rem', lineHeight: 1.45, color: token('foreground') },
  actions: { flex: 'none', marginTop: '0.75rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.375rem' },
  button: { padding: '0.375rem 0.875rem', border: `1px solid ${token('muted')}`, borderRadius: 'var(--radius)',
    background: 'transparent', color: token('foreground'), fontSize: '0.8125rem', cursor: 'pointer' },
  hint: { fontSize: '0.75rem', color: token('muted-foreground') }
};

const isWorkbench = props => typeof props.reviewActionId === 'string' && Array.isArray(props.annotations) &&
  Array.isArray(props.transcriptionChunkProcessedRecordings) && Object.hasOwn(props, 'projectId');

/**
 * Babel's loading screen is one component its editor module imports. Helper renders that same
 * component with the current loading stage and a tip under the animation, and keeps it over the
 * mounted editor while the startup gate holds the task. MAIN world: the gate (isolated world)
 * publishes the state on `<html>`; nothing here decides when loading is done.
 */
export function createNativeLoadingScreen(report) {
  let React, jsx, Loader = null, released = false, raw = null, state = null;
  // Tips advance on one clock per page, so the hand-over from Babel's loader to the hold keeps the tip.
  const epoch = Date.now();
  const mounted = new Set();
  const snapshot = () => released ? null : document.documentElement.getAttribute(LOADING_SCREEN_ATTRIBUTE);
  const subscribe = listener => {
    mounted.add(listener);
    window.addEventListener(LOADING_SCREEN_EVENT, listener);
    return () => {
      mounted.delete(listener);
      window.removeEventListener(LOADING_SCREEN_EVENT, listener);
    };
  };
  function useLoadingState() {
    const value = React.useSyncExternalStore(subscribe, snapshot, snapshot);
    if (value !== raw) { raw = value; state = parseLoadingScreenState(value); }
    return state;
  }
  const continueNow = () => window.dispatchEvent(new CustomEvent(LOADING_CONTINUE_EVENT));

  function Caption() {
    const current = useLoadingState();
    const tips = current?.tips ?? [];
    const [, advance] = React.useState(0);
    const slot = Math.floor((Date.now() - epoch) / TIP_MS);
    React.useEffect(() => {
      if (tips.length < 2) return;
      const timer = setTimeout(() => advance(slot + 1), TIP_MS - (Date.now() - epoch) % TIP_MS);
      return () => clearTimeout(timer);
    }, [slot, tips.length < 2]);
    const tip = tips.length ? tips[slot % tips.length] : null;
    const tipNode = React.useRef(null);
    React.useEffect(() => {
      const node = tipNode.current;
      if (node && typeof node.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        node.animate([{ opacity: 0 }, { opacity: 1 }], 240);
      }
    }, [tip?.text]);
    React.useEffect(() => {
      if (!tip) return;
      const timer = setTimeout(() => {
        // A tip that came up in a background tab was not read either.
        if (document.visibilityState !== 'visible') return;
        document.documentElement.setAttribute(LOADING_TIP_SHOWN_ATTRIBUTE, tip.text);
        window.dispatchEvent(new CustomEvent(LOADING_TIP_SHOWN_EVENT));
      }, TIP_READ_MS);
      return () => clearTimeout(timer);
    }, [tip?.text]);
    if (!current) return null;
    const percent = current.percent === null ? null : Math.max(0, Math.min(100, Math.round(current.percent)));
    return jsx.jsxs('div', { 'data-babel-helper-loading-caption': '', style: STYLES.caption, children: [
      jsx.jsx('p', { role: 'status', style: STYLES.stage, children: current.stage || 'Loading the task…' }),
      jsx.jsx('div', {
        role: 'progressbar', 'aria-label': 'Task setup progress', 'aria-valuemin': 0, 'aria-valuemax': 100,
        'aria-valuenow': percent ?? undefined, style: { ...STYLES.track, visibility: percent === null ? 'hidden' : 'visible' },
        children: jsx.jsx('div', { style: { ...STYLES.fill, width: `${percent ?? 0}%` } })
      }),
      tip && jsx.jsx('div', { style: STYLES.tipSpace, children:
        jsx.jsxs('div', { ref: tipNode, 'data-babel-helper-loading-tip': tip.category, style: STYLES.tip, children: [
          jsx.jsx('span', { style: STYLES.category, children: LOADING_TIP_LABELS[tip.category] }),
          jsx.jsx('p', { style: STYLES.text, children: tip.text })
        ] }) }),
      current.holding && jsx.jsxs('div', { style: STYLES.actions, children: [
        jsx.jsx('button', { type: 'button', style: STYLES.button, onClick: continueNow, children: 'Continue now' }),
        jsx.jsx('span', { style: STYLES.hint, children: 'Babel’s timer may already be running.' })
      ] })
    ] });
  }

  function Screen({ loader, nativeProps }) {
    return jsx.jsxs('div', { [LOADING_SCREEN_MARK]: '', style: STYLES.screen, children: [
      jsx.jsx(loader, nativeProps), jsx.jsx(Caption, {})
    ] });
  }

  /** Babel's loader over the mounted editor. The editor keeps loading underneath but takes no input. */
  function Hold() {
    const holding = useLoadingState()?.holding === true;
    const node = React.useRef(null);
    React.useLayoutEffect(() => {
      const editor = holding ? node.current?.previousElementSibling : null;
      if (!editor || editor.inert) return;
      editor.inert = true;
      return () => { editor.inert = false; };
    }, [holding]);
    return holding ? jsx.jsx('div', { ref: node, 'data-babel-helper-loading-hold': '', style: STYLES.hold,
      children: jsx.jsx(Screen, { loader: Loader, nativeProps: {} }) }) : null;
  }

  function HeldWorkbench({ nativeType, nativeProps, render }) {
    return jsx.jsxs(React.Fragment, { children: [render(nativeType, nativeProps), jsx.jsx(Hold, {})] });
  }

  return {
    setReact(namespace) { React = namespace; },
    setJsx(namespace) { jsx = namespace; },
    /** The replaced export when `namespace` is Babel's loader module, else null. */
    override(namespace) {
      const keys = Object.keys(namespace);
      if (keys.length !== 1) return null;
      const original = namespace[keys[0]];
      if (typeof original !== 'function' || !Function.prototype.toString.call(original).includes(LOADER_MARKUP)) return null;
      Loader ||= original;
      report({ boundary: 'loading-screen', state: 'installed' });
      return { [keys[0]]: function BabelLoader(props) {
        // Without Babel's React or JSX runtime nothing of Helper's renders: Babel's loader stays as it is.
        if (!React || !jsx) return original(props);
        return released ? jsx.jsx(original, props) : jsx.jsx(Screen, { loader: original, nativeProps: props });
      } };
    },
    /** Keeps the loader over the workbench while Helper holds the task. */
    wrap(render) {
      return function(type, props, ...rest) {
        // Babel imports its loader before it renders, so this choice never changes for a mounted workbench.
        if (!React || !jsx || !Loader || typeof type !== 'function' || !props || !isWorkbench(props)) return render(type, props, ...rest);
        return render(HeldWorkbench, { nativeType: type, nativeProps: props, render }, ...rest);
      };
    },
    release() {
      if (released) return;
      released = true;
      // The published state now reads as absent: the hold lifts and the caption goes.
      for (const listener of [...mounted]) listener();
    }
  };
}
