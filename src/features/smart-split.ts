// @ts-nocheck
import { splitAutoSegmentTextAtFloorOffset, splitAutoSegmentTextByWordRatio } from './auto-segmentation/text-allocation';
import { getCurrentL0PlaybackTimingIndex } from '../content/l0-timing-listener';
import { computeL0CutBoundaryCharacterOffset, computeL0TimedCharacterOffset } from '../services/l0-word-timing-alignment';
import { buildL0TimingLaneAliases, captureL0TaskGuard, resolveL0TimingTrack } from '../services/l0-timing-identity';
import type { TimelineModules } from '../services/timeline-selection-service';
import { replaceClassicEditorValues } from '../site/editor-control';

export function registerSmartSplit(helper: any, api: Pick<TimelineModules, 'site' | 'segmentation' | 'selection' | 'edge'>) {
  const ROW_WAIT_MS = 1200;
  const POLL_MS = 40;

  function captureSplitTaskGuard() {
    const reviewActionId = helper.state.nativeSessionAdmission?.reviewActionId;
    const revision = helper.state.sessionLifecycleRevision;
    const currentAudio = captureL0TaskGuard({ includeAudioVariant: true });
    return () => Boolean(reviewActionId &&
      helper.state.nativeSessionAdmission?.reviewActionId === reviewActionId &&
      helper.state.sessionLifecycleRevision === revision && currentAudio());
  }

  function isSmartSplitClickEvent(event) {
    return Boolean(event && event.button === 0 && !event.altKey && event.shiftKey && (event.ctrlKey || event.metaKey));
  }

  function createSplitPlan(sourceRow, speakerKey, sourceRange, splitSeconds) {
    const rows = helper.getTranscriptRows();
    const sourceRowIndex = rows.indexOf(sourceRow);
    if (sourceRowIndex < 0) {
      return null;
    }
    return {
      isCurrentTask: captureSplitTaskGuard(),
      sourceRow,
      sourceRowIndex,
      rowCount: rows.length,
      speakerKey,
      sourceText: helper.getRowTextValue(sourceRow),
      timingLaneAliases: api.segmentation.getL0TimingLaneAliases(sourceRow, speakerKey),
      sourceRange,
      splitSeconds
    };
  }

  function buildSmartSplitPlanForRow(row, splitSeconds, speakerKey) {
    if (!(row instanceof HTMLElement) || !Number.isFinite(splitSeconds)) {
      return null;
    }
    const range = api.site.getRowTimeRange(row);
    const guard = api.segmentation.AUTO_SEGMENT_SPLIT_EDGE_GUARD_SECONDS;
    if (!range || splitSeconds <= range.startSeconds + guard || splitSeconds >= range.endSeconds - guard) {
      return null;
    }
    const sourceSpeakerKey = (typeof speakerKey === 'string' && speakerKey) || helper.getRowSpeakerKey(row);
    return createSplitPlan(row, sourceSpeakerKey, range, splitSeconds);
  }

  function buildSmartSplitPlanForRegion(entry, pivotPx, container, selectionTarget) {
    const speakerKey = selectionTarget?.processedRecordingId || api.site.getSpeakerKeyForContainer(container);
    let sourceRow;
    if (selectionTarget) {
      const matches = helper.getTranscriptRows().filter(row => {
        const identity = helper.getRowIdentity(row);
        return identity?.annotationId === entry.annotationId &&
          identity.processedRecordingId === selectionTarget.processedRecordingId;
      });
      if (matches.length !== 1) return null;
      sourceRow = matches[0];
    } else {
      sourceRow = api.site.findRowByTimeLabels(entry.startText, entry.endText, { speakerKey });
      const scale = !(sourceRow instanceof HTMLElement) && container instanceof HTMLElement
        ? api.site.getLaneTimeScale(container) : null;
      if (scale && Number.isFinite(scale.secondsPerPx) && scale.secondsPerPx > 0) {
        sourceRow = api.site.findRowByTimeRange(
          scale.offsetSeconds + entry.leftPx * scale.secondsPerPx,
          scale.offsetSeconds + entry.rightPx * scale.secondsPerPx,
          { speakerKey }
        );
      }
    }
    if (!(sourceRow instanceof HTMLElement)) {
      return null;
    }

    const sourceRange = api.site.getRowTimeRange(sourceRow);
    if (!sourceRange || (selectionTarget &&
        (sourceRange.startSeconds !== entry.startSeconds || sourceRange.endSeconds !== entry.endSeconds))) {
      return null;
    }
    const width = entry.rightPx - entry.leftPx;
    const ratio = width > 0 ? api.site.clamp((pivotPx - entry.leftPx) / width, 0, 1) : 0.5;
    const splitSeconds = sourceRange.startSeconds + ratio * (sourceRange.endSeconds - sourceRange.startSeconds);
    return createSplitPlan(sourceRow, speakerKey, sourceRange, splitSeconds);
  }

  // After the native split lands, the source index holds the left half and the
  // next same-speaker row holds the right half.
  function findCompletedSplitRows(plan) {
    const rows = helper.getTranscriptRows();
    if (rows.length < plan.rowCount + 1) {
      return null;
    }
    const speakerKey = (typeof plan.speakerKey === 'string' && plan.speakerKey) ||
      helper.getRowSpeakerKey(plan.sourceRow);
    const matchesSpeaker = row =>
      row instanceof HTMLElement && (!speakerKey || helper.getRowSpeakerKey(row) === speakerKey);
    const leftRow = rows.slice(0, plan.sourceRowIndex + 1).reverse().find(matchesSpeaker);
    const rightRow = rows.slice(plan.sourceRowIndex + 1).find(matchesSpeaker);
    return leftRow && rightRow && helper.rowsShareSpeaker(leftRow, rightRow) ? { leftRow, rightRow } : null;
  }

  function rowSignature(row, speakerKey, text) {
    const labels = api.site.getRowTimeLabels(row);
    return [speakerKey || '', labels?.startText || '', labels?.endText || '', text].join('|');
  }

  // Babel's own split duplicates the source text into two adjacent rows; find
  // a duplicated pair that did not exist when the click was captured.
  function findNewDuplicateSplitRows(previousSignatures, speakerKey) {
    const allRows = helper.getTranscriptRows();
    const rows = speakerKey ? allRows.filter(row => helper.getRowSpeakerKey(row) === speakerKey) : allRows;

    for (let index = 0; index + 1 < rows.length; index += 1) {
      const leftRow = rows[index];
      const rightRow = rows[index + 1];
      if (!helper.rowsShareSpeaker(leftRow, rightRow)) {
        continue;
      }

      const pairSpeakerKey = helper.getRowSpeakerKey(leftRow);
      const leftText = helper.getRowTextValue(leftRow).trim();
      const rightText = helper.getRowTextValue(rightRow).trim();
      if (!leftText || leftText !== rightText) {
        continue;
      }
      if (previousSignatures.has(rowSignature(leftRow, pairSpeakerKey, leftText)) &&
          previousSignatures.has(rowSignature(rightRow, pairSpeakerKey, rightText))) {
        continue;
      }

      const leftRange = api.site.getRowTimeRange(leftRow);
      const rightRange = api.site.getRowTimeRange(rightRow);
      if (!leftRange || !rightRange ||
          !(leftRange.endSeconds - leftRange.startSeconds > 0) ||
          !(rightRange.endSeconds - rightRange.startSeconds > 0)) {
        continue;
      }

      return {
        leftRow,
        rightRow,
        speakerKey: pairSpeakerKey,
        sourceText: leftText,
        timingLaneAliases: api.segmentation.getL0TimingLaneAliases(leftRow, pairSpeakerKey),
        sourceRange: { startSeconds: leftRange.startSeconds, endSeconds: rightRange.endSeconds },
        splitSeconds: leftRange.endSeconds
      };
    }

    return null;
  }

  function getSmartSplitTextParts(plan) {
    if (typeof plan?.sourceText !== 'string') return null;
    if (plan.isCurrentTask && !plan.isCurrentTask()) return null;
    const { sourceText, sourceRange: range, splitSeconds } = plan;
    if (!range || !Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds) ||
        !Number.isFinite(splitSeconds) || splitSeconds <= range.startSeconds ||
        splitSeconds >= range.endSeconds) return null;
    if (!sourceText.trim()) {
      return { firstText: '', secondText: '', splitCount: 0, wordCount: 0, source: 'empty' };
    }
    const timingTrack = resolveL0TimingTrack(
      getCurrentL0PlaybackTimingIndex(helper.state, helper),
      plan.timingLaneAliases || buildL0TimingLaneAliases({ speakerKey: plan.speakerKey })
    );
    if (timingTrack) {
      const completedOffset = computeL0CutBoundaryCharacterOffset(sourceText, timingTrack.tokens, range, splitSeconds);
      if (completedOffset !== null) {
        return { ...splitAutoSegmentTextAtFloorOffset(sourceText, completedOffset), source: 'l0-completed-word' };
      }
      const alignedOffset = computeL0TimedCharacterOffset(sourceText, timingTrack.tokens, range, splitSeconds);
      if (alignedOffset !== null) {
        return { ...splitAutoSegmentTextAtFloorOffset(sourceText, alignedOffset), source: 'l0-interpolated' };
      }
    }
    return splitAutoSegmentTextByWordRatio(sourceText,
      (splitSeconds - range.startSeconds) / (range.endSeconds - range.startSeconds));
  }

  function applySmartSplitTextParts(leftRow, rightRow, parts) {
    const leftEditor = helper.getRowEditor(leftRow);
    const rightEditor = helper.getRowEditor(rightRow);
    if (!leftEditor || !rightEditor || leftEditor.readOnly || rightEditor.readOnly) {
      return false;
    }
    const classic = replaceClassicEditorValues([
      { control: leftEditor, text: parts.firstText }, { control: rightEditor, text: parts.secondText }
    ]);
    if (classic !== null) return classic;
    const wroteLeft = helper.setEditableValue(leftEditor, parts.firstText);
    const wroteRight = helper.setEditableValue(rightEditor, parts.secondText);
    return Boolean(wroteLeft && wroteRight);
  }

  async function applySmartSplitFromDuplicateRows(context) {
    if (!context.isCurrentTask()) return;
    const detected = await helper.waitFor(
      () => findNewDuplicateSplitRows(context.rowSignatures, context.speakerKey), ROW_WAIT_MS, POLL_MS);
    if (!detected || !context.isCurrentTask()) return;
    const parts = getSmartSplitTextParts(detected);
    if (parts?.wordCount) applySmartSplitTextParts(detected.leftRow, detected.rightRow, parts);
  }

  async function applySmartSplit(plan) {
    const { isCurrentTask, sourceText } = plan;
    if (!sourceText || !isCurrentTask()) return;
    const rows = await helper.waitFor(() => findCompletedSplitRows(plan), ROW_WAIT_MS, POLL_MS);
    if (!rows || !isCurrentTask()) return;
    const parts = getSmartSplitTextParts(plan);
    if (!parts?.wordCount) return;

    const readyState = await helper.waitFor(() => {
      const leftText = helper.getRowTextValue(rows.leftRow).trim();
      const rightText = helper.getRowTextValue(rows.rightRow).trim();
      if (!leftText && !rightText) return null;
      // Let Babel finish its own duplicated-text write before we overwrite it.
      return { duplicated: leftText === sourceText || rightText === sourceText || leftText === rightText };
    }, 800, POLL_MS);
    if (readyState?.duplicated) {
      await helper.sleep(80);
    }

    const applyOnce = () => isCurrentTask() && applySmartSplitTextParts(rows.leftRow, rows.rightRow, parts);
    if (!applyOnce()) return;
    await helper.sleep(140);
    if (!isCurrentTask()) return;
    // Repair only Babel's late duplicated-text write; any other text is a user edit.
    const duplicate = sourceText.trim();
    const leftText = helper.getRowTextValue(rows.leftRow).trim();
    const rightText = helper.getRowTextValue(rows.rightRow).trim();
    if ((leftText !== parts.firstText || rightText !== parts.secondText) &&
        (leftText === parts.firstText || leftText === duplicate) &&
        (rightText === parts.secondText || rightText === duplicate)) {
      applyOnce();
    }
  }

  function getSmartSplitClickDraft(event) {
    if (!isSmartSplitClickEvent(event)) {
      return null;
    }

    let sourceRegion = null;
    let container = null;
    const adoptRegion = region => {
      sourceRegion = region;
      if (region.parentElement instanceof HTMLElement) container = region.parentElement;
    };
    for (const node of typeof event.composedPath === 'function' ? event.composedPath() : []) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }
      if (node.hasAttribute(api.selection.CUT_PREVIEW_ATTR)) {
        return null;
      }
      if (!sourceRegion && api.site.isRegionHandle(node)) {
        const owningRegion = api.site.getOwningRegionBody(node);
        if (owningRegion) adoptRegion(owningRegion);
        continue;
      }
      if (!sourceRegion && api.site.isRegionBody(node)) {
        adoptRegion(node);
      }
      if (!container && api.site.getRegionElements(node).length) {
        container = node;
      }
      if (!container && node.parentElement instanceof HTMLElement &&
          api.site.getRegionElements(node.parentElement).length) {
        container = node.parentElement;
      }
    }

    const lastContainer = helper.state.cutLastContainer;
    if (!container && lastContainer instanceof HTMLElement && lastContainer.isConnected) {
      container = lastContainer;
    }
    const snapshot = container ? api.site.collectRegionSnapshot(container) : null;
    if (!snapshot) {
      return null;
    }

    const localX = api.site.clamp(event.clientX - snapshot.containerRect.left, 0, snapshot.containerRect.width);
    const tolerance = 2;
    let entry = (sourceRegion && snapshot.bounds.find(candidate => candidate.region === sourceRegion)) ||
      snapshot.bounds.find(candidate => localX >= candidate.leftPx - tolerance && localX <= candidate.rightPx + tolerance);
    if (!entry) {
      let bestDistance = Infinity;
      for (const candidate of snapshot.bounds) {
        const distance = Math.abs((candidate.leftPx + candidate.rightPx) / 2 - localX);
        if (distance < bestDistance) {
          bestDistance = distance;
          entry = candidate;
        }
      }
    }
    if (!entry) {
      return null;
    }

    return buildSmartSplitPlanForRegion(entry, api.site.clamp(localX, entry.leftPx, entry.rightPx), container);
  }

  function captureSmartSplitClickDraft(event) {
    if (!isSmartSplitClickEvent(event)) {
      helper.state.smartSplitClickDraft = null;
      helper.state.smartSplitClickContext = null;
      return;
    }

    const draft = getSmartSplitClickDraft(event);
    helper.state.smartSplitClickContext = {
      isCurrentTask: captureSplitTaskGuard(),
      speakerKey: (typeof draft?.speakerKey === 'string' && draft.speakerKey) ||
        api.site.getSpeakerKeyForContainer(helper.state.cutLastContainer),
      rowSignatures: new Set(helper.getTranscriptRows().map(row =>
        rowSignature(row, helper.getRowSpeakerKey(row), helper.getRowTextValue(row).trim())))
    };
    helper.state.smartSplitClickDraft = draft;
  }

  function handleSmartSplitClick(event) {
    if (typeof helper.runtime?.isSessionInteractive === 'function' && !helper.runtime.isSessionInteractive()) {
      return;
    }
    if (helper.state.cutCommitPending) {
      return;
    }
    if (api.edge.isAltTimelineEdgeClickEvent(event) && api.selection.getTimelineLaneFromEvent(event)) {
      api.edge.suppressAltTimelineEdgeEvent(event);
      return;
    }

    const isSplitClick = isSmartSplitClickEvent(event);
    const context = helper.state.smartSplitClickContext;
    const draft = isSplitClick ? helper.state.smartSplitClickDraft || getSmartSplitClickDraft(event) : null;
    helper.state.smartSplitClickDraft = null;
    helper.state.smartSplitClickContext = null;
    if (draft) {
      void applySmartSplit(draft);
    } else if (isSplitClick && context) {
      void applySmartSplitFromDuplicateRows(context);
    }
  }

  return { buildSmartSplitPlanForRow, getSmartSplitTextParts, buildSmartSplitPlanForRegion, captureSmartSplitClickDraft, handleSmartSplitClick };
}
