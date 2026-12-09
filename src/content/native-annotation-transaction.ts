// @ts-nocheck
import { compiledDependencies, compiledLastDependencies } from './native-memo-cache';

export function nativeSource(callback) {
  return typeof callback === 'function' ? Function.prototype.toString.call(callback) : '';
}

/** Babel's history-backed annotation command (`create`/`update`/`delete`/custom) or the merge's execute. */
export function isNativeHistoryCommand(value) {
  return typeof value === 'function' && /\.executeAndPush\(/.test(nativeSource(value));
}

function isNativeMerge(value) {
  const mergeSource = nativeSource(value);
  // Text/track/time changes and splits are other controller dependencies.
  // Require the observed native two-argument directional union command.
  return typeof value === 'function' && value.length === 2 && /["']above["']/.test(mergeSource) &&
    /Math\.min\(/.test(mergeSource) && /Math\.max\(/.test(mergeSource) && /undo:\s*\(\)\s*=>/.test(mergeSource);
}

/**
 * Merge commands the current controller can reach. The compiled workbench (2026-12-09) keeps the
 * controller in its memo cache and gives `mergeUp` its own scope over [annotationsRef, merge].
 */
function controllerMerges(editor, controller) {
  if (!compiledDependencies(editor, controller, 1).length) return null;
  return compiledDependencies(editor, controller.mergeUp, 2).flat().filter(isNativeMerge);
}

/** The merge scope's three dependencies by role: current annotations, history command and region writer. */
function mergeCapability(editor, merge, annotations) {
  const capabilities = [];
  for (const dependencies of compiledDependencies(editor, merge, 3)) {
    if (dependencies.filter(value => value === annotations).length !== 1) continue;
    const execute = dependencies.filter(isNativeHistoryCommand);
    const writer = dependencies.filter(value => typeof value === 'function' &&
      /isSyncingAnnotationsToWaveSurferRef\.current/.test(nativeSource(value)));
    if (execute.length === 1 && writer.length === 1) capabilities.push({ execute: execute[0], writeAnnotations: writer[0] });
  }
  return capabilities;
}

/**
 * The current controller directly owns the native directional merge command.
 * Its dependencies identify the authoritative annotations, history and region
 * writer; a retained panel callback cannot select an old render's capability.
 * Callers recheck task/access/source immediately before executing the command.
 */
export function resolveNativeAnnotationTransaction(editor, binding) {
  const merges = typeof binding.controller?.mergeUp === 'function' ? controllerMerges(editor, binding.controller) : null;
  if (!merges) throw new Error('native-annotation-controller-unsupported');
  let candidate = null;
  for (const nativeMerge of merges) {
    const capabilities = mergeCapability(editor, nativeMerge, binding.annotations);
    if (capabilities.length !== 1) throw new Error('native-annotation-command-unsupported');
    const [capability] = capabilities;
    if (candidate) {
      if (candidate.nativeMerge === nativeMerge) continue;
      throw new Error('native-annotation-command-ambiguous');
    }
    candidate = { nativeMerge, ...capability };
  }
  if (!candidate) throw new Error('native-annotation-command-unsupported');
  const { execute, writeAnnotations } = candidate;
  // Babel's command hook is a compiled scope over the undo history (2026-12-08).
  if (typeof binding.history?.executeAndPush !== 'function' || !isNativeHistoryCommand(execute) ||
      !compiledLastDependencies(editor, execute).some(value => value?.executeAndPush === binding.history.executeAndPush)) {
    throw new Error('native-annotation-history-unsupported');
  }
  if (!/isSyncingAnnotationsToWaveSurferRef\.current/.test(nativeSource(writeAnnotations)) ||
      !/["']function["']\s*==\s*typeof/.test(nativeSource(writeAnnotations))) {
    throw new Error('native-annotation-region-writer-unsupported');
  }
  return { execute, writeAnnotations };
}
