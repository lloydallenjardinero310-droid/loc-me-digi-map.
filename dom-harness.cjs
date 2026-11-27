'use strict';
// Small, dependency-free DOM/event model for executing the actual app scripts.
// It models tree changes, selectors, focus and bubbling, not browser CSS/layout.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const decode = text => String(text).replace(/&(amp|lt|gt|quot|apos|nbsp|times);|&#(\d+);|&#x([\da-f]+);/gi, (_, entity, decimal, hex) => entity ? ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', times: '×' })[entity.toLowerCase()] : String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16)));

class Event {
  constructor(type, fields = {}) { this.type = type; this.bubbles = fields.bubbles !== false; this.cancelable = fields.cancelable !== false; Object.assign(this, fields); this.defaultPrevented = false; }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = true; this.immediate = true; }
}
class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, listener) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(listener); }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  dispatchEvent(event) {
    if (!event.target) event.target = this;
    event.currentTarget = this;
    for (const listener of [...(this.listeners.get(event.type) || [])]) { listener.call(this, event); if (event.immediate) break; }
    if (event.bubbles && !event.stopped) (this.parentNode || (this instanceof Document ? this.defaultView : null))?.dispatchEvent(event);
    return !event.defaultPrevented;
  }
}
class TextNode {
  constructor(text, doc) { this.nodeType = 3; this.textContent = decode(text); this.ownerDocument = doc; this.parentNode = null; }
}
class TokenList {
  constructor(node) { this.node = node; }
  values() { return (this.node.getAttribute('class') || '').split(/\s+/).filter(Boolean); }
  contains(token) { return this.values().includes(token); }
  add(...tokens) { this.node.setAttribute('class', [...new Set([...this.values(), ...tokens])].join(' ')); }
  remove(...tokens) { this.node.setAttribute('class', this.values().filter(token => !tokens.includes(token)).join(' ')); }
  toggle(token, force) { const add = force === undefined ? !this.contains(token) : Boolean(force); add ? this.add(token) : this.remove(token); return add; }
}
function compoundMatches(node, selector) {
  if (!(node instanceof Element)) return false;
  const tag = selector.match(/^([\w:-]+|\*)/);
  if (tag && tag[1] !== '*' && node.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
  const tokens = selector.slice(tag?.[0].length || 0).match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) || [];
  for (const token of tokens) {
    if (token[0] === '#' && node.id !== token.slice(1)) return false;
    if (token[0] === '.' && !node.classList.contains(token.slice(1))) return false;
    if (token[0] === '[') {
      const match = token.slice(1, -1).match(/^([^=\s]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?$/);
      if (!match || !node.hasAttribute(match[1])) return false;
      const value = match[2] ?? match[3] ?? match[4]; if (value !== undefined && node.getAttribute(match[1]) !== value) return false;
    }
  }
  return true;
}
function matches(node, selector) {
  return selector.split(',').some(part => {
    const terms = part.trim().split(/\s+(?![^\[]*\])/); let candidate = node;
    if (!compoundMatches(candidate, terms.pop())) return false;
    while (terms.length) { const term = terms.pop(); candidate = candidate.parentElement; while (candidate && !compoundMatches(candidate, term)) candidate = candidate.parentElement; if (!candidate) return false; }
    return true;
  });
}
function descendants(node) { return node.children.flatMap(child => [child, ...descendants(child)]); }
class Element extends Events {
  constructor(tag, doc, namespace = 'http://www.w3.org/1999/xhtml') { super(); this.nodeType = 1; this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.namespaceURI = namespace; this.attributes = new Map(); this.childNodes = []; this.parentNode = null; this.style = {}; this.classList = new TokenList(this); this.captures = new Set(); this.clientWidth = 400; this.clientHeight = 760; }
  get children() { return this.childNodes.filter(node => node instanceof Element); }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
  get id() { return this.getAttribute('id') || ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.getAttribute('class') || ''; }
  get isConnected() { let node = this; while (node.parentNode) node = node.parentNode; return node instanceof Document; }
  get dataset() { return Object.fromEntries([...this.attributes].filter(([name]) => name.startsWith('data-')).map(([name, value]) => [name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), value])); }
  get inert() { return this.hasAttribute('inert'); }
  set inert(value) { value ? this.setAttribute('inert', '') : this.removeAttribute('inert'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) { value ? this.setAttribute('disabled', '') : this.removeAttribute('disabled'); }
  get checked() { return this.hasAttribute('checked'); }
  set checked(value) { value ? this.setAttribute('checked', '') : this.removeAttribute('checked'); }
  get tabIndex() { return Number(this.getAttribute('tabindex') ?? -1); }
  set tabIndex(value) { this.setAttribute('tabindex', value); }
  get value() { if (this.tagName === 'SELECT') { const option = this.querySelector('option[selected]') || this.querySelector('option'); return option?.value || ''; } return this._value ?? this.getAttribute('value') ?? (this.tagName === 'OPTION' ? this.textContent : ''); }
  set value(value) { value = String(value); if (this.tagName === 'SELECT') this.querySelectorAll('option').forEach(option => option.value === value ? option.setAttribute('selected', '') : option.removeAttribute('selected')); else this._value = value; }
  setAttribute(name, value) { this.attributes.set(name, decode(value)); if (name === 'style') { this.style = {}; String(value).split(';').forEach(part => { const index = part.indexOf(':'); if (index > 0) this.style[part.slice(0, index).trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = part.slice(index + 1).trim(); }); } }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(node) { node.parentNode?.removeChild(node); node.parentNode = this; this.childNodes.push(node); return node; }
  removeChild(node) { const index = this.childNodes.indexOf(node); if (index < 0) throw new Error('Node is not a child'); this.childNodes.splice(index, 1); node.parentNode = null; return node; }
  replaceChildren(...nodes) { [...this.childNodes].forEach(node => this.removeChild(node)); nodes.forEach(node => this.appendChild(typeof node === 'string' ? new TextNode(node, this.ownerDocument) : node)); }
  remove() { this.parentNode?.removeChild(this); }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(new TextNode(String(value ?? ''), this.ownerDocument)); }
  get innerHTML() { return this.childNodes.map(serialize).join(''); }
  set innerHTML(html) { this.replaceChildren(); parseInto(this, String(html), this.ownerDocument); }
  querySelectorAll(selector) { return descendants(this).filter(node => matches(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { let node = this; while (node instanceof Element) { if (matches(node, selector)) return node; node = node.parentElement; } return null; }
  matches(selector) { return matches(this, selector); }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight }; }
  getClientRects() {
    let node = this;
    while (node instanceof Element) { if (node.style.display === 'none' || node.hasAttribute('hidden')) return []; if (node.classList.contains('page') && !node.classList.contains('active')) return []; if (['modal-overlay', 'side-menu', 'place-detail-panel'].some(name => node.classList.contains(name)) && !node.classList.contains('open')) return []; node = node.parentElement; }
    return [this.getBoundingClientRect()];
  }
  focus() { if (!this.isConnected || !this.getClientRects().length || this.closest('[inert]')) return; this.ownerDocument.activeElement = this; this.dispatchEvent(new Event('focus', { bubbles: false })); }
  setPointerCapture(id) { this.captures.add(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) { this.captures.delete(id); }
}
function serialize(node) { if (node.nodeType === 3) return node.textContent; return `<${node.tagName.toLowerCase()}${[...node.attributes].map(([key, value]) => ` ${key}="${value}"`).join('')}>${node.childNodes.map(serialize).join('')}</${node.tagName.toLowerCase()}>`; }
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function parseInto(parent, html, doc) {
  const stack = [parent], tokens = html.match(/<!--[\s\S]*?-->|<![^>]*>|<\/?[A-Za-z][^>]*>|[^<]+/g) || [];
  for (const token of tokens) {
    if (token.startsWith('<!')) continue;
    if (token.startsWith('</')) { const name = token.match(/^<\/([\w:-]+)/)[1].toLowerCase(); let index = stack.length - 1; while (index > 0 && stack[index].tagName.toLowerCase() !== name) index--; if (index > 0) stack.length = index; continue; }
    if (token.startsWith('<')) {
      const name = token.match(/^<([\w:-]+)/)[1], node = new Element(name, doc, name === 'svg' || stack.at(-1).namespaceURI === 'http://www.w3.org/2000/svg' ? 'http://www.w3.org/2000/svg' : undefined);
      const body = token.slice(name.length + 1, token.endsWith('/>') ? -2 : -1);
      const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g; let attribute;
      while ((attribute = attributes.exec(body))) node.setAttribute(attribute[1], attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
      stack.at(-1).appendChild(node); if (!voidTags.has(name.toLowerCase()) && !token.endsWith('/>')) stack.push(node);
    } else stack.at(-1).appendChild(new TextNode(token, doc));
  }
}
class Document extends Events {
  constructor() { super(); this.nodeType = 9; this.childNodes = []; this.activeElement = null; this.parentNode = null; }
  get children() { return this.childNodes.filter(node => node instanceof Element); }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  removeChild(node) { this.childNodes.splice(this.childNodes.indexOf(node), 1); node.parentNode = null; }
  querySelectorAll(selector) { return descendants(this).filter(node => matches(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getElementById(id) { return descendants(this).find(node => node.id === id) || null; }
  get body() { return this.querySelector('body'); }
  get documentElement() { return this.querySelector('html'); }
  createElement(tag) { return new Element(tag, this); }
  createElementNS(namespace, tag) { return new Element(tag, this, namespace); }
}
function memoryStorage(data = new Map()) { return { data, failWrites: false, getItem(key) { return data.get(key) ?? null; }, setItem(key, value) { if (this.failWrites) throw new Error('Device quota exceeded'); data.set(key, String(value)); }, removeItem(key) { data.delete(key); } }; }
async function appHarness(storage = memoryStorage()) {
  const document = new Document(), window = new Events(), timers = new Map(); let timerId = 0, reloads = 0;
  document.defaultView = window; window.document = document; window.isSecureContext = false;
  const location = { href: 'http://localhost:8765/index.html', origin: 'http://localhost:8765', reload() { reloads++; } };
  const navigator = {}; window.navigator = navigator; window.location = location; window.localStorage = storage;
  parseInto(document, fs.readFileSync(path.join(root, 'index.html'), 'utf8'), document); document.activeElement = document.body;
  const context = vm.createContext({ window, document, navigator, location, localStorage: storage, URL, console, setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; }, clearTimeout(id) { timers.delete(id); } });
  const appFiles = ['data/road-network.js', 'js/places.js', 'js/guide.js', 'js/routing.js', 'js/smart-routing.js', 'js/road-map.js', 'js/app.js'];
  for (const file of appFiles) {
    if (fs.existsSync(path.join(root, file))) {
      vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
    }
  }
  document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: false })); await Promise.resolve(); await Promise.resolve();
  const el = id => document.getElementById(id);
  function click(target) { const node = typeof target === 'string' ? document.querySelector(target) : target; if (!node) throw new Error(`Missing click target ${target}`); if (node.disabled || node.closest('[inert]') || !node.getClientRects().length) return false; node.focus(); node.dispatchEvent(new Event('click')); return true; }
  function change(id, value) { const node = el(id); node.value = value; node.dispatchEvent(new Event('change')); }
  function input(id, value) { const node = el(id); node.value = value; node.dispatchEvent(new Event('input')); }
  function key(id, value) { el(id).dispatchEvent(new Event('keydown', { key: value })); }
  const getData = () => vm.runInContext('({ network: LOCME_ROADS, places: PLACES_DATA })', context);
  return { document, window, context, storage, el, click, change, input, key, getData, Event, reloads: () => reloads };
}
module.exports = { appHarness, memoryStorage, Event };
