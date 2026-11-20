// @ts-nocheck
import { findBabelEditorFiber, readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';
import { babelAppealRows } from '../core/appeal';
import { FAULT_REPORT_ATTRIBUTE, FAULT_REQUEST_EVENT, type FaultRequest } from '../core/fault-report';
import { showHelperNotice } from '../ui/helper-notice';

/**
 * Babel's review level of the task on the page: the workbench's `reviewActionLevel`, a number
 * Babel compares with the levels of the task's other review actions (1 for L1, 2 for L2).
 */
export function readReviewLevel(documentRef = document): number | null {
  const level = findBabelEditorFiber(documentRef)?.memoizedProps?.reviewActionLevel;
  return typeof level === 'number' && Number.isInteger(level) && level >= 0 ? level : null;
}

/**
 * MAIN world. A row's menu marks the task as faulty: the task, its level and where the row is go
 * to the isolated feature, which asks for the cause and keeps the mark.
 */
export function requestFaultReport(annotationId: string): void {
  const binding = readBabelTranscriptBindings();
  if (!binding?.reviewActionId) return void showHelperNotice('Helper не видит задание на этой странице.');
  const rows = babelAppealRows(binding.annotations);
  const index = rows.findIndex(row => row.id === annotationId);
  const row = index >= 0 ? rows[index] : null;
  const request: FaultRequest = {
    reviewActionId: binding.reviewActionId, level: readReviewLevel(), rowId: row ? index + 1 : null,
    speaker: binding.tracks.find(track => track.id === row?.trackId)?.label ?? '', startSeconds: row?.start ?? null
  };
  // Objects do not cross from the page's world to the extension's; the detail is JSON.
  window.dispatchEvent(new CustomEvent(FAULT_REQUEST_EVENT, { detail: JSON.stringify(request) }));
}

/** The row menu's own item, while the feature is on. */
export function faultMenuItem(annotationId: string): { label: string; onClick(): void } | null {
  return document.documentElement.hasAttribute(FAULT_REPORT_ATTRIBUTE)
    ? { label: 'Брак в задании…', onClick: () => requestFaultReport(annotationId) } : null;
}
