// @ts-nocheck
import { applyComponent } from '@nominy/babel-extension-frontend';
import { createMagnifierBridgeClient } from '../services/bridge-client-service';
import { getZoomToolbarElement } from '../site/waveform-resolvers';
import type { FeatureModule } from '../core/types';
import { createSwitchFeature } from './page-switch-features';

export function registerMinimapService(helper: any) {
  if (!helper || helper.__minimapRegistered) {
    return;
  }

  helper.__minimapRegistered = true;

  const MINIMAP_ATTR = 'data-babel-helper-minimap';
  const HOST_ATTR = 'data-babel-helper-minimap-host';
  const MINIMAP_HEIGHT = '44px';
  const MUTATION_DEBOUNCE_MS = 220;
  const OVERLAY = { position: 'absolute', inset: '0', pointerEvents: 'none' };

  const callBridge = createMagnifierBridgeClient('minimap-request-');
  let markerId = 0;

  helper.state.minimap = null;

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function createStyled(tag, style) {
    const element = document.createElement(tag);
    Object.assign(element.style, style);
    return element;
  }

  function resolveWaveformHosts(minimap) {
    // Retain hidden candidates too: visibility-only lane restoration adds no DOM nodes.
    minimap.knownHosts = Array.from(document.querySelectorAll('div')).filter(node =>
      node instanceof HTMLDivElement && node.shadowRoot instanceof ShadowRoot &&
      node.shadowRoot.querySelector('[part="wrapper"]') instanceof HTMLElement &&
      node.shadowRoot.querySelector('[part="scroll"]') instanceof HTMLElement);
    return minimap.knownHosts.filter(node =>
      helper.isVisible(node) && helper.isVisible(node.shadowRoot.querySelector('[part="scroll"]')));
  }

  function findPlaceholder() {
    const toolbar = getZoomToolbarElement();
    if (!toolbar) {
      return null;
    }

    const existing = toolbar.querySelector('[' + MINIMAP_ATTR + ']');
    if (existing instanceof HTMLElement) {
      return existing;
    }

    const minimap = createStyled('div', {
      position: 'relative', flex: '1 1 0', minWidth: '180px', height: MINIMAP_HEIGHT, minHeight: MINIMAP_HEIGHT,
      boxSizing: 'border-box', overflow: 'hidden', cursor: 'pointer', userSelect: 'none', touchAction: 'none',
      alignSelf: 'stretch'
    });
    minimap.setAttribute(MINIMAP_ATTR, 'true');
    applyComponent(minimap, 'surface', { accent: 'white' });
    toolbar.appendChild(minimap);
    return minimap;
  }

  function createTrackLane() {
    const lane = createStyled('div', {
      position: 'absolute', left: '0', width: '100%', boxSizing: 'border-box', overflow: 'hidden', pointerEvents: 'none'
    });
    const waveform = createStyled('canvas', { ...OVERLAY, width: '100%', height: '100%', zIndex: '1', display: 'block' });
    const regions = createStyled('div', { ...OVERLAY, zIndex: '2' });
    lane.append(
      createStyled('div', { position: 'absolute', inset: '0', background: 'rgba(148, 163, 184, 0.08)' }),
      waveform,
      regions
    );
    return { lane, waveform, regions };
  }

  function clearLane(lane) {
    lane.regions.replaceChildren();
    lane.waveform.getContext('2d')?.clearRect(0, 0, lane.waveform.width, lane.waveform.height);
  }

  function layoutTrackLanes(minimap, count) {
    while (minimap.lanes.length < count) {
      const lane = createTrackLane();
      minimap.surface.insertBefore(lane.lane, minimap.viewport);
      minimap.lanes.push(lane);
    }
    const laneHeight = 100 / count;
    minimap.lanes.forEach((lane, index) => {
      if (index >= count) {
        lane.lane.style.display = 'none';
        clearLane(lane);
        return;
      }
      Object.assign(lane.lane.style, {
        display: 'block',
        top: index * laneHeight + '%',
        height: laneHeight + '%',
        borderTop: index === 0 ? '0' : '1px solid rgba(148, 163, 184, 0.28)'
      });
    });
  }

  function renderRegions(regionRoot, entries, duration) {
    const nodes = [];
    for (const entry of duration > 0 && Array.isArray(entries) ? entries : []) {
      const start = Number(entry?.start);
      const end = Number(entry?.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        continue;
      }

      nodes.push(createStyled('div', {
        position: 'absolute',
        left: clamp((start / duration) * 100, 0, 100) + '%',
        top: '3px',
        bottom: '3px',
        width: clamp(((end - start) / duration) * 100, 0.35, 100) + '%',
        minWidth: '1px',
        boxSizing: 'border-box',
        borderRadius: entry.borderRadius || '2px',
        backgroundColor: entry.backgroundColor || 'rgba(176, 131, 255, 0.25)',
        opacity: '0.7',
        borderLeft: entry.borderLeft || '',
        borderRight: entry.borderRight || '',
        filter: entry.filter || ''
      }));
    }
    regionRoot.replaceChildren(...nodes);
  }

  function drawMinimapWaveform(canvas, peaks) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));

    if (canvas.width !== w) {
      canvas.width = w;
    }
    if (canvas.height !== h) {
      canvas.height = h;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    ctx.clearRect(0, 0, w, h);
    if (!Array.isArray(peaks) || !peaks.length) {
      return;
    }

    const amplitude = peak => Math.abs(Number(peak) || 0);
    const maxP = peaks.reduce((max, peak) => Math.max(max, amplitude(peak)), 0);
    const scale = maxP > 0 ? 1 / maxP : 1;
    const mid = h / 2;
    const barW = w / peaks.length;
    ctx.fillStyle = 'rgba(71, 85, 105, 0.55)';
    peaks.forEach((peak, i) => {
      const amp = Math.min(1, amplitude(peak) * scale) * mid * 0.9;
      ctx.fillRect(i * barW, mid - amp, Math.max(1, barW + 0.5), amp * 2);
    });
  }

  function renderViewport(minimap, track) {
    const totalWidth = Number(track.totalWidth) || 0;
    const visibleWidth = Number(track.visibleWidth) || 0;
    const style = minimap.viewport.style;
    if (!(totalWidth > 0 && visibleWidth > 0)) {
      style.display = 'none';
      return;
    }

    style.display = 'block';
    style.left = clamp(((Number(track.scrollLeft) || 0) / totalWidth) * 100, 0, 100) + '%';
    style.width = clamp((visibleWidth / totalWidth) * 100, 0, 100) + '%';
  }

  function clearRender(minimap) {
    minimap.duration = 0;
    minimap.fullSyncOk = false;
    layoutTrackLanes(minimap, 1);
    clearLane(minimap.lanes[0]);
    minimap.viewport.style.display = 'none';
  }

  function observeContainerOnly(minimap) {
    minimap.resizeObserver.disconnect();
    minimap.resizeObserver.observe(minimap.container);
  }

  function ensureContainer(minimap) {
    const container = findPlaceholder();
    if (!container) {
      return false;
    }

    if (minimap.container !== container) {
      minimap.container = container;
      container.replaceChildren(minimap.surface);
      observeContainerOnly(minimap);
      minimap.hostSignature = '';
      minimap.hostsDirty = true;
    }

    return true;
  }

  function requestDebouncedFullSync(minimap) {
    if (minimap.destroyed) {
      return;
    }

    minimap.contentRevision += 1;
    window.clearTimeout(minimap.mutationDebounceTimer);
    minimap.mutationDebounceTimer = window.setTimeout(() => {
      minimap.mutationDebounceTimer = 0;
      resync(minimap);
    }, MUTATION_DEBOUNCE_MS);
  }

  function resync(minimap) {
    minimap.fullSyncOk = false;
    scheduleSync(minimap);
  }

  function scheduleSync(minimap) {
    if (minimap.destroyed || minimap.rafId) {
      return;
    }

    minimap.rafId = window.requestAnimationFrame(() => {
      minimap.rafId = 0;
      void syncMinimap(minimap);
    });
  }

  function scheduleViewportUpdate(minimap) {
    if (minimap.destroyed) {
      return;
    }
    if (!minimap.fullSyncOk) {
      scheduleSync(minimap);
      return;
    }
    if (minimap.viewportRafId) {
      return;
    }
    minimap.viewportRafId = window.requestAnimationFrame(() => {
      minimap.viewportRafId = 0;
      void updateMinimapViewportOnly(minimap);
    });
  }

  function finishSync(minimap) {
    minimap.syncPending = false;
    if (minimap.syncQueued) {
      minimap.syncQueued = false;
      scheduleSync(minimap);
    }
    if (minimap.viewportQueued) {
      minimap.viewportQueued = false;
      scheduleViewportUpdate(minimap);
    }
  }

  async function updateMinimapViewportOnly(minimap) {
    if (minimap.destroyed || !minimap.fullSyncOk) {
      return;
    }
    if (minimap.syncPending) {
      // A scroll during an in-flight read must still be read once that read settles.
      minimap.viewportQueued = true;
      return;
    }
    if (!ensureContainer(minimap)) {
      return;
    }
    if (!primaryHostStillCurrent(minimap)) {
      resync(minimap);
      return;
    }

    minimap.syncPending = true;
    const route = location.href;
    const revision = minimap.contentRevision;
    try {
      const result = await callBridge('minimap-data', {
        hostMarker: minimap.hostMarkers[0],
        viewportOnly: true
      });
      if (minimap.destroyed || helper.state.minimap !== minimap ||
          location.href !== route || revision !== minimap.contentRevision ||
          !primaryHostStillCurrent(minimap)) return;

      const duration = Number(result?.duration) || 0;
      if (!result?.ok || (minimap.duration > 0 && duration > 0 && Math.abs(duration - minimap.duration) > 1)) {
        resync(minimap);
        return;
      }

      renderViewport(minimap, result);
    } catch {
      resync(minimap);
    } finally {
      finishSync(minimap);
    }
  }

  function disconnectHostObservers(minimap) {
    window.dispatchEvent(new CustomEvent('babel-helper-waveform-content-release', {
      detail: minimap.hostMarkers
    }));
    for (const dispose of minimap.scrollDisposers) {
      dispose();
    }
    minimap.scrollDisposers = [];
    observeContainerOnly(minimap);
  }

  function primaryHostStillCurrent(minimap) {
    const primary = minimap.hosts[0];
    return Boolean(primary?.isConnected && !minimap.hostsDirty &&
      minimap.route === location.href && helper.isVisible(primary) &&
      primary.getAttribute(HOST_ATTR) === minimap.hostMarkers[0]);
  }

  function bindHostObservers(minimap, hosts) {
    const markers = hosts.map((host, index) => {
      const marker = host.getAttribute(HOST_ATTR) || 'minimap-host-' + index + '-' + Date.now() + '-' + ++markerId;
      host.setAttribute(HOST_ATTR, marker);
      return marker;
    });
    const signature = markers.join('|');
    if (signature === minimap.hostSignature) {
      return;
    }

    disconnectHostObservers(minimap);
    minimap.hostSignature = signature;
    minimap.hostMarkers = markers;
    minimap.hosts = hosts;

    const onScroll = () => scheduleViewportUpdate(minimap);
    for (const host of hosts) {
      const scroll = host.shadowRoot?.querySelector('[part="scroll"]');
      if (scroll instanceof HTMLElement) {
        scroll.addEventListener('scroll', onScroll, { passive: true });
        minimap.scrollDisposers.push(() => scroll.removeEventListener('scroll', onScroll));
        minimap.resizeObserver.observe(scroll);
      }
      minimap.resizeObserver.observe(host);
    }
  }

  function createMinimap() {
    const container = findPlaceholder();
    if (!container) {
      return null;
    }

    const surface = createStyled('div', { position: 'absolute', inset: '0', pointerEvents: 'auto', overflow: 'hidden' });
    const lanes = [createTrackLane()];
    const viewport = createStyled('div', {
      position: 'absolute', top: '0', bottom: '0', left: '0', width: '0', display: 'none', pointerEvents: 'none',
      background: 'rgba(14, 165, 233, 0.12)', border: '1px solid rgba(2, 132, 199, 0.9)', boxSizing: 'border-box',
      zIndex: '5'
    });
    surface.append(lanes[0].lane, viewport);
    container.replaceChildren(surface);

    const state = {
      container,
      surface,
      lanes,
      viewport,
      syncPending: false,
      syncQueued: false,
      viewportQueued: false,
      rafId: 0,
      destroyed: false,
      hostSignature: '',
      hostMarkers: [],
      hosts: [],
      knownHosts: [],
      hostsDirty: true,
      route: location.href,
      contentRevision: 0,
      scrollDisposers: [],
      pointerActive: false,
      duration: 0,
      navigatePendingTime: null,
      navigateInFlight: false,
      resizeObserver: new ResizeObserver(() => scheduleSync(state)),
      mutationObserver: null,
      onContentChanged: () => requestDebouncedFullSync(state),
      viewportRafId: 0,
      fullSyncOk: false,
      mutationDebounceTimer: 0
    };
    state.resizeObserver.observe(container);

    const updateFromPointer = (event) => {
      const rect = state.container.getBoundingClientRect();
      if (!(rect.width > 0) || !(state.duration > 0) || !state.hostMarkers[0]) {
        return;
      }

      queueNavigate(state, clamp((event.clientX - rect.left) / rect.width, 0, 1) * state.duration);
    };

    surface.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }

      state.pointerActive = true;
      try {
        surface.setPointerCapture(event.pointerId);
      } catch {
        // Ignore pointer capture failures on detached nodes.
      }
      updateFromPointer(event);
      event.preventDefault();
    });

    surface.addEventListener('pointermove', (event) => {
      if (!state.pointerActive || !(event.buttons & 1)) {
        return;
      }
      updateFromPointer(event);
      event.preventDefault();
    });

    const releasePointer = (event) => {
      if (!state.pointerActive) {
        return;
      }
      state.pointerActive = false;
      try {
        surface.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore pointer capture failures on detached nodes.
      }
    };

    surface.addEventListener('pointerup', releasePointer);
    surface.addEventListener('pointercancel', releasePointer);

    // The placeholder always lives inside the zoom toolbar, so parentElement is the last-resort root.
    const observerRoot = container.closest('main') || document.querySelector('main') || container.parentElement;
    state.mutationObserver = new MutationObserver((mutations) => {
      const changed = mutations.some(mutation => {
        if (state.container.contains(mutation.target)) return false;
        if (mutation.type === 'attributes') {
          return state.knownHosts.some(host => host.isConnected &&
            (mutation.target === host || mutation.target.contains(host)));
        }
        if (!state.container.isConnected || state.hosts.some(host => !host.isConnected)) return true;
        return Array.from(mutation.addedNodes).some(node =>
          node instanceof HTMLElement && (node.shadowRoot ||
            Array.from(node.querySelectorAll('div')).some(child => child.shadowRoot)));
      });
      if (!changed) return;
      state.hostsDirty = true;
      requestDebouncedFullSync(state);
    });
    state.mutationObserver.observe(observerRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden']
    });
    helper.perf?.count?.('observer.start', { name: 'minimap', root: observerRoot.tagName });
    window.addEventListener('babel-helper-waveform-content-changed', state.onContentChanged);

    return state;
  }

  function queueNavigate(minimap, time) {
    if (minimap.destroyed) {
      return;
    }
    if (!primaryHostStillCurrent(minimap)) {
      resync(minimap);
      return;
    }

    minimap.navigatePendingTime = time;
    if (minimap.navigateInFlight) {
      return;
    }

    minimap.navigateInFlight = true;
    void (async () => {
      const route = location.href;
      try {
        while (minimap.navigatePendingTime != null && !minimap.destroyed &&
               location.href === route && primaryHostStillCurrent(minimap)) {
          const nextTime = minimap.navigatePendingTime;
          minimap.navigatePendingTime = null;
          const result = await callBridge('navigate-source', {
            hostMarker: minimap.hostMarkers[0],
            time: nextTime
          });
          if (result?.ok === true) helper.skillEvents?.emit('minimap:navigated', { time: nextTime });
        }
      } finally {
        minimap.navigateInFlight = false;
        scheduleViewportUpdate(minimap);
      }
    })();
  }

  async function syncMinimap(minimap) {
    if (minimap.destroyed) {
      return;
    }

    if (minimap.syncPending) {
      minimap.syncQueued = true;
      return;
    }

    minimap.syncPending = true;
    const route = location.href;
    const revision = minimap.contentRevision;

    try {
      if (!ensureContainer(minimap)) {
        clearRender(minimap);
        return;
      }

      const hosts = !minimap.hostsDirty && minimap.route === route &&
        minimap.hosts.length && minimap.hosts.every(host => host.isConnected && helper.isVisible(host))
        ? minimap.hosts : resolveWaveformHosts(minimap);
      minimap.hostsDirty = false;
      minimap.route = route;
      if (!hosts.length) {
        disconnectHostObservers(minimap);
        minimap.hostMarkers = [];
        minimap.hosts = [];
        minimap.hostSignature = '';
        clearRender(minimap);
        return;
      }

      bindHostObservers(minimap, hosts);

      const containerWidth = Number(minimap.container.getBoundingClientRect().width) || 180;
      const peakBins = clamp(Math.ceil(containerWidth * Math.min(2, window.devicePixelRatio || 1)), 128, 1200);

      const tracks = [];
      for (const [index, host] of hosts.entries()) {
        // bindHostObservers stamped every host, so hostMarkers mirrors their HOST_ATTR values.
        const result = await callBridge('minimap-data', {
          hostMarker: minimap.hostMarkers[index],
          peakBins
        });
        if (minimap.destroyed || location.href !== route || !host.isConnected ||
            helper.state.minimap !== minimap || minimap.hostsDirty ||
            revision !== minimap.contentRevision || minimap.hosts[index] !== host) {
          return;
        }
        tracks.push(result?.ok ? result : null);
      }

      if (!tracks[0]) {
        clearRender(minimap);
        return;
      }

      const duration = tracks.reduce((max, track) => Math.max(max, Number(track?.duration) || 0), 0);
      minimap.duration = duration;

      layoutTrackLanes(minimap, tracks.length);
      tracks.forEach((track, index) => {
        const lane = minimap.lanes[index];
        drawMinimapWaveform(lane.waveform, track?.peaks);
        renderRegions(lane.regions, track?.regions, duration);
      });
      renderViewport(minimap, tracks[0]);
      minimap.fullSyncOk = true;
    } catch {
      clearRender(minimap);
    } finally {
      finishSync(minimap);
    }
  }

  helper.clearMinimap = function clearMinimap() {
    const minimap = helper.state.minimap;
    if (!minimap) {
      return;
    }

    minimap.destroyed = true;
    window.cancelAnimationFrame(minimap.rafId);
    window.cancelAnimationFrame(minimap.viewportRafId);
    window.clearTimeout(minimap.mutationDebounceTimer);
    disconnectHostObservers(minimap);
    minimap.resizeObserver.disconnect();
    minimap.mutationObserver.disconnect();
    window.removeEventListener('babel-helper-waveform-content-changed', minimap.onContentChanged);
    minimap.container.remove();
    helper.state.minimap = null;
  };

  helper.bindMinimap = function bindMinimap() {
    const minimap = helper.state.minimap || (helper.state.minimap = createMinimap());
    if (minimap) {
      scheduleSync(minimap);
    }
  };
}

export function createMinimapFeature(): FeatureModule {
  return createSwitchFeature('minimap', (enabled, ctx) => {
    if (enabled) ctx.services.minimap.bindMinimap();
    else ctx.services.minimap.clearMinimap();
  });
}
