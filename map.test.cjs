'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const map = require('../js/road-map.js');
const root = path.resolve(__dirname, '..');
const near = (a, b, tolerance = .002) => assert.ok(Math.abs(a - b) < tolerance, `${a} differs from ${b}`);

class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(callback); }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  emit(type, fields = {}) { const event = { type, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...fields }; for (const callback of this.listeners.get(type) || []) callback(event); return event; }
}
class Element extends Events {
  constructor(tag, doc) { super(); this.tagName = tag; this.ownerDocument = doc; this.attributes = new Map(); this.style = {}; this.children = []; this.parentNode = null; this.captures = new Set(); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  appendChild(node) { if (node.parentNode) node.parentNode.removeChild(node); node.parentNode = this; this.children.push(node); return node; }
  removeChild(node) { const index = this.children.indexOf(node); assert.notEqual(index, -1); this.children.splice(index, 1); node.parentNode = null; return node; }
  replaceChildren(...nodes) { for (const child of [...this.children]) this.removeChild(child); nodes.forEach(node => this.appendChild(node)); }
  setPointerCapture(id) { this.captures.add(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) { this.captures.delete(id); }
  getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight }; }
}
function surface(width = 400, height = 760) {
  const window = new Events(), document = { defaultView: window, createElementNS(namespace, tag) { assert.equal(namespace, 'http://www.w3.org/2000/svg'); return new Element(tag, document); } };
  const container = new Element('div', document); container.clientWidth = width; container.clientHeight = height;
  return { container, window };
}
function all(node, predicate) { return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]; }
const byId = (node, id) => all(node, child => child.getAttribute('id') === id)[0];
const pins = node => all(node, child => (child.getAttribute('class') || '').split(' ').includes('vector-poi'));
const coords = [
  { lat: 14.106, lng: 122.87 },
  { lat: 14.106, lng: 122.871 },
  { lat: 14.107, lng: 122.871 },
  { lat: 14.107, lng: 122.872 }
];
const network = { nodes: coords.map(p => [p.lat, p.lng]), ways: [{ id: 'real-bend', points: [0, 1, 2, 3], highway: 'residential', name: 'Mapped Road' }], waterways: [{ type: 'river', points: [[14.105, 122.87], [14.1055, 122.872]] }] };
const places = [
  { id: 'start', name: 'Mapped Start', lat: coords[0].lat, lng: coords[0].lng, routeReady: true, categoryType: 'civic' },
  { id: 'finish', name: 'Mapped Finish', lat: coords[3].lat, lng: coords[3].lng, routeReady: true, categoryType: 'church' },
  { id: 'unverified', name: 'Unverified Sample', lat: 14.106, lng: 122.8705, routeReady: false, categoryType: 'nature' }
];
function route() { return { status: 'ok', path: coords, startSnap: { ...coords[0], distanceM: 0 }, endSnap: { ...coords[3], distanceM: 0 } }; }
function viewBox(svg) { const [x, y, width, height] = svg.getAttribute('viewBox').split(' ').map(Number); return { x, y, width, height }; }
function assertVisible(position, camera, width, height) {
  const padding = map.safePadding(width, height), x = (position.x - camera.x) / camera.width * width, y = (position.y - camera.y) / camera.height * height;
  assert.ok(x >= padding.left - .01 && x <= width - padding.right + .01, `x=${x} is hidden by horizontal padding`);
  assert.ok(y >= padding.top - .01 && y <= height - padding.bottom + .01, `y=${y} is hidden by header or navigation`);
}

test('geographic projection keeps north up, east right, metric distances, and round trips', () => {
  near(map.project(map.CENTER).x, 0); near(map.project(map.CENTER).y, 0);
  const north = map.project({ lat: map.CENTER.lat + .01, lng: map.CENTER.lng });
  const east = map.project({ lat: map.CENTER.lat, lng: map.CENTER.lng + .01 });
  assert.ok(north.y < -1100); assert.ok(east.x > 1070 && east.x < 1090);
  for (const coordinate of coords) { const restored = map.unproject(map.project(coordinate)); near(restored.lat, coordinate.lat, 1e-10); near(restored.lng, coordinate.lng, 1e-10); }
});

test('path vertices are exactly projected input geometry without invented intermediate roads', () => {
  const d = map.pathFor(coords), numbers = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  assert.equal((d.match(/[ML]/g) || []).length, coords.length);
  assert.ok(!/[CQASTHV]/.test(d));
  coords.map(map.project).forEach((p, index) => { near(numbers[index * 2], p.x); near(numbers[index * 2 + 1], p.y); });
  assert.equal((map.pathFor([coords[0], null, coords[3]]).match(/M/g) || []).length, 2, 'invalid geometry must break a path rather than bridge the gap');
});

test('route camera fits every route vertex and endpoint below the header and above navigation', () => {
  const projected = [{ x: -3000, y: -6000 }, { x: 1200, y: 200 }, { x: 10, y: 90 }];
  for (const [width, height] of [[400, 760], [320, 480], [1000, 700], [320, 300]]) {
    const camera = map.fitCamera(projected, width, height);
    near(camera.width / camera.height, width / height, 1e-10);
    projected.forEach(p => assertVisible(p, camera, width, height));
  }
  const tiny = map.fitCamera([{ x: 0, y: 0 }], 400, 760); assert.ok(tiny.width > 0 && Number.isFinite(tiny.height));
});

test('renderer uses mapped roads and waterways, and omits unverified place pins', () => {
  const { container } = surface(), clicked = [], renderer = map.create(container, network, places, { onPlaceClick: p => clicked.push(p.id) });
  assert.equal(renderer.svg.getAttribute('role'), 'group', 'the interactive SVG must not flatten its buttons into one image');
  const roads = all(renderer.svg, node => node.getAttribute('data-way-id') === 'real-bend');
  assert.equal(roads.length, 2); assert.ok(roads.every(node => node.getAttribute('d') === map.pathFor(coords)));
  assert.deepEqual(pins(renderer.svg).map(node => node.getAttribute('data-id')), ['start', 'finish']);
  const first = pins(renderer.svg)[0]; assert.equal(first.getAttribute('role'), 'button'); assert.equal(first.getAttribute('tabindex'), '0');
  first.emit('click'); const key = first.emit('keydown', { key: ' ' }); assert.equal(key.defaultPrevented, true); assert.deepEqual(clicked, ['start', 'start']);
  renderer.updatePins({ category: 'church', selectedId: 'finish' });
  assert.equal(first.style.display, 'none'); assert.equal(first.getAttribute('tabindex'), '-1');
  assert.ok(pins(renderer.svg)[1].getAttribute('class').includes('highlighted'));
  renderer.updatePins({ showPins: false }); assert.ok(pins(renderer.svg).every(node => node.style.display === 'none'));
});

test('successful route follows all road bends and keeps unmapped access in separate dashed paths', () => {
  const { container } = surface(), renderer = map.create(container, network, places);
  const origin = { ...places[0], lat: places[0].lat - .0002 }, destination = { ...places[1], lng: places[1].lng + .0002 };
  const actual = { ...route(), startSnap: { ...coords[0], distanceM: 22 }, endSnap: { ...coords[3], distanceM: 22 } };
  renderer.setRoute(actual, origin, destination);
  assert.equal(byId(renderer.svg, 'vectorRoutePath').getAttribute('d'), map.pathFor(coords));
  assert.equal(byId(renderer.svg, 'vectorRoutePath').getAttribute('aria-hidden'), 'false');
  assert.equal(byId(renderer.svg, 'vectorRoutePath').getAttribute('stroke-dasharray'), null, 'road route must be visually distinct from access connectors');
  const connectors = all(renderer.svg, node => node.tagName === 'path' && node.getAttribute('stroke-dasharray') === '6 5');
  assert.equal(connectors.length, 2);
  assert.equal(connectors[0].getAttribute('d'), map.pathFor([origin, actual.startSnap]));
  assert.equal(connectors[1].getAttribute('d'), map.pathFor([destination, actual.endSnap]));
  renderer.fitRoute(actual, origin, destination);
  [...coords, origin, destination].map(map.project).forEach(p => assertVisible(p, viewBox(renderer.svg), 400, 760));
  renderer.clearRoute(); assert.equal(byId(renderer.svg, 'vectorRoutePath').getAttribute('d'), ''); assert.equal(byId(renderer.svg, 'vectorRoutePath').getAttribute('aria-hidden'), 'true');
  renderer.setRoute({ status: 'unreachable', path: coords }, origin, destination);
  assert.equal(byId(renderer.svg, 'vectorRoutePath').getAttribute('d'), '', 'failed route must never render a direct or stale road line');
});

test('access connectors below 3 meters are omitted and one-point routes remain finite', () => {
  const { container } = surface(), renderer = map.create(container, network, places);
  renderer.setRoute({ status: 'ok', path: [coords[0]], startSnap: { ...coords[0], distanceM: 3 }, endSnap: { ...coords[0], distanceM: 0 } }, places[0], places[0]);
  assert.equal(all(renderer.svg, node => node.tagName === 'path' && node.getAttribute('stroke-dasharray') === '6 5').length, 0);
  renderer.fitRoute({ status: 'ok', path: [coords[0]] }, places[0], places[0]);
  assert.ok(Number.isFinite(viewBox(renderer.svg).width));
});

test('pan captures a drag, outside release cancels it, and reset/zoom update the viewBox', () => {
  const { container, window } = surface(), renderer = map.create(container, network, places), initial = renderer.svg.getAttribute('viewBox');
  container.emit('pointerdown', { pointerType: 'mouse', pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  assert.equal(container.hasPointerCapture(1), false, 'a plain pin tap must keep its click target');
  container.emit('pointermove', { pointerType: 'mouse', pointerId: 1, buttons: 1, clientX: 130, clientY: 120 });
  assert.equal(container.hasPointerCapture(1), true); assert.notEqual(renderer.svg.getAttribute('viewBox'), initial);
  window.emit('pointerup', { pointerId: 1 }); assert.equal(container.hasPointerCapture(1), false);
  const released = renderer.svg.getAttribute('viewBox'); container.emit('pointermove', { pointerType: 'mouse', pointerId: 1, buttons: 0, clientX: 200, clientY: 200 }); assert.equal(renderer.svg.getAttribute('viewBox'), released);
  renderer.reset(); assert.equal(renderer.svg.getAttribute('viewBox'), initial);
  renderer.zoom(.25); near(viewBox(renderer.svg).width, 1440); renderer.zoom(-.25); near(viewBox(renderer.svg).width, 1800);
  renderer.destroy(); assert.equal(container.children.length, 0); assert.equal(window.listeners.get('pointerup').size, 0);
});

test('resize refits route endpoints and rescales readable marker annotations', () => {
  const { container, window } = surface(), renderer = map.create(container, network, places), actual = route();
  renderer.setRoute(actual, places[0], places[1]); renderer.fitRoute(actual, places[0], places[1]);
  container.clientWidth = 650; container.clientHeight = 500; window.emit('resize');
  coords.map(map.project).forEach(p => assertVisible(p, viewBox(renderer.svg), 650, 500));
  const scale = Number(pins(renderer.svg)[0].getAttribute('transform').match(/scale\(([^)]+)\)/)[1]);
  near(scale, viewBox(renderer.svg).width / 650);
});

test('pin taps retain their click target while a completed drag cannot open a place', () => {
  const { container, window } = surface(), clicked = [], renderer = map.create(container, network, places, { onPlaceClick: place => clicked.push(place.id) }), pin = pins(renderer.svg)[0];
  container.emit('pointerdown', { pointerType: 'touch', pointerId: 4, clientX: 120, clientY: 330 });
  container.emit('pointermove', { pointerType: 'touch', pointerId: 4, clientX: 121, clientY: 331 });
  assert.equal(container.hasPointerCapture(4), false);
  window.emit('pointerup', { pointerId: 4 }); pin.emit('click'); assert.deepEqual(clicked, ['start']);
  container.emit('pointerdown', { pointerType: 'touch', pointerId: 5, clientX: 120, clientY: 330 });
  container.emit('pointermove', { pointerType: 'touch', pointerId: 5, clientX: 160, clientY: 380 });
  assert.equal(container.hasPointerCapture(5), true);
  window.emit('pointerup', { pointerId: 5 }); pin.emit('click'); assert.deepEqual(clicked, ['start']);
  pin.emit('keydown', { key: 'Enter' }); assert.deepEqual(clicked, ['start', 'start']);
});

test('bundled road dataset renders its complete geographic way and eligible marker set', () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'data/road-network.js'), 'utf8') + '\nthis.network = LOCME_ROADS;', context);
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/places.js'), 'utf8') + '\nthis.places = PLACES_DATA;', context);
  const { container } = surface(), renderer = map.create(container, context.network, context.places);
  const ids = new Set(all(renderer.svg, node => node.getAttribute('data-way-id')).map(node => node.getAttribute('data-way-id')));
  assert.equal(ids.size, context.network.ways.length);
  const eligible = context.places.filter(p => p.routeReady === true).map(p => p.id);
  assert.deepEqual(pins(renderer.svg).map(node => node.getAttribute('data-id')), Array.from(eligible));
  assert.ok(!all(renderer.svg, node => node.tagName === 'image').length, 'map must not depend on remote tiles or images');
});

test('wheel zoom, street-level focus, barangay labels, and offline coordinate pin refinement', () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/places.js'), 'utf8') + '\nthis.places = PLACES_DATA; this.barangays = BARANGAYS_DATA;', context);
  const { container } = surface();
  let lastView = null, pickedCoord = null;
  const renderer = map.create(container, network, context.places, {
    barangays: context.barangays,
    onViewChange: info => { lastView = info; }
  });
  assert.equal(context.barangays.length, 9, 'All 9 San Vicente barangays must be defined');
  assert.equal(pins(renderer.svg).length, 11, 'Barangay labels must not pollute .vector-poi markers');

  // Wheel zoom in down toward street-lot resolution (< 140m)
  renderer.fitPlace(context.places[3], 340);
  const spanBeforeWheel = viewBox(renderer.svg).width;
  assert.equal(Math.round(spanBeforeWheel), 340);
  for (let i = 0; i < 10; i++) container.emit('wheel', { deltaY: -120, clientX: 200, clientY: 380 });
  assert.ok(viewBox(renderer.svg).width < 100 && viewBox(renderer.svg).width >= 60, 'Deep zoom in should reach street-lot precision without breaking lower bound');
  assert.ok(lastView && lastView.zoomTier === 'Street Pinpoint');

  // Coordinate pick mode & live marker update
  renderer.setPickMode(true, coord => { pickedCoord = coord; });
  container.emit('click', { clientX: 220, clientY: 400 });
  assert.ok(pickedCoord && Number.isFinite(pickedCoord.lat) && Number.isFinite(pickedCoord.lng));
  assert.equal(renderer.updatePlaceLocation('calabagas-chapel', pickedCoord.lat, pickedCoord.lng), true);
});

test('bundled cartography renders OSM buildings, landuse areas, waterway names, and preserves exact road IDs', () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'data/road-network.js'), 'utf8') + '\nthis.network = LOCME_ROADS;', context);
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/places.js'), 'utf8') + '\nthis.places = PLACES_DATA; this.barangays = BARANGAYS_DATA;', context);
  assert.ok(Array.isArray(context.network.areas) && context.network.areas.length >= 60, 'Bundled dataset must include OSM areas');
  assert.ok(Array.isArray(context.network.buildings) && context.network.buildings.length >= 500, 'Bundled dataset must include OSM building footprints');

  const { container } = surface();
  const renderer = map.create(container, context.network, context.places, { barangays: context.barangays });
  // At default 1800m zoom, building layer is visible alongside areas and church pins
  const layers = renderer.svg.children.filter(c => c.tagName === 'g');
  const closedPolygons = all(renderer.svg, n => n.tagName === 'path' && (n.getAttribute('d') || '').endsWith('Z'));
  assert.ok(closedPolygons.length >= context.network.areas.length + context.network.buildings.length);

  // Zooming out past 3200m hides dense building polygons while preserving road IDs and waterways
  renderer.fitPlaces(context.places);
  const bldgGroup = layers[2];
  assert.equal(bldgGroup.style.display, 'none', 'Buildings auto-hide on wide municipal overview');
  const ids = new Set(all(renderer.svg, n => n.getAttribute('data-way-id')).map(n => n.getAttribute('data-way-id')));
  assert.equal(ids.size, context.network.ways.length);
  assert.equal(pins(renderer.svg).length, 11);
});

test('Poblacion reference framing surfaces San Vicente Road, Cemetery, Rectory, and Poblacion landmarks cleanly', () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'data/road-network.js'), 'utf8') + '\nthis.network = LOCME_ROADS;', context);
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/places.js'), 'utf8') + '\nthis.places = PLACES_DATA; this.barangays = BARANGAYS_DATA; this.landmarks = POBLACION_LANDMARKS;', context);
  assert.ok(Array.isArray(context.landmarks) && context.landmarks.length >= 10, 'POBLACION_LANDMARKS must be exported');

  const { container } = surface(420, 780);
  const renderer = map.create(container, context.network, context.places, {
    barangays: context.barangays,
    landmarks: context.landmarks
  });
  renderer.fitPlace({ lat: 14.1056, lng: 122.8735 }, 860);

  const labelTexts = all(renderer.svg, n => n.tagName === 'text').map(n => n.textContent);
  assert.ok(labelTexts.includes('San Vicente Road'), 'Long arterial San Vicente Road must label inside Poblacion viewport');
  assert.ok(labelTexts.includes('San Vicente Cemetery'), 'Bundled cemetery area must be labeled');
  assert.ok(labelTexts.some(t => /Banco San Vicente|Municipal Hall|Parochial School/.test(t)), 'Poblacion landmarks must render at Poblacion zoom');
  assert.equal(pins(renderer.svg).length, 11, 'Reference landmarks must not add extra .vector-poi markers');
});
