import { errorMessage } from '../core/error-message';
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
import { CORE_COMPAT_GROUP, SUBSYSTEM_COMPAT, selectCompatChecks, type CompatCheckRequest, type CompatRoute } from '../core/compat';
import { availableEditorMode, type EditorMode } from '../core/editor-mode';
import { audioEnhancementOverallFraction } from '../core/overall-progress';
import { FEATURE_REGISTRATIONS } from '../features/registry';
import { createStartupGateDialog } from '../ui/startup-gate-dialog';
import { createLoadingScreenView, type LoadingScreenView } from './loading-screen-view';
import { createLoadingTipsSource } from './loading-tips-source';
import { requestL0TimingReplay, type TimingState } from './l0-timing-listener';
import { playReadyChime } from './ready-chime';
import { BABEL_MOD_CONTROLLER_EVENT } from '../mod-platform/protocol';
import { SELF_TEST_EVENTS } from '../core/window-bridge';
import { createBridgeScriptLoader } from '../services/bridge-script-loader';
import {
  NATIVE_AUTOMATION_FAILURE_EVENT,
  parseNativeAutomationFailure,
  readCompatibilityFailures,
  type NativeAutomationFailure
} from '../ui/native-automation-failure';
import { createCommunityHealthRecord, saveCommunityHealthRecord } from '../community/health';
import {
  NATIVE_ROUTE_EVENT, NATIVE_SESSION_ATTRIBUTE, NATIVE_SESSION_EVENT, parseNativeSessionPublication, type NativeSessionPublication
} from '../core/native-session';
import { HELPER_DIAGNOSTICS_MESSAGE, nameCode, thrownCode, type DiagnosticCheck, type DiagnosticsRequest } from '../core/helper-diagnostics';

const SELF_TEST_BRIDGE_PATH = 'dist/content/self-test-bridge.js';
const UPDATE_CHECK_MESSAGE = 'babel-helper:update-check';
const APPLY_UPDATE_MESSAGE = 'babel-helper:apply-update';
/** Bridge checks that finish only once Babel's players have their audio. */
const AUDIO_CHECK_IDS = ['playback', 'streaming-audio'];
const GOLD_MISSING = 'Gold Drafting isn’t running. Install or turn on Gold Drafting 0.3.10 or newer.';
const RUNTIME_FAILURE_DETAIL = 'Reload the page. If it keeps happening, update Helper.';

export type SelfTestCheckStatus = 'pending' | 'pass' | 'fail' | 'skip';
export interface SelfTestCheck {
  id: string;
  /** Feature (or Helper core) the check belongs to. */
  group: string;
  title: string;
  status: SelfTestCheckStatus;
  detail: string;
  impact: string;
  /** Technical detail for copied diagnostics only. */
  debug?: string;
}
export interface SelfTestResult {
  requestId: string;
  reviewActionId: string;
  done: boolean;
  checks: SelfTestCheck[];
}

export interface StartupGateSignals {
  /**
   * Kind of Babel page: a task or a review page (both held while checks run, except a page Babel
   * blocks editing on), or neither.
   */
  route: CompatRoute | null;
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
  /** Per-feature check states, in request order (self-check step only). */
  items?: StartupStepItem[];
}
export interface StartupStepItem {
  title: string;
  status: SelfTestCheckStatus;
}
export interface StartupFailure {
  id: string;
  title: string;
  detail: string;
  impact: string;
}
/**
 * The one loading indicator: progress of getting the whole task ready (every step that runs,
 * finished ones full), with what the step furthest from done is doing now.
 */
export interface StartupLoading {
  title: string;
  detail: string;
  /** Whole-task progress in percent points: completed of total (100 per step). */
  progress: { completed: number; total: number };
}
export interface StartupGateModel {
  phase: 'waiting' | 'failed';
  steps: StartupStep[];
  loading: StartupLoading | null;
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
export interface SelfTestRequest {
  reviewActionId: string;
  mode: EditorMode;
  route: CompatRoute;
  checks: CompatCheckRequest[];
}
export interface SelfTestPort {
  start(
    request: SelfTestRequest,
    onResult: (result: SelfTestResult) => void,
    onError: (message: string) => void
  ): () => void;
}

type GateSettings = Pick<ExtensionSettings, 'startupCheck' | 'features' | 'editorMode' | 'websiteAppearance'>;

export interface StartupGateDeps {
  getSettings(): GateSettings;
  readSignals(): StartupGateSignals;
  /** Calls onChange for every native/Gold/route signal change; returns its release. */
  subscribe(onChange: () => void): () => void;
  helperVersion: string;
  selfTest: SelfTestPort;
  /** Compatibility checks for the enabled features in this editor mode and route. */
  selectChecks(settings: GateSettings, route: CompatRoute, readOnly: boolean): CompatCheckRequest[];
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
  /** Keeps a task's finished checks for the Community Center's Health section. */
  recordChecks(result: { reviewActionId: string; checks: SelfTestCheck[] }): void;
  /**
   * Sends one entry's failed checks as an anonymous report (ids and reason codes only); called
   * once per entry, only with `features.sendDiagnostics` on.
   */
  reportDiagnostics(request: DiagnosticsRequest): void;
  /** The dialog was shown or hidden; Helper's in-task guides stay out of its way. */
  onOpenChange?(open: boolean): void;
  /**
   * The task finished loading while Helper's loading screen was holding it, and the editor is
   * now open (not called when the user continued past it or a check failed).
   */
  onReady?(): void;
}

interface GateRun {
  routeKey: string;
  route: CompatRoute;
  reviewActionId: string;
  selfTest: { result: SelfTestResult | null; error: string; cancel: (() => void) | null } | null;
  replayRequested: boolean;
  update: UpdateState;
  copyStatus: string;
  closed: boolean;
  /** Babel's editor showed this run's task; its next unmount ends the entry. */
  entered: boolean;
  /** The previous entry's editor closed on this URL (Babel's project page); nothing is held until it reopens. */
  awaitingReentry: boolean;
  automationFailures: NativeAutomationFailure[];
  /** Highest whole-task progress shown this visit; the dialog's one bar never goes back. */
  loadingPeak: number;
  /** Failed checks as anonymous report entries, from the latest evaluation. */
  diagnostics: DiagnosticsRequest | null;
  /** This entry's failures were sent as a report. */
  reported: boolean;
}

function step(
  id: StartupStepId, title: string, status: StartupStepStatus, detail: string,
  impact = '', progress: StartupStep['progress'] = null
): StartupStep {
  return { id, title, status, detail, impact, progress };
}

function babelStep(signals: StartupGateSignals, run: GateRun): StartupStep {
  const title = 'Task and audio';
  const session = signals.session;
  const off = 'Helper stays off for this task.';
  if (session?.status === 'error') {
    return step('babel', title, 'fail', 'Helper couldn’t read this task.', off);
  }
  const stopped = run.automationFailures.length > 0;
  if (session?.status !== 'ready') {
    return stopped
      ? step('babel', title, 'fail', 'Helper stopped before the task loaded.', off)
      : step('babel', title, 'running', 'Loading the task…');
  }
  const selfTest = run.selfTest;
  if (!selfTest) {
    return stopped
      ? step('babel', title, 'fail', 'Helper couldn’t connect to the task.', off)
      : step('babel', title, 'running', 'Connecting to the task…');
  }
  if (!selfTest.error && !selfTest.result?.done) {
    const audio = (selfTest.result?.checks ?? []).filter(check => AUDIO_CHECK_IDS.includes(check.id));
    if (!audio.length) return step('babel', title, 'running', 'Checking the task…');
    if (audio.some(check => check.status === 'pending')) return step('babel', title, 'running', 'Loading audio…');
  }
  return step('babel', title, 'pass', 'Task and audio loaded.');
}

/** One row per feature: failed if any of its checks failed, pending while any runs, skipped if all skipped. */
function featureItems(checks: SelfTestCheck[]): StartupStepItem[] {
  const groups = new Map<string, SelfTestCheck[]>();
  for (const check of checks) groups.set(check.group, [...(groups.get(check.group) ?? []), check]);
  return [...groups].map(([title, items]) => ({
    title,
    status: items.some(item => item.status === 'fail') ? 'fail'
      : items.some(item => item.status === 'pending') ? 'pending'
        : items.every(item => item.status === 'skip') ? 'skip' : 'pass'
  }));
}

function selfTestStep(run: GateRun): StartupStep {
  const title = 'Features';
  const impact = 'Editing, playback and shortcuts may not work.';
  const selfTest = run.selfTest;
  if (!selfTest) {
    return run.automationFailures.length
      ? step('self-test', title, 'fail', 'Couldn’t check because Helper stopped.', impact)
      : step('self-test', title, 'waiting', 'Waiting for the task…');
  }
  if (selfTest.error) {
    return step('self-test', title, 'fail', 'Couldn’t check Helper’s features.', impact);
  }
  const result = selfTest.result;
  if (!result) return step('self-test', title, 'running', 'Starting…');
  const items = featureItems(result.checks);
  const total = items.length;
  const finished = items.filter(item => item.status !== 'pending').length;
  const failed = items.filter(item => item.status === 'fail').length;
  const progress = { completed: finished, total };
  if (!result.done) {
    const current = items.find(item => item.status === 'pending');
    return { ...step('self-test', title, 'running', current ? `Checking ${current.title}…` : 'Finishing…', '', progress), items };
  }
  if (failed) {
    return { ...step('self-test', title, 'fail', `${failed} of ${total} ${total === 1 ? 'feature' : 'features'} won’t work.`, '', progress), items };
  }
  if (!total) return step('self-test', title, 'skip', 'Nothing to check here.');
  return { ...step('self-test', title, 'pass', `${total} ${total === 1 ? 'feature' : 'features'} ready.`, '', progress), items };
}

function timestampsStep(signals: StartupGateSignals, run: GateRun, settings: GateSettings): StartupStep {
  const title = 'Timestamps';
  if (!settings.startupCheck.waitForTimestamps) return step('timestamps', title, 'skip', 'Not waiting (settings).');
  const impact = 'Word cursor and smart split won’t work.';
  if (!signals.goldVersion) {
    return signals.documentComplete
      ? step('timestamps', title, 'fail', GOLD_MISSING, impact)
      : step('timestamps', title, 'waiting', 'Waiting for Gold Drafting…');
  }
  const timing = signals.timing;
  if (!run.reviewActionId || !timing || timing.reviewActionId !== run.reviewActionId) {
    return step('timestamps', title, 'waiting', 'Waiting for Gold Drafting…');
  }
  switch (timing.status) {
    case 'preparing':
      return step('timestamps', title, 'running', 'Preparing audio…');
    case 'queued':
      return step('timestamps', title, 'running', timing.position === undefined
        ? 'In line…'
        : `In line (${timing.position} ahead).`);
    case 'retrying':
      return step('timestamps', title, 'running', 'Trying again…');
    case 'running': {
      const progress = timing.progress;
      const counts = progress && progress.completed !== undefined && progress.total ? { completed: progress.completed, total: progress.total } : null;
      // Gold 0.4+ publishes the whole timestamp run in percent with a plain sub-step; older Gold sends raw counts.
      const label = !counts ? 'Creating timestamps…'
        : progress?.unit === '%' ? `Creating timestamps… ${counts.completed}%${progress.phase ? ` · ${progress.phase}` : ''}`
          : `Creating timestamps… ${counts.completed}/${counts.total}`;
      return step('timestamps', title, 'running', label, '', counts);
    }
    case 'available':
      return step('timestamps', title, 'pass', 'Timestamps ready.');
    case 'unavailable':
      return step('timestamps', title, 'fail', 'Couldn’t create timestamps.', impact);
  }
}

const AUDIO_PHASE_LABELS: Record<string, string> = {
  queued: 'In line', uploading: 'Uploading audio', 'cache-lookup': 'Checking for saved result', 'cache-hit': 'Using saved result',
  'loading-model': 'Starting up', enhancing: 'Denoising', encoding: 'Finishing', transferring: 'Downloading'
};

function denoisingStep(signals: StartupGateSignals, run: GateRun, settings: GateSettings): StartupStep {
  const title = 'Denoising';
  if (!settings.startupCheck.waitForDenoising) return step('denoising', title, 'skip', 'Not waiting (settings).');
  if (!settings.features.audioEnhancement) return step('denoising', title, 'skip', 'Off in settings.');
  const impact = 'Original audio still plays.';
  if (!signals.goldVersion) {
    return signals.documentComplete
      ? step('denoising', title, 'fail', GOLD_MISSING, impact)
      : step('denoising', title, 'waiting', 'Waiting for Gold Drafting…');
  }
  const audio = signals.audio;
  if (!run.reviewActionId || !audio || audio.taskId !== run.reviewActionId) {
    return step('denoising', title, 'waiting', 'Waiting for audio…');
  }
  if (audio.status === 'error') {
    return step('denoising', title, 'fail', 'Couldn’t denoise this task.', impact);
  }
  if (audio.status === 'ready' && audio.strength === audio.desiredStrength && audio.desiredStrength > 0) {
    return step('denoising', title, 'pass', `Denoised audio on (${audio.strength}%).`);
  }
  if (audio.status === 'idle') return step('denoising', title, 'running', 'Starting…');
  if (audio.status === 'switching') return step('denoising', title, 'running', 'Switching to denoised audio…');
  const progress = audio.progress;
  if (audio.status === 'processing' && progress) {
    const phase = AUDIO_PHASE_LABELS[progress.phase] ?? 'Working';
    // The whole denoise run (every speaker), not the current speaker's windows.
    const fraction = audioEnhancementOverallFraction(progress);
    const speaker = progress.trackCount > 1 ? ` · speaker ${progress.trackIndex + 1}` : '';
    const percent = fraction === null ? null : Math.round(fraction * 100);
    return step('denoising', title, 'running', percent === null ? `${phase}…${speaker}` : `${phase}… ${percent}%${speaker}`, '',
      percent === null ? null : { completed: percent, total: 100 });
  }
  return step('denoising', title, 'running', 'Preparing denoised audio…');
}

/** Failure card for a check: named after its feature, or after the check itself for Helper's own checks. */
function checkFailure(check: SelfTestCheck): StartupFailure {
  return { id: check.id, title: check.group === CORE_COMPAT_GROUP ? check.title : check.group, detail: check.detail, impact: check.impact };
}

function loadingSummary(steps: StartupStep[]): StartupLoading | null {
  const counted = steps.filter(item => item.status !== 'skip');
  const unfinished = counted.filter(item => item.status === 'running' || item.status === 'waiting');
  if (!unfinished.length) return null;
  // A step's own share: finished is whole, unknown size counts as not started, so the whole
  // only grows as steps advance and never jumps back when another step starts.
  const done = (item: StartupStep) => item.status === 'pass' || item.status === 'fail' ? 1
    : item.progress && item.progress.total > 0 ? Math.min(1, item.progress.completed / item.progress.total) : 0;
  // Stable: among equally far steps, the earlier one (Babel before features before Gold) leads.
  const lead = unfinished.reduce((best, item) => done(item) < done(best) ? item : best);
  return {
    title: lead.title, detail: lead.detail,
    progress: { completed: Math.round(counted.reduce((sum, item) => sum + done(item), 0) * 100), total: counted.length * 100 }
  };
}

/** Steps that report no counts for a while (switching, preparing) never pull the one bar back. */
function heldLoading(run: GateRun, loading: StartupLoading | null): StartupLoading | null {
  if (!loading) return null;
  const share = loading.progress.completed / loading.progress.total;
  run.loadingPeak = Math.max(run.loadingPeak, share);
  return { ...loading, progress: { completed: Math.round(run.loadingPeak * loading.progress.total), total: loading.progress.total } };
}

function buildModel(signals: StartupGateSignals, run: GateRun, settings: GateSettings, helperVersion: string): StartupGateModel {
  const steps = [
    babelStep(signals, run),
    selfTestStep(run),
    timestampsStep(signals, run, settings),
    denoisingStep(signals, run, settings)
  ];
  // Several internal failures can share one plain title; the user sees it once.
  const failures: StartupFailure[] = [...new Set(run.automationFailures.map(failure => failure.title))]
    .map(title => ({ id: 'helper-runtime', title, detail: RUNTIME_FAILURE_DETAIL, impact: '' }));
  for (const item of steps) {
    if (item.status !== 'fail') continue;
    if (item.id === 'self-test' && run.selfTest?.result) {
      for (const check of run.selfTest.result.checks) if (check.status === 'fail') failures.push(checkFailure(check));
    } else {
      failures.push({ id: item.id, title: item.title, detail: item.detail, impact: item.impact });
    }
  }
  // Live check failures are reported as they arrive, before the whole run is done.
  if (steps[1].status === 'running' && run.selfTest?.result) {
    for (const check of run.selfTest.result.checks) if (check.status === 'fail') failures.push(checkFailure(check));
  }
  return {
    phase: failures.length ? 'failed' : 'waiting',
    steps,
    loading: loadingSummary(steps),
    failures,
    update: run.update,
    helperVersion,
    goldVersion: signals.goldVersion,
    copyStatus: run.copyStatus
  };
}

/**
 * Failed checks as report entries: internal check ids with machine reason codes. A self-test
 * check's reason is its thrown code when it threw one; free-text details never leave the page.
 */
function diagnosticChecks(signals: StartupGateSignals, run: GateRun, model: StartupGateModel): DiagnosticCheck[] {
  const failed = (id: string, reason: string): DiagnosticCheck => ({ id, status: 'failed', reason });
  const checks = run.automationFailures.map(failure => failed('helper-runtime', nameCode(failure.feature) || 'helper'));
  for (const item of model.steps) {
    if (item.status !== 'fail') continue;
    if (item.id === 'babel') {
      checks.push(failed('babel', signals.session?.status === 'error' ? 'session-error' : 'helper-stopped'));
    } else if (item.id === 'self-test') {
      if (run.selfTest?.error) checks.push(failed('self-test', 'self-test-unavailable'));
      else if (!run.selfTest) checks.push(failed('self-test', 'helper-stopped'));
    } else if (item.id === 'timestamps') {
      checks.push(failed('timestamps', signals.goldVersion ? 'timing-unavailable' : 'gold-missing'));
    } else {
      checks.push(failed('denoising', signals.goldVersion ? 'enhancement-error' : 'gold-missing'));
    }
  }
  for (const check of run.selfTest?.result?.checks ?? []) {
    if (check.status === 'fail') checks.push(failed(check.id, thrownCode(check.debug) ?? 'check-failed'));
  }
  return checks;
}

/** Gate-owned POST checks plus the bridge's; no transcript or audio content. */
function buildDiagnostics(signals: StartupGateSignals, run: GateRun, settings: GateSettings, model: StartupGateModel) {
  const update = run.update.state === 'checked' ? run.update.result : null;
  const helperCheck = update?.ok && update.status === 'update_available'
    ? { status: 'fail', detail: `Helper ${update.availableVersion || 'update'} is available; ${update.installedVersion} is installed.` }
    : { status: 'pass', detail: update ? (update.ok ? `Update check: ${update.status}.` : `Update check failed: ${update.error}`) : 'Update check not run.' };
  const gate = [
    { id: 'helper-version', title: 'Helper version', ...helperCheck, impact: '' },
    {
      id: 'gold-drafting', title: 'Gold Drafting',
      status: signals.goldVersion ? 'pass' : signals.documentComplete ? 'fail' : 'pending',
      detail: signals.goldVersion ? `Gold Drafting ${signals.goldVersion} is active.` : signals.documentComplete ? GOLD_MISSING : 'Waiting for Gold Drafting.',
      impact: signals.goldVersion ? '' : 'Timestamps and denoising won’t work.'
    },
    ...model.steps.filter(item => item.id === 'timestamps' || item.id === 'denoising')
      .map(item => ({ id: item.id, title: item.title, status: item.status === 'waiting' || item.status === 'running' ? 'pending' : item.status,
        detail: item.id === 'timestamps' && item.status === 'fail' && signals.timing?.error
          ? `${item.detail} ${signals.timing.error}`
          : item.id === 'denoising' && item.status === 'fail' && signals.audio?.message ? `${item.detail} ${signals.audio.message}` : item.detail,
        impact: item.impact }))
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
    automationFailures: run.automationFailures,
    steps: model.steps.map(({ id, status, detail }) => ({ id, status, detail })),
    checks: [...gate, ...run.automationFailures.map(failure => ({ id: 'helper-runtime', title: failure.feature, status: 'fail',
      detail: failure.reason, impact: failure.title })),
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
  // Each editor entry is a new run with the full check; Continue only closes the current run.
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
    deps.onOpenChange?.(false);
  }

  /** Ends this entry's gate: the run stays as the closed record until the task changes. */
  function close(target: GateRun): void {
    target.closed = true;
    cancelSelfTest(target);
    hide();
  }

  function startSelfTest(target: GateRun, reviewActionId: string, settings: GateSettings, readOnly: boolean): void {
    const selfTest: NonNullable<GateRun['selfTest']> = { result: null, error: '', cancel: null };
    target.selfTest = selfTest;
    const current = () => run === target && !disposed;
    const mode = availableEditorMode(settings.editorMode);
    const checks = deps.selectChecks(mode === settings.editorMode ? settings : { ...settings, editorMode: mode }, target.route, readOnly);
    if (!checks.length) {
      selfTest.result = { requestId: '', reviewActionId, done: true, checks: [] };
      deps.recordChecks({ reviewActionId, checks: [] });
      return;
    }
    selfTest.cancel = deps.selfTest.start(
      { reviewActionId, mode, route: target.route, checks },
      result => {
        if (!current() || result.reviewActionId !== reviewActionId) return;
        selfTest.result = result;
        if (result.done) {
          selfTest.cancel = null;
          deps.recordChecks({ reviewActionId, checks: result.checks });
        }
        schedule();
      },
      message => {
        if (!current()) return;
        selfTest.error = message;
        selfTest.cancel = null;
        deps.recordChecks({ reviewActionId, checks: [{ id: 'self-test', group: CORE_COMPAT_GROUP,
          title: 'Couldn’t check Helper’s features', status: 'fail', detail: message, impact: '' }] });
        schedule();
      }
    );
  }

  function checkForUpdate(target: GateRun): void {
    target.update = { state: 'checking' };
    void deps.checkForUpdate().catch(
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
    if (!signals.route) {
      endRun();
      hide();
      return;
    }
    const session = signals.session?.status === 'ready' ? signals.session : null;
    const identity = session?.reviewActionId || signals.routeReviewActionId;
    // Babel's project page and editor share one URL, and reopening a started task keeps its id,
    // so the editor closing (Helper publishes 'unmounted') is what ends an entry.
    const replaced = run !== null && (run.route !== signals.route ||
      (run.reviewActionId ? Boolean(identity) && identity !== run.reviewActionId : signals.routeKey !== run.routeKey));
    const editorClosed = run !== null && run.entered && signals.session?.status === 'unmounted';
    if (replaced || editorClosed) endRun();
    if (!run) {
      run = { routeKey: signals.routeKey, route: signals.route, reviewActionId: identity, selfTest: null, replayRequested: false,
        update: { state: 'idle' }, copyStatus: '', closed: false, entered: false, awaitingReentry: editorClosed && !replaced,
        automationFailures: [...pageFailures], loadingPeak: 0, diagnostics: null, reported: false };
    } else if (!run.reviewActionId && identity) {
      run.reviewActionId = identity;
    }
    if (session && session.reviewActionId === run.reviewActionId) {
      run.entered = true;
      run.awaitingReentry = false;
    }
    const target = run;
    if (target.closed) {
      close(target);
      return;
    }
    // Checks always run. With the startup check on, the page is held where Helper works: tasks and
    // review pages edited as a local copy. A page Babel blocks editing on (read-only, no local copy)
    // runs no Helper features and is not held, nor is the project page a closed editor leaves on
    // the same URL. Otherwise the dialog appears only when something fails.
    const blocked = session?.readOnly === true && !session.localEdits;
    const holding = settings.startupCheck.enabled && !blocked && !target.awaitingReentry;
    // A review URL does not say whether the page is blocked: its waits start with Babel's session.
    const waiting = holding && (target.route === 'task' || session !== null);
    const effective: GateSettings = waiting ? settings : {
      ...settings, startupCheck: { ...settings.startupCheck, waitForTimestamps: false, waitForDenoising: false }
    };
    // Task checks cover Helper's own bridges, so they run once Helper's session features (and,
    // with denoising on, ZipEnhancer's native audio bridge) are attached to this task. Review
    // checks need neither; they start with Babel's session.
    if (session && !target.selfTest && (target.route === 'review' ||
        (signals.helperSessionReviewActionId === session.reviewActionId &&
          (!settings.features.audioEnhancement || signals.audio?.taskId === session.reviewActionId)))) {
      startSelfTest(target, session.reviewActionId, settings, session.readOnly === true);
    }
    const timing = signals.timing;
    if (!target.replayRequested && timing?.status === 'available' && target.reviewActionId &&
        timing.reviewActionId === target.reviewActionId) {
      target.replayRequested = true;
      deps.requestTimingReplay(timing);
    }
    const model = buildModel(signals, target, effective, deps.helperVersion);
    model.loading = heldLoading(target, model.loading);
    // Helper failures reported during the check stay on screen until the user continues.
    if (model.phase !== 'failed' && model.steps.every(item => item.status === 'pass' || item.status === 'skip')) {
      const wasHolding = open;
      close(target);
      if (wasHolding) deps.onReady?.();
      return;
    }
    if (model.phase === 'failed' && target.update.state === 'idle') {
      checkForUpdate(target);
      model.update = target.update;
    }
    target.diagnostics = model.phase === 'failed'
      ? { goldVersion: signals.goldVersion, checks: diagnosticChecks(signals, target, model) } : null;
    // The check finished with failures: every step has its outcome.
    if (model.steps.every(item => item.status === 'pass' || item.status === 'fail' || item.status === 'skip')) {
      reportDiagnostics(target);
    }
    if (!holding && model.phase !== 'failed') {
      hide();
      return;
    }
    if (!open) {
      open = true;
      deps.onOpenChange?.(true);
    }
    view.show(model);
  }

  /** Once per entry, with the setting on; continuing before the check finished reports what failed so far. */
  function reportDiagnostics(target: GateRun): void {
    if (target.reported || !target.diagnostics?.checks.length || !deps.getSettings().features.sendDiagnostics) return;
    target.reported = true;
    deps.reportDiagnostics(target.diagnostics);
  }

  function continueTask(): void {
    if (!run) return;
    reportDiagnostics(run);
    close(run);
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
    // Not the visible model: its raw settings must not move this run's progress high-water mark.
    const diagnostics = buildDiagnostics(signals, target, settings, buildModel(signals, target, settings, deps.helperVersion));
    void deps.copyText(JSON.stringify(diagnostics, null, 2)).then(
      () => { target.copyStatus = 'Diagnostics copied.'; },
      () => { target.copyStatus = 'Couldn’t copy. Try again.'; }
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
        // A failure after this task's check finished is a gap in the checks; it is shown when
        // the next task starts on this page (and is in this task's diagnostics until then).
        const failures = target && !target.closed ? target.automationFailures : pageFailures;
        if (failures.some(item => item.feature === failure.feature && item.reason === failure.reason)) return;
        failures.push(failure);
        if (target?.closed && !target.automationFailures.includes(failure)) target.automationFailures.push(failure);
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
      if (open) deps.onOpenChange?.(false);
      open = false;
      view.dispose();
    }
  };
}

/**
 * Review/feedback pages are transcription routes Babel never saves: read-only, or editable only
 * as a local copy (`localEdits`). Babel's session is authoritative; before it publishes, the
 * URL's `readOnly=true` keeps the run from flipping.
 */
export function readCompatRoute(
  transcriptionRoute: boolean, session: NativeSessionPublication | null, search: URLSearchParams
): CompatRoute | null {
  if (!transcriptionRoute) return null;
  if (session?.status === 'ready' && session.readOnly !== null) return session.readOnly || session.localEdits ? 'review' : 'task';
  return search.get('readOnly') === 'true' ? 'review' : 'task';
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
    const { id, group, title, status, detail, impact, debug } = item as Record<string, unknown>;
    if (typeof id !== 'string' || typeof group !== 'string' || typeof title !== 'string' || typeof detail !== 'string' ||
        typeof impact !== 'string' || (status !== 'pending' && status !== 'pass' && status !== 'fail' && status !== 'skip')) return null;
    checks.push({ id, group, title, status, detail, impact, ...(typeof debug === 'string' ? { debug } : {}) });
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

/**
 * preparePlayback reads playback through Helper's own site service, which injects its bridge. Review
 * pages run no session features, so that service is never attached there: their checks read Babel's
 * own players and start without it.
 */
export function createSelfTestPort(runtime: ChromeRuntime | null, preparePlayback: () => Promise<unknown>): SelfTestPort {
  const loader = createBridgeScriptLoader(SELF_TEST_BRIDGE_PATH, () => false);
  async function inject(): Promise<void> {
    if (!runtime) throw new Error('Helper cannot load its self-test script.');
    if (!await loader.load()) throw new Error('Helper\'s self-test script failed to load.');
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
        window.removeEventListener(SELF_TEST_EVENTS.result, handleResult);
        if (cancel && requested) {
          window.dispatchEvent(new CustomEvent(SELF_TEST_EVENTS.cancel, { detail: JSON.stringify({ requestId }) }));
        }
      }
      window.addEventListener(SELF_TEST_EVENTS.result, handleResult);
      void Promise.all([inject(), request.route === 'task' ? preparePlayback() : null]).then(() => {
        if (!active) return;
        requested = true;
        window.dispatchEvent(new CustomEvent(SELF_TEST_EVENTS.request, {
          detail: JSON.stringify({ requestId, ...request })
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

type NavigationTarget = { navigation?: EventTarget };

/** Production gate: page publications, chrome runtime messaging, Babel's loading screen and the failure dialog. */
export function createStartupGate(options: {
  getSettings(): GateSettings & Pick<ExtensionSettings, 'shortcuts'>;
  timingState: TimingState;
  /** Review action Helper's session features are active for, or ''. */
  readHelperSessionReviewActionId(): string;
  preparePlayback(): Promise<unknown>;
  onOpenChange?(open: boolean): void;
}): StartupGate {
  const runtime = getChromeRuntime();
  let loadingScreen: LoadingScreenView | null = null;
  const loadingTips = createLoadingTipsSource({
    fetch: (url, init) => window.fetch(url, init),
    onChange: () => loadingScreen?.refresh()
  });
  const gate = createStartupGateController({
    getSettings: options.getSettings,
    readSignals() {
      const route = parseBabelRoute(window.location.href);
      const session = parseNativeSessionPublication(document.documentElement.getAttribute(NATIVE_SESSION_ATTRIBUTE), window.location.href);
      return {
        route: readCompatRoute(route.isTranscriptionRoute, session, new URL(window.location.href).searchParams),
        routeKey: `${window.location.pathname}${window.location.search}`,
        routeReviewActionId: route.reviewActionId,
        session,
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
        NATIVE_SESSION_ATTRIBUTE, L0_TIMING_STATUS_ATTRIBUTE, GOLD_DRAFTING_VERSION_ATTRIBUTE, AUDIO_ENHANCEMENT_STATE_ATTRIBUTE
      ] });
      const windowEvents = [NATIVE_SESSION_EVENT, NATIVE_ROUTE_EVENT, BABEL_MOD_CONTROLLER_EVENT, 'popstate', 'hashchange', 'pageshow'];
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
    selfTest: createSelfTestPort(runtime, options.preparePlayback),
    selectChecks: (settings, route, readOnly) => selectCompatChecks([...FEATURE_REGISTRATIONS, ...SUBSYSTEM_COMPAT], {
      features: { ...settings.features, websiteAppearance: settings.websiteAppearance.enabled },
      mode: settings.editorMode, route, readOnly
    }),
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
    createView: actions => loadingScreen = createLoadingScreenView({
      doc: document, actions, dialog: createStartupGateDialog(document, actions),
      getTips: loadingTips.tips, getSeen: loadingTips.seen, saveSeen: loadingTips.saveSeen,
      getShortcuts: () => options.getSettings().shortcuts
    }),
    watchAutomationFailures(onFailure) {
      for (const failure of readCompatibilityFailures(document)) onFailure(failure);
      const listener = (event: Event) => {
        const failure = parseNativeAutomationFailure((event as CustomEvent<unknown>).detail);
        if (failure) onFailure(failure);
      };
      window.addEventListener(NATIVE_AUTOMATION_FAILURE_EVENT, listener);
      return () => window.removeEventListener(NATIVE_AUTOMATION_FAILURE_EVENT, listener);
    },
    recordChecks(result) {
      void saveCommunityHealthRecord(createCommunityHealthRecord(result, runtime?.getManifest().version ?? '')).catch((error: unknown) => {
        console.error('[Babel Helper] Could not keep the startup check results for the Community Center:', errorMessage(error));
      });
    },
    reportDiagnostics(request) {
      // Sent by the background (its origin, its 24 h dedupe); the page only hands over codes.
      if (!runtime) return;
      void runtime.sendMessage({ type: HELPER_DIAGNOSTICS_MESSAGE, report: request }).then((response: unknown) => {
        const outcome = response && typeof response === 'object' && 'ok' in response && response.ok === true && 'outcome' in response
          ? response.outcome : null;
        if (outcome !== 'sent' && outcome !== 'duplicate') {
          console.warn('[Babel Helper] The anonymous startup check report was not delivered:', outcome ?? response);
        }
      }, (error: unknown) => {
        console.warn('[Babel Helper] The anonymous startup check report was not delivered:', errorMessage(error));
      });
    },
    onOpenChange: options.onOpenChange,
    onReady() {
      if (options.getSettings().features.readyChime) playReadyChime();
    }
  });
  return {
    ...gate,
    refresh() {
      loadingScreen?.refresh();
      gate.refresh();
    }
  };
}
