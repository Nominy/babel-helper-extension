// @ts-nocheck
import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';
import { holdOverallProgress, l0SegmentTranscriptionFraction } from '../core/overall-progress';

import type { TimelineModules } from '../services/timeline-selection-service';

export function createLongTaskProgress(helper: any, api: Pick<TimelineModules, 'site'>) {
  const LONG_TASK_PROGRESS_ID = 'babel-helper-long-task-progress';

  const L0_TRANSCRIPTION_FAILURE_DISMISS_MS = 18000;
  // A result refused because the editor moved on is not a missing transcript.
  const L0_STALE_RESULT_MESSAGES = {
    'segment-no-longer-empty': 'The segment has text now, so nothing was added.',
    'segment-no-longer-current': 'You moved to another segment, so nothing was added.',
    'segment-boundaries-changed': 'The segment’s times changed, so nothing was added. Try again.',
    'task-changed': 'The task changed, so nothing was added.',
    'transcription-write-failed': 'Couldn’t write the text into the segment. Try again.'
  };

  helper.state.longTaskProgress = null;


  function ensureLongTaskProgress() {
    let progress = helper.state.longTaskProgress;
    if (
      progress &&
      progress.root instanceof HTMLElement &&
      progress.fill instanceof HTMLElement &&
      progress.label instanceof HTMLElement &&
      progress.detail instanceof HTMLElement &&
      document.documentElement.contains(progress.root)
    ) {
      return progress;
    }

    const root = document.createElement('div');
    root.id = LONG_TASK_PROGRESS_ID;
    themeRoot(root, 'white');
    applyComponent(root, 'toast');
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.style.position = 'fixed';
    root.style.right = '18px';
    root.style.bottom = '18px';
    root.style.width = '300px';
    root.style.maxWidth = 'calc(100vw - 36px)';
    root.style.padding = '12px 14px';
    root.style.pointerEvents = 'none';

    const label = document.createElement('div');
    applyComponent(label, 'title');
    label.style.marginBottom = '6px';

    const detail = document.createElement('div');
    applyComponent(detail, 'hint');
    detail.style.marginBottom = '8px';

    const track = document.createElement('div');
    applyComponent(track, 'progress');
    track.style.height = '6px';
    track.style.overflow = 'hidden';

    const fill = document.createElement('div');
    applyComponent(fill, 'progress-fill');
    fill.style.width = '0%';
    fill.style.height = '100%';
    fill.style.transition = 'width 120ms ease';

    track.appendChild(fill);
    root.appendChild(label);
    root.appendChild(detail);
    root.appendChild(track);
    document.body.appendChild(root);

    // One toast is one operation: `shown` is its overall fraction (null = indeterminate).
    progress = { root, label, detail, fill, shown: null };
    helper.state.longTaskProgress = progress;
    return progress;
  }


  /**
   * `percent` is the caller's overall progress of the whole operation (0–100), `null` when
   * the current sub-step has no counts; without it, `current / total` is the overall share.
   * The bar never moves back within one operation and holds through count-less sub-steps.
   */
  function updateLongTaskProgress({ label, current, total, detail, percent }) {
    const progress = ensureLongTaskProgress();
    // A lingering failure toast ended its operation; this report starts a new one.
    if (progress.root.dataset.babelHelperL0TranscriptionFailure === 'true') progress.shown = null;
    const safeTotal = Math.max(0, Number(total) || 0);
    const safeCurrent = api.site.clamp(Number(current) || 0, 0, safeTotal || 1);
    const next = percent === null
      ? null
      : typeof percent === 'number' && Number.isFinite(percent)
        ? percent / 100
        : safeTotal > 0
          ? safeCurrent / safeTotal
          : null;
    progress.shown = holdOverallProgress(progress.shown, next);
    const shownPercent = progress.shown === null ? null : Math.round(progress.shown * 100);
    const title = label || 'Working…';

    progress.label.textContent = shownPercent === null ? title : `${title} ${shownPercent}%`;
    progress.detail.textContent =
      typeof detail === 'string' && detail
        ? detail
        : safeTotal > 0
          ? `${safeCurrent} / ${safeTotal} segments`
          : 'Getting ready…';
    delete progress.root.dataset.babelHelperL0TranscriptionFailure;
    delete progress.root.dataset.babelHelperL0TranscriptionFailureToken;
    delete progress.fill.dataset.tone;
    delete progress.root.dataset.tone;
    progress.fill.parentElement.dataset.indeterminate = String(shownPercent === null);
    progress.fill.style.width = `${shownPercent ?? 0}%`;
  }


  function showL0SegmentTranscriptionFailure(result) {
    const broker = result && result.broker && typeof result.broker === 'object' ? result.broker : null;
    const stale = result && Object.hasOwn(L0_STALE_RESULT_MESSAGES, result.reason)
      ? L0_STALE_RESULT_MESSAGES[result.reason]
      : '';
    const message = stale ||
      (broker && typeof broker.message === 'string' && broker.message.trim()
        ? broker.message.trim()
        : 'No text came back. Try again.');
    // A failure ends the operation: a full bar in the danger tone, no percentage.
    const progress = ensureLongTaskProgress();
    progress.shown = 1;
    progress.label.textContent = 'Couldn’t transcribe';
    progress.detail.textContent = message;
    progress.fill.parentElement.dataset.indeterminate = 'false';
    progress.fill.style.width = '100%';
    progress.fill.dataset.tone = 'danger';
    const dismissToken = Date.now() + '-' + Math.random().toString(36).slice(2);
    progress.root.dataset.babelHelperL0TranscriptionFailure = 'true';
    progress.root.dataset.tone = 'danger';
    progress.root.dataset.babelHelperL0TranscriptionFailureToken = dismissToken;
    window.setTimeout(() => {
      if (
        helper.state.longTaskProgress === progress &&
        progress.root instanceof HTMLElement &&
        progress.root.dataset.babelHelperL0TranscriptionFailureToken === dismissToken
      ) {
        dismissLongTaskProgress();
      }
    }, L0_TRANSCRIPTION_FAILURE_DISMISS_MS);
  }


  function dismissLongTaskProgress() {
    const progress = helper.state.longTaskProgress;
    helper.state.longTaskProgress = null;
    if (progress && progress.root instanceof HTMLElement) {
      progress.root.remove();
    }
  }


  function updateL0SegmentTranscriptionProgress(event, range) {
    const eventName = event && typeof event.event === 'string' ? event.event : '';
    const elapsedSeconds = Math.max(0, Math.round((Number(event && event.elapsedMs) || 0) / 1000));
    const durationSeconds =
      range && Number.isFinite(range.endSeconds - range.startSeconds)
        ? Math.max(0, range.endSeconds - range.startSeconds)
        : 0;
    const detail =
      eventName === 'accepted'
        ? 'Starting…'
        : eventName === 'capturing-audio'
          ? `Reading ${Math.round(durationSeconds)}s of audio…`
          : eventName === 'calling-backend'
            ? 'Writing text…'
            : eventName === 'backend-waiting'
              ? `Writing text… ${elapsedSeconds}s`
              : 'Getting ready…';
    const fraction = l0SegmentTranscriptionFraction(eventName);
    updateLongTaskProgress({
      label: 'Transcribing segment…',
      percent: fraction === null ? null : fraction * 100,
      detail
    });
  }

  return { updateLongTaskProgress, dismissLongTaskProgress, updateL0SegmentTranscriptionProgress, showL0SegmentTranscriptionFailure };
}
