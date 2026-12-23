// ---- tiny fake DOM: just enough for render/buildRow and bindPanel ----------------------------
export class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = "";
    this.hidden = false;
    this.disabled = false;
    this._text = "";
    this.value = "";
    this.parent = null;
    this.listeners = {};
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  replaceChildren(...cs) {
    // like a browser: removing the focused element moves the focus away and fires blur
    const active = this.ownerDoc?.activeElement;
    const lost = active && this.children.some((c) => all(c).includes(active));
    for (const c of this.children) c.parent = null;
    this._text = "";
    this.children = [];
    cs.forEach((c) => this.appendChild(c));
    if (lost) { this.ownerDoc.activeElement = null; active.fire("blur"); }
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  fire(type, init = {}) {
    const e = { type, target: this, detail: 1, button: 0, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, stopPropagation() { e.stopped = true; }, ...init };
    for (const fn of this.ownerDoc?.captures[type] ?? []) fn(e);
    if (e.stopped) return e; // only for the capture listeners of the document
    const path = [];
    for (let n = this; n; n = n.parent) path.push(n);
    for (const n of type === "blur" ? [this] : path) for (const fn of n.listeners[type] ?? []) fn(e);
    return e;
  }
  click() { if (!this.disabled) this.fire("click"); }
  closest(selector) {
    const attr = selector.match(/^\[([\w-]+)(?:="(.*)")?\]$/);
    for (let n = this; n; n = n.parent) {
      const hit = attr ? n.getAttribute(attr[1]) !== null && (attr[2] === undefined || n.getAttribute(attr[1]) === attr[2])
        : n.tagName === selector.toUpperCase();
      if (hit) return n;
    }
    return null;
  }
  focus() { if (this.ownerDoc && !this.disabled) this.ownerDoc.activeElement = this; }
  select() {}
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
}
export function makeDoc() {
  const target = () => {
    const t = { listeners: {}, captures: {} };
    t.addEventListener = (type, fn, capture = false) => { ((capture ? t.captures : t.listeners)[type] ??= []).push(fn); };
    t.fire = (type) => { for (const fn of t.listeners[type] ?? []) fn({ type }); };
    return t;
  };
  const d = Object.assign(target(), { activeElement: null, visibilityState: "visible", defaultView: target() });
  d.createElement = (t) => Object.assign(new FakeEl(t), { ownerDoc: d });
  d.createElementNS = (_ns, t) => d.createElement(t);
  return d;
}
export const all = (el, out = []) => { out.push(el); el.children.forEach((c) => all(c, out)); return out; };
