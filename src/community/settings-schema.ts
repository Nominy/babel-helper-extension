/** Settings shape shared by Helper, Gold and Review Helper in the Community Center. */
export type SettingsExtensionId = 'helper' | 'gold' | 'review-helper';

type FieldBase = { key: string; label: string; help?: string; disabled?: boolean };
export type SettingsField = FieldBase & (
  | { type: 'boolean'; value: boolean }
  | { type: 'select'; value: string; options: Array<{ value: string; label: string }> }
  | { type: 'number'; value: number; min: number; max: number; step: number; unit?: string }
  | { type: 'text'; value: string; placeholder?: string; maxLength: number }
  | { type: 'status'; value: string }
);
export interface SettingsGroup { id: string; title: string; description?: string; fields: SettingsField[] }
export interface SettingsSchema { extension: SettingsExtensionId; version: string; groups: SettingsGroup[] }

export type SettingsValue = boolean | string | number;
export type SettingsResult = { ok: true; schema: SettingsSchema } | { ok: false; error: string };

/** One extension's settings in the hub: read, change one key, open its own settings page. */
export interface SettingsChannel {
  load(): Promise<SettingsResult>;
  update(key: string, value: SettingsValue): Promise<SettingsResult>;
  openOptions(): Promise<{ ok: true } | { ok: false; error: string }>;
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseField(value: unknown): SettingsField | null {
  if (!record(value)) return null;
  const key = text(value.key);
  const label = text(value.label);
  if (!key || !label) return null;
  if (value.help !== undefined && typeof value.help !== 'string') return null;
  if (value.disabled !== undefined && typeof value.disabled !== 'boolean') return null;
  const base: FieldBase = { key, label, ...(value.help ? { help: value.help as string } : {}),
    ...(value.disabled ? { disabled: true } : {}) };
  switch (value.type) {
    case 'boolean':
      return typeof value.value === 'boolean' ? { ...base, type: 'boolean', value: value.value } : null;
    case 'status':
      return typeof value.value === 'string' ? { ...base, type: 'status', value: value.value } : null;
    case 'select': {
      if (typeof value.value !== 'string' || !Array.isArray(value.options)) return null;
      const options: Array<{ value: string; label: string }> = [];
      for (const option of value.options as unknown[]) {
        if (!record(option) || typeof option.value !== 'string' || !text(option.label)) return null;
        options.push({ value: option.value, label: option.label as string });
      }
      return options.some(option => option.value === value.value)
        ? { ...base, type: 'select', value: value.value, options } : null;
    }
    case 'number': {
      const { min, max, step, unit } = value;
      if (!finite(value.value) || !finite(min) || !finite(max) || !finite(step) || step <= 0 || min > max ||
          (unit !== undefined && typeof unit !== 'string')) return null;
      return { ...base, type: 'number', value: value.value, min, max, step, ...(unit ? { unit: unit as string } : {}) };
    }
    case 'text': {
      const { placeholder, maxLength } = value;
      if (typeof value.value !== 'string' || !Number.isInteger(maxLength) || (maxLength as number) <= 0 ||
          (placeholder !== undefined && typeof placeholder !== 'string')) return null;
      return { ...base, type: 'text', value: value.value, maxLength: maxLength as number,
        ...(placeholder ? { placeholder: placeholder as string } : {}) };
    }
    default:
      return null;
  }
}

/**
 * A schema from another extension, checked against the shared shape. Invalid fields and
 * empty groups are dropped one by one; a schema for a different extension is rejected.
 */
export function parseSettingsSchema(value: unknown, extension: SettingsExtensionId): SettingsSchema | null {
  if (!record(value) || value.extension !== extension || typeof value.version !== 'string' || !Array.isArray(value.groups)) return null;
  const groups: SettingsGroup[] = [];
  for (const group of value.groups as unknown[]) {
    if (!record(group) || !text(group.id) || !text(group.title) || !Array.isArray(group.fields)) continue;
    const fields = (group.fields as unknown[]).map(parseField).filter((field): field is SettingsField => field !== null);
    if (!fields.length) continue;
    groups.push({ id: group.id as string, title: group.title as string,
      ...(typeof group.description === 'string' && group.description ? { description: group.description } : {}), fields });
  }
  return { extension, version: value.version, groups };
}

/** Reads a `{ ok, schema } | { ok: false, error }` answer from Gold or Review Helper. */
export function parseSettingsResult(response: unknown, extension: SettingsExtensionId, unreadable: string): SettingsResult {
  if (record(response)) {
    if (response.ok === true) {
      const schema = parseSettingsSchema(response.schema, extension);
      if (schema) return { ok: true, schema };
    } else if (response.ok === false) {
      return { ok: false, error: text(response.error) ?? text(response.message) ?? unreadable };
    }
  }
  return { ok: false, error: unreadable };
}
