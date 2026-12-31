export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;

class FakeStyle {
  [key: string]: unknown;
  setProperty(name: string, value: string): void {
    this[name] = value;
  }
  removeProperty(name: string): void {
    delete this[name];
  }
}

export class FakeNode {
  private readonly typeId: number;
  readonly ownerDocument: FakeDocument;
  readonly namespaceURI?: string;
  private parent: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  readonly style = new FakeStyle();
  scrollTop = 0;
  readonly scrollHeight = 768;
  readonly tagName: string;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<
    string,
    Map<(event: Event) => void, boolean>
  >();
  private text: string;

  readonly classList = {
    add: (...tokens: string[]) => {
      const current = new Set(
        (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean),
      );
      for (const t of tokens) if (t) current.add(t);
      this.attrs.set('class', [...current].join(' '));
    },
    remove: (...tokens: string[]) => {
      const drop = new Set(tokens);
      const current = (this.attrs.get('class') ?? '')
        .split(/\s+/)
        .filter((t) => t && !drop.has(t));
      this.attrs.set('class', current.join(' '));
    },
    toggle: (token: string, force?: boolean) => {
      const has = this.classList.contains(token);
      const next = force ?? !has;
      if (next) this.classList.add(token);
      else this.classList.remove(token);
      return next;
    },
    contains: (token: string) =>
      (this.attrs.get('class') ?? '').split(/\s+/).includes(token),
  };

  constructor(
    nodeType: number,
    ownerDocument: FakeDocument,
    text = '',
    namespaceURI?: string,
    tag = '',
  ) {
    this.typeId = nodeType;
    this.ownerDocument = ownerDocument;
    this.text = text;
    this.namespaceURI = namespaceURI;
    this.tagName = tag.toUpperCase();
  }

  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null);
  }

  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (ref && index === -1) {
      this.childNodes.push(child);
    } else if (ref) {
      this.childNodes.splice(index, 0, child);
    } else {
      this.childNodes.push(child);
    }
    child.parent = this;
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const index = this.childNodes.indexOf(child);
    if (index !== -1) this.childNodes.splice(index, 1);
    child.parent = null;
    return child;
  }

  contains(node: FakeNode): boolean {
    for (let n: FakeNode | null = node; n; n = n.parentNode) {
      if (n === this) return true;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    const has = this.attrs.has(name);
    const next = force ?? !has;
    if (next) this.attrs.set(name, '');
    else this.attrs.delete(name);
    return next;
  }
  readonly dataset: Record<string, string | undefined> = new Proxy(
    {},
    {
      get: (_target, prop: string | symbol) => {
        if (typeof prop !== 'string') return undefined;
        const key = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        return this.attrs.get(key) ?? undefined;
      },
      set: (_target, prop: string | symbol, value: string) => {
        if (typeof prop !== 'string') return false;
        const key = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        this.attrs.set(key, String(value));
        return true;
      },
    },
  );

  addEventListener(
    type: string,
    listener: ((event: Event) => void) | null,
    options?: boolean | { once?: boolean },
  ): void {
    if (!listener) return;
    const forType =
      this.listeners.get(type) ?? new Map<(event: Event) => void, boolean>();
    const once = typeof options === 'object' && options?.once === true;
    forType.set(listener, once);
    this.listeners.set(type, forType);
  }

  removeEventListener(
    type: string,
    listener: ((event: Event) => void) | null,
  ): void {
    if (!listener) return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    const forType = this.listeners.get(event.type);
    if (!forType) return true;
    for (const [fn, once] of [...forType.entries()]) {
      if (once) forType.delete(fn);
      fn(event);
    }
    return !event.defaultPrevented;
  }

  get clientWidth(): number {
    return 1024;
  }
  get clientHeight(): number {
    return 768;
  }

  get nodeType(): number {
    return this.typeId;
  }
  get parentNode(): FakeNode | null {
    return this.parent;
  }
  get parentElement(): FakeNode | null {
    return this.parentNode?.nodeType === ELEMENT_NODE ? this.parentNode : null;
  }
  get isConnected(): boolean {
    return this.ownerDocument.documentElement.contains(this);
  }
  get localName(): string {
    return this.tagName.toLowerCase();
  }
  private elementSibling(delta: 1 | -1): FakeNode | null {
    const siblings = this.parentNode?.childNodes;
    if (!siblings) return null;
    for (
      let i = siblings.indexOf(this) + delta;
      i >= 0 && i < siblings.length;
      i += delta
    ) {
      const node = siblings[i];
      if (node?.nodeType === ELEMENT_NODE) return node;
    }
    return null;
  }
  get nextElementSibling(): FakeNode | null {
    return this.elementSibling(1);
  }
  get previousElementSibling(): FakeNode | null {
    return this.elementSibling(-1);
  }
  querySelector(tag: string): FakeNode | null {
    for (const child of this.children) {
      if (child.localName === tag.toLowerCase()) return child;
      const match = child.querySelector(tag);
      if (match) return match;
    }
    return null;
  }
  get children(): FakeNode[] {
    return this.childNodes.filter((child) => child.nodeType === ELEMENT_NODE);
  }
  get firstElementChild(): FakeNode | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): FakeNode | null {
    return this.children.at(-1) ?? null;
  }

  insertAdjacentElement(position: string, element: FakeNode): FakeNode {
    if (position === 'afterbegin') {
      return this.insertBefore(element, this.childNodes[0] ?? null);
    }
    return this.appendChild(element);
  }

  querySelectorAll(): FakeNode[] {
    return [];
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  get options(): FakeNode[] {
    return this.childNodes.filter((child) => child.tagName === 'OPTION');
  }

  focus(): void {}
  scrollTo(): void {}
  matches(): boolean {
    return false;
  }

  getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
    };
  }

  get nodeValue(): string | null {
    return this.nodeType === TEXT_NODE ? this.text : null;
  }
  set nodeValue(value: string) {
    this.text = value;
  }

  get textContent(): string {
    return this.nodeType === TEXT_NODE
      ? this.text
      : this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value)
      this.appendChild(new FakeNode(TEXT_NODE, this.ownerDocument, value));
  }
}

export class FakeDocument {
  readonly nodeType = 9;
  defaultView: typeof globalThis | undefined;
  readonly activeElement: null = null;
  readonly body: FakeNode;
  readonly head: FakeNode;
  readonly documentElement: FakeNode;

  private readonly listeners = new Map<string, Set<() => void>>();

  constructor() {
    this.documentElement = this.createElement('html');
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  addEventListener(type: string, listener: () => void): void {
    const forType = this.listeners.get(type) ?? new Set();
    forType.add(listener);
    this.listeners.set(type, forType);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }

  dispatchEvent(): boolean {
    return true;
  }

  querySelectorAll(): FakeNode[] {
    return [];
  }

  createTreeWalker() {
    return { nextNode: () => null };
  }

  createElement(tag: string): FakeNode {
    return new FakeNode(ELEMENT_NODE, this, '', undefined, tag);
  }
  createElementNS(ns: string, tag: string): FakeNode {
    return new FakeNode(ELEMENT_NODE, this, '', ns, tag);
  }
  createTextNode(text: string): FakeNode {
    return new FakeNode(TEXT_NODE, this, text);
  }
  createComment(text: string): FakeNode {
    return new FakeNode(8, this, text);
  }
}

export interface DomShim {
  readonly document: FakeDocument;
  restore(): void;
}

class FakeMutationObserver {
  observe(): void {}
  disconnect(): void {}
  takeRecords(): unknown[] {
    return [];
  }
}

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

export function installDomShim(extras: Record<string, unknown> = {}): DomShim {
  const document = new FakeDocument();
  const values: Record<string, unknown> = {
    document,
    window: globalThis,
    HTMLElement: FakeNode,
    Element: FakeNode,
    Node: FakeNode,
    EventTarget: FakeNode,
    innerWidth: 1024,
    innerHeight: 768,
    MutationObserver: FakeMutationObserver,
    ResizeObserver: FakeResizeObserver,
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
    getComputedStyle: (node: FakeNode) => node.style,
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLIFrameElement: class {},
    ...extras,
  };

  const previous = new Map<string, unknown>();
  for (const key of Object.keys(values)) {
    previous.set(key, (globalThis as Record<string, unknown>)[key]);
  }
  Object.assign(globalThis, values);
  document.defaultView = globalThis;

  return {
    document,
    restore() {
      Object.assign(globalThis, Object.fromEntries(previous));
    },
  };
}
