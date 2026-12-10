import {
  CLASSIC_LAYOUTS_AVAILABLE,
  CLASSIC_LAYOUTS_UNAVAILABLE,
  EDITOR_MODE_REGISTRATION_ID,
  EDITOR_MODE_SYNC_MESSAGE,
  SETTINGS_STORAGE_KEY,
  isEditorMode,
  availableEditorMode,
  normalizeEditorMode,
  type EditorMode
} from '../core/editor-mode';
import { OPEN_HELPER_OPTIONS_MESSAGE, TASK_TAB_QUERY_MESSAGE } from '../community/channels';
import {
  HELPER_DIAGNOSTICS_MESSAGE, browserMajorVersion, buildDiagnosticsReport, createDiagnosticsSender, type DiagnosticsSendOutcome
} from '../core/helper-diagnostics';
import { parseBabelRoute } from '@nominy/babel-babel-runtime';

type RegisteredScript = {
  id: string;
  matches?: string[];
  js?: string[];
  css?: string[];
  runAt?: string;
  world?: string;
  persistAcrossSessions?: boolean;
  allFrames?: boolean;
};
type ExtensionManifest = {
  version?: string;
  content_scripts?: Array<{ matches?: string[]; js?: string[]; world?: string }>;
};
type StorageChange = { oldValue?: unknown; newValue?: unknown };
type ModeResponse = { ok: true; mode: EditorMode } | { ok: false; error: string };
type TaskTabResponse = { ok: true; open: boolean } | { ok: false; error: string };
type DiagnosticsResponse = { ok: true; outcome: DiagnosticsSendOutcome } | { ok: false; error: string };
type UpdateCheckStatus = 'update_available' | 'no_update' | 'throttled';
type UpdateResponse =
  | { ok: true; status: UpdateCheckStatus; installedVersion: string; availableVersion?: string }
  | { ok: true }
  | { ok: false; error: string };
type EditorModeChrome = {
  runtime: {
    id: string;
    getManifest(): ExtensionManifest;
    requestUpdateCheck(): Promise<{ status: UpdateCheckStatus; version?: string }>;
    reload(): void;
    openOptionsPage(): Promise<void>;
    onInstalled: { addListener(listener: () => void): void };
    onStartup: { addListener(listener: () => void): void };
    onMessage: {
      addListener(listener: (message: unknown, sender: { id?: string }, respond: (response: ModeResponse | UpdateResponse | TaskTabResponse | DiagnosticsResponse) => void) => boolean | undefined): void;
    };
  };
  storage: {
    local: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
    onChanged: { addListener(listener: (changes: Record<string, StorageChange>, area: string) => void): void };
  };
  /** Host permissions cover the dashboard, so its tabs report their URLs without the "tabs" permission. */
  tabs: {
    query(filter: { url: string }): Promise<Array<{ url?: string }>>;
  };
  scripting: {
    getRegisteredContentScripts(filter: { ids: string[] }): Promise<RegisteredScript[]>;
    registerContentScripts(scripts: RegisteredScript[]): Promise<void>;
    updateContentScripts(scripts: RegisteredScript[]): Promise<void>;
    unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
  };
};

export const UPDATE_CHECK_MESSAGE = 'babel-helper:update-check';
export const APPLY_UPDATE_MESSAGE = 'babel-helper:apply-update';

/**
 * Startup-check update guidance: Chrome's own store check, and its reload that installs a
 * pending update. Returns null for messages this handler does not own.
 */
export function handleUpdateMessage(
  runtime: Pick<EditorModeChrome['runtime'], 'getManifest' | 'requestUpdateCheck' | 'reload'>,
  message: object,
  respond: (response: UpdateResponse) => void
): true | undefined | null {
  if (!('type' in message)) return null;
  if (message.type === APPLY_UPDATE_MESSAGE) {
    respond({ ok: true });
    runtime.reload();
    return undefined;
  }
  if (message.type !== UPDATE_CHECK_MESSAGE) return null;
  const installedVersion = runtime.getManifest().version ?? '';
  void Promise.resolve().then(() => runtime.requestUpdateCheck()).then(
    ({ status, version }) => respond({
      ok: true, status, installedVersion,
      ...(status === 'update_available' && version ? { availableVersion: version } : {})
    }),
    (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
  );
  return true;
}

function storedMode(settings: unknown): EditorMode {
  return availableEditorMode(normalizeEditorMode(settings && typeof settings === 'object' && 'editorMode' in settings ? settings.editorMode : undefined));
}

/** Updates the next-document registration only; never injects into or reloads an open tab. */
export function installEditorModeBackground(api: EditorModeChrome): void {
  let pending: Promise<EditorMode | void> = Promise.resolve();
  // Anonymous startup-check failure reports; the page decides (setting), this worker sends.
  // reviewgen.ovh is not a host permission: it answers CORS for Helper's extension origin.
  const sendDiagnostics = createDiagnosticsSender({
    storage: api.storage.local,
    fetch: (url, init) => fetch(url, init),
    now: () => Date.now()
  });

  function synchronize(expectedMode?: EditorMode): Promise<EditorMode> {
    const run = async (): Promise<EditorMode> => {
      const stored = await api.storage.local.get(SETTINGS_STORAGE_KEY);
      const mode = storedMode(stored[SETTINGS_STORAGE_KEY]);
      if (expectedMode !== undefined && expectedMode !== mode) {
        throw new Error('The saved editor mode changed in another window. Reopen settings before changing it again.');
      }
      const [registered] = await api.scripting.getRegisteredContentScripts({ ids: [EDITOR_MODE_REGISTRATION_ID] });
      if (mode === 'native') {
        // Native bootstrap is static, including the very first installation page.
        // Removing preparation affects future documents only, not an open editor.
        if (registered) await api.scripting.unregisterContentScripts({ ids: [EDITOR_MODE_REGISTRATION_ID] });
      } else {
        // The isolated runner rewrites these same matches to localhost. Production
        // permissions and activation remain limited to the Babel dashboard manifest.
        const matches = [...new Set(api.runtime.getManifest().content_scripts
          ?.filter((script) => script.world === 'MAIN' && script.js?.includes('dist/content/mod-host.js'))
          .flatMap((script) => script.matches ?? []) ?? [])];
        if (matches.length === 0) throw new Error('The manifest has no MAIN editor host matches.');
        const desired: RegisteredScript = {
          id: EDITOR_MODE_REGISTRATION_ID,
          matches,
          js: [`dist/content/${mode}-performance-entry.js`],
          css: mode === 'tiling' ? ['dist/classic/editor.css', 'dist/tiling/editor.css'] : ['dist/classic/editor.css'],
          runAt: 'document_start',
          world: 'MAIN',
          persistAcrossSessions: true,
          allFrames: false
        };
        if (!registered) {
          await api.scripting.registerContentScripts([desired]);
        } else if (
          registered.runAt !== desired.runAt || registered.world !== desired.world ||
          registered.persistAcrossSessions !== true || registered.allFrames === true ||
          JSON.stringify(registered.matches ?? []) !== JSON.stringify(desired.matches) ||
          JSON.stringify(registered.js ?? []) !== JSON.stringify(desired.js) ||
          JSON.stringify(registered.css ?? []) !== JSON.stringify(desired.css)
        ) {
          await api.scripting.updateContentScripts([desired]);
        }
      }
      const latest = await api.storage.local.get(SETTINGS_STORAGE_KEY);
      if (storedMode(latest[SETTINGS_STORAGE_KEY]) !== mode) {
        throw new Error('The saved editor mode changed while registration was in progress. Reopen Settings to confirm it.');
      }
      return mode;
    };
    const result = pending.then(run, run);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  function synchronizeFromEvent(): void {
    void synchronize().catch((error: unknown) => {
      console.error('[Babel Helper] Editor startup registration failed. Open Settings to apply the editor mode again.', error);
    });
  }

  api.runtime.onInstalled.addListener(synchronizeFromEvent);
  api.runtime.onStartup.addListener(synchronizeFromEvent);
  api.storage.onChanged.addListener((changes, area) => {
    const change = changes[SETTINGS_STORAGE_KEY];
    if (area === 'local' && change && storedMode(change.oldValue) !== storedMode(change.newValue)) {
      synchronizeFromEvent();
    }
  });
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || !message || typeof message !== 'object') return;
    const update = handleUpdateMessage(api.runtime, message, respond);
    if (update !== null) return update;
    if ('type' in message && message.type === OPEN_HELPER_OPTIONS_MESSAGE) {
      // The Community Center's "Open full settings": content scripts cannot open the options page.
      void api.runtime.openOptionsPage().then(
        () => respond({ ok: true }),
        (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
      );
      return true;
    }
    if ('type' in message && message.type === TASK_TAB_QUERY_MESSAGE) {
      // The Community Center's skills: tell the user whether a task is already open somewhere.
      void api.tabs.query({ url: 'https://dashboard.babel.audio/*' }).then(
        (tabs) => respond({ ok: true, open: tabs.some((tab) => tab.url !== undefined && parseBabelRoute(tab.url).isTranscriptionRoute) }),
        (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
      );
      return true;
    }
    if ('type' in message && message.type === HELPER_DIAGNOSTICS_MESSAGE) {
      const request = 'report' in message && message.report && typeof message.report === 'object' ? message.report : {};
      const report = buildDiagnosticsReport({
        helperVersion: api.runtime.getManifest().version,
        goldVersion: 'goldVersion' in request ? request.goldVersion : null,
        browserMajor: browserMajorVersion(navigator.userAgent),
        checks: 'checks' in request ? request.checks : null
      });
      if (!report) {
        respond({ ok: false, error: 'Not a valid diagnostics report.' });
        return;
      }
      void sendDiagnostics(report).then(
        (outcome) => respond({ ok: true, outcome }),
        (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
      );
      return true;
    }
    if (!('type' in message) || message.type !== EDITOR_MODE_SYNC_MESSAGE) return;
    if (!('mode' in message) || !isEditorMode(message.mode)) {
      respond({ ok: false, error: 'Unknown editor mode.' });
      return;
    }
    if (!CLASSIC_LAYOUTS_AVAILABLE && message.mode !== 'native') {
      respond({ ok: false, error: CLASSIC_LAYOUTS_UNAVAILABLE });
      return;
    }
    void synchronize(message.mode).then(
      (mode) => respond({ ok: true, mode }),
      (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  });
}

declare const chrome: EditorModeChrome;
installEditorModeBackground(chrome);
