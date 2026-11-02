import type { SkillEventBus, SkillNoopAction } from '../core/skill-events';
import { NOOP_NOTES, type Quest, type QuestLive, type QuestMemo, type QuestProbe, type QuestSignal, type StepView } from './skills';

/** Delay before re-reading a step that asked to retry. */
const RECHECK_MS = 200;

/** Live task and page state for the guide; implemented in content/quest-guide.ts. */
export interface QuestLiveSource {
  /** Fresh readings, or null when the task can't be read right now. */
  read(needs: ReadonlySet<QuestProbe>): Promise<QuestLive | null>;
  /** Calls `onChange` (throttled) when focus, selection, the task or the page may have changed; returns its release. */
  watch(needs: ReadonlySet<QuestProbe>, onChange: () => void): () => void;
}

export interface QuestRunnerState {
  stepIndex: number;
  /** ready: waiting for the user; blocked: something has to happen first; checking: reading the task. */
  status: 'ready' | 'blocked' | 'checking';
  /** null until the first reading. */
  view: StepView | null;
  /** Why the user's last attempt did nothing; cleared when the step changes. */
  note: string;
}

export interface QuestRunner {
  readonly questId: string;
  readonly stepIndex: number;
  readonly memo: QuestMemo;
  /** Moves past the current step without its action. */
  skip(): void;
  /** Adds facts (e.g. a practice rule the guide created) and re-reads the step. */
  remember(patch: Record<string, unknown>): void;
  dispose(): void;
}

export interface QuestRunnerOptions {
  quest: Quest;
  stepIndex: number;
  memo: QuestMemo;
  events: Pick<SkillEventBus, 'subscribe'>;
  live: QuestLiveSource;
  onState(state: QuestRunnerState): void;
  /** The quest moved to `stepIndex`, or its memo changed; store both. */
  onProgress(stepIndex: number, memo: QuestMemo): void;
  /** The last step finished; `learned` is false when any practice step was skipped. */
  onComplete(result: { learned: boolean; memo: QuestMemo }): void;
}

function needsOf(quest: Quest, index: number): Set<QuestProbe> {
  const needs = new Set(quest.steps[index].needs);
  // Rules are checked against the task's text.
  if (needs.has('rules')) needs.add('rows');
  return needs;
}

/**
 * Walks a quest's steps. Every signal (a skill event, or a state change the live source noticed)
 * is processed in order against a fresh reading: the step decides from facts and live state,
 * never from a key press alone. Events for other steps are ignored.
 */
export function runQuest(options: QuestRunnerOptions): QuestRunner {
  const { quest, live } = options;
  let index = Math.min(Math.max(0, options.stepIndex), quest.steps.length - 1);
  let memo: QuestMemo = options.memo;
  let skippedPractice = false;
  let done = false;
  let note = '';
  let view: StepView | null = null;
  let queue: Promise<void> = Promise.resolve();
  let stateQueued = false;
  let releaseWatch: () => void = () => {};

  function publish(status: QuestRunnerState['status']): void {
    if (!done) options.onState({ stepIndex: index, status, view, note });
  }

  function enqueue(signal: QuestSignal): void {
    if (done) return;
    if (signal.type === 'state') {
      // One pending state reading covers every change before it runs.
      if (stateQueued) return;
      stateQueued = true;
    }
    queue = queue.then(() => process(signal)).catch((error: unknown) => {
      console.error('[Babel Helper] Skill quest step failed:', error);
    });
  }

  function watchStep(): void {
    releaseWatch();
    releaseWatch = live.watch(needsOf(quest, index), () => enqueue({ type: 'state' }));
  }

  async function process(signal: QuestSignal): Promise<void> {
    if (signal.type === 'state') stateQueued = false;
    if (done) return;
    const at = index;
    const step = quest.steps[at];
    if (signal.type === 'event' && signal.name === 'skill:noop') {
      const { action, reason } = signal.data;
      if (!step.noop?.includes(action as SkillNoopAction) || typeof reason !== 'string') return;
      note = NOOP_NOTES[action as SkillNoopAction][reason] ?? '';
      publish(view?.blocker ? 'blocked' : 'ready');
      return;
    }
    if (signal.type === 'event') publish('checking');
    const reading = await live.read(needsOf(quest, at));
    if (done || index !== at) return;
    if (!reading) {
      publish(view?.blocker ? 'blocked' : 'ready');
      return;
    }
    const verdict = step.check(signal, reading, memo);
    if (verdict.memo) memo = { ...memo, ...verdict.memo };
    if (verdict.done) {
      advance();
      return;
    }
    if (verdict.memo) options.onProgress(index, memo);
    // The step is waiting for the task to catch up with a reported change.
    if (verdict.retry) setTimeout(() => enqueue({ type: 'state' }), RECHECK_MS);
    view = step.view(reading, memo);
    publish(view.blocker ? 'blocked' : 'ready');
  }

  function advance(): void {
    note = '';
    view = null;
    index += 1;
    if (index < quest.steps.length) {
      options.onProgress(index, memo);
      watchStep();
      // A new step may already be satisfied (e.g. an undo with nothing to undo).
      enqueue({ type: 'state' });
      return;
    }
    finish();
    options.onComplete({ learned: !skippedPractice, memo });
  }

  function finish(): void {
    done = true;
    unsubscribe();
    releaseWatch();
  }

  const unsubscribe = options.events.subscribe((name, data) => enqueue({ type: 'event', name, data }));
  watchStep();
  enqueue({ type: 'state' });

  return {
    questId: quest.id,
    get stepIndex() {
      return index;
    },
    get memo() {
      return memo;
    },
    skip() {
      if (done) return;
      if (quest.steps[index].role === 'practice') skippedPractice = true;
      // Queued behind any reading in flight, so a late verdict can't advance twice.
      const at = index;
      queue = queue.then(() => {
        if (!done && index === at) advance();
      });
    },
    remember(patch) {
      if (done) return;
      memo = { ...memo, ...patch };
      options.onProgress(index, memo);
      enqueue({ type: 'state' });
    },
    dispose: finish
  };
}
