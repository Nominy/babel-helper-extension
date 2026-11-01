// @ts-nocheck
import { getCurrentL0TimingIndex } from '../content/l0-timing-listener';
import { buildCurrentL0TimingTaskId, getPreferredL0TimingLaneKey, resolveL0TimingTrack } from '../services/l0-timing-identity';
import { transcribeEmptySegmentWithL0 } from './segment-transcription/request';
import { normalizeAutoSegmentText } from './auto-segmentation/text-allocation';
import { requestGoldDraftingAiBroker } from '../services/gold-drafting-ai-broker';
import type { TimelineModules } from '../services/timeline-selection-service';

export function registerSegmentTranscription(helper: any, api: Pick<TimelineModules, 'site' | 'segmentation' | 'progress'>) {
  // The progress toast belongs to the most recently started transcription.
  let latestRun = 0;

  helper.transcribeCurrentSegmentWithL0 = async function transcribeCurrentSegmentWithL0() {
    const target = api.site.findCurrentSegmentTarget();
    if (!target) {
      return { ok: false, reason: 'missing-current-segment' };
    }

    const editor = helper.getRowEditor(target.row);
    if (!editor || editor.readOnly) {
      return { ok: false, reason: editor?.readOnly ? 'read-only' : 'missing-current-editor' };
    }
    if (normalizeAutoSegmentText(helper.getRowTextValue(target.row))) {
      return { ok: false, reason: 'segment-not-empty' };
    }

    const range = api.site.getRowTimeRange(target.row);
    if (!range) {
      return { ok: false, reason: 'missing-current-range' };
    }
    const rowIdentity =
      typeof helper.getRowIdentity === 'function' ? helper.getRowIdentity(target.row) : null;
    if (!rowIdentity) {
      return { ok: false, reason: 'missing-current-row-identity' };
    }

    const laneAliases = api.segmentation.getL0TimingLaneAliases(target.row, target.speakerKey);
    const timingIndex = getCurrentL0TimingIndex(helper.state, helper);
    const timingTrack = timingIndex ? resolveL0TimingTrack(timingIndex, laneAliases) : null;
    if (timingIndex && !timingTrack && !laneAliases.stableId) {
      return { ok: false, reason: 'ambiguous-current-speaker' };
    }
    const speakerKey = timingTrack?.lane || getPreferredL0TimingLaneKey(laneAliases);
    if (!speakerKey) {
      return { ok: false, reason: 'missing-current-speaker' };
    }

    const taskId = buildCurrentL0TimingTaskId(helper);
    const rows = helper.getTranscriptRows();
    const annotationId = typeof rowIdentity.annotationId === 'string' ? rowIdentity.annotationId.trim() : '';
    const rowId =
      annotationId ||
      [speakerKey, Math.round(range.startSeconds * 1000), Math.round(range.endSeconds * 1000)].join(':');

    const run = ++latestRun;
    const ownsProgress = () => run === latestRun;
    api.progress.updateL0SegmentTranscriptionProgress(null, range);
    let keepFailureProgress = false;
    try {
      const result = await transcribeEmptySegmentWithL0({
        taskId,
        rowIdentity,
        rowId,
        speakerKey,
        startSeconds: range.startSeconds,
        endSeconds: range.endSeconds,
        index: Math.max(0, Array.isArray(rows) ? rows.indexOf(target.row) : -1),
        request: (request) =>
          requestGoldDraftingAiBroker(request, {
            onEvent: (event) => {
              if (ownsProgress()) api.progress.updateL0SegmentTranscriptionProgress(event, range);
            }
          }),
        getCurrentTaskId: () => buildCurrentL0TimingTaskId(helper),
        resolveCurrentRow: (identity) => {
          const currentRow = typeof helper.getCurrentActionRow === 'function'
            ? helper.getCurrentActionRow({ allowFallback: false })
            : api.site.findCurrentSegmentTarget()?.row;
          if (!(currentRow instanceof HTMLElement)) return null;
          return typeof helper.rowMatchesIdentity !== 'function' || helper.rowMatchesIdentity(currentRow, identity)
            ? currentRow
            : null;
        },
        readRowRange: (row) => api.site.getRowTimeRange(row),
        isRowEmpty: (row) =>
          !normalizeAutoSegmentText(helper.getRowTextValue(row)) &&
          !normalizeAutoSegmentText(helper.getRowEditor(row)?.value || ''),
        writeRowText: (row, text) => {
          const currentEditor = helper.getRowEditor(row);
          return currentEditor && !currentEditor.readOnly ? helper.setEditableValue(currentEditor, text) : false;
        }
      });

      // A superseded run leaves the toast to the newer one.
      if (!ownsProgress()) return result;
      if (result?.ok) {
        api.progress.updateLongTaskProgress({
          label: 'Transcribing segment…',
          current: 100,
          total: 100,
          percent: 100,
          detail: 'Done'
        });
      } else {
        keepFailureProgress = true;
        api.progress.showL0SegmentTranscriptionFailure(result);
      }
      return result;
    } finally {
      if (!keepFailureProgress && ownsProgress()) {
        api.progress.dismissLongTaskProgress();
      }
    }
  };
}
