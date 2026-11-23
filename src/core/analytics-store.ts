// Analytics store: non-invasive ring-buffer event logger for workflow analysis.
// Tracks Escape workflow transitions, text interactions, focus/blur cycles,
// ghost cursor lifecycle, playback state, keyboard shortcuts, and timing data.
//
// Design goals:
// - Zero impact on existing functionality (append-only logging)
// - Bounded memory via ring buffer (default 2000 events)
// - Session-scoped with optional chrome.storage persistence
// - Console-accessible for inspection: window.__babelAnalytics

// ---------------------------------------------------------------------------
// Event type definitions
// ---------------------------------------------------------------------------

type AnalyticsEventType =
  // Escape workflow (4-state machine)
  | 'esc:state1:focused-playing'       // Esc while focused + playing -> pause
  | 'esc:state2:unfocused-playing'     // Esc while unfocused + playing -> restore focus + pause
  | 'esc:state3:focused-notplaying'    // Esc while focused + not playing -> blur + play
  | 'esc:state4:unfocused-notplaying'  // Esc while unfocused + not playing -> bootstrap + play
  | 'esc:queued'                       // Escape task queued
  | 'esc:playback-query'               // Playback state queried during Esc

  // Focus / blur
  | 'focus:blur'                       // Editor blurred (toggle out)
  | 'focus:restore'                    // Editor focus restored (toggle in)
  | 'focus:restore-proportional'       // Proportional cursor restore applied
  | 'focus:restore-fallback'           // Fallback focus (row lookup by time, etc.)
  | 'focus:restore-failed'             // Could not restore focus

  // Ghost cursor
  | 'ghost:start'                      // Ghost cursor started
  | 'ghost:stop'                       // Ghost cursor stopped
  | 'ghost:row-switch'                 // Ghost cursor switched to different row

  // Cursor / selection
  | 'cursor:baseline-update'           // cursorBaseline updated by user interaction
  | 'cursor:proportional-offset'       // Proportional offset computed
  | 'cursor:word-snap'                 // Word boundary snap applied

  // Text operations
  | 'text:move-left'                   // Alt+[ text move
  | 'text:move-right'                  // Alt+] text move
  | 'text:merge-previous'              // Alt+Shift+Up merge
  | 'text:merge-next'                  // Alt+Shift+Down merge
  | 'text:smart-split'                 // Smart split applied
  | 'text:edit'                        // User typed in transcript editor (sampled)

  // Playback
  | 'playback:pause'                   // Playback paused
  | 'playback:resume'                  // Playback resumed
  | 'playback:seek'                    // Playback seek (rewind)
  | 'playback:state-query'             // Playback state queried

  // Keyboard shortcuts
  | 'hotkey:escape'                    // Esc pressed
  | 'hotkey:delete'                    // Delete/D pressed
  | 'hotkey:speaker-switch'            // Alt+1…9 speaker switch
  | 'hotkey:speaker-reset'             // Alt+~ reset
  | 'hotkey:text-move'                 // Alt+[/] text move
  | 'hotkey:merge'                     // Alt+Shift+Arrow merge
  | 'hotkey:rewind'                    // Alt+X rewind
  | 'hotkey:trim'                      // Alt+R / Alt+Shift+R trim
  | 'hotkey:cut-preview'               // Cut preview keydown (S/Shift+S/L)
  | 'hotkey:playback-speed'            // Shift+1/2 playback speed step
  | 'hotkey:arrow-suppressed'          // Native arrow seek suppressed
  | 'hotkey:ghost-lane-toggle'         // Tab ghost cursor lane switch
  | 'hotkey:lint-autofix'              // Alt+F / Alt+Shift+F lint auto-fix
  | 'hotkey:commas-fix'                // Alt+Z comma check wrote its answer

  // Row tracking
  | 'row:focus-in'                     // Row focused via focusin
  | 'row:pointer-down'                 // Row tracked via pointerdown
  | 'row:set-current'                  // setCurrentRow called
  | 'row:identity-resolved'            // Row identity resolved after stale reference

  // Session
  | 'session:start'                    // Session became interactive
  | 'session:end'                      // Session became non-interactive
  | 'session:route-change'             // Route changed

  // Timing
  | 'timing:esc-cycle'                 // Full Esc cycle timing (blur -> listen -> restore)
  | 'timing:focus-restore'             // Time from Esc press to focus restored
  | 'timing:playback-bridge';          // Playback bridge call latency

interface AnalyticsEvent {
  /** Monotonic sequence number */
  seq: number;
  /** Event type */
  type: AnalyticsEventType;
  /** Wall-clock timestamp (ms since epoch) */
  ts: number;
  /** High-resolution timestamp (performance.now) for timing */
  hrt: number;
  /** Arbitrary payload - kept small and serializable */
  data?: Record<string, unknown>;
}

/** The blur half of the current Esc cycle; every field is null while no cycle is open. */
const IDLE_ESC_CYCLE = {
  blurAt: null as number | null,
  blurHrt: null as number | null,
  blurPlaybackTime: null as number | null,
  /** Which Esc state triggered the blur */
  blurState: null as number | null,
  blurRowId: null as string | null,
  blurCursorPos: null as number | null,
  blurTextLength: null as number | null
};

const SESSION_COUNTS = {
  totalEscPresses: 0,
  totalTextEdits: 0,
  totalTextMoves: 0,
  totalMerges: 0,
  totalSmartSplits: 0,
  totalSeeks: 0,
  totalFocusRestores: 0,
  proportionalRestoreCount: 0,
  fallbackRestoreCount: 0,
  ghostCursorStarts: 0
};

const COUNTED_EVENTS: Partial<Record<AnalyticsEventType, (keyof typeof SESSION_COUNTS)[]>> = {
  'hotkey:escape': ['totalEscPresses'],
  'text:edit': ['totalTextEdits'],
  'text:move-left': ['totalTextMoves'],
  'text:move-right': ['totalTextMoves'],
  'text:merge-previous': ['totalMerges'],
  'text:merge-next': ['totalMerges'],
  'text:smart-split': ['totalSmartSplits'],
  'playback:seek': ['totalSeeks'],
  'focus:restore': ['totalFocusRestores'],
  'focus:restore-proportional': ['totalFocusRestores', 'proportionalRestoreCount'],
  'focus:restore-fallback': ['totalFocusRestores', 'fallbackRestoreCount'],
  'ghost:start': ['ghostCursorStarts']
};

// ---------------------------------------------------------------------------
// Analytics store implementation
// ---------------------------------------------------------------------------

const DEFAULT_MAX_EVENTS = 2000;
const STORAGE_KEY = 'babel_helper_analytics';
const PERSIST_DEBOUNCE_MS = 5000;
const TEXT_EDIT_SAMPLE_INTERVAL_MS = 2000; // Don't log every keystroke
const ESC_CYCLE_AVERAGE_WINDOW = 100;

export function createAnalyticsStore(options?: { maxEvents?: number }) {
  const maxEvents = options?.maxEvents ?? DEFAULT_MAX_EVENTS;
  const events: AnalyticsEvent[] = [];
  let seq = 0;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTextEditTs = 0;
  const escCycle = { ...IDLE_ESC_CYCLE };
  const sessionStartedAt = Date.now();
  const counts = { ...SESSION_COUNTS };
  const escStates: Record<string, number> = {};
  const escCycleDurations: number[] = [];

  function record(type: AnalyticsEventType, data?: Record<string, unknown>): AnalyticsEvent {
    seq += 1;
    const event: AnalyticsEvent = { seq, type, ts: Date.now(), hrt: performance.now(), data };
    events.push(event);
    // Ring buffer: drop oldest when full
    if (events.length > maxEvents) events.shift();

    for (const key of COUNTED_EVENTS[type] ?? []) counts[key] += 1;
    if (type.startsWith('esc:state')) {
      const stateKey = type.split(':')[1];
      escStates[stateKey] = (escStates[stateKey] || 0) + 1;
    }
    schedulePersist();
    return event;
  }

  // --- Esc cycle helpers ---

  function startEscCycle(state: number, data?: {
    playbackTime?: number | null;
    rowId?: string | null;
    cursorPos?: number | null;
    textLength?: number | null;
  }) {
    Object.assign(escCycle, {
      blurAt: Date.now(),
      blurHrt: performance.now(),
      blurState: state,
      blurPlaybackTime: data?.playbackTime ?? null,
      blurRowId: data?.rowId ?? null,
      blurCursorPos: data?.cursorPos ?? null,
      blurTextLength: data?.textLength ?? null
    });
  }

  function endEscCycle(restoreData?: {
    playbackTime?: number | null;
    cursorPos?: number | null;
    proportional?: boolean;
    rowId?: string | null;
  }) {
    if (escCycle.blurHrt === null) return;

    const durationMs = Math.round(performance.now() - escCycle.blurHrt);
    escCycleDurations.push(durationMs);
    if (escCycleDurations.length > ESC_CYCLE_AVERAGE_WINDOW) escCycleDurations.shift();
    record('timing:esc-cycle', {
      durationMs,
      blurState: escCycle.blurState,
      blurPlaybackTime: escCycle.blurPlaybackTime,
      restorePlaybackTime: restoreData?.playbackTime ?? null,
      blurCursorPos: escCycle.blurCursorPos,
      restoreCursorPos: restoreData?.cursorPos ?? null,
      proportional: restoreData?.proportional ?? false,
      blurRowId: escCycle.blurRowId,
      restoreRowId: restoreData?.rowId ?? null,
      sameRow: escCycle.blurRowId != null && escCycle.blurRowId === restoreData?.rowId,
      blurTextLength: escCycle.blurTextLength
    });
    Object.assign(escCycle, IDLE_ESC_CYCLE);
  }

  // --- Text edit sampling ---

  function recordTextEdit(data?: Record<string, unknown>) {
    const now = Date.now();
    if (now - lastTextEditTs < TEXT_EDIT_SAMPLE_INTERVAL_MS) return;
    lastTextEditTs = now;
    record('text:edit', data);
  }

  // --- Persistence ---

  function schedulePersist() {
    if (persistTimer !== null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try {
        // Only persist last 500 events to keep storage small
        (globalThis as { chrome?: any }).chrome?.storage?.local?.set({
          [STORAGE_KEY]: { version: 1, persistedAt: Date.now(), summary: getSummary(), recentEvents: events.slice(-500) }
        }, () => {});
      } catch {
        // Never let analytics persistence break anything
      }
    }, PERSIST_DEBOUNCE_MS);
  }

  // --- Summary ---

  function getSummary() {
    return {
      sessionStartedAt,
      escStateDistribution: { ...escStates },
      avgEscCycleDurationMs: escCycleDurations.length > 0
        ? Math.round(escCycleDurations.reduce((a, b) => a + b, 0) / escCycleDurations.length)
        : null,
      ...counts,
      eventCount: events.length
    };
  }

  // --- Query helpers ---

  function getEvents(filter?: { type?: AnalyticsEventType | AnalyticsEventType[]; last?: number }) {
    let result = events;
    if (filter?.type) {
      const typeSet = new Set(Array.isArray(filter.type) ? filter.type : [filter.type]);
      result = result.filter((e) => typeSet.has(e.type));
    }
    if (filter?.last && filter.last > 0) result = result.slice(-filter.last);
    return result;
  }

  function getEscWorkflowHistory(count = 20) {
    return events.filter((e) => e.type.startsWith('esc:state') || e.type === 'timing:esc-cycle').slice(-count);
  }

  function getRecentTimeline(count = 50) {
    return events.slice(-count);
  }

  // --- Dump to console ---

  function dump() {
    for (const [title, rows] of [
      ['Session Summary', getSummary()],
      ['Esc Workflow History (last 20)', getEscWorkflowHistory()],
      ['Recent Timeline (last 50)', getRecentTimeline()]
    ] as const) {
      console.group(`[babel-analytics] ${title}`);
      console.table(rows);
      console.groupEnd();
    }
  }

  // --- Public API ---

  const store = {
    record,
    recordTextEdit,
    startEscCycle,
    endEscCycle,
    getSummary,
    getEvents,
    getEscWorkflowHistory,
    getRecentTimeline,
    dump,
    get escCycle() { return escCycle; },
    get eventCount() { return events.length; },
    get allEvents() { return events.slice(); }
  };

  // Expose on window for console access
  if (typeof window !== 'undefined') (window as any).__babelAnalytics = store;
  return store;
}
