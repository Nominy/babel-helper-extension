import { applyComponent } from '@nominy/babel-extension-frontend';
import { errorMessage } from '../core/error-message';
import type { SettingsChannel, SettingsField, SettingsSchema, SettingsValue } from './settings-schema';

export const SETTING_KEY_ATTRIBUTE = 'data-setting-key';

function element<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, component?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (component) applyComponent(node, component);
  if (text !== undefined) node.textContent = text;
  return node;
}

function fieldControl(doc: Document, field: SettingsField, onChange: (key: string, value: SettingsValue) => void): HTMLElement {
  const disabled = field.disabled === true;
  const help = field.help ? element(doc, 'span', 'hint', field.help) : null;
  if (field.type === 'status') {
    const row = element(doc, 'div', 'row');
    row.setAttribute('data-align', 'between');
    row.append(element(doc, 'span', 'label', field.label), element(doc, 'span', 'meta', field.value));
    row.setAttribute(SETTING_KEY_ATTRIBUTE, field.key);
    return row;
  }
  if (field.type === 'boolean') {
    const label = element(doc, 'label');
    label.className = 'bui-setting-toggle';
    const input = element(doc, 'input', 'checkbox');
    input.type = 'checkbox';
    input.checked = field.value;
    input.disabled = disabled;
    input.setAttribute(SETTING_KEY_ATTRIBUTE, field.key);
    input.addEventListener('change', () => onChange(field.key, input.checked));
    const copy = element(doc, 'span');
    copy.append(element(doc, 'span', 'label', field.label));
    if (help) copy.append(help);
    label.append(input, copy);
    return label;
  }
  const label = element(doc, 'label', 'field');
  label.append(element(doc, 'span', 'label', field.label));
  if (field.type === 'select') {
    const select = element(doc, 'select', 'select');
    for (const option of field.options) {
      const item = element(doc, 'option', undefined, option.label);
      item.value = option.value;
      select.append(item);
    }
    select.value = field.value;
    select.disabled = disabled;
    select.setAttribute(SETTING_KEY_ATTRIBUTE, field.key);
    select.addEventListener('change', () => onChange(field.key, select.value));
    label.append(select);
  } else {
    const input = element(doc, 'input', 'input');
    input.disabled = disabled;
    input.setAttribute(SETTING_KEY_ATTRIBUTE, field.key);
    if (field.type === 'number') {
      input.type = 'number';
      input.min = String(field.min);
      input.max = String(field.max);
      input.step = String(field.step);
      input.value = String(field.value);
      input.addEventListener('change', () => {
        const value = Number(input.value);
        if (input.value.trim() && Number.isFinite(value)) onChange(field.key, value);
        else input.value = String(field.value);
      });
    } else {
      input.type = 'text';
      input.maxLength = field.maxLength;
      if (field.placeholder) input.placeholder = field.placeholder;
      input.value = field.value;
      input.addEventListener('change', () => onChange(field.key, input.value));
    }
    if (field.type === 'number' && field.unit) {
      const row = element(doc, 'span', 'row');
      row.append(input, element(doc, 'span', 'meta', field.unit));
      label.append(row);
    } else {
      label.append(input);
    }
  }
  if (help) label.append(help);
  return label;
}

/** Controls for every group and field of a schema; `onChange` receives the field key and the new value. */
export function renderSettingsSchema(
  doc: Document,
  schema: SettingsSchema,
  onChange: (key: string, value: SettingsValue) => void
): HTMLElement {
  const root = element(doc, 'div', 'stack');
  for (const group of schema.groups) {
    const section = element(doc, 'section', 'stack');
    section.setAttribute('data-settings-group', group.id);
    section.append(element(doc, 'h4', 'label', group.title));
    if (group.description) section.append(element(doc, 'p', 'hint', group.description));
    for (const field of group.fields) section.append(fieldControl(doc, field, onChange));
    root.append(section);
  }
  return root;
}

export interface SettingsPanel {
  element: HTMLElement;
  /** Reads the schema again; the panel shows loading, the controls, or the error. */
  load(): Promise<void>;
}

/**
 * One extension's settings: its schema as controls, one change at a time. Every change goes to the
 * owner, which validates and saves it and returns the schema that is shown next.
 */
export function createSettingsPanel(doc: Document, options: {
  title: string;
  /** Null when the extension isn't installed; `unavailable` says so. */
  channel: SettingsChannel | null;
  unavailable: string;
}): SettingsPanel {
  const panel = element(doc, 'section', 'card');
  panel.setAttribute('data-settings-panel', options.title);
  const header = element(doc, 'div', 'row');
  header.setAttribute('data-align', 'between');
  header.append(element(doc, 'h3', 'title', options.title));
  const open = element(doc, 'button', 'button', 'Открыть полные настройки');
  open.type = 'button';
  open.setAttribute('data-size', 'sm');
  const body = element(doc, 'div');
  const status = element(doc, 'p', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  panel.append(header, body, status);
  let schema: SettingsSchema | null = null;
  let generation = 0;

  const channel = options.channel;
  if (!channel) {
    body.append(element(doc, 'p', 'hint', options.unavailable));
    return { element: panel, load: async () => {} };
  }
  header.append(open);

  function setStatus(text: string, tone: 'danger' | 'success' | '' = ''): void {
    status.textContent = text;
    if (tone) status.setAttribute('data-tone', tone);
    else status.removeAttribute('data-tone');
  }

  function render(focusKey: string | null): void {
    if (!schema) return;
    body.replaceChildren(renderSettingsSchema(doc, schema, change));
    if (!focusKey) return;
    for (const control of Array.from(body.querySelectorAll<HTMLElement>(`[${SETTING_KEY_ATTRIBUTE}]`))) {
      if (control.getAttribute(SETTING_KEY_ATTRIBUTE) === focusKey) control.focus();
    }
  }

  /** Every change is sent; the answer to the latest one is what the panel shows. */
  function change(key: string, value: SettingsValue): void {
    if (!channel) return;
    const current = ++generation;
    setStatus('Сохранение…');
    void channel.update(key, value).catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) })).then(result => {
      if (current !== generation) return;
      if (result.ok) {
        schema = result.schema;
        setStatus('Сохранено.', 'success');
      } else {
        setStatus(result.error, 'danger');
      }
      render(key);
    });
  }

  open.addEventListener('click', () => {
    void channel.openOptions().catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) })).then(result => {
      if (!result.ok) setStatus(result.error, 'danger');
    });
  });

  async function load(): Promise<void> {
    if (!channel) return;
    const current = ++generation;
    body.replaceChildren(element(doc, 'p', 'hint', 'Загрузка настроек…'));
    setStatus('');
    const result = await channel.load().catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) }));
    if (current !== generation) return;
    if (result.ok) {
      schema = result.schema;
      render(null);
      return;
    }
    schema = null;
    const retry = element(doc, 'button', 'button', 'Повторить');
    retry.type = 'button';
    retry.addEventListener('click', () => void load());
    body.replaceChildren(element(doc, 'p', 'hint', result.error), retry);
  }

  return { element: panel, load };
}
