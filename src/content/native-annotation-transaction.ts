// @ts-nocheck
import { compiledLastDependencies } from './native-memo-cache';

/** Dependency identity is meaningful only in the current workbench's hooks. */
export function currentMemoDependencies(editor, value) {
  for (let hook = editor?.memoizedState; hook; hook = hook.next) {
    const state = hook.memoizedState;
    if (Array.isArray(state) && state[0] === value && Array.isArray(state[1])) return state[1];
  }
  return null;
}

function source(callback) {
  return typeof callback === 'function' ? Function.prototype.toString.call(callback) : '';
}

/**
 * The current controller directly owns the native directional merge command.
 * Its dependencies identify the authoritative annotations, history and region
 * writer; a retained panel callback cannot select an old render's capability.
 * Callers recheck task/access/source immediately before executing the command.
 */
export function resolveNativeAnnotationTransaction(editor, binding) {
  const dependencies = currentMemoDependencies(editor, binding.controller);
  if (!dependencies || typeof binding.controller?.mergeUp !== 'function') {
    throw new Error('native-annotation-controller-unsupported');
  }
  let candidate = null;
  for (const nativeMerge of dependencies) {
    const mergeSource = source(nativeMerge);
    // Text/track/time changes and splits are other controller dependencies.
    // Require the observed native two-argument directional union command.
    if (typeof nativeMerge !== 'function' || nativeMerge.length !== 2 ||
        !/["']above["']/.test(mergeSource) || !/Math\.min\(/.test(mergeSource) ||
        !/Math\.max\(/.test(mergeSource) || !/undo:\s*\(\)\s*=>/.test(mergeSource)) continue;
    const deps = currentMemoDependencies(editor, nativeMerge);
    if (deps?.length !== 3 || deps[0] !== binding.annotations ||
        typeof deps[1] !== 'function' || typeof deps[2] !== 'function') {
      throw new Error('native-annotation-command-unsupported');
    }
    if (candidate) {
      if (candidate.nativeMerge === nativeMerge) continue;
      throw new Error('native-annotation-command-ambiguous');
    }
    candidate = { nativeMerge, execute: deps[1], writeAnnotations: deps[2] };
  }
  if (!candidate) throw new Error('native-annotation-command-unsupported');
  const { execute, writeAnnotations } = candidate;
  // Babel's command hook is a compiled scope over the undo history (2026-12-08).
  if (typeof binding.history?.executeAndPush !== 'function' || !/\.executeAndPush\(/.test(source(execute)) ||
      !compiledLastDependencies(editor, execute).some(value => value?.executeAndPush === binding.history.executeAndPush)) {
    throw new Error('native-annotation-history-unsupported');
  }
  if (!/isSyncingAnnotationsToWaveSurferRef\.current/.test(source(writeAnnotations)) ||
      !/["']function["']\s*==\s*typeof/.test(source(writeAnnotations))) {
    throw new Error('native-annotation-region-writer-unsupported');
  }
  return { execute, writeAnnotations };
}
