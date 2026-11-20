import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';
import { parseBabelRoute } from '@nominy/babel-babel-runtime';
import { reportCompatibilityFailure } from '../ui/native-automation-failure';
import { BABEL_DIFF_SWITCH_SELECTOR, babelComparisonTracks, type BabelComparisonRecording } from '../core/babel-editor-contract';
import { queryWaveformLane } from '../site/waveform-query';
import { createMagnifierBridgeClient } from '../services/bridge-client-service';
import { getTimelinePixelsPerSecond, getWaveformOverlayContainer } from './extended-diff-lanes';
import { errorMessage } from '../core/error-message';
import { NATIVE_ROUTE_EVENT, NATIVE_SESSION_ATTRIBUTE, NATIVE_SESSION_EVENT, parseNativeSessionPublication } from '../core/native-session';
import type { AppealRow } from '../core/appeal';
import { createAppealController, type AppealController } from './appeal-controller';

// Lane identity for overlays comes from the MAIN waveform responder in the magnifier bridge,
// which no other enabled feature may have loaded.
const waveformBridge = createMagnifierBridgeClient('extended-diff-');

type SegmentRecord = {
  startTimeInSeconds?: unknown;
  endTimeInSeconds?: unknown;
  text?: unknown;
};

type SegmentMapping = {
  segmentsA?: unknown;
  segmentsB?: unknown;
  relationship?: unknown;
  referenceText?: unknown;
  hypothesisText?: unknown;
  substitutions?: unknown;
  insertions?: unknown;
  deletions?: unknown;
};

type SpeakerDiff = {
  processedRecordingId?: unknown;
  segmentMappings?: unknown;
};

type TimestampDetail = {
  refText?: unknown;
  hypStart?: unknown;
  hypEnd?: unknown;
  startShiftMs?: unknown;
  endShiftMs?: unknown;
  avgShiftMs?: unknown;
  quality?: unknown;
};

type DiffPayload = {
  referenceReviewActionId?: unknown;
  currentReviewActionId?: unknown;
  referenceLevel?: unknown;
  currentLevel?: unknown;
  speakerDiffs?: unknown;
  timestampMetrics?: unknown;
};

type Side = 'reference' | 'current';

type OverlayItem = {
  id: string;
  /** The recording whose lane shows the mark; null for a timestamp shift no mapping claims. */
  trackId: string | null;
  side: Side;
  changeKind: 'segmentation' | 'timestamp';
  startSeconds: number;
  endSeconds: number;
  label: string;
  title: string;
};

type TimestampAnchor = {
  trackId: string;
  texts: Record<Side, string>;
  segments: Record<Side, SegmentRecord[]>;
};

type LoadedDiff = {
  referenceReviewActionId: string;
  currentReviewActionId: string;
  selectedCompareActionId: string;
  referenceLevel: number | null;
  currentLevel: number | null;
  pageLevel: number | null;
  compareLevel: number | null;
  textPatchCount: number;
  overlays: OverlayItem[];
};


type WaveformLane = {
  /** The lane's recording; '' until the MAIN waveform responder names it. */
  trackId: string;
  container: HTMLElement;
  pxPerSecond: number;
};

type ExtendedDiffState = {
  helper: any;
  refreshScheduled: boolean;
  refreshPending: boolean;
  listenerCleanup: Array<() => void>;
  nativeSessionKey: string;
  nativeGeneration: number | null;
  nativeEditorGeneration: number | null;
  nativeDiffSignature: string;
  failed: boolean;
  mutationObserver: MutationObserver | null;
  performanceObserver: PerformanceObserver | null;
  routeKey: string;
  /** A native read started since the last reset, so leaving the diff view must reset again. */
  active: boolean;
  loadGeneration: number;
  disposed: boolean;
  loading: boolean;
  lastLoadError: string;
  /** The diff of the task the native editor shows, or null while Babel's diff isn't ready. */
  diff: LoadedDiff | null;
  appliedRecoveredDiffSignature: string;
  pendingRecoveredDiffSignature: string;
  overlayMode: Side | 'fusion';
  /** The appeal helper, once a diff was ready with the feature on. */
  appeal: AppealController | null;
};

const SIDES = [
  { side: 'reference', key: 'ref', age: 'old' },
  { side: 'current', key: 'cur', age: 'new' }
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function getSegments(value: unknown): SegmentRecord[] {
  return asArray(value).map((item) => asRecord(item) || {});
}

function formatMs(value: unknown): string {
  const number = asNumber(value) || 0;
  return `${number > 0 ? '+' : ''}${number}ms`;
}

function getTimestampDetails(payload: DiffPayload): TimestampDetail[] {
  const metrics = asRecord(payload.timestampMetrics);
  const segments = asRecord(metrics?.segments);
  return asArray(segments?.details) as TimestampDetail[];
}

function shouldShowTimestamp(detail: TimestampDetail): boolean {
  return (
    (asNumber(detail.startShiftMs) || 0) !== 0 ||
    (asNumber(detail.endShiftMs) || 0) !== 0 ||
    (asNumber(detail.avgShiftMs) || 0) !== 0 ||
    (asString(detail.quality) !== '' && asString(detail.quality) !== 'high')
  );
}

function textMatchesTimestampDetail(detailText: string, candidateText: string): boolean {
  const detail = normalizeText(detailText);
  const candidate = normalizeText(candidateText);
  return Boolean(detail && candidate && (detail === candidate || detail.includes(candidate) || candidate.includes(detail)));
}

function getTimestampSegmentDistance(segment: SegmentRecord, starts: number[], ends: number[]): number {
  const segmentStart = asNumber(segment.startTimeInSeconds);
  const segmentEnd = asNumber(segment.endTimeInSeconds);
  if (segmentStart == null || segmentEnd == null) return Number.POSITIVE_INFINITY;
  let best = Number.POSITIVE_INFINITY;
  for (const start of starts) {
    for (const end of ends) {
      best = Math.min(best, Math.abs(segmentStart - start) + Math.abs(segmentEnd - end));
    }
  }
  return best;
}

function findBestTimestampSegment(segments: SegmentRecord[], starts: number[], ends: number[]): SegmentRecord | null {
  let bestSegment: SegmentRecord | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    const distance = getTimestampSegmentDistance(segment, starts, ends);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestSegment = segment;
    }
  }
  return bestDistance <= 0.25 ? bestSegment : null;
}

function resolveTimestampAnchor(detailText: string, starts: number[], ends: number[], anchors: TimestampAnchor[]): TimestampAnchor | null {
  let bestAnchor: TimestampAnchor | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const anchor of anchors) {
    for (const segment of [...anchor.segments.reference, ...anchor.segments.current]) {
      const distance = getTimestampSegmentDistance(segment, starts, ends);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestAnchor = anchor;
      }
    }
  }
  if (bestAnchor && bestDistance <= 0.25) return bestAnchor;

  const textMatch = anchors.find(
    (anchor) => textMatchesTimestampDetail(detailText, anchor.texts.reference) || textMatchesTimestampDetail(detailText, anchor.texts.current)
  );
  return textMatch || null;
}

function addSegmentOverlay(
  overlays: OverlayItem[],
  item: Omit<OverlayItem, 'startSeconds' | 'endSeconds'> & { startSeconds: number | null; endSeconds: number | null }
) {
  const { startSeconds, endSeconds } = item;
  if (startSeconds == null || endSeconds == null || !(endSeconds > startSeconds)) return;
  overlays.push({ ...item, startSeconds, endSeconds });
}

function getCurrentReviewActionId(): string {
  const queryValue = new URLSearchParams(window.location.search || '').get('reviewActionId') || '';
  if (queryValue) return queryValue;

  const session = parseNativeSessionPublication(document.documentElement.getAttribute(NATIVE_SESSION_ATTRIBUTE), window.location.href);
  return session?.status === 'ready' ? session.reviewActionId : '';
}

/** A feedback page of a known task with Babel's diff switch on. */
function isDiffViewActive(): boolean {
  return (
    parseBabelRoute(window.location.href).isTranscriptionRoute &&
    new URLSearchParams(window.location.search || '').get('displayFeedback') !== 'false' &&
    Boolean(getCurrentReviewActionId()) &&
    isDiffViewEnabled()
  );
}

export function isDiffViewEnabled(): boolean {
  const switchElement = document.querySelector(BABEL_DIFF_SWITCH_SELECTOR);
  return switchElement?.getAttribute('aria-checked') === 'true';
}

function getVisibleCompareLevel(): number | null {
  // Every native turn's speaker control is a combobox too; the compare select is not one of them.
  for (const combo of Array.from(document.querySelectorAll('[role="combobox"]:not([id^="speaker-"])'))) {
    const match = normalizeText((combo as HTMLElement).innerText || combo.textContent || '').match(/^L(\d+)$/);
    if (match) return Number(match[1]);
  }
  return null;
}

function getRouteKey(): string {
  return `${window.location.pathname}${window.location.search}`;
}


function payloadMentionsPageAction(payload: DiffPayload): boolean {
  const currentReviewActionId = getCurrentReviewActionId();
  return (
    Boolean(currentReviewActionId) &&
    (asString(payload.referenceReviewActionId) === currentReviewActionId ||
      asString(payload.currentReviewActionId) === currentReviewActionId)
  );
}

export function buildLoadedDiff(payload: DiffPayload, recordings: readonly BabelComparisonRecording[]): LoadedDiff {
  let textPatchCount = 0;
  const overlays: OverlayItem[] = [];
  const timestampAnchors: TimestampAnchor[] = [];
  const referenceReviewActionId = asString(payload.referenceReviewActionId);
  const currentReviewActionId = asString(payload.currentReviewActionId);
  const referenceLevel = asNumber(payload.referenceLevel);
  const currentLevel = asNumber(payload.currentLevel);
  const levels = { reference: referenceLevel, current: currentLevel };
  const levelLabel = `L${referenceLevel ?? '?'}->L${currentLevel ?? '?'}`;
  const pageIsCurrent = currentReviewActionId === getCurrentReviewActionId();
  const comparisonKey = `${referenceReviewActionId.slice(0, 8)}-${currentReviewActionId.slice(0, 8)}`;
  const tracks = babelComparisonTracks(recordings);

  (asArray(payload.speakerDiffs) as SpeakerDiff[]).forEach((speaker, speakerIndex) => {
    const trackId = tracks.get(asString(speaker.processedRecordingId));
    if (!trackId) throw new Error(`Comparison speaker ${JSON.stringify(speaker.processedRecordingId)} names no current recording`);
    (asArray(speaker.segmentMappings) as SegmentMapping[]).forEach((mapping, mappingIndex) => {
      const texts = { reference: asString(mapping.referenceText), current: asString(mapping.hypothesisText) };
      const segments = { reference: getSegments(mapping.segmentsA), current: getSegments(mapping.segmentsB) };
      const relationship = asString(mapping.relationship) || 'modified';
      timestampAnchors.push({ trackId, texts, segments });
      const sameSegmentCount = segments.reference.length === segments.current.length;
      const edits =
        (asNumber(mapping.substitutions) || 0) +
        (asNumber(mapping.insertions) || 0) +
        (asNumber(mapping.deletions) || 0);
      const changed =
        relationship !== 'unchanged' ||
        !sameSegmentCount ||
        edits > 0 ||
        normalizeText(texts.reference) !== normalizeText(texts.current);
      if (!changed) return;

      textPatchCount += 1;

      if (relationship === 'unchanged' || (relationship === 'modified' && sameSegmentCount)) return;
      for (const { side, key, age } of SIDES) {
        segments[side].forEach((segment, segmentIndex) => {
          addSegmentOverlay(overlays, {
            id: `seg-${key}-${comparisonKey}-${speakerIndex}-${mappingIndex}-${segmentIndex}`,
            trackId,
            side,
            changeKind: 'segmentation',
            startSeconds: asNumber(segment.startTimeInSeconds),
            endSeconds: asNumber(segment.endTimeInSeconds),
            label: `L${levels[side] ?? '?'} ${relationship}`,
            title: `${levelLabel} ${age} segment ${relationship}: ${normalizeText(texts[side])}`
          });
        });
      }
    });
  });

  getTimestampDetails(payload).filter(shouldShowTimestamp).forEach((detail, index) => {
    const metricStart = asNumber(detail.hypStart);
    const metricEnd = asNumber(detail.hypEnd);
    if (metricStart == null || metricEnd == null || !(metricEnd > metricStart)) return;
    // The metric's bounds and its bounds less the shift, in SIDES order: each side's fallback segment.
    const starts = [metricStart, metricStart - (asNumber(detail.startShiftMs) || 0) / 1000];
    const ends = [metricEnd, metricEnd - (asNumber(detail.endShiftMs) || 0) / 1000];
    const anchor = resolveTimestampAnchor(asString(detail.refText), starts, ends, timestampAnchors);
    const startShift = formatMs(detail.startShiftMs);
    const endShift = formatMs(detail.endShiftMs);
    const title = `${levelLabel} timestamp shift: start ${startShift}, end ${endShift}, ${asString(detail.quality) || 'unknown'}`;
    SIDES.forEach(({ side, key, age }, sideIndex) => {
      const segment = anchor ? findBestTimestampSegment(anchor.segments[side], starts, ends) : null;
      const start = asNumber(segment?.startTimeInSeconds) ?? starts[sideIndex];
      const end = asNumber(segment?.endTimeInSeconds) ?? ends[sideIndex];
      addSegmentOverlay(overlays, {
        id: `time-${key}-${comparisonKey}-${index}`,
        trackId: anchor?.trackId ?? null,
        side,
        changeKind: 'timestamp',
        startSeconds: start,
        endSeconds: end,
        label: `L${levels[side] ?? '?'} ${startShift} / ${endShift}`,
        title: `${title}; ${age} segment ${start.toFixed(3)}s-${end.toFixed(3)}s`
      });
    });
  });

  return {
    referenceReviewActionId,
    currentReviewActionId,
    selectedCompareActionId: pageIsCurrent ? referenceReviewActionId : currentReviewActionId,
    referenceLevel,
    currentLevel,
    pageLevel: pageIsCurrent ? currentLevel : referenceLevel,
    compareLevel: pageIsCurrent ? referenceLevel : currentLevel,
    textPatchCount,
    overlays
  };
}

function injectStyles() {
  if (document.getElementById('babel-helper-extended-diff-style')) return;
  const style = document.createElement('style');
  style.id = 'babel-helper-extended-diff-style';
  style.textContent = `
    .bh-segmentation-mode-controls { margin-left: 8px; padding: 2px; }
    .bh-segmentation-mode-controls button[data-active="true"] { background: var(--bui-accent-soft); border-color: var(--bui-accent-ink); }
  `;
  document.documentElement.appendChild(style);
}

function removeSegmentationModeControls() {
  document.querySelectorAll('#bh-segmentation-mode-controls, .bh-segmentation-mode-controls').forEach((node) => node.remove());
}

function renderSegmentationModeControls(state: ExtendedDiffState, diff: LoadedDiff | null) {
  if (!diff) {
    removeSegmentationModeControls();
    return;
  }

  injectStyles();
  const switchElement = document.querySelector(BABEL_DIFF_SWITCH_SELECTOR);
  const anchor = switchElement?.parentElement || switchElement;
  if (!(anchor instanceof HTMLElement)) return;

  let controls = document.getElementById('bh-segmentation-mode-controls') as HTMLElement | null;
  if (!controls) {
    controls = createElement('div', 'bh-segmentation-mode-controls');
    controls.id = 'bh-segmentation-mode-controls';
    themeRoot(controls, 'white');
    applyComponent(controls, 'row');
    anchor.insertAdjacentElement('afterend', controls);
  }

  const options: Array<{ mode: ExtendedDiffState['overlayMode']; label: string; title: string }> = [
    {
      mode: 'reference',
      label: `L${diff.referenceLevel ?? '?'}`,
      title: 'Show the earlier version only'
    },
    {
      mode: 'current',
      label: `L${diff.currentLevel ?? '?'}`,
      title: 'Show the current version only'
    },
    {
      mode: 'fusion',
      label: 'Fusion',
      title: 'Show changes over both versions'
    }
  ];

  const buttons = options.map((option) => {
    const button = createElement('button', '', option.label);
    applyComponent(button, 'button', { size: 'sm' });
    button.type = 'button';
    button.title = option.title;
    button.dataset.mode = option.mode;
    button.dataset.active = String(state.overlayMode === option.mode);
    button.addEventListener('click', () => {
      state.overlayMode = option.mode;
      renderDiffAugmentations(state);
    });
    return button;
  });
  if (state.appeal?.available()) {
    const appeal = createElement('button', '', 'Разбор проверки');
    applyComponent(appeal, 'button', { size: 'sm' });
    appeal.type = 'button';
    appeal.title = 'Отметить спорные правки и открыть заполненную форму «Разбор проверки L2»';
    appeal.dataset.appeal = 'true';
    appeal.addEventListener('click', () => void state.appeal?.open());
    buttons.push(appeal);
  }
  controls.replaceChildren(...buttons);
}

function createElement<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function clearRecoveredEditorTextDiffState(state: ExtendedDiffState) {
  const helper = state.helper;
  const shouldClearRecoveredDiff = Boolean(
    state.appliedRecoveredDiffSignature || state.pendingRecoveredDiffSignature
  );
  state.appliedRecoveredDiffSignature = '';
  state.pendingRecoveredDiffSignature = '';
  if (shouldClearRecoveredDiff && typeof helper?.clearRecoveredEditorDiffState === 'function') {
    void helper.clearRecoveredEditorDiffState();
  }
  if (helper?.state && typeof helper.state === 'object') {
    delete helper.state.extendedDiffTextState;
  }
}

function reconcileRecoveredEditorTextDiffState(state: ExtendedDiffState) {
  const helper = state.helper;
  const snapshot = typeof helper?.getEditorSnapshot === 'function' ? helper.getEditorSnapshot() : null;
  if (!snapshot && typeof helper?.refreshEditorSnapshot === 'function') {
    void helper.refreshEditorSnapshot('extended-diff-text-state');
  }

  const recoveredDiff = state.diff?.selectedCompareActionId ? state.diff : null;
  if (recoveredDiff && typeof helper?.applyRecoveredEditorDiffState === 'function') {
    const actionId = recoveredDiff.selectedCompareActionId;
    const textDiffSignature = `${state.nativeSessionKey}:${state.nativeEditorGeneration}:${getRouteKey()}:${actionId}:${state.overlayMode}:${state.nativeDiffSignature}`;
    // A pending projection lands after the applied one, so it is what the editor will show.
    if ((state.pendingRecoveredDiffSignature || state.appliedRecoveredDiffSignature) !== textDiffSignature) {
      state.pendingRecoveredDiffSignature = textDiffSignature;
      void helper.applyRecoveredEditorDiffState({
        routeKey: getRouteKey(),
        nativeSessionGeneration: state.nativeGeneration,
        editorGeneration: state.nativeEditorGeneration,
        selectedCompareActionId: actionId,
        compareLevel: recoveredDiff.compareLevel,
        referenceReviewActionId: recoveredDiff.referenceReviewActionId,
        currentReviewActionId: recoveredDiff.currentReviewActionId,
        textMode: state.overlayMode
      }).then((result: any) => {
        if (state.disposed || state.failed || state.routeKey !== getRouteKey()) return;
        if (state.pendingRecoveredDiffSignature !== textDiffSignature) {
          // Babel accepted a superseded projection: the editor shows it until the newer one lands.
          if (result?.ok && state.pendingRecoveredDiffSignature) state.appliedRecoveredDiffSignature = textDiffSignature;
          return;
        }
        if (result?.ok) {
          state.pendingRecoveredDiffSignature = '';
          state.appliedRecoveredDiffSignature = textDiffSignature;
        } else if (!result || result.reason === 'stale-task') {
          // No answer in time, or the task moved on mid-apply: nothing is applied and the next
          // render applies the current diff again.
          state.pendingRecoveredDiffSignature = '';
        } else {
          stopDiffAutomation(state, result.reason || 'Native diff projection was rejected');
        }
        if (helper?.state && typeof helper.state === 'object') {
          helper.state.extendedDiffTextApplyResult = result || null;
        }
      }).catch((error: unknown) => {
        if (state.disposed || state.failed || state.routeKey !== getRouteKey() || state.pendingRecoveredDiffSignature !== textDiffSignature) return;
        stopDiffAutomation(state, error);
        if (helper?.state && typeof helper.state === 'object') {
          helper.state.extendedDiffTextApplyResult = {
            ok: false,
            reason: errorMessage(error)
          };
        }
      });
    }
  } else {
    state.pendingRecoveredDiffSignature = '';
    if (state.appliedRecoveredDiffSignature && typeof helper?.clearRecoveredEditorDiffState === 'function') {
      state.appliedRecoveredDiffSignature = '';
      void helper.clearRecoveredEditorDiffState();
    }
  }

  const patchCount = state.diff?.textPatchCount ?? 0;
  const textState = {
    textDiffMode: 'babel-native-state',
    textMode: state.overlayMode,
    selectedCompareActionId: recoveredDiff?.selectedCompareActionId || null,
    snapshotRows: Array.isArray(snapshot?.rows) ? snapshot.rows.length : 0,
    snapshotCapturedAt: Number.isFinite(Number(snapshot?.capturedAt)) ? Number(snapshot.capturedAt) : null,
    tagCount: patchCount,
    patchCount
  };

  if (helper?.state && typeof helper.state === 'object') {
    helper.state.extendedDiffTextState = textState;
  }
  return textState;
}

function getShadowRoots(): ShadowRoot[] {
  return Array.from(document.querySelectorAll('div'), (host) => host.shadowRoot).filter(
    (root): root is ShadowRoot => root instanceof ShadowRoot
  );
}

function getWaveformLanes(): WaveformLane[] {
  return getShadowRoots().flatMap((root) => {
    const container = getWaveformOverlayContainer(root);
    if (!container) return [];
    const pxPerSecond = getTimelinePixelsPerSecond(root, container);
    if (!(pxPerSecond > 0)) return [];
    // React fibers are MAIN-world expandos this content script cannot read; the MAIN
    // waveform responder names the lane's recording when it is installed.
    return [{ trackId: queryWaveformLane(root.host)?.trackId ?? '', container, pxPerSecond }];
  });
}

function clearWaveformOverlays() {
  document.querySelectorAll('.bh-waveform-overlay-layer').forEach((layer) => layer.remove());
  for (const root of getShadowRoots()) {
    root.querySelectorAll('.bh-waveform-overlay-layer').forEach((layer) => layer.remove());
  }
}

export function getLaneOverlayItems(lane: Pick<WaveformLane, 'trackId'>, overlays: OverlayItem[], mode: ExtendedDiffState['overlayMode']): OverlayItem[] {
  // Timestamp shifts no mapping claims belong to every lane.
  return overlays.filter((item) => (item.trackId === null || item.trackId === lane.trackId) &&
    (mode === 'fusion' || item.side === mode));
}

function getOverlaySignature(lane: WaveformLane, items: OverlayItem[], mode: ExtendedDiffState['overlayMode']): string {
  return [
    lane.trackId,
    mode,
    Math.round(lane.pxPerSecond * 100) / 100,
    ...items.map((item) =>
      [
        item.id,
        item.side,
        item.changeKind,
        Math.round(item.startSeconds * 1000) / 1000,
        Math.round(item.endSeconds * 1000) / 1000,
        item.label,
        item.title
      ].join(':')
    )
  ].join('|');
}

function styleOverlayLayer(layer: HTMLElement) {
  layer.style.position = 'absolute';
  layer.style.inset = '0';
  layer.style.pointerEvents = 'none';
  layer.style.zIndex = '8';
}

function styleOverlayMarker(marker: HTMLElement, item: OverlayItem, leftPx: number, widthPx: number, mode: ExtendedDiffState['overlayMode']) {
  marker.style.position = 'absolute';
  marker.style.left = `${leftPx}px`;
  marker.style.width = `${Math.max(2, widthPx)}px`;
  if (mode === 'fusion') {
    marker.style.top = item.side === 'reference' ? '2px' : '52%';
    marker.style.height = '46%';
  } else {
    marker.style.top = '0';
    marker.style.height = '100%';
  }
  marker.style.minWidth = '2px';
  marker.style.borderRadius = '3px';
  marker.style.boxSizing = 'border-box';
  marker.style.opacity = item.changeKind === 'segmentation' ? '0.9' : '0.74';
  const isReference = item.side === 'reference';
  const referenceBackground =
    item.changeKind === 'segmentation'
      ? 'repeating-linear-gradient(135deg, rgba(248, 113, 113, 0.34) 0, rgba(248, 113, 113, 0.34) 7px, rgba(185, 28, 28, 0.20) 7px, rgba(185, 28, 28, 0.20) 14px)'
      : 'rgba(248, 113, 113, 0.22)';
  const currentBackground =
    item.changeKind === 'segmentation'
      ? 'repeating-linear-gradient(135deg, rgba(45, 212, 191, 0.32) 0, rgba(45, 212, 191, 0.32) 7px, rgba(13, 148, 136, 0.20) 7px, rgba(13, 148, 136, 0.20) 14px)'
      : 'rgba(45, 212, 191, 0.22)';
  marker.style.background = isReference ? referenceBackground : currentBackground;
  marker.style.border = isReference ? '2px solid rgba(185, 28, 28, 0.88)' : '2px solid rgba(13, 148, 136, 0.88)';
  marker.style.boxShadow = 'inset 0 0 0 1px rgba(255, 255, 255, 0.62)';
}

function styleOverlayLabel(label: HTMLElement, item: OverlayItem) {
  label.style.position = 'absolute';
  label.style.top = '2px';
  label.style.left = '3px';
  label.style.maxWidth = '180px';
  label.style.overflow = 'hidden';
  label.style.textOverflow = 'ellipsis';
  label.style.whiteSpace = 'nowrap';
  label.style.font = '700 10px/1.2 Inter, ui-sans-serif, system-ui, sans-serif';
  label.style.background = item.side === 'reference' ? 'rgba(127, 29, 29, 0.92)' : 'rgba(15, 118, 110, 0.92)';
  label.style.color = '#f8fafc';
  label.style.borderRadius = '3px';
  label.style.padding = '1px 3px';
}

function applyWaveformOverlays(lanes: WaveformLane[], overlays: OverlayItem[], mode: ExtendedDiffState['overlayMode']) {
  const currentContainers = new Set(lanes.map((lane) => lane.container));
  for (const root of getShadowRoots()) {
    root.querySelectorAll('.bh-waveform-overlay-layer').forEach((layer) => {
      if (!(layer.parentElement instanceof HTMLElement) || !currentContainers.has(layer.parentElement)) {
        layer.remove();
      }
    });
  }

  for (const lane of lanes) {
    const laneItems = getLaneOverlayItems(lane, overlays, mode);
    const [existing, ...extraLayers] = Array.from(lane.container.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains('bh-waveform-overlay-layer')
    );
    extraLayers.forEach((layer) => layer.remove());
    if (!laneItems.length) {
      existing?.remove();
      continue;
    }

    const signature = getOverlaySignature(lane, laneItems, mode);
    if (existing?.dataset.bhWaveformOverlaySignature === signature) continue;

    const layer = createElement('div', 'bh-waveform-overlay-layer');
    layer.dataset.bhWaveformOverlaySignature = signature;
    styleOverlayLayer(layer);
    for (const item of laneItems) {
      const start = Math.max(0, item.startSeconds);
      const end = Math.max(start + 0.01, item.endSeconds);
      const marker = createElement('div', 'bh-waveform-overlay');
      marker.dataset.kind = 'segment';
      marker.dataset.side = item.side;
      marker.dataset.changeKind = item.changeKind;
      marker.title = item.title;
      styleOverlayMarker(marker, item, start * lane.pxPerSecond, (end - start) * lane.pxPerSecond, mode);
      const label = createElement('div', 'bh-waveform-overlay-label', item.label);
      styleOverlayLabel(label, item);
      marker.appendChild(label);
      layer.appendChild(marker);
    }

    if (getComputedStyle(lane.container).position === 'static') {
      lane.container.style.position = 'relative';
    }
    if (existing) {
      existing.replaceWith(layer);
    } else {
      lane.container.appendChild(layer);
    }
  }
}

function renderDiffAugmentations(state: ExtendedDiffState) {
  const { diff } = state;
  let textDiff = null;
  let lanes: WaveformLane[];
  if (isDiffViewActive()) {
    textDiff = reconcileRecoveredEditorTextDiffState(state);
    lanes = getWaveformLanes();
    applyWaveformOverlays(lanes, diff?.overlays || [], state.overlayMode);
    renderSegmentationModeControls(state, diff);
  } else {
    clearRecoveredEditorTextDiffState(state);
    clearWaveformOverlays();
    removeSegmentationModeControls();
    lanes = getWaveformLanes();
  }
  document.documentElement.dataset.bhExtendedDiffDebug = JSON.stringify({
    textDiff,
    textMode: state.overlayMode,
    visibleCompareLevel: getVisibleCompareLevel(),
    lanes: lanes.map((lane) => ({ trackId: lane.trackId, pxPerSecond: Math.round(lane.pxPerSecond * 100) / 100 })),
    diff: diff && {
      referenceReviewActionId: diff.referenceReviewActionId,
      currentReviewActionId: diff.currentReviewActionId,
      referenceLevel: diff.referenceLevel,
      currentLevel: diff.currentLevel,
      pageLevel: diff.pageLevel,
      compareLevel: diff.compareLevel,
      textPatchCount: diff.textPatchCount,
      overlayCount: diff.overlays.length
    },
    lastLoadError: state.lastLoadError
  });
}

/**
 * Hands Babel's ready comparison to the appeal helper, or takes it away while the feature is off.
 * A bridge answer without the appeal data leaves the diff view working and the helper unavailable;
 * the Appeal helper startup check reads the same data.
 */
function syncAppeal(state: ExtendedDiffState, native: Record<string, unknown>, payload: DiffPayload): void {
  const appeal = asRecord(native.appeal);
  if (!appeal || state.helper.isFeatureEnabled?.('appealHelper') === false) return void state.appeal?.setDiff(null);
  state.appeal ??= createAppealController();
  state.appeal.setDiff({
    reviewActionId: asString(native.reviewActionId),
    payload,
    rows: asArray(appeal.rows) as AppealRow[],
    tracks: asArray(appeal.tracks) as { id: string; label: string }[],
    speakerTracks: babelComparisonTracks(asArray(native.recordings) as BabelComparisonRecording[]),
    projectId: asString(appeal.projectId),
    wordErrorRate: asNumber(appeal.wordErrorRate)
  });
}

async function loadAvailableDiffs(state: ExtendedDiffState) {
  if (state.loading) {
    state.refreshPending = true;
    return;
  }
  let generation = state.loadGeneration;
  state.loading = true;
  state.active = true;
  try {
    if (typeof state.helper.readExtendedDiffState !== 'function') {
      throw new Error('Native diff state reader is unavailable');
    }
    const native = await state.helper.readExtendedDiffState();
    if (state.disposed || state.failed || generation !== state.loadGeneration || state.routeKey !== getRouteKey()) return;
    // An actual notification received during this read supersedes its snapshot.
    if (state.refreshPending) return;
    // No answer in time (the page was busy) or Babel's own diff request failed: Babel shows its own
    // state, and the next native notification reads the diff again.
    if (!native || native.transient) return;
    if (!native.ok) throw new Error(native.reason || 'Native diff state is unavailable');
    if (native.routeKey !== state.routeKey) return;
    const sessionKey = `${native.generation}:${native.reviewActionId}`;
    if ((state.nativeSessionKey && state.nativeSessionKey !== sessionKey) ||
        (state.nativeEditorGeneration != null && state.nativeEditorGeneration !== native.editorGeneration)) {
      resetForRoute(state);
      generation = state.loadGeneration;
      state.loading = true;
      state.active = true;
    }
    state.nativeSessionKey = sessionKey;
    state.nativeGeneration = native.generation;
    state.nativeEditorGeneration = native.editorGeneration;
    if (native.status !== 'ready') {
      if (!['loading', 'unmounted', 'disabled'].includes(native.status)) throw new Error('Unsupported native diff readiness state');
      state.diff = null;
      state.appeal?.setDiff(null);
      state.nativeDiffSignature = '';
      clearWaveformOverlays();
      removeSegmentationModeControls();
      return;
    }
    if (typeof state.helper.applyRecoveredEditorDiffState !== 'function') throw new Error('Native diff projection hook is unavailable');
    const payload = asRecord(native.payload) as DiffPayload | null;
    // The bridge only returns a diff of the task its editor shows. During a task switch the page URL
    // can already name the next task; the switch's own notifications read the diff again.
    if (!payload || !payloadMentionsPageAction(payload)) return;
    const signature = JSON.stringify(payload);
    if (signature !== state.nativeDiffSignature) {
      state.nativeDiffSignature = signature;
      state.diff = buildLoadedDiff(payload, asArray(native.recordings) as BabelComparisonRecording[]);
    }
    syncAppeal(state, native, payload);
    renderDiffAugmentations(state);
  } catch (error) {
    if (!state.disposed && generation === state.loadGeneration) stopDiffAutomation(state, error);
  } finally {
    if (generation === state.loadGeneration) {
      state.loading = false;
      if (state.refreshPending && !state.disposed && !state.failed) {
        state.refreshPending = false;
        scheduleObservedTick(state);
      }
    }
  }
}

function stopDiffAutomation(state: ExtendedDiffState, error: unknown) {
  if (state.disposed || state.failed) return;
  state.failed = true;
  state.lastLoadError = errorMessage(error);
  state.mutationObserver?.disconnect();
  state.performanceObserver?.disconnect();
  state.listenerCleanup.splice(0).forEach((cleanup) => cleanup());
  clearRecoveredEditorTextDiffState(state);
  clearWaveformOverlays();
  removeSegmentationModeControls();
  reportCompatibilityFailure('Extended diff view', state.lastLoadError);
}

function resetForRoute(state: ExtendedDiffState) {
  state.loadGeneration += 1;
  state.nativeDiffSignature = '';
  state.nativeSessionKey = '';
  state.nativeGeneration = null;
  state.nativeEditorGeneration = null;
  state.refreshPending = false;
  state.lastLoadError = '';
  state.diff = null;
  state.appeal?.setDiff(null);
  state.loading = false;
  state.active = false;
  clearRecoveredEditorTextDiffState(state);
  clearWaveformOverlays();
  removeSegmentationModeControls();
  document.getElementById('babel-helper-extended-diff-style')?.remove();
  delete document.documentElement.dataset.bhExtendedDiffDebug;
}

function tick(state: ExtendedDiffState) {
  if (state.disposed || state.failed) return;
  const routeKey = getRouteKey();
  if (state.routeKey !== routeKey) {
    resetForRoute(state);
    state.routeKey = routeKey;
  }
  if (!isDiffViewActive()) {
    if (state.active) resetForRoute(state);
    return;
  }
  const sessionText = document.documentElement.getAttribute(NATIVE_SESSION_ATTRIBUTE);
  if (sessionText) {
    try {
      const session = JSON.parse(sessionText);
      if (session.href === window.location.href && session.status === 'error') {
        stopDiffAutomation(state, session.error || 'Native editor commit subscription failed');
        return;
      }
      if (session.href === window.location.href) {
        const sessionKey = `${session.generation}:${session.reviewActionId}`;
        if (state.nativeSessionKey && state.nativeSessionKey !== sessionKey) resetForRoute(state);
        state.nativeSessionKey = sessionKey;
      }
    } catch (error) {
      stopDiffAutomation(state, error);
      return;
    }
  }
  void loadAvailableDiffs(state);
}


function scheduleObservedTick(state: ExtendedDiffState) {
  if (state.disposed || state.failed || state.refreshScheduled) return;
  state.refreshScheduled = true;
  queueMicrotask(() => {
    state.refreshScheduled = false;
    tick(state);
  });
}


function bindMutationObserver(state: ExtendedDiffState) {
  if (typeof MutationObserver !== 'function') throw new Error('Native diff DOM notifications are unavailable');
  state.mutationObserver = new MutationObserver((mutations) => {
    const owned = '#bh-segmentation-mode-controls, .bh-waveform-overlay-layer, [id^="babel-helper-native-failure-"], ' +
      '#babel-helper-appeal-marks, [data-babel-helper-appeal-panel], [data-babel-helper-lookup-panel]';
    const relevant = mutations.some((mutation) => {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      if (target?.closest(owned)) return false;
      if (mutation.type === 'attributes') return true;
      if (mutation.type === 'characterData') return Boolean(target?.closest('[role="combobox"], [data-transcript-scroll]'));
      return [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)]
        .some((node) => !(node instanceof Element) || !node.matches(owned));
    });
    if (relevant) scheduleObservedTick(state);
  });
  // Keep one observer on the stable document root so a replaced main/task is visible.
  state.mutationObserver.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['aria-checked', 'data-state', NATIVE_SESSION_ATTRIBUTE]
  });
}

function bindPerformanceObserver(state: ExtendedDiffState) {
  if (typeof PerformanceObserver !== 'function') throw new Error('Native diff resource notifications are unavailable');
  state.performanceObserver = new PerformanceObserver((list) => {
    if (list.getEntries().some((entry) =>
      entry.name.includes('/api/trpc/transcriptions.getTranscriptionDiff') ||
      (entry.name.includes('/api/trpc/') && entry.name.includes('getReviewActionsForChunk')))) {
      scheduleObservedTick(state);
    }
  });
  state.performanceObserver.observe({ entryTypes: ['resource'] });
}

export function registerExtendedDiffViewService(helper: any) {
  if (!helper || helper.__extendedDiffViewRegistered) return;
  helper.__extendedDiffViewRegistered = true;
  const state: ExtendedDiffState = {
    helper,
    refreshScheduled: false,
    refreshPending: false,
    listenerCleanup: [],
    nativeSessionKey: '',
    nativeGeneration: null,
    nativeEditorGeneration: null,
    nativeDiffSignature: '',
    failed: false,
    mutationObserver: null,
    performanceObserver: null,
    routeKey: '',
    active: false,
    loadGeneration: 0,
    disposed: false,
    loading: false,
    lastLoadError: '',
    diff: null,
    appliedRecoveredDiffSignature: '',
    pendingRecoveredDiffSignature: '',
    overlayMode: 'fusion',
    appeal: null
  };

  try {
    bindMutationObserver(state);
    bindPerformanceObserver(state);
    const onChange = () => scheduleObservedTick(state);
    for (const event of [NATIVE_ROUTE_EVENT, 'babel-helper:native-editor-commit', NATIVE_SESSION_EVENT, 'popstate', 'pageshow']) {
      window.addEventListener(event, onChange);
      state.listenerCleanup.push(() => window.removeEventListener(event, onChange));
    }
    // Overlays computed before the responder answered repaint with lane identity once it loads.
    void waveformBridge.inject().then((ready) => {
      if (ready) scheduleObservedTick(state);
    });
    tick(state);
  } catch (error) {
    stopDiffAutomation(state, error);
  }
  helper.unbindExtendedDiffView = function unbindExtendedDiffView() {
    state.disposed = true;
    state.listenerCleanup.splice(0).forEach((cleanup) => cleanup());
    state.mutationObserver?.disconnect();
    state.mutationObserver = null;
    state.performanceObserver?.disconnect();
    state.performanceObserver = null;
    resetForRoute(state);
    state.appeal?.dispose();
    state.appeal = null;
    delete helper.unbindExtendedDiffView;
    helper.__extendedDiffViewRegistered = false;
  };
}
