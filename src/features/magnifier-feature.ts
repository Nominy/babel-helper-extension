// @ts-nocheck
import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';

import { createMagnifierBridgeClient } from '../services/bridge-client-service';
import { isMagnifierScope } from '../site/waveform-resolvers';
import type { FeatureModule } from '../core/types';
import { createSwitchFeature } from './page-switch-features';

export function registerMagnifierService(helper: any) {
  if (!helper || helper.__magnifierRegistered) {
    return;
  }

  helper.__magnifierRegistered = true;

  const MAGNIFIER_ATTR = "data-babel-helper-magnifier";
  const STATE_ATTR = "data-babel-helper-magnifier-state";
  const HOST_MARKER_ATTR = "data-babel-helper-magnifier-host";
  const MOUNT_MARKER_ATTR = "data-babel-helper-magnifier-mount";
  const SCALE = 3;
  const WIDTH = 180;
  const MAX_HEIGHT = 150;
  const INSET = 6;
  const OVERLAY = { position: "absolute", inset: "0", pointerEvents: "none" };
  const REGION_STYLE_KEYS = ["borderRadius", "backgroundColor", "borderLeft", "borderRight", "filter"];

  const callBridge = createMagnifierBridgeClient('request-');
  let markerId = 0;

  helper.state.magnifier = null;
  helper.state.magnifierDrag = null;

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function nextMarker(prefix) {
    markerId += 1;
    return prefix + "-" + Date.now() + "-" + markerId;
  }

  function createStyled(tag, style) {
    const element = document.createElement(tag);
    Object.assign(element.style, style);
    return element;
  }

  function pointerIdOf(event) {
    return typeof event.pointerId === "number" ? event.pointerId : 1;
  }

  function getPartTokens(element) {
    const part = element instanceof Element ? element.getAttribute("part") : "";
    return part ? part.split(/\s+/).filter(Boolean) : [];
  }

  function getHandleSide(element) {
    if (!(element instanceof HTMLElement)) {
      return null;
    }

    const tokens = getPartTokens(element);
    return tokens.includes("region-handle-left") ? "left"
      : tokens.includes("region-handle-right") ? "right"
      : null;
  }

  function getOwningRegion(element) {
    for (let current = element; current instanceof HTMLElement; current = current.parentElement) {
      if (getPartTokens(current).includes("region")) {
        return current;
      }
    }

    return null;
  }

  // Only shadow-root scopes have a host to mount on; later composed-path nodes cover outer trees.
  function getWaveformScope(node) {
    for (let current = node instanceof HTMLElement ? node : null; current instanceof HTMLElement; current = current.parentElement) {
      if (current.shadowRoot && isMagnifierScope(current.shadowRoot)) {
        return current.shadowRoot;
      }
    }

    const root = typeof node?.getRootNode === "function" ? node.getRootNode() : null;
    return root instanceof ShadowRoot && isMagnifierScope(root) ? root : null;
  }

  function getWaveformContext(path) {
    for (const node of path) {
      const scope = getWaveformScope(node);
      const container = scope?.querySelector('[part="regions-container"]');
      if (container instanceof HTMLElement && scope.host instanceof HTMLElement) {
        return { container, host: scope.host };
      }
    }

    return null;
  }

  function getDragContextFromEvent(event) {
    if (event.button !== 0) {
      return null;
    }

    const path = event.composedPath();
    for (const handle of path) {
      const side = getHandleSide(handle);
      if (!side) {
        continue;
      }

      const region = getOwningRegion(handle);
      const regionId = getPartTokens(region).find((token) => token !== "region");
      const waveform = regionId && getWaveformContext(path);
      if (waveform) {
        return { pointerId: pointerIdOf(event), handle, region, regionId, side, ...waveform };
      }
    }

    return null;
  }

  function renderRegions(magnifier, result, width, height) {
    const windowStart = Number(result.windowStart) || 0;
    const windowEnd = Number(result.windowEnd) || 0;
    const span = windowEnd - windowStart;
    const entries = span > 0 && Array.isArray(result.regions) ? result.regions : [];
    const visible = new Set();

    for (const entry of entries) {
      const visibleStart = Math.max(windowStart, entry.start);
      const visibleEnd = Math.min(windowEnd, entry.end);
      if (visibleEnd <= visibleStart) {
        continue;
      }

      visible.add(entry.id);
      let overlay = magnifier.regionNodes.get(entry.id);
      if (!overlay) {
        const node = createStyled("div", { position: "absolute", top: "0", boxSizing: "border-box", pointerEvents: "none" });
        node.setAttribute("data-babel-helper-magnifier-region", entry.id);
        overlay = { node, entry: {} };
        magnifier.regionNodes.set(entry.id, overlay);
        magnifier.regionsLayer.appendChild(node);
      }
      const style = overlay.node.style;
      style.left = ((visibleStart - windowStart) / span) * width + "px";
      style.width = Math.max(2, ((visibleEnd - visibleStart) / span) * width) + "px";
      if (overlay.height !== height) {
        style.height = height + "px";
        overlay.height = height;
      }
      for (const key of REGION_STYLE_KEYS) {
        if (overlay.entry[key] !== entry[key]) style[key] = entry[key];
      }
      overlay.entry = entry;
    }
    for (const [id, overlay] of magnifier.regionNodes) {
      if (visible.has(id)) continue;
      overlay.node.remove();
      magnifier.regionNodes.delete(id);
    }
  }

  /** `shown` once the lens has drawn, `unavailable` when it cannot; absent while it is being prepared. */
  function setLensState(magnifier, state) {
    magnifier.element.setAttribute(STATE_ATTR, state);
    magnifier.unavailable.style.display = state === "unavailable" ? "block" : "none";
  }

  function createMagnifier(context) {
    const element = createStyled("div", {
      position: "absolute", top: INSET + "px", left: INSET + "px", width: WIDTH + "px", height: "80px",
      zIndex: "9", pointerEvents: "none", overflow: "hidden",
    });
    applyComponent(element, "surface");
    element.setAttribute(MAGNIFIER_ATTR, "true");

    const viewport = createStyled("div", { ...OVERLAY, overflow: "hidden" });
    const mount = createStyled("div", OVERLAY);
    const regionsLayer = createStyled("div", { ...OVERLAY, zIndex: "3" });
    viewport.appendChild(mount);
    viewport.appendChild(regionsLayer);
    element.appendChild(viewport);

    // The lens shows the waveform only. Text appears in it only when it cannot be drawn.
    const unavailable = createStyled("div", {
      position: "absolute", left: "6px", top: "5px", padding: "2px 6px", zIndex: "5", display: "none",
    });
    applyComponent(unavailable, "badge");
    unavailable.textContent = "Magnifier unavailable";
    element.appendChild(unavailable);

    context.container.appendChild(element);
    // Theme after mounting so the UI styles land in the waveform's shadow root.
    themeRoot(element, "white");

    const hostMarker = nextMarker("host");
    const mountMarker = nextMarker("mount");
    context.host.setAttribute(HOST_MARKER_ATTR, hostMarker);
    mount.setAttribute(MOUNT_MARKER_ATTR, mountMarker);

    return {
      container: context.container,
      host: context.host,
      element,
      mount,
      regionsLayer,
      regionNodes: new Map(),
      unavailable,
      hostMarker,
      mountMarker,
      bridgeInstanceId: null,
      syncPending: false,
      syncQueued: false,
      syncFrame: null,
    };
  }

  helper.clearMagnifier = function clearMagnifier() {
    const magnifier = helper.state.magnifier;
    if (!magnifier) {
      return;
    }

    window.cancelAnimationFrame(magnifier.syncFrame);
    if (magnifier.bridgeInstanceId) {
      void callBridge("destroy", { instanceId: magnifier.bridgeInstanceId });
    }
    magnifier.host.removeAttribute(HOST_MARKER_ATTR);
    magnifier.mount.removeAttribute(MOUNT_MARKER_ATTR);
    magnifier.element.remove();
    helper.state.magnifier = null;
  };

  async function syncMagnifier(magnifier) {
    if (helper.state.magnifier !== magnifier) {
      return;
    }

    if (magnifier.syncPending) {
      magnifier.syncQueued = true;
      return;
    }

    magnifier.syncPending = true;
    const route = location.href;
    const drag = helper.state.magnifierDrag;
    const isStale = () => helper.state.magnifier !== magnifier || !magnifier.host.isConnected ||
      location.href !== route || helper.state.magnifierDrag !== drag;

    try {
      if (
        !magnifier.container.isConnected ||
        !magnifier.host.isConnected ||
        !magnifier.mount.isConnected ||
        !drag || drag.host !== magnifier.host
      ) {
        return;
      }

      const containerRect = magnifier.container.getBoundingClientRect();
      if (!drag.handle.isConnected || !drag.region.isConnected || containerRect.width <= 0 || containerRect.height <= 0) {
        return;
      }

      const regionRect = drag.region.getBoundingClientRect();
      const boundary = drag.side === "left" ? regionRect.left : regionRect.right;
      const x = clamp(boundary - containerRect.left, 0, containerRect.width);
      const width = Math.min(
        WIDTH,
        Math.max(80, Math.round(containerRect.width - INSET * 2)),
      );
      const height = Math.max(
        48,
        Math.min(MAX_HEIGHT, Math.round(containerRect.height - INSET * 2)),
      );
      const left = clamp(
        x - width / 2,
        INSET,
        Math.max(INSET, containerRect.width - width - INSET),
      );

      Object.assign(magnifier.element.style, {
        left: left + "px",
        top: INSET + "px",
        width: width + "px",
        height: height + "px",
      });

      if (!magnifier.bridgeInstanceId) {
        const ensureResult = await callBridge("ensure", {
          hostMarker: magnifier.hostMarker,
          mountMarker: magnifier.mountMarker,
          height,
          scale: SCALE,
        });
        if (isStale()) {
          if (ensureResult?.id) void callBridge("destroy", { instanceId: ensureResult.id });
          return;
        }

        if (!ensureResult?.ok || !ensureResult.id) {
          setLensState(magnifier, "unavailable");
          return;
        }

        magnifier.bridgeInstanceId = ensureResult.id;
      }

      const updateResult = await callBridge("update", {
        instanceId: magnifier.bridgeInstanceId,
        regionId: drag.regionId,
        side: drag.side,
        width,
        height,
        scale: SCALE,
      });
      if (isStale()) return;

      if (!updateResult?.ok) {
        if (updateResult?.reason === "stale-source") {
          const retiredId = magnifier.bridgeInstanceId;
          magnifier.bridgeInstanceId = null;
          await callBridge("destroy", { instanceId: retiredId });
          if (isStale()) return;
          // The next drag event acquires current ownership; other failures are not retried.
        }
        setLensState(magnifier, "unavailable");
        return;
      }

      setLensState(magnifier, "shown");
      renderRegions(magnifier, updateResult, width, height);
      if (!drag.lensShown) {
        drag.lensShown = true;
        if (drag.skillFacts && helper.skillEvents?.listening) {
          drag.skillShown = true;
          helper.skillEvents.emit("magnifier:shown", drag.skillFacts);
        }
      }
    } finally {
      if (helper.state.magnifier === magnifier) {
        magnifier.syncPending = false;
        if (magnifier.syncQueued) {
          magnifier.syncQueued = false;
          scheduleMagnifierSync(magnifier);
        }
      }
    }
  }

  function scheduleMagnifierSync(magnifier) {
    if (magnifier.syncFrame !== null) return;
    // Capture sees pointermove before WaveSurfer's document drag listener.
    // Read its live bounds on the next frame, after native resize has run.
    magnifier.syncFrame = window.requestAnimationFrame(() => {
      magnifier.syncFrame = null;
      void syncMagnifier(magnifier);
    });
  }

  function showMagnifier(drag) {
    let magnifier = helper.state.magnifier;
    if (
      !magnifier ||
      magnifier.container !== drag.container ||
      magnifier.host !== drag.host ||
      !magnifier.element.isConnected
    ) {
      helper.clearMagnifier();
      magnifier = helper.state.magnifier = createMagnifier(drag);
    }
    scheduleMagnifierSync(magnifier);
  }

  function isSessionBlocked() {
    return typeof helper.runtime?.isSessionInteractive === "function" && !helper.runtime.isSessionInteractive();
  }

  function endDrag() {
    const drag = helper.state.magnifierDrag;
    helper.state.magnifierDrag = null;
    helper.clearMagnifier();
    if (drag?.skillShown) {
      // This capture listener runs before Babel's own release handling of the same event.
      const { annotationId } = drag.skillFacts;
      window.setTimeout(() => helper.skillEvents?.emit("magnifier:released", { annotationId }), 0);
    }
  }

  /** The dragged annotation's committed bounds, before the drag moves its edge. */
  function readCommittedBounds(annotationId) {
    const identity = helper.getRowIdentity?.(helper.findRowByIdentity?.({ annotationId }));
    return identity && Number.isFinite(identity.startSeconds) && Number.isFinite(identity.endSeconds)
      ? { annotationId, start: identity.startSeconds, end: identity.endSeconds }
      : null;
  }

  function handlePointerDown(event) {
    // Another pointer pressed mid-drag cannot take over: its release would never end the lens.
    const active = helper.state.magnifierDrag;
    if (isSessionBlocked() || active && active.pointerId !== pointerIdOf(event)) {
      return;
    }

    const drag = getDragContextFromEvent(event);
    helper.state.magnifierDrag = drag;
    if (drag) {
      // Native regions are keyed by annotation id.
      if (helper.skillEvents?.listening) drag.skillFacts = readCommittedBounds(drag.regionId);
      showMagnifier(drag);
    }
  }

  function handlePointerMove(event) {
    if (isSessionBlocked()) {
      return;
    }

    const drag = helper.state.magnifierDrag;
    if (!drag || drag.pointerId !== pointerIdOf(event)) {
      return;
    }

    if (event.buttons) {
      showMagnifier(drag);
    } else {
      endDrag();
    }
  }

  function handlePointerEnd(event) {
    if (helper.state.magnifierDrag?.pointerId === pointerIdOf(event)) {
      endDrag();
    }
  }

  const POINTER_LISTENERS = [
    ["pointerdown", handlePointerDown],
    ["pointermove", handlePointerMove],
    ["pointerup", handlePointerEnd],
    ["pointercancel", handlePointerEnd],
  ];

  helper.bindMagnifier = function bindMagnifier() {
    if (helper.state.magnifierListenersBound) {
      return;
    }

    void callBridge.inject();
    for (const [type, listener] of POINTER_LISTENERS) {
      document.addEventListener(type, listener, true);
    }
    helper.state.magnifierListenersBound = true;
  };

  helper.unbindMagnifier = function unbindMagnifier() {
    endDrag();
    if (!helper.state.magnifierListenersBound) {
      return;
    }

    for (const [type, listener] of POINTER_LISTENERS) {
      document.removeEventListener(type, listener, true);
    }
    helper.state.magnifierListenersBound = false;
  };
}

export function createMagnifierFeature(): FeatureModule {
  return createSwitchFeature('magnifier', (enabled, ctx) => {
    if (enabled) ctx.helper.bindMagnifier();
    else ctx.helper.unbindMagnifier();
  });
}
