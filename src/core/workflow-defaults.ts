interface WorkflowDefaults {
  lastZoomValue: number | null;
  waveformScales: Record<string, number | null>;
}

const WORKFLOW_DEFAULTS_STORAGE_KEY = 'workflowDefaults';
const MIN_ZOOM_VALUE = 10;
const MAX_ZOOM_VALUE = 2000;
const MIN_WAVEFORM_SCALE_VALUE = 0.3;
const MAX_WAVEFORM_SCALE_VALUE = 1000;

function emptyWorkflowDefaults(): WorkflowDefaults {
  return { lastZoomValue: null, waveformScales: {} };
}

function chromeApi() {
  return (globalThis as { chrome?: any }).chrome;
}

function finiteNumber(value: unknown): number | null {
  if (value == null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function normalizeZoomValue(value: unknown): number | null {
  const numeric = finiteNumber(value);
  return numeric === null ? null : Math.min(MAX_ZOOM_VALUE, Math.max(MIN_ZOOM_VALUE, Math.round(numeric)));
}

export function normalizeWaveformScaleValue(value: unknown): number | null {
  const numeric = finiteNumber(value);
  if (numeric === null) return null;
  const clamped = Math.min(MAX_WAVEFORM_SCALE_VALUE, Math.max(MIN_WAVEFORM_SCALE_VALUE, numeric));
  return Math.round(clamped * 1000) / 1000;
}

function asRecord(source: unknown): Record<string, unknown> {
  return source && typeof source === 'object' ? (source as Record<string, unknown>) : {};
}

export function normalizeWorkflowDefaults(source: unknown): WorkflowDefaults {
  const incoming = asRecord(source);
  const waveformScales: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(asRecord(incoming.waveformScales))) {
    const trimmedKey = key.trim();
    if (trimmedKey) waveformScales[trimmedKey] = normalizeWaveformScaleValue(value);
  }
  return { lastZoomValue: normalizeZoomValue(incoming.lastZoomValue), waveformScales };
}

/** Rejects when storage cannot be read: an empty result would read as a record without preferences. */
function readWorkflowDefaults(): Promise<WorkflowDefaults> {
  const storage = chromeApi()?.storage?.local;
  if (typeof storage?.get !== 'function') {
    return Promise.resolve(emptyWorkflowDefaults());
  }

  const { promise, resolve, reject } = Promise.withResolvers<WorkflowDefaults>();
  try {
    storage.get(WORKFLOW_DEFAULTS_STORAGE_KEY, (items: Record<string, unknown> | undefined) => {
      const lastError = chromeApi()?.runtime?.lastError;
      if (lastError) reject(new Error(lastError.message || 'Could not read workflow defaults.'));
      else resolve(normalizeWorkflowDefaults(items?.[WORKFLOW_DEFAULTS_STORAGE_KEY]));
    });
  } catch (error) {
    reject(error);
  }
  return promise;
}

/** Unreadable defaults apply nothing. */
export async function loadWorkflowDefaults(): Promise<WorkflowDefaults> {
  return readWorkflowDefaults().catch(() => emptyWorkflowDefaults());
}

/** Resolves with the normalized defaults whether or not storage accepted them. */
export async function saveWorkflowDefaults(defaults: WorkflowDefaults): Promise<WorkflowDefaults> {
  const normalized = normalizeWorkflowDefaults(defaults);
  const storage = chromeApi()?.storage?.local;
  if (typeof storage?.set !== 'function') {
    return normalized;
  }

  return new Promise((resolve) => {
    try {
      storage.set({ [WORKFLOW_DEFAULTS_STORAGE_KEY]: normalized }, () => resolve(normalized));
    } catch {
      resolve(normalized);
    }
  });
}

let workflowDefaultsUpdateChain: Promise<WorkflowDefaults> = Promise.resolve(emptyWorkflowDefaults());

export async function updateWorkflowDefaults(
  updater: (defaults: WorkflowDefaults) => WorkflowDefaults | Promise<WorkflowDefaults>
): Promise<WorkflowDefaults> {
  workflowDefaultsUpdateChain = workflowDefaultsUpdateChain
    .catch(() => emptyWorkflowDefaults())
    // A failed read must not authorize a write of the whole record.
    .then(async () => saveWorkflowDefaults(await updater(await readWorkflowDefaults())));

  return workflowDefaultsUpdateChain;
}
