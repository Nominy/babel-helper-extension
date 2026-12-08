// @ts-nocheck
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';

const SEEK_BRANCHES = /"ArrowLeft"===[\w$]+\?\([\w$]+\.preventDefault\(\),[\w$]+\(\)\):"ArrowRight"===[\w$]+\?\([\w$]+\.preventDefault\(\),[\w$]+\(\)\)/;
const BUBBLING_KEYDOWN = /window\.addEventListener\("keydown",[\w$]+\)/;
// Since 2026-12-08 the React Compiler caches the handler and passes the cached
// binding: `…seek branches…},c[i]=x,…,c[n]=h):h=c[n],(0,hook.L)(h)`.
const COMPILED_HOOK_CALL = /^[^{}]*\}(?:,[\w$]+\[\d+\]=[\w$]+)*\):([\w$]+)=[\w$]+\[\d+\],\(0,([\w$]+)\.[\w$]+\)\(\1\)/;

/**
 * Suppression stops propagation at document, so it holds only while Babel's
 * playback hotkeys stay a bubbling window keydown listener that seeks on
 * ArrowLeft/ArrowRight. The seek handler is read from Babel's editor source;
 * since 2026-11-25 the editor passes it to an imported keydown hook, whose own
 * source (`importSource(id)`) must register the bubbling window listener.
 */
export function hasNativeArrowSeekContract(source: string, importSource: (moduleId: string) => string | null = () => null): boolean {
  const seek = SEEK_BRANCHES.exec(source);
  if (!seek) return false;
  if (BUBBLING_KEYDOWN.test(source)) return true;
  const hook = COMPILED_HOOK_CALL.exec(source.slice(seek.index + seek[0].length))?.[2] ??
    [...source.slice(0, seek.index).matchAll(/\(0,([\w$]+)\.[\w$]+\)\([\w$]+=>\{/g)].at(-1)?.[1];
  if (!hook) return false;
  const moduleId = new RegExp(`(?:^|[,;{\\s])${hook.replaceAll('$', '\\$')}=[\\w$]+\\((\\d+)\\)`).exec(source)?.[1];
  const hookSource = moduleId ? importSource(moduleId) : null;
  return typeof hookSource === 'string' && BUBBLING_KEYDOWN.test(hookSource);
}

export function registerNativeArrowInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;
  hooks.on('bubble', (event) => {
    if (
      !isFeatureEnabled('disableNativeArrowSeek') ||
      event.defaultPrevented ||
      event.altKey ||
      (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
      (event.shiftKey && !event.ctrlKey && !event.metaKey)
    ) {
      return false;
    }
    // Native Slate must receive the event first. Only prevent propagation from
    // document to Babel's outer window listener, not native caret handling.
    event.stopPropagation();
    helper.analytics?.record('hotkey:arrow-suppressed', { key: event.key, ctrlKey: event.ctrlKey });
    return true;
  }, 40);
}
