// A small DOM for the Community Center tests: element trees, attribute/class/tag selectors
// (with :not() and :disabled), events on the target, and a manually flushed MutationObserver.

const REFLECTED = { id: 'id', className: 'class', type: 'type', href: 'href', src: 'src', alt: 'alt', title: 'title',
  rel: 'rel', target: 'target', placeholder: 'placeholder', min: 'min', max: 'max', step: 'step' };

function parseCompound(source) {
  const compound = { tag: null, classes: [], attrs: [], not: [], disabled: false };
  let rest = source.trim();
  const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
  if (tag) { compound.tag = tag[0].toUpperCase(); rest = rest.slice(tag[0].length); }
  while (rest) {
    let match;
    if ((match = /^\.([\w-]+)/.exec(rest))) compound.classes.push(match[1]);
    else if ((match = /^#([\w-]+)/.exec(rest))) compound.attrs.push(['id', match[1]]);
    else if ((match = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) compound.attrs.push([match[1], match[2]]);
    else if ((match = /^:not\(([^)]*)\)/.exec(rest))) compound.not.push(parseCompound(match[1]));
    else if ((match = /^:disabled/.exec(rest))) compound.disabled = true;
    else throw new Error(`Unsupported selector: ${source}`);
    rest = rest.slice(match[0].length);
  }
  return compound;
}

function parseSelector(selector) {
  return selector.split(',').map(part => {
    if (/\s/.test(part.trim())) throw new Error(`Combinators are not supported: ${part}`);
    return parseCompound(part);
  });
}

function matchesCompound(element, compound) {
  if (compound.tag && element.tagName !== compound.tag) return false;
  if (compound.classes.some(name => !element.classList.contains(name))) return false;
  for (const [name, value] of compound.attrs) {
    if (!element.hasAttribute(name) || (value !== undefined && element.getAttribute(name) !== value)) return false;
  }
  if (compound.disabled && !element.disabled) return false;
  return !compound.not.some(inner => matchesCompound(element, inner));
}

class FakeClassList {
  constructor(element) { this.element = element; }
  get values() { return (this.element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean); }
  contains(name) { return this.values.includes(name); }
  add(...names) { this.element.setAttribute('class', [...new Set([...this.values, ...names])].join(' ')); }
  remove(...names) { this.element.setAttribute('class', this.values.filter(name => !names.includes(name)).join(' ')); }
}

class FakeStyle {
  setProperty(name, value) { this[name] = value; }
  removeProperty(name) { delete this[name]; }
}

export class FakeNode extends EventTarget {
  constructor(ownerDocument, nodeType) {
    super();
    this.ownerDocument = ownerDocument;
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextElementSibling() {
    const siblings = this.parentNode?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get previousElementSibling() {
    const siblings = this.parentNode?.children ?? [];
    return siblings[siblings.indexOf(this) - 1] ?? null;
  }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === this.ownerDocument;
  }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(...(value === '' ? [] : [String(value)])); }
  getRootNode() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node;
  }
  #adopt(node) {
    const child = typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node;
    child.parentNode?.removeChild(child);
    return child;
  }
  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index >= 0) this.childNodes.splice(index, 1);
    node.parentNode = null;
    this.ownerDocument?.recordMutation(this);
    return node;
  }
  insertBefore(node, reference) {
    const child = this.#adopt(node);
    const index = reference ? this.childNodes.indexOf(reference) : -1;
    if (reference && index < 0) throw new Error('The reference node is not a child of this node.');
    this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child);
    child.parentNode = this;
    this.ownerDocument?.recordMutation(this);
    return child;
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  appendChild(node) { return this.insertBefore(node, null); }
  replaceChildren(...nodes) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    this.append(...nodes);
  }
  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    parent.insertBefore(node, this);
    parent.removeChild(this);
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  querySelectorAll(selector) {
    const compounds = parseSelector(selector);
    return [...this.descendants()].filter(element => compounds.some(compound => matchesCompound(element, compound)));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

class FakeText extends FakeNode {
  constructor(ownerDocument, data) { super(ownerDocument, 3); this.data = data; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

export class FakeElement extends FakeNode {
  constructor(ownerDocument, tag) {
    super(ownerDocument, 1);
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.classList = new FakeClassList(this);
    this.style = new FakeStyle();
    this.value = '';
    this.checked = false;
    this.maxLength = -1;
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); this.ownerDocument?.recordMutation(this); }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get tabIndex() {
    const value = this.getAttribute('tabindex');
    return value === null ? (['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName) ? 0 : -1) : Number(value);
  }
  set tabIndex(value) { this.setAttribute('tabindex', value); }
  matches(selector) { return parseSelector(selector).some(compound => matchesCompound(this, compound)); }
  closest(selector) {
    for (let node = this; node?.nodeType === 1; node = node.parentNode) if (node.matches(selector)) return node;
    return null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  click() { this.dispatchEvent(new Event('click')); }
  /** <details> and <dialog> reflect `open`. */
  get open() { return this.hasAttribute('open'); }
  set open(value) { if (value) this.setAttribute('open', ''); else this.removeAttribute('open'); }
  showModal() { this.open = true; }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
  attachShadow() {
    this.shadowRoot = new FakeShadowRoot(this.ownerDocument, this);
    return this.shadowRoot;
  }
}

export class FakeShadowRoot extends FakeNode {
  constructor(ownerDocument, host) {
    super(ownerDocument, 11);
    this.host = host;
  }
  get activeElement() {
    const active = this.ownerDocument.activeElement;
    return active && this.contains(active) ? active : null;
  }
  getElementById(id) { return this.querySelector(`[id="${id}"]`); }
}
for (const [property, attribute] of Object.entries(REFLECTED)) {
  Object.defineProperty(FakeElement.prototype, property, {
    get() { return this.getAttribute(attribute) ?? ''; },
    set(value) { this.setAttribute(attribute, value); }
  });
}

export class FakeMutationObserver {
  static instances = [];
  constructor(callback) { this.callback = callback; this.target = null; FakeMutationObserver.instances.push(this); }
  observe(target, options) { this.target = target; this.options = options; }
  disconnect() { this.target = null; }
}

export class FakeDocument extends FakeNode {
  constructor() {
    super(null, 9);
    this.ownerDocument = this;
    this.activeElement = null;
    this.mutations = 0;
    this.documentElement = this.createElement('html');
    this.body = this.createElement('body');
    this.documentElement.append(this.body);
    this.append(this.documentElement);
  }
  createElement(tag) { return new FakeElement(this, tag); }
  createTextNode(data) { return new FakeText(this, data); }
  recordMutation() { this.mutations += 1; }
  getElementById(id) { return this.querySelector(`[id="${id}"]`); }
}

/** Builds elements from `{ tag, attrs, children }` trees (strings are text). */
export function buildTree(doc, node) {
  if (typeof node === 'string') return doc.createTextNode(node);
  const element = doc.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {})) element.setAttribute(name, value);
  for (const child of node.children ?? []) element.append(buildTree(doc, child));
  return element;
}
