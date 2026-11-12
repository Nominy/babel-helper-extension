// @ts-nocheck
import { findBabelEditorFiber, readBabelPlaybackBindings, subscribeBabelEditorCommits, readBabelTurnIdentity } from '@nominy/babel-babel-runtime';
import { getActiveEditorMode } from '../../core/editor-mode';
import {
  CLASSIC_SPEAKER_SELECTOR, NATIVE_SPEAKER_SELECT_SELECTOR,
  getRegionsPlugin, isObjectLike, isVisibleWaveHost, normalizeColor, readStyleValue, resolveWaveLane, safe
} from './wave-lanes';
import { WAVEFORM_THEME_BRIDGE_KEY } from '../../content/website-appearance-contract';
import { CLASSIC_ROW_SELECTOR } from '../../core/babel-editor-contract';
import { BRIDGE_TEARDOWN_EVENT } from '../../core/window-bridge';
// Wavesurfer paints the waveform into a canvas and the regions plugin writes its colours as
// inline styles inside a shadow root, so neither can be themed from a page stylesheet. This
// page-world bridge reads the workbench's native WaveSurfer registry and drives only its
// current instances, remembering every value it overwrites so a disable restores the page.
//
// The dashboard colours a lane `palette[(speaker === null ? sortedIndex : speaker - 1) % palette.length]`
// over six colours (sortedIndex: its place among recordings sorted by speaker, unnumbered last).
// The bridge applies the same rule to Helper's six slots: `detail.lanes` is six slots and a lane
// picks `lanes[paletteIndex % 6]`, so Speakers 1 and 3 keep their own colours across a gap.
// Registry recording IDs and the authoritative recording array determine lane identity; DOM
// order never substitutes for missing identity.
//
// The payload is exactly `{ enabled, lanes }`: the runtime derives every slot colour from the
// core palette (wave from the shared wave colour, progress/region from the speaker colour,
// cursor from the text colour) and the bridge only places them. A lane without a slot is left
// entirely native, which is also what a disabled group looks like.
//
// Ownership split with website-appearance.css: the bridge owns the canvas colours
// (waveColor/progressColor), the cursor and the region fill/border of a stamped lane; the
// stylesheet owns the lane frame and native turn speaker controls, keyed off the
// `data-babel-helper-lane-slot` / `data-babel-helper-lane-index` /
// `data-babel-helper-speaker-label` attributes this bridge stamps on the wavesurfer host and
// on the lane root.
(function waveformThemeBridge() {
  const CONFIG_EVENT = 'babel-helper-waveform-theme-config';
  const GLOBAL_KEY = WAVEFORM_THEME_BRIDGE_KEY;
  const RESCAN_DELAY_MS = 160;
  const LANE_SLOT_COUNT = 6;
  // The app renders its own region fill as `rgba(r, g, b, 0.25)`; a lane slot carries an
  // opaque hex, so the bridge reproduces that translucency instead of asking for a second dial.
  const REGION_FILL_ALPHA = 0.25;

  const COLOR_KEYS = ['waveColor', 'progressColor', 'cursorColor'];
  const LANE_SLOT_KEYS = [
    'waveColor',
    'progressColor',
    'cursorColor',
    'regionColor',
    'regionBorderColor'
  ];

  const LANE_INDEX_ATTRIBUTE = 'data-babel-helper-lane-index';
  const LANE_SLOT_ATTRIBUTE = 'data-babel-helper-lane-slot';
  const LANE_LABEL_ATTRIBUTE = 'data-babel-helper-speaker-label';
  const LANE_ATTRIBUTES = [LANE_INDEX_ATTRIBUTE, LANE_SLOT_ATTRIBUTE, LANE_LABEL_ATTRIBUTE];

  const REGION_FILL_PROPERTY = 'background-color';
  // The app writes `border-left`/`border-right` shorthands with `!important`, so only an
  // `!important` longhand can recolour them, and a longhand keeps the app's own border width:
  // the bridge never introduces geometry.
  const REGION_STYLE_PROPERTIES = [REGION_FILL_PROPERTY, 'border-left-color', 'border-right-color'];
  const REGION_EVENTS = ['region-created', 'region-updated'];
  const SOURCE_EVENTS = ['load', 'decode', 'ready'];
  const OBSERVED_ATTRIBUTES = ['value', 'selected', 'data-annotation-id'];

  const existingBridge = window[GLOBAL_KEY];
  if (existingBridge) {
    if (typeof existingBridge.applyConfig === 'function') {
      return;
    }

    if (typeof existingBridge.dispose === 'function') {
      existingBridge.dispose();
    } else {
      delete window[GLOBAL_KEY];
    }
  }

  // Instance -> record. A Map (not a WeakMap) because a disable has to walk every adopted
  // instance; stale entries are pruned whenever we rescan.
  const records = new Map();
  const waveMetadata = new Map();
  let sessionId = null;
  let sessionRoot = null;
  let unsubscribeCommits = null;
  const config = {
    enabled: false,
    lanes: null
  };

  let generation = 0;
  let observer = null;
  let rescanTimer = 0;
  let disposed = false;
  // How many instances the last completed pass themed. It is what an unchanged config
  // answers with, so repeating a payload costs no scan and still reports the live figure.
  let lastApplied = 0;
  // setOptions runs page code synchronously (wavesurfer re-renders and emits), so the
  // dashboard can call back into applyConfig/refresh from inside our own write. `busy`
  // marks a pass in flight so a nested one defers instead of corrupting the records.
  let busy = false;
  // Speaker-column cells belong to a lane by label, not to any one wavesurfer instance, so
  // their stamps live beside the records and are restored with them.
  let speakerCellStamps = [];

  // A lane slot ships opaque hex; the region fill has to read as the app's translucent wash.
  // Anything that is not plain hex is handed through untouched so a future rgba/color-mix
  // value still works.
  function withRegionAlpha(color) {
    if (typeof color !== 'string') {
      return null;
    }

    const trimmed = color.trim();
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
    if (!match) {
      return trimmed ? trimmed : null;
    }

    const digits = match[1];
    const full = digits.length === 3 ? digits.replace(/./g, '$&$&') : digits;
    const red = parseInt(full.slice(0, 2), 16);
    const green = parseInt(full.slice(2, 4), 16);
    const blue = parseInt(full.slice(4, 6), 16);
    return `rgba(${red}, ${green}, ${blue}, ${REGION_FILL_ALPHA})`;
  }

  // A slot with nothing usable in it is dropped, which leaves that lane native: the frame
  // and the native speaker controls are stylesheet-owned off the stamps, so they never ride here.
  function normalizeLaneSlot(value) {
    if (!isObjectLike(value)) {
      return null;
    }

    const slot = Object.fromEntries(LANE_SLOT_KEYS.map((key) => [key, normalizeColor(safe(() => value[key], null))]));
    return LANE_SLOT_KEYS.some((key) => slot[key]) ? slot : null;
  }

  function normalizeLanes(value) {
    if (!Array.isArray(value)) {
      return null;
    }

    const lanes = Array.from({ length: LANE_SLOT_COUNT }, (_, index) => normalizeLaneSlot(value[index]));
    return lanes.some(Boolean) ? lanes : null;
  }

  // Both sides are already normalized: six slots, each either null or the five keys with a
  // string-or-null value, so a fixed 30-comparison walk decides equality without allocating.
  function lanesEqual(left, right) {
    if (left === right) {
      return true;
    }

    if (!left || !right) {
      return false;
    }

    for (let index = 0; index < LANE_SLOT_COUNT; index += 1) {
      const leftSlot = left[index];
      const rightSlot = right[index];
      if (leftSlot === rightSlot) {
        continue;
      }

      if (!leftSlot || !rightSlot) {
        return false;
      }

      for (const key of LANE_SLOT_KEYS) {
        if (leftSlot[key] !== rightSlot[key]) {
          return false;
        }
      }
    }

    return true;
  }

  function laneAttributes(meta) {
    return {
      [LANE_INDEX_ATTRIBUTE]: String(meta.laneIndex),
      [LANE_SLOT_ATTRIBUTE]: String((meta.paletteIndex % LANE_SLOT_COUNT) + 1),
      [LANE_LABEL_ATTRIBUTE]: meta.label
    };
  }

  function readWaveMetadata(instance, trackId, bindings) {
    const lane = resolveWaveLane(instance, trackId, bindings);
    // Without Babel's palette position the lane's colour is unknown; it stays native.
    if (!lane || lane.paletteIndex === null) return null;
    const previous = waveMetadata.get(instance);
    if (previous && Object.keys(lane).every((key) => previous[key] === lane[key])) return previous;
    waveMetadata.set(instance, lane);
    return lane;
  }

  function writeStyleValue(style, property, value, priority) {
    return safe(() => {
      if (!value) {
        style.removeProperty(property);
      } else {
        style.setProperty(property, value, priority || '');
      }
      return true;
    }, false);
  }

  function readAttribute(element, name) {
    return safe(() => element.getAttribute(name), null);
  }

  function writeAttribute(element, name, value) {
    return safe(() => {
      if (value == null) {
        element.removeAttribute(name);
      } else {
        element.setAttribute(name, value);
      }
      return true;
    }, false);
  }

  function stampElements(stamps, elements, values) {
    for (const element of elements) {
      if (!(element instanceof HTMLElement)) {
        continue;
      }

      let stamp = stamps.find((candidate) => candidate.element === element);
      if (!stamp) {
        const original = Object.fromEntries(LANE_ATTRIBUTES.map((name) => [name, readAttribute(element, name)]));
        stamp = { element, original, applied: {} };
        stamps.push(stamp);
      }

      for (const name of LANE_ATTRIBUTES) {
        const next = values[name];
        if (stamp.applied[name] === next && readAttribute(element, name) === next) {
          continue;
        }

        if (writeAttribute(element, name, next)) {
          stamp.applied[name] = next;
        }
      }
    }
  }

  function restoreStamps(stamps) {
    for (const stamp of stamps) {
      for (const name of LANE_ATTRIBUTES) {
        // Leave alone anything never stamped, or that the page rewrote after we stamped it.
        if (name in stamp.applied && readAttribute(stamp.element, name) === stamp.applied[name]) {
          writeAttribute(stamp.element, name, stamp.original[name]);
        }
      }
    }

    stamps.length = 0;
  }

  // Native speaker selects carry recording IDs. Labels and colours are not unique.
  function stampSpeakerCells(laneByTrackId) {
    if (!Object.keys(laneByTrackId).length) {
      restoreStamps(speakerCellStamps);
      return;
    }

    const stamped = new Set();
    const stampTurn = (attributes, elements) => {
      for (const element of elements) if (element) stamped.add(element);
      stampElements(speakerCellStamps, elements, attributes);
    };

    for (const cell of safe(() => Array.from(document.querySelectorAll(NATIVE_SPEAKER_SELECT_SELECTOR)), [])) {
      const attributes = cell instanceof HTMLElement && laneByTrackId[cell.value];
      if (attributes) stampTurn(attributes, [cell, cell.closest('section[data-annotation-id]')]);
    }
    const editorMode = getActiveEditorMode();
    if (editorMode === 'classic' || editorMode === 'tiling') for (const row of document.querySelectorAll(CLASSIC_ROW_SELECTOR)) {
      const identity = readBabelTurnIdentity(row.getAttribute('data-annotation-id'));
      const attributes = identity && laneByTrackId[identity.processedRecordingId];
      if (attributes) stampTurn(attributes, [row, row.querySelector(CLASSIC_SPEAKER_SELECTOR)]);
    }

    // Reassigned and unmounted turns must not retain obsolete lane identity.
    restoreStamps(speakerCellStamps.filter((stamp) => !stamped.has(stamp.element)));
    speakerCellStamps = speakerCellStamps.filter((stamp) => stamped.has(stamp.element));
  }

  function getRegionStyle(region) {
    const element = safe(() => region.element, null);
    if (!(element instanceof HTMLElement)) {
      return null;
    }

    return safe(() => element.style, null);
  }

  // Fill and both border longhands share one bookkeeping shape. `echo` is what the browser
  // reported straight after our write: comparing against it rather than the requested string
  // keeps a serialised `rgba(…)` from looking like a page override on every pass, while a
  // genuine repaint by the app still triggers a rewrite. `requested` is the colour that echo
  // answers, so a palette change repaints too. A missing style reads back as ''.
  function createRegionEntry(region) {
    const style = getRegionStyle(region);
    return {
      hasColor: safe(() => 'color' in region, false),
      color: safe(() => region.color, undefined),
      styles: Object.fromEntries(REGION_STYLE_PROPERTIES.map((property) => [property, {
        original: readStyleValue(style, property),
        priority: safe(() => style.getPropertyPriority(property), ''),
        echo: '',
        requested: null,
        applied: false
      }]))
    };
  }

  function applyRegionColors(region, entry, colors) {
    const style = getRegionStyle(region);
    if (!style) {
      return;
    }

    // The app re-asserts its own colours around every region event.
    for (const property of REGION_STYLE_PROPERTIES) {
      const isFill = property === REGION_FILL_PROPERTY;
      const color = isFill ? colors.fill : colors.border;
      const state = entry.styles[property];
      if (!color) {
        restoreRegionStyle(region, entry, property);
        continue;
      }

      if (state.applied && state.requested === color && readStyleValue(style, property) === state.echo) {
        continue;
      }

      // Fill: the plugin's own setter keeps its cached colour and the element in step, which
      // is what it replays on the next re-render; the direct style write is the fallback for a
      // region object that does not expose it. No `!important`: the app paints this fill with
      // a plain inline style too. Borders: the app writes `!important` shorthands, so only an
      // `!important` longhand reaches the colour, and only the colour: the width stays put.
      const wrote =
        isFill && typeof safe(() => region.setOptions, null) === 'function'
          ? safe(() => {
              region.setOptions({ color });
              return true;
            }, false)
          : writeStyleValue(style, property, color, isFill ? '' : 'important');

      if (wrote) {
        state.echo = readStyleValue(style, property);
        state.requested = color;
        state.applied = true;
      }
    }
  }

  function restoreRegionStyle(region, entry, property) {
    const state = entry.styles[property];
    if (!state.applied) {
      return;
    }

    state.applied = false;
    const style = getRegionStyle(region);
    if (style && readStyleValue(style, property) === state.echo) {
      writeStyleValue(style, property, state.original, state.priority);
    }

    // Only while the plugin cache still holds our colour: a newer native colour stays with its fill.
    if (property === REGION_FILL_PROPERTY && safe(() => region.color, undefined) === state.requested) {
      safe(() => {
        if (entry.hasColor) {
          region.color = entry.color;
        } else {
          delete region.color;
        }
        return true;
      }, false);
    }
  }

  function restoreRegion(region, entry) {
    for (const property of REGION_STYLE_PROPERTIES) {
      restoreRegionStyle(region, entry, property);
    }
  }

  function themeRegion(record, region) {
    if (!isObjectLike(region)) {
      return;
    }

    let entry = record.regions.get(region);
    if (!entry) {
      entry = createRegionEntry(region);
      record.regions.set(region, entry);
    }

    const colors = record.regionColors;
    if (!colors) {
      restoreRegion(region, entry);
      record.regions.delete(region);
      return;
    }

    // The active-region highlight is `element.style.filter = 'brightness(0.8)'`, layered on
    // top of whatever fill is in place. Recolouring the fill therefore preserves it for free,
    // and the bridge never touches `filter`.
    applyRegionColors(region, entry, colors);
  }

  function applyRegions(record) {
    if (!record.regionsPlugin) {
      return;
    }

    const list = safe(() => record.regionsPlugin.getRegions(), null);
    const live = Array.isArray(list) ? list : [];
    const liveSet = new Set(live);
    for (const region of record.regions.keys()) {
      // A removed region took our styles with it; there is nothing left to restore.
      if (!liveSet.has(region)) {
        record.regions.delete(region);
      }
    }

    for (const region of live) {
      themeRegion(record, region);
    }
  }

  function handleRegionEvent(instance, region) {
    if (disposed || !config.enabled) {
      return;
    }

    const record = records.get(instance);
    if (!record || !record.regionColors) {
      return;
    }

    // The app repaints a region's border and fill immediately, then again on a 0ms and a
    // ~50ms timer. The synchronous pass below kills the flash; the debounced rescan lands
    // after that window and wins the last word.
    scheduleRescan();
    if (busy) {
      return;
    }

    const bindings = readBabelPlaybackBindings();
    const entry = bindings?.waveTracks.find((entry) => entry.wave === instance);
    if (!entry || bindings.reviewActionId !== sessionId ||
        readWaveMetadata(instance, entry.trackId, bindings) !== record.meta) return;
    busy = true;
    try {
      themeRegion(record, region);
    } finally {
      busy = false;
    }
  }

  // Region plugins and wavesurfer instances share the emitter shape: `on` returns its own `off`.
  function subscribe(target, events, handler, unsubscribes) {
    if (typeof safe(() => target.on, null) !== 'function') {
      return;
    }

    for (const event of events) {
      const off = safe(() => target.on(event, handler), null);
      if (typeof off === 'function') {
        unsubscribes.push(off);
      }
    }
  }

  function writeInstanceOptions(instance, patch) {
    if (!Object.keys(patch).length) {
      return true;
    }

    return safe(() => {
      instance.setOptions(patch);
      return true;
    }, false);
  }

  // Every canvas colour comes from the lane's slot; there is no global fallback. A lane the
  // payload does not cover (a null slot) is the same thing a disable says: every key we own
  // goes back to native, but only while we still own it; anything the page recolored stays.
  // Returns the setOptions patch and the ownership the record holds once it lands.
  function diffOptions(instance, record, slot) {
    const patch = {};
    const applied = { ...record.applied };
    for (const key of COLOR_KEYS) {
      const next = slot && slot[key];
      if (next) {
        if (applied[key] !== next) {
          patch[key] = next;
        }
        applied[key] = next;
      } else if (key in applied) {
        if (safe(() => instance.options[key], undefined) === applied[key]) {
          patch[key] = record.original[key];
        }
        delete applied[key];
      }
    }

    return { patch, applied };
  }

  // A record is bound to one lane meta: when the meta changes, the scan restores the record and
  // builds a fresh one, so `record.meta` always describes the lane this record stamped.
  function applyToInstance(instance, meta, bindings) {
    const onRegion = (region) => handleRegionEvent(instance, region);
    let record = records.get(instance);
    if (!record) {
      record = {
        meta,
        // Presence, not truthiness: wavesurfer leaves unset colors absent from options, and
        // writing that explicit `undefined` back is what restores its native fallback.
        original: Object.fromEntries(COLOR_KEYS.map((key) => [key, safe(() => instance.options[key], undefined)])),
        applied: {},
        stamps: [],
        regions: new Map(),
        regionColors: null,
        regionsPlugin: meta.regionsPlugin,
        unsubscribes: []
      };
      records.set(instance, record);
      subscribe(record.regionsPlugin, REGION_EVENTS, onRegion, record.unsubscribes);
      subscribe(instance, SOURCE_EVENTS, scheduleRescan, record.unsubscribes);
    }

    // Slots rotate over Babel's palette position, as the dashboard palette does.
    const slot = config.lanes ? config.lanes[meta.paletteIndex % LANE_SLOT_COUNT] : null;
    const fill = slot && withRegionAlpha(slot.regionColor);
    const border = slot && slot.regionBorderColor;
    record.regionColors = fill || border ? { fill: fill || null, border: border || null } : null;

    // Stamp before writing: setOptions can re-enter the bridge (a disable triggered by the
    // dashboard from inside our own write), and that nested restore has to already see every
    // attribute we own.
    stampElements(record.stamps, [meta.host, meta.laneRoot], laneAttributes(meta));

    // Book the ownership before writing, for the same re-entrancy reason as the stamp.
    // A failed write rolls the bookkeeping back.
    const previousApplied = record.applied;
    const { patch, applied } = diffOptions(instance, record, slot);
    record.applied = applied;
    if (!writeInstanceOptions(instance, patch)) {
      record.applied = previousApplied;
      return false;
    }

    // setOptions may have re-entered and torn the record down; regions must not resurrect it.
    if (disposed || !config.enabled || records.get(instance) !== record) {
      return false;
    }
    if (!bindings.isCurrent() || readWaveMetadata(instance, meta.trackId, bindings) !== meta) {
      scheduleRescan();
      return false;
    }

    if (!record.regionsPlugin) {
      record.regionsPlugin = getRegionsPlugin(instance);
      subscribe(record.regionsPlugin, REGION_EVENTS, onRegion, record.unsubscribes);
    }

    applyRegions(record);
    return true;
  }

  function restoreInstance(instance, record) {
    const { patch } = diffOptions(instance, record, null);
    for (const off of record.unsubscribes) {
      safe(() => {
        off();
        return true;
      }, false);
    }
    record.unsubscribes.length = 0;
    for (const [region, entry] of record.regions) {
      restoreRegion(region, entry);
    }
    record.regions.clear();
    restoreStamps(record.stamps);
    writeInstanceOptions(instance, patch);
  }

  function restoreAll() {
    // A restore may itself be nested inside a scan, so the flag is saved and put back
    // rather than cleared; it must never run under a re-entry guard of its own, because
    // skipping it would leave our colors on the instances after a disable.
    const wasBusy = busy;
    busy = true;
    try {
      for (const [instance, record] of Array.from(records.entries())) {
        restoreInstance(instance, record);
      }

      restoreStamps(speakerCellStamps);
      records.clear();
      waveMetadata.clear();
    } finally {
      busy = wasBusy;
    }
  }

  function pruneRecords(live) {
    for (const [instance, record] of records) {
      if (live.has(instance)) continue;
      records.delete(instance);
      restoreInstance(instance, record);
    }
    for (const instance of waveMetadata.keys()) {
      if (!live.has(instance)) waveMetadata.delete(instance);
    }
  }

  function applyCurrentConfig() {
    if (disposed || !config.enabled) {
      return 0;
    }

    if (busy) {
      // Re-entered from page code that our own write woke up. Never recurse: let the
      // debounced rescan reconcile once the outer pass has unwound.
      scheduleRescan();
      return 0;
    }

    const scanGeneration = generation;
    let applied = 0;
    busy = true;
    try {
      const bindings = readBabelPlaybackBindings();
      if (!bindings) {
        restoreAll();
        endSession();
        lastApplied = 0;
        return 0;
      }
      let editorRoot = findBabelEditorFiber();
      while (editorRoot?.return) editorRoot = editorRoot.return;
      const currentRoot = editorRoot?.stateNode;
      if (sessionId !== bindings.reviewActionId || sessionRoot !== currentRoot) {
        restoreAll();
        if (disposed || generation !== scanGeneration) return 0;
        endSession();
        sessionId = bindings.reviewActionId;
        sessionRoot = currentRoot;
      }
      if (!unsubscribeCommits) {
        // Native commits also cover property-only speaker changes and registry updates.
        // Failure to acquire the verified hook is explicit, not a polling fallback.
        unsubscribeCommits = subscribeBabelEditorCommits(scheduleRescan);
      }
      const live = new Set();
      const ambiguous = new Set();
      const laneByTrackId = Object.create(null);
      for (const entry of bindings.waveTracks) {
        const instance = entry.wave;
        if (ambiguous.has(instance)) continue;
        if (live.has(instance)) {
          live.delete(instance);
          ambiguous.add(instance);
          continue;
        }
        const meta = readWaveMetadata(instance, entry.trackId, bindings);
        if (!meta || !meta.host.isConnected) continue;
        live.add(instance);
      }
      pruneRecords(live);
      const superseded = () => disposed || generation !== scanGeneration || !bindings.isCurrent();
      for (const instance of live) {
        if (superseded()) break;
        const meta = waveMetadata.get(instance);
        const record = records.get(instance);
        if (record && record.meta !== meta) {
          records.delete(instance);
          restoreInstance(instance, record);
          if (superseded()) break;
        }
        // Hidden native lanes remain owned/restorable but do not require canvas work.
        if (!isVisibleWaveHost(meta.host)) continue;
        laneByTrackId[meta.trackId] = laneAttributes(meta);
        if (applyToInstance(instance, meta, bindings)) applied += 1;
      }

      if (!superseded() && config.enabled) {
        stampSpeakerCells(laneByTrackId);
      }
    } finally {
      busy = false;
    }

    if (generation !== scanGeneration) {
      scheduleRescan();
    }

    // Only a pass that actually ran reports; the guarded early returns above leave the last
    // real count in place so an unchanged-config call can answer without rescanning.
    lastApplied = applied;
    return applied;
  }

  function cancelRescan() {
    if (rescanTimer) {
      clearTimeout(rescanTimer);
      rescanTimer = 0;
    }
  }

  function scheduleRescan() {
    if (disposed || !config.enabled || rescanTimer) {
      return;
    }

    const scheduledGeneration = generation;
    rescanTimer = setTimeout(() => {
      rescanTimer = 0;
      if (disposed || !config.enabled || scheduledGeneration !== generation) {
        return;
      }

      applyCurrentConfig();
    }, RESCAN_DELAY_MS);
  }

  function startObserver() {
    if (observer || typeof MutationObserver !== 'function') {
      return;
    }

    const root = document.body instanceof HTMLElement ? document.body : document.documentElement;
    if (!root) {
      return;
    }

    // Select options and turn identity can update without mounting a new lane.
    observer = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => mutation.type === 'attributes'
        ? OBSERVED_ATTRIBUTES.includes(mutation.attributeName)
        : Array.from(mutation.addedNodes).some((node) => node instanceof HTMLElement))) {
        scheduleRescan();
      }
    });
    safe(() => observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: OBSERVED_ATTRIBUTES }), null);
  }

  function handleSpeakerChange(event) {
    if (event.target instanceof Element && event.target.matches(NATIVE_SPEAKER_SELECT_SELECTOR)) {
      scheduleRescan();
    }
  }

  function endSession() {
    if (unsubscribeCommits) unsubscribeCommits();
    unsubscribeCommits = null;
    sessionId = null;
    sessionRoot = null;
  }

  function stopObserver() {
    cancelRescan();
    endSession();
    safe(() => observer.disconnect(), null);
    observer = null;
  }

  function applyConfig(detail) {
    if (disposed) {
      return 0;
    }

    const next = detail && typeof detail === 'object' ? detail : {};
    const enabled = Boolean(next.enabled);
    const lanes = normalizeLanes(next.lanes);

    // A colour drag re-dispatches this payload on every pointer move, and most of those
    // dispatches carry exactly what the page already wears: the dial that moved feeds a
    // token no lane slot reads, or the same slot arrived twice inside one frame. Everything
    // below reconciles the native registry, speaker cells and lane options, so an unchanged
    // payload stops here. It stops before the rescan is cancelled too: a reconciliation
    // already in flight is still owed to this very config, so dropping it would strand a
    // lane that mounted mid-debounce.
    if (enabled === config.enabled && lanesEqual(lanes, config.lanes)) {
      return config.enabled ? lastApplied : 0;
    }

    // A pending rescan belongs to the previous generation; drop it so a lane mounting right
    // after this change can arm a fresh timer instead of being swallowed by the stale one.
    cancelRescan();
    generation += 1;
    config.enabled = enabled;
    config.lanes = lanes;

    if (!config.enabled) {
      // Nothing is owned while disabled, so restoring after a disabled→disabled change is a no-op.
      stopObserver();
      restoreAll();
      lastApplied = 0;
      return 0;
    }

    const applied = applyCurrentConfig();
    startObserver();
    return applied;
  }

  function handleConfigEvent(event) {
    applyConfig(event && event.detail);
  }

  function dispose() {
    if (disposed) {
      return;
    }

    disposed = true;
    stopObserver();
    restoreAll();
    config.enabled = false;
    config.lanes = null;
    window.removeEventListener(CONFIG_EVENT, handleConfigEvent, true);
    window.removeEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
    document.removeEventListener('change', handleSpeakerChange, true);
    delete window[GLOBAL_KEY];
  }

  window.addEventListener(CONFIG_EVENT, handleConfigEvent, true);
  window.addEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
  document.addEventListener('change', handleSpeakerChange, true);

  window[GLOBAL_KEY] = {
    applyConfig,
    getConfig: () => ({
      enabled: config.enabled,
      lanes: config.lanes ? config.lanes.map((slot) => (slot ? { ...slot } : null)) : null
    }),
    refresh: () => applyCurrentConfig(),
    instanceCount: () => records.size,
    laneInfo: () =>
      Array.from(records.values(), ({ meta }) => ({ laneIndex: meta.laneIndex, label: meta.label, trackId: meta.trackId }))
        .sort((left, right) => left.laneIndex - right.laneIndex),
    dispose
  };
})();
