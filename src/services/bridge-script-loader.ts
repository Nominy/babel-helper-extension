type ChromeRuntimeScope = typeof globalThis & {
  chrome?: { runtime?: { getURL?: (path: string) => string } };
};

/**
 * Injects one web-accessible MAIN-world bridge script, at most once at a time.
 * `isPresent` lets a caller (or a test) report an already-installed bridge.
 * A failed load is never cached: the next `load()` tries again.
 */
export function createBridgeScriptLoader(
  scriptPath: string,
  isPresent: () => boolean,
  markerAttribute?: string
) {
  let loaded = false;
  let pending: Promise<boolean> | null = null;

  function load(): Promise<boolean> {
    if (loaded || isPresent()) {
      loaded = true;
      return Promise.resolve(true);
    }
    if (pending) {
      return pending;
    }

    if (typeof document === 'undefined') {
      return Promise.resolve(false);
    }
    const parent = document.documentElement || document.head || document.body;
    const runtime = (globalThis as ChromeRuntimeScope).chrome?.runtime;
    if (!parent || typeof runtime?.getURL !== 'function') {
      return Promise.resolve(false);
    }
    let src: string;
    try {
      src = runtime.getURL(scriptPath);
    } catch {
      return Promise.resolve(false);
    }

    const script = document.createElement('script');
    if (markerAttribute) script.setAttribute(markerAttribute, 'true');
    script.src = src;
    script.async = false;
    const { promise: attempt, resolve } = Promise.withResolvers<boolean>();
    script.onload = () => {
      script.remove();
      loaded = true;
      resolve(true);
    };
    script.onerror = () => {
      script.remove();
      resolve(false);
    };
    pending = attempt;
    void attempt.then(() => {
      if (pending === attempt) pending = null;
    });
    parent.appendChild(script);
    return attempt;
  }

  /** Forget a loaded bridge (for example after it stopped answering) so the next call reinjects it. */
  function reset(): void {
    loaded = false;
    pending = null;
  }

  return { load, reset };
}
