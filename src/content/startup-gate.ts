import {
  AUDIO_ENHANCEMENT_STATE_ATTRIBUTE,
  GOLD_DRAFTING_VERSION_ATTRIBUTE,
  L0_TIMING_STATUS_ATTRIBUTE,
  parseBabelRoute,
  readAudioEnhancementState,
  readGoldDraftingVersion,
  readL0TimingStatus,
  type AudioEnhancementState,
  type L0TimingStatus
} from '@nominy/babel-babel-runtime';
import type { ExtensionSettings } from '../core/settings';
import { createStartupGateDialog } from '../ui/startup-gate-dialog';
import { requestL0TimingReplay, type TimingState } from './l0-timing-listener';
import { BABEL_MOD_CONTROLLER_EVENT } from '../mod-platform/protocol';
import {
  NATIVE_AUTOMATION_FAILURE_ATTRIBUTE,
  NATIVE_AUTOMATION_FAILURE_EVENT,
  parseNativeAutomationFailure,
  type NativeAutomationFailure
} from '../ui/native-automation-failure';

const SESSION_ATTRIBUTE = 'data-babel-helper-native-session';
const SESSION_EVENT = 'babel-helper:native-session-change';
const ROUTE_EVENT = 'babel-helper:native-route-change';
const SELF_TEST_BRIDGE_PATH = 'dist/content/self-test-bridge.js';
const SELF_TEST_REQUEST_EVENT = 'babel-helper:self-test-request';
const SELF_TEST_RESULT_EVENT = 'babel-helper:self-test-result';
const SELF_TEST_CANCEL_EVENT = 'babel-helper:self-test-cancel';
const UPDATE_CHECK_MESSAGE = 'babel-helper:update-check';
const APPLY_UPDATE_MESSAGE = 'babel-helper:apply-update';
export const STARTUP_GATE_CONTINUED_PREFIX = 'babel-helper:startup-gate:continued:';
/** Bridge checks that finish only once Babel's players have their audio. */
const AUDIO_CHECK_IDS = ['playback', 'streaming-audio'];
const GOLD_MISSING = 'Gold Drafting did not report itself on this page: it is not installed, is turned off, ' +
  'or is older than version 0.3.10.';

export type SelfTestCheckStatus = 'pending' | 'pass' | 'fail' | 'skip';
export interface SelfTestCheck {
  id: string;
  title: string;
  status: SelfTestCheckStatus;
  detail: string;
  impact: string;
}
export interface SelfTestResult {
  requestId: string;
  reviewActionId: string;
  done: boolean;
  checks: SelfTestCheck[];
}

/** MAIN's native session publication for the current href (recovered-editor-bridge). */
export interface NativeSessionPublication {
  status: 'ready' | 'unmounted' | 'error';
  reviewActionId: string;
  readOnly: boolean | null;
  error: string;
}

export interface StartupGateSignals {
  transcriptionRoute: boolean;
  /** pathname + search; identifies the task only until a review action id is known. */
  routeKey: string;
  routeReviewActionId: string;
  session: NativeSessionPublication | null;
  /** Review action Helper's session features are active for; '' until activation. */
  helperSessionReviewActionId: string;
  documentComplete: boolean;
  goldVersion: string | null;
  timing: L0TimingStatus | null;
  audio: AudioEnhancementState | null;
}

export type UpdateCheckResult =
  | { ok: true; status: 'update_available' | 'no_update' | 'throttled'; installedVersion: string; availableVersion?: string }
  | { ok: false; error: string };

export type UpdateState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'checked'; result: UpdateCheckResult }
  | { state: 'applying'; error?: string };

export type StartupStepId = 'babel' | 'self-test' | 'timestamps' | 'denoising';
export type StartupStepStatus = 'waiting' | 'running' | 'pass' | 'fail' | 'skip';
export interface StartupStep {
  id: StartupStepId;
  title: string;
  status: StartupStepStatus;
  detail: string;
  impact: string;
  progress: { completed: number; total: number } | null;
}
export interface StartupFailure {
  id: string;
  title: string;
  detail: string;
  impact: string;
}
export interface StartupGateModel {
  phase: 'waiting' | 'failed';
  steps: StartupStep[];
  failures: StartupFailure[];
  update: UpdateState;
  helperVersion: string;
  goldVersion: string | null;
  copyStatus: string;
}

export interface StartupGateActions {
  continueTask(): void;
  applyUpdate(): void;
  reloadPage(): void;
  copyDiagnostics(): void;
}
export interface StartupGateView {
  show(model: StartupGateModel): void;
  hide(): void;
  dispose(): void;
}
export interface SelfTestPort {
  start(
    request: { reviewActionId: string; features: { audioEnhancement: boolean } },
    onResult: (result: SelfTestResult) => void,
    onError: (message: string) => void
  ): () => void;
}

type GateSettings = Pick<ExtensionSettings, 'startupCheck' | 'features'>;

export interface StartupGateDeps {
  getSettings(): GateSettings;
  readSignals(): StartupGateSignals;
  /** Calls onChange for every native/Gold/route signal change; returns its release. */
  subscribe(onChange: () => void): () => void;
  helperVersion: string;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  selfTest: SelfTestPort;
  checkForUpdate(): Promise<UpdateCheckResult>;
  applyUpdate(): Promise<void>;
  requestTimingReplay(status: L0TimingStatus): void;
  copyText(text: string): Promise<void>;
  reloadPage(): void;
  createView(actions: StartupGateActions): StartupGateView;
  /**
   * Reports every Helper automation failure (either world), including ones reported before
   * this call; returns its release.
   */
  watchAutomationFailures(onFailure: (failure: NativeAutomationFailure) => void): () => void;
}

interface GateRun {
  routeKey: string;
  reviewActionId: string;
  selfTest: { result: SelfTestResult | null; error: string; cancel: (() => void) | null } | null;
  replayRequested: boolean;
  update: UpdateState;
  copyStatus: string;
  closed: boolean;
  automationFailures: NativeAutomationFailure[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function step(
  id: StartupStepId, title: string, status: StartupStepStatus, detail: string,
  impact = '', progress: StartupStep['progress'] = null
): StartupStep {
  return { id, title, status, detail, impact, progress };
}

function automationStopped(run: GateRun): string {
  return run.automationFailures.map(failure => `${failure.feature}: ${failure.reason}`).join('; ');
}

function babelStep(signals: StartupGateSignals, run: GateRun, settings: GateSettings): StartupStep {
  const title = 'Babel task & audio';
  const session = signals.session;
  if (session?.status === 'error') {
    return step('babel', title, 'fail',
      `Helper could not read Babel's task: ${session.error || 'Babel reported no details.'}`,
      'Helper features stay off for this task.');
  }
  const stopped = run.automationFailures.length ? automationStopped(run) : '';
  if (session?.status !== 'ready') {
    return stopped
      ? step('babel', title, 'fail', `Helper stopped before Babel's task finished loading (${stopped}).`,
        'Helper features stay off for this task.')
      : step('babel', title, 'running', 'Waiting for Babel to load the task…');
  }
  const selfTest = run.selfTest;
  if (settings.startupCheck.selfTest && !selfTest) {
    return stopped
      ? step('babel', title, 'fail', `Helper did not attach to the task because its automation stopped (${stopped}).`,
        'Helper features stay off for this task.')
      : step('babel', title, 'running', 'Task loaded. Waiting for Helper to attach to the task…');
  }
  if (settings.startupCheck.selfTest && selfTest && !selfTest.error && !selfTest.result?.done) {
    const audio = (selfTest.result?.checks ?? []).filter(check => AUDIO_CHECK_IDS.includes(check.id));
    if (!audio.length || audio.some(check => check.status === 'pending')) {
      return step('babel', title, 'running', 'Task loaded. Waiting for Babel audio…');
    }
  }
  return step('babel', title, 'pass', settings.startupCheck.selfTest ? 'Task and audio loaded.' : 'Task loaded.');
}

function selfTestStep(run: GateRun, settings: GateSettings): StartupStep {
  const title = 'Self-test';
  if (!settings.startupCheck.selfTest) return step('self-test', title, 'skip', 'Turned off in Helper settings.');
  const selfTest = run.selfTest;
  if (!selfTest) {
    return run.automationFailures.length
      ? step('self-test', title, 'fail', `The self-test needs Helper attached to the task, but Helper stopped (${automationStopped(run)}).`,
        'Helper could not verify its editing, playback and listening integrations.')
      : step('self-test', title, 'waiting', 'Starts once Helper has attached to the task.');
  }
  if (selfTest.error) {
    return step('self-test', title, 'fail', `Helper's self-test could not run: ${selfTest.error}`,
      'Helper could not verify its editing, playback and listening integrations.');
  }
  const result = selfTest.result;
  if (!result) return step('self-test', title, 'running', 'Starting…');
  const total = result.checks.length;
  const finished = result.checks.filter(check => check.status !== 'pending');
  const failed = result.checks.filter(check => check.status === 'fail').length;
  if (!result.done) {
    const pending = result.checks.filter(check => check.status === 'pending').map(check => check.title);
    return step('self-test', title, 'running',
      pending.length ? `Checking ${pending.join(', ')}…` : 'Finishing…', '', { completed: finished.length, total });
  }
  if (failed) return step('self-test', title, 'fail', `${failed} of ${total} checks failed.`, '', { completed: total, total });
  const skipped = result.checks.filter(check => check.status === 'skip').length;
  return step('self-test', title, 'pass',
    `${total - skipped} checks passed${skipped ? `, ${skipped} not applicable` : ''}.`, '', { completed: total, total });
}

function timestampsStep(signals: StartupGateSignals, run: GateRun, settings: GateSettings): StartupStep {
  const title = 'Timestamps';
  if (!settings.startupCheck.waitForTimestamps) return step('timestamps', title, 'skip', 'Not waiting for timestamps (Helper settings).');
  const impact = 'Timestamp-based Helper features (word-timed cursor, smart split) are unavailable for this task.';
  if (!signals.goldVersion) {
    return signals.documentComplete
      ? step('timestamps', title, 'fail', `Gold Drafting creates word timestamps. ${GOLD_MISSING}`, impact)
      : step('timestamps', title, 'waiting', 'Waiting for Gold Drafting…');
  }
  const timing = signals.timing;
  if (!run.reviewActionId || !timing || timing.reviewActionId !== run.reviewActionId) {
    return step('timestamps', title, 'waiting', 'Waiting for Gold Drafting to start timestamps…');
  }
  switch (timing.status) {
    case 'preparing':
      return step('timestamps', title, 'running', 'Gold Drafting is preparing the task audio…');
    case 'queued':
      return step('timestamps', title, 'running', timing.position === undefined
        ? 'Waiting in Gold Drafting\'s queue…'
        : `Waiting in Gold Drafting's queue (position ${timing.position}).`);
    case 'retrying':
      return step('timestamps', title, 'running', 'Gold Drafting is retrying timestamp creation…');
    case 'running': {
      const progress = timing.progress;
      const lane = progress?.lane ? ` · ${progress.lane}` : '';
      const counts = progress && progress.completed !== undefined && progress.total ? { completed: progress.completed, total: progress.total } : null;
      return step('timestamps', title, 'running', `Creating timestamps${progress ? `: ${progress.phase}${lane}` : '…'}`, '', counts);
    }
    case 'available':
      return step('timestamps', title, 'pass', 'Timestamps ready.');
    case 'unavailable':
      return step('timestamps', title, 'fail', timing.error || 'Gold Drafting reported timestamps as unavailable.', impact);
  }
}

const AUDIO_PHASE_LABELS: Record<string, string> = {
  queued: 'Queued', uploading: 'Uploading Original audio', 'cache-lookup': 'Checking cache', 'cache-hit': 'Using cached result',
  'loading-model': 'Loading model', enhancing: 'Denoising', encoding: 'Encoding', transferring: 'Transferring'
};

function denoisingStep(signals: StartupGateSignals, run: GateRun, settings: GateSettings): StartupStep {
  const title = 'Denoising';
  if (!settings.startupCheck.waitForDenoising) return step('denoising', title, 'skip', 'Not waiting for denoising (Helper settings).');
  if (!settings.features.audioEnhancement) return step('denoising', title, 'skip', 'ZipEnhancer is turned off in Helper features.');
  const impact = 'Denoised audio is unavailable; Babel keeps playing Original audio.';
  if (!signals.goldVersion) {
    return signals.documentComplete
      ? step('denoising', title, 'fail', `ZipEnhancer runs through Gold Drafting. ${GOLD_MISSING}`, impact)
      : step('denoising', title, 'waiting', 'Waiting for Gold Drafting…');
  }
  const audio = signals.audio;
  if (!run.reviewActionId || !audio || audio.taskId !== run.reviewActionId) {
    return step('denoising', title, 'waiting', 'Waiting for Babel audio…');
  }
  if (audio.status === 'error') {
    return step('denoising', title, 'fail', audio.message || 'ZipEnhancer stopped without reporting a reason.', impact);
  }
  if (audio.status === 'ready' && audio.strength === audio.desiredStrength && audio.desiredStrength > 0) {
    return step('denoising', title, 'pass', `Denoised audio selected (${audio.strength}% Enhanced).`);
  }
  if (audio.status === 'idle') return step('denoising', title, 'running', 'Starting ZipEnhancer…');
  if (audio.status === 'switching') return step('denoising', title, 'running', 'Switching to denoised audio…');
  const progress = audio.progress;
  if (audio.status === 'processing' && progress) {
    const label = `${AUDIO_PHASE_LABELS[progress.phase] ?? progress.phase} · track ${progress.trackIndex + 1} of ${progress.trackCount}`;
    return step('denoising', title, 'running', label, '',
      progress.totalChunks > 0 ? { completed: progress.completedChunks, total: progress.totalChunks } : null);
  }
  return step('denoising', title, 'running', audio.message || 'Preparing denoised audio…');
}

function buildModel(signals: StartupGateSignals, run: GateRun, settings: GateSettings, helperVersion: string): StartupGateModel {
  const steps = [
    babelStep(signals, run, settings),
    selfTestStep(run, settings),
    timestampsStep(signals, run, settings),
    denoisingStep(signals, run, settings)
  ];
  const failures: StartupFailure[] = run.automationFailures.map(failure => ({
    id: 'helper-runtime', title: failure.feature, detail: failure.reason,
    impact: `Helper's ${failure.feature} automation is stopped on this page; it stays off until the page is reloaded.`
  }));
  for (const item of steps) {
    if (item.status !== 'fail') continue;
    if (item.id === 'self-test' && run.selfTest?.result) {
      for (const check of run.selfTest.result.checks) {
        if (check.status === 'fail') failures.push({ id: check.id, title: check.title, detail: check.detail, impact: check.impact });
      }
    } else {
      failures.push({ id: item.id, title: item.title, detail: item.detail, impact: item.impact });
    }
  }
  // Live bridge failures are reported as they arrive, before the whole run is done.
  if (steps[1].status === 'running' && run.selfTest?.result) {
    for (const check of run.selfTest.result.checks) {
      if (check.status === 'fail') failures.push({ id: check.id, title: check.title, detail: check.detail, impact: check.impact });
    }
  }
  return {
    phase: failures.length ? 'failed' : 'waiting',
    steps,
    failures,
    update: run.update,
    helperVersion,
    goldVersion: signals.goldVersion,
    copyStatus: run.copyStatus
  };
}

/** Gate-owned POST checks plus the bridge's; no transcript or audio content. */
function buildDiagnostics(signals: StartupGateSignals, run: GateRun, settings: GateSettings, model: StartupGateModel) {
  const update = run.update.state === 'checked' ? run.update.result : null;
  const helperCheck = update?.ok && update.status === 'update_available'
    ? { status: 'fail', detail: `Helper ${update.availableVersion || 'update'} is available; ${update.installedVersion} is installed.` }
    : { status: 'pass', detail: update ? (update.ok ? `Update check: ${update.status}.` : `Update check failed: ${update.error}`) : 'Update check not run.' };
  const goldStep = model.steps.find(item => item.id === 'timestamps');
  const gate = [
    { id: 'helper-version', title: 'Helper version', ...helperCheck, impact: '' },
    {
      id: 'gold-drafting', title: 'Gold Drafting',
      status: signals.goldVersion ? 'pass' : signals.documentComplete ? 'fail' : 'pending',
      detail: signals.goldVersion ? `Gold Drafting ${signals.goldVersion} is active.` : signals.documentComplete ? GOLD_MISSING : 'Waiting for Gold Drafting.',
      impact: signals.goldVersion ? '' : 'Word timestamps and ZipEnhancer are unavailable.'
    },
    ...model.steps.filter(item => item.id === 'timestamps' || item.id === 'denoising')
      .map(item => ({ id: item.id, title: item.title, status: item.status === 'waiting' || item.status === 'running' ? 'pending' : item.status,
        detail: item.detail, impact: item.impact }))
  ];
  const timing = signals.timing?.reviewActionId === run.reviewActionId ? signals.timing : null;
  const audio = signals.audio?.taskId === run.reviewActionId ? signals.audio : null;
  return {
    generatedAt: new Date().toISOString(),
    helperVersion: model.helperVersion,
    goldDraftingVersion: signals.goldVersion,
    reviewActionId: run.reviewActionId || null,
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    settings: { startupCheck: settings.startupCheck, audioEnhancement: settings.features.audioEnhancement },
    session: signals.session && { status: signals.session.status, readOnly: signals.session.readOnly, error: signals.session.error },
    steps: model.steps.map(({ id, status, detail }) => ({ id, status, detail })),
    checks: [...gate, ...model.failures.filter(failure => failure.id === 'helper-runtime').map(failure => ({ ...failure, status: 'fail' })),
      ...(run.selfTest?.result?.checks ?? [])],
    selfTestError: run.selfTest?.error || null,
    timing: timing && { status: timing.status, mode: timing.mode, revision: timing.revision, position: timing.position,
      progress: timing.progress, error: timing.error },
    audio: audio && { status: audio.status, strength: audio.strength, desiredStrength: audio.desiredStrength,
      model: audio.model, message: audio.message, progress: audio.progress },
    update: run.update
  };
}

/**
 * Keeps a new editable transcription task covered until Babel, the self-test, Gold's timestamps
 * and ZipEnhancer report ready. Every state comes from native/Gold publications and their events.
 */
export interface StartupGate {
  start(): void;
  /** Settings changed; re-evaluate against the current task. */
  refresh(): void;
  dispose(): void;
}

export function createStartupGateController(deps: StartupGateDeps): StartupGate {
  let started = false;
  let disposed = false;
  let scheduled = false;
  let release: (() => void) | null = null;
  let releaseFailures: (() => void) | null = null;
  // Failures reported while no task run exists are page-scoped (MAIN boundaries at document_start,
  // Helper startup) and apply to every task on this page; run failures stay with that task.
  const pageFailures: NativeAutomationFailure[] = [];
  let run: GateRun | null = null;
  let open = false;
  // Tasks completed or continued in this page; continued ones also persist for the tab.
  const finished = new Set<string>();
  const actions: StartupGateActions = { continueTask, applyUpdate, reloadPage: () => deps.reloadPage(), copyDiagnostics };
  const view = deps.createView(actions);

  function schedule(): void {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      evaluate();
    });
  }

  function continued(reviewActionId: string): boolean {
    if (!reviewActionId) return false;
    if (finished.has(reviewActionId)) return true;
    try {
      return deps.storage?.getItem(STARTUP_GATE_CONTINUED_PREFIX + reviewActionId) === '1';
    } catch {
      return false;
    }
  }

  function cancelSelfTest(target: GateRun): void {
    target.selfTest?.cancel?.();
    if (target.selfTest) target.selfTest.cancel = null;
  }

  function endRun(): void {
    if (run) cancelSelfTest(run);
    run = null;
  }

  function hide(): void {
    if (!open) return;
    open = false;
    view.hide();
  }

  function startSelfTest(target: GateRun, reviewActionId: string, settings: GateSettings): void {
    const selfTest: NonNullable<GateRun['selfTest']> = { result: null, error: '', cancel: null };
    target.selfTest = selfTest;
    const current = () => run === target && target.selfTest === selfTest && !disposed;
    selfTest.cancel = deps.selfTest.start(
      { reviewActionId, features: { audioEnhancement: settings.features.audioEnhancement } },
      result => {
        if (!current() || result.reviewActionId !== reviewActionId) return;
        selfTest.result = result;
        if (result.done) selfTest.cancel = null;
        schedule();
      },
      message => {
        if (!current()) return;
        selfTest.error = message;
        selfTest.cancel = null;
        schedule();
      }
    );
  }

  function checkForUpdate(target: GateRun): void {
    target.update = { state: 'checking' };
    void deps.checkForUpdate().then(
      result => result,
      (error: unknown): UpdateCheckResult => ({ ok: false, error: errorMessage(error) })
    ).then(result => {
      if (run !== target || target.update.state !== 'checking') return;
      target.update = { state: 'checked', result };
      schedule();
    });
  }

  function evaluate(): void {
    if (disposed || !started) return;
    const settings = deps.getSettings();
    const signals = deps.readSignals();
    if (!settings.startupCheck.enabled || !signals.transcriptionRoute) {
      endRun();
      hide();
      return;
    }
    const session = signals.session?.status === 'ready' ? signals.session : null;
    const identity = session?.reviewActionId || signals.routeReviewActionId;
    if (run && (run.reviewActionId ? Boolean(identity) && identity !== run.reviewActionId : signals.routeKey !== run.routeKey)) {
      endRun();
    }
    if (!run) {
      run = { routeKey: signals.routeKey, reviewActionId: identity, selfTest: null, replayRequested: false,
        update: { state: 'idle' }, copyStatus: '', closed: false, automationFailures: [...pageFailures] };
    } else if (!run.reviewActionId && identity) {
      run.reviewActionId = identity;
    }
    const target = run;
    if (!target.closed && (continued(target.reviewActionId) || session?.readOnly === true)) target.closed = true;
    if (target.closed) {
      cancelSelfTest(target);
      hide();
      return;
    }
    // The bridge checks Helper's own bridges, so it runs once Helper's session features (and,
    // when enabled, ZipEnhancer's native audio bridge) are attached to this task.
    if (settings.startupCheck.selfTest && session && !target.selfTest &&
        signals.helperSessionReviewActionId === session.reviewActionId &&
        (!settings.features.audioEnhancement || signals.audio?.taskId === session.reviewActionId)) {
      startSelfTest(target, session.reviewActionId, settings);
    } else if (!settings.startupCheck.selfTest && target.selfTest) {
      cancelSelfTest(target);
      target.selfTest = null;
    }
    const timing = signals.timing;
    if (!target.replayRequested && timing?.status === 'available' && target.reviewActionId &&
        timing.reviewActionId === target.reviewActionId) {
      target.replayRequested = true;
      deps.requestTimingReplay(timing);
    }
    const model = buildModel(signals, target, settings, deps.helperVersion);
    if (model.steps.every(item => item.status === 'pass' || item.status === 'skip')) {
      target.closed = true;
      finished.add(target.reviewActionId);
      cancelSelfTest(target);
      hide();
      return;
    }
    if (model.phase === 'failed' && target.update.state === 'idle') {
      checkForUpdate(target);
      model.update = target.update;
    }
    open = true;
    view.show(model);
  }

  function continueTask(): void {
    const target = run;
    if (!target) return;
    target.closed = true;
    if (target.reviewActionId) {
      finished.add(target.reviewActionId);
      try {
        deps.storage?.setItem(STARTUP_GATE_CONTINUED_PREFIX + target.reviewActionId, '1');
      } catch {
        // This page still remembers the choice when tab storage is unavailable.
      }
    }
    cancelSelfTest(target);
    hide();
  }

  function applyUpdate(): void {
    const target = run;
    if (!target) return;
    target.update = { state: 'applying' };
    schedule();
    void deps.applyUpdate().catch((error: unknown) => {
      if (run !== target || target.update.state !== 'applying') return;
      target.update = { state: 'applying', error: errorMessage(error) };
      schedule();
    });
  }

  function copyDiagnostics(): void {
    const target = run;
    if (!target) return;
    const settings = deps.getSettings();
    const signals = deps.readSignals();
    const diagnostics = buildDiagnostics(signals, target, settings, buildModel(signals, target, settings, deps.helperVersion));
    void deps.copyText(JSON.stringify(diagnostics, null, 2)).then(
      () => { target.copyStatus = 'Diagnostics copied.'; },
      (error: unknown) => { target.copyStatus = `Could not copy diagnostics: ${errorMessage(error)}`; }
    ).then(() => {
      if (run === target) schedule();
    });
  }

  return {
    start(): void {
      if (started || disposed) return;
      started = true;
      release = deps.subscribe(schedule);
      releaseFailures = deps.watchAutomationFailures(failure => {
        if (disposed) return;
        const target = run;
        const failures = target ? target.automationFailures : pageFailures;
        if (target?.closed || failures.some(item => item.feature === failure.feature && item.reason === failure.reason)) return;
        failures.push(failure);
        schedule();
      });
      evaluate();
    },
    refresh: schedule,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      release?.();
      release = null;
      releaseFailures?.();
      releaseFailures = null;
      endRun();
      open = false;
      view.dispose();
    }
  };
}

function parseSessionPublication(raw: string | null, href: string): NativeSessionPublication | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const { href: publishedHref, status, reviewActionId, readOnly, error } = value as Record<string, unknown>;
    if (publishedHref !== href || (status !== 'ready' && status !== 'unmounted' && status !== 'error')) return null;
    return {
      status,
      reviewActionId: typeof reviewActionId === 'string' ? reviewActionId : '',
      readOnly: typeof readOnly === 'boolean' ? readOnly : null,
      error: typeof error === 'string' ? error : ''
    };
  } catch {
    return null;
  }
}

function parseSelfTestResult(raw: unknown): SelfTestResult | null {
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { requestId, reviewActionId, done, checks: rawChecks } = value as Record<string, unknown>;
  if (typeof requestId !== 'string' || typeof reviewActionId !== 'string' ||
      typeof done !== 'boolean' || !Array.isArray(rawChecks)) return null;
  const checks: SelfTestCheck[] = [];
  for (const item of rawChecks as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const { id, title, status, detail, impact } = item as Record<string, unknown>;
    if (typeof id !== 'string' || typeof title !== 'string' || typeof detail !== 'string' || typeof impact !== 'string' ||
        (status !== 'pending' && status !== 'pass' && status !== 'fail' && status !== 'skip')) return null;
    checks.push({ id, title, status, detail, impact });
  }
  return { requestId, reviewActionId, done, checks };
}

type ChromeRuntime = {
  getURL(path: string): string;
  getManifest(): { version?: string };
  sendMessage(message: unknown): Promise<unknown>;
};

function getChromeRuntime(): ChromeRuntime | null {
  const runtime = (globalThis as { chrome?: { runtime?: Partial<ChromeRuntime> } }).chrome?.runtime;
  return runtime && typeof runtime.getURL === 'function' && typeof runtime.sendMessage === 'function' &&
    typeof runtime.getManifest === 'function' ? runtime as ChromeRuntime : null;
}

function parseUpdateResponse(response: unknown): UpdateCheckResult {
  if (response && typeof response === 'object') {
    const { ok, status, installedVersion, availableVersion, error } = response as Record<string, unknown>;
    if (ok === true && (status === 'update_available' || status === 'no_update' || status === 'throttled') &&
        typeof installedVersion === 'string') {
      return { ok: true, status, installedVersion,
        ...(typeof availableVersion === 'string' ? { availableVersion } : {}) };
    }
    if (ok === false && typeof error === 'string') return { ok: false, error };
  }
  return { ok: false, error: 'Helper\'s background did not answer the update check.' };
}

/** preparePlayback reads playback through Helper's own site service, which injects its bridge. */
function createSelfTestPort(runtime: ChromeRuntime | null, preparePlayback: () => Promise<unknown>): SelfTestPort {
  let injection: Promise<void> | null = null;
  function inject(): Promise<void> {
    if (injection) return injection;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    injection = promise;
    promise.catch(() => { injection = null; });
    if (!runtime) {
      reject(new Error('Helper cannot load its self-test script.'));
      return promise;
    }
    const script = document.createElement('script');
    script.src = runtime.getURL(SELF_TEST_BRIDGE_PATH);
    script.setAttribute('data-babel-helper-self-test-bridge', 'true');
    script.async = false;
    script.onload = () => { script.remove(); resolve(); };
    script.onerror = () => { script.remove(); reject(new Error('Helper\'s self-test script failed to load.')); };
    (document.documentElement || document.head).appendChild(script);
    return promise;
  }
  return {
    start(request, onResult, onError) {
      const requestId = `startup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      let active = true;
      let requested = false;
      const handleResult = (event: Event) => {
        const detail = (event as CustomEvent<unknown>).detail;
        const result = parseSelfTestResult(detail);
        if (!active) return;
        if (!result) {
          // A result for this request that does not match the contract is a failure, not silence.
          if (typeof detail === 'string' && detail.includes(requestId)) {
            stop(false);
            onError('The self-test sent a result this Helper version cannot read.');
          }
          return;
        }
        if (result.requestId !== requestId) return;
        if (result.done) stop(false);
        onResult(result);
      };
      function stop(cancel: boolean): void {
        if (!active) return;
        active = false;
        window.removeEventListener(SELF_TEST_RESULT_EVENT, handleResult);
        if (cancel && requested) {
          window.dispatchEvent(new CustomEvent(SELF_TEST_CANCEL_EVENT, { detail: JSON.stringify({ requestId }) }));
        }
      }
      window.addEventListener(SELF_TEST_RESULT_EVENT, handleResult);
      void Promise.all([inject(), preparePlayback()]).then(() => {
        if (!active) return;
        requested = true;
        window.dispatchEvent(new CustomEvent(SELF_TEST_REQUEST_EVENT, {
          detail: JSON.stringify({ requestId, reviewActionId: request.reviewActionId, features: request.features })
        }));
      }, (error: unknown) => {
        if (!active) return;
        stop(false);
        onError(errorMessage(error));
      });
      return () => stop(true);
    }
  };
}

function readSessionStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

type NavigationTarget = { navigation?: EventTarget };

/** Production gate: page publications, chrome runtime messaging and the modal dialog. */
export function createStartupGate(options: {
  getSettings(): GateSettings;
  timingState: TimingState;
  /** Review action Helper's session features are active for, or ''. */
  readHelperSessionReviewActionId(): string;
  preparePlayback(): Promise<unknown>;
}): StartupGate {
  const runtime = getChromeRuntime();
  return createStartupGateController({
    getSettings: options.getSettings,
    readSignals() {
      const route = parseBabelRoute(window.location.href);
      return {
        transcriptionRoute: route.isTranscriptionRoute,
        routeKey: `${window.location.pathname}${window.location.search}`,
        routeReviewActionId: route.reviewActionId,
        session: parseSessionPublication(document.documentElement.getAttribute(SESSION_ATTRIBUTE), window.location.href),
        helperSessionReviewActionId: options.readHelperSessionReviewActionId(),
        documentComplete: document.readyState === 'complete',
        goldVersion: readGoldDraftingVersion(document),
        timing: readL0TimingStatus(document),
        audio: readAudioEnhancementState(document)
      };
    },
    subscribe(onChange) {
      const observer = new MutationObserver(onChange);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: [
        SESSION_ATTRIBUTE, L0_TIMING_STATUS_ATTRIBUTE, GOLD_DRAFTING_VERSION_ATTRIBUTE, AUDIO_ENHANCEMENT_STATE_ATTRIBUTE
      ] });
      const windowEvents = [SESSION_EVENT, ROUTE_EVENT, BABEL_MOD_CONTROLLER_EVENT, 'popstate', 'hashchange', 'pageshow'];
      for (const type of windowEvents) window.addEventListener(type, onChange, true);
      document.addEventListener('readystatechange', onChange);
      const navigation = (window as NavigationTarget).navigation;
      navigation?.addEventListener('currententrychange', onChange);
      return () => {
        observer.disconnect();
        for (const type of windowEvents) window.removeEventListener(type, onChange, true);
        document.removeEventListener('readystatechange', onChange);
        navigation?.removeEventListener('currententrychange', onChange);
      };
    },
    helperVersion: runtime?.getManifest().version ?? '',
    storage: readSessionStorage(),
    selfTest: createSelfTestPort(runtime, options.preparePlayback),
    async checkForUpdate() {
      if (!runtime) return { ok: false, error: 'Helper\'s extension context is unavailable; reload the page.' };
      return parseUpdateResponse(await runtime.sendMessage({ type: UPDATE_CHECK_MESSAGE }));
    },
    async applyUpdate() {
      if (!runtime) throw new Error('Helper\'s extension context is unavailable; reload the page.');
      await runtime.sendMessage({ type: APPLY_UPDATE_MESSAGE });
    },
    requestTimingReplay(status) {
      requestL0TimingReplay(options.timingState, status, window);
    },
    copyText: text => navigator.clipboard.writeText(text),
    reloadPage: () => window.location.reload(),
    createView: actions => createStartupGateDialog(document, actions),
    watchAutomationFailures(onFailure) {
      document.querySelectorAll(`[${NATIVE_AUTOMATION_FAILURE_ATTRIBUTE}]`).forEach(toast => {
        const failure = parseNativeAutomationFailure(toast.getAttribute(NATIVE_AUTOMATION_FAILURE_ATTRIBUTE));
        if (failure) onFailure(failure);
      });
      const listener = (event: Event) => {
        const failure = parseNativeAutomationFailure((event as CustomEvent<unknown>).detail);
        if (failure) onFailure(failure);
      };
      window.addEventListener(NATIVE_AUTOMATION_FAILURE_EVENT, listener);
      return () => window.removeEventListener(NATIVE_AUTOMATION_FAILURE_EVENT, listener);
    }
  });
}
