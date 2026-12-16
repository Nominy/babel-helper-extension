import { getTranscriptProgressScrollTop, scrollTranscriptTo, watchTranscriptScrollIntent } from '../services/transcript-scroll';
import type { RowModules } from '../services/row-service';

const SCROLLPORT = '[data-transcript-scroll]';

type PlaybackSample = { ok?: boolean; paused?: boolean | null; currentTime?: number; recordingTracks?: Array<{ id: string }> };

/**
 * Playback through a row taller than its transcript viewport keeps the spoken line in view.
 * Word timestamps place it when the timing index covers the row; otherwise the annotation's
 * start/end timestamps spread playback evenly over its text. Each sample measures afresh, so
 * text size, pane size, page zoom and scaled ancestors apply from the next sample on. Rows
 * that fit stay with whole-row follow. Manual scrolling hands a viewport to the user until
 * playback restarts, as whole-row follow does.
 */
export function registerRowProgressScroll(helper: any, api: Pick<RowModules, 'time'>) {
  type Pane = { manual: boolean; unwatch: () => void; cancel?: () => void };
  const watched = new Map<HTMLElement, Pane>();
  const followed = new Set<HTMLElement>();
  let playing = false;

  function watch(container: HTMLElement) {
    const existing = watched.get(container);
    if (existing) return existing;
    const pane: Pane = {
      manual: false,
      unwatch: watchTranscriptScrollIntent(container, () => { pane.manual = true; })
    };
    watched.set(container, pane);
    return pane;
  }

  function stop() {
    playing = false;
    for (const pane of watched.values()) {
      // Cancel only our movement, not an Escape reveal that has already replaced it.
      pane.cancel?.();
      pane.unwatch();
    }
    watched.clear();
    followed.clear();
  }

  /** Editing owns its viewport; a field outside every transcript owns all of them. */
  function editing(container: HTMLElement) {
    const active = document.activeElement as HTMLElement | null;
    return Boolean(active && (active.isContentEditable || active.matches?.('textarea,input,select')) &&
      (container.contains(active) || !active.closest(SCROLLPORT)));
  }

  function spokenLine(row: HTMLElement, time: number, startSeconds: number, endSeconds: number) {
    const progress = Math.max(0, Math.min(1, (time - startSeconds) / (endSeconds - startSeconds)));
    const editor = helper.getRowEditor(row);
    const text = editor?.value;
    if (typeof text === 'string' && /\S/.test(text)) {
      const offset = helper.getL0OffsetForRowTime(row, time, text) ?? Math.round(progress * text.length);
      const caret = editor.getCaretRect(offset);
      if (caret) return caret;
    }
    // Diff View and read-only rows have no editor caret: spread the row itself.
    const rect = row.getBoundingClientRect();
    return { top: rect.top + progress * rect.height, height: 0 };
  }

  helper.followRowProgress = function followRowProgress(playback: PlaybackSample | null) {
    const time = playback?.currentTime;
    // Loading and source switches carry no clock; only a pause ends the run.
    if (!playback?.ok || typeof time !== 'number' || !Number.isFinite(time)) return;
    if (playback.paused !== false) {
      if (playing) stop();
      return;
    }
    if (!playing) {
      playing = true;
      // Scrolling before any oversized row plays still belongs to the user.
      document.querySelectorAll<HTMLElement>(SCROLLPORT).forEach(watch);
    }
    const entries = api.time.getRowTimeEntries();
    followed.clear();
    for (const track of playback.recordingTracks ?? []) {
      const entry = api.time.findRowEntryByPlaybackTime(time, { speakerKey: track.id }, entries);
      const row: HTMLElement | undefined = entry?.row;
      if (!row?.isConnected || row.closest('[hidden]')) continue;
      const container = row.closest<HTMLElement>(SCROLLPORT);
      // Overlapping speakers in one viewport: the earlier lane keeps it.
      if (!container || followed.has(container)) continue;
      followed.add(container);
      const pane = watch(container);
      if (pane.manual || editing(container)) continue;
      const target = getTranscriptProgressScrollTop(container, row,
        () => spokenLine(row, time, entry.startSeconds, entry.endSeconds));
      if (target !== null && Math.abs(target - container.scrollTop) >= 1) {
        pane.cancel = scrollTranscriptTo(container, target);
      }
    }
  };

  helper.stopRowProgress = stop;
}
