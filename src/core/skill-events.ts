/**
 * User actions for the skill quests' in-task guide (src/community/quest-runner.ts). Features emit
 * a success event only after the action actually succeeded, and a `skill:noop` event when they
 * handled the user's input but nothing changed, so the guide can say why. Events are wake-up
 * signals and carriers of facts: the guide still verifies outcomes against live task state.
 * Isolated world, one bus per kernel.
 */

/** One annotation as it was right before a change; only the fields the change may touch. */
export interface SkillRowFacts {
  id: string;
  text?: string;
  start?: number;
  end?: number;
}

/**
 * What a task change touched, read by the feature itself: every annotation it changed or removed,
 * as it was before (exact values), and the annotations it created. Undoing the change means every
 * `before` row is back with those values and no `created` row exists.
 */
export interface SkillChange {
  before: readonly SkillRowFacts[];
  created: readonly string[];
}

export interface SkillEventMap {
  /** Esc paused playback (focus toggle states 1/2); `rowId` is the focused row after the pause. */
  'focus:paused': { state: 1 | 2; rowId: string | null };
  /** Esc started playback (focus toggle states 3/4). */
  'focus:resumed': { state: 3 | 4 };
  'playback:speed-changed': { direction: 1 | -1; speed: number };
  /** Seeked back; `from`/`to` are the clock before and after (seconds). */
  'playback:rewound': { from: number; to: number };
  'playback:word-seek': { rowId: string; targetSeconds: number };
  'row:navigated': { direction: 'next' | 'previous'; fromId: string | null; toId: string };
  'row:merged': { direction: 'next' | 'previous'; change: SkillChange };
  /** `speaker` is the native lane label `Speaker N`. */
  'speaker:switched': { speaker: string };
  'speaker:reset': Record<string, never>;
  'text:moved': { direction: 'next' | 'previous'; change: SkillChange };
  /** A number in a task row was written as `digits {СКАЗ: words}`. Other text fields do not emit. */
  'skaz:converted': { via: 'digit' | 'shortcut'; change: SkillChange };
  /** Helper's rows were added to Babel's Hotkeys dialog that just opened. */
  'hotkeys-help:shown': Record<string, never>;
  'minimap:navigated': { time: number };
  /** The lens showed for a drag of this annotation's edge; `start`/`end` are its committed bounds at pointerdown. */
  'magnifier:shown': { annotationId: string; start: number; end: number };
  /** The edge drag that showed the lens ended (pointer released or cancelled). */
  'magnifier:released': { annotationId: string };
  'timeline:preview-created': Record<string, never>;
  /** The cut preview is gone (Esc, commit, zoom, task change). */
  'timeline:preview-cleared': Record<string, never>;
  'timeline:loop-started': Record<string, never>;
  'timeline:cut-committed': { smartSplit: boolean; change: SkillChange };
  'timeline:trimmed': { scope: 'current' | 'all'; change: SkillChange };
  'lint:fixed': { scope: 'current' | 'all'; change: SkillChange };
  'find-replace:applied': { count: number; change: SkillChange };
  /** "Undo last run" restored the replaced text. */
  'find-replace:recovered': { changedRows: number };
  /** The user's input reached the feature, but nothing changed. */
  'skill:noop': { action: SkillNoopAction; reason: string };
}

export type SkillNoopAction =
  | 'esc' | 'speed' | 'rewind' | 'word-seek' | 'row-nav' | 'merge' | 'text-move' | 'cut' | 'trim' | 'lint' | 'find-replace';

export type SkillEventName = keyof SkillEventMap;
export type SkillEventData = Readonly<Record<string, unknown>>;
export type SkillEventListener = (name: SkillEventName, data: SkillEventData) => void;

export interface SkillEventBus {
  emit<Name extends SkillEventName>(name: Name, data: SkillEventMap[Name]): void;
  /** True while a guide listens: features only gather change facts then. */
  readonly listening: boolean;
  /** Returns the unsubscribe function. */
  subscribe(listener: SkillEventListener): () => void;
}

export function createSkillEventBus(): SkillEventBus {
  const listeners = new Set<SkillEventListener>();
  return {
    emit(name, data) {
      for (const listener of [...listeners]) {
        try {
          listener(name, data as unknown as SkillEventData);
        } catch (error) {
          // A guide failure must never break the feature that just succeeded.
          console.error('[Babel Helper] Skill event listener failed:', error);
        }
      }
    },
    get listening() {
      return listeners.size > 0;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}
