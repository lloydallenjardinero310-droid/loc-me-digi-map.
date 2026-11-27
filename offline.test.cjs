'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const guide = require(path.join(root, 'js/guide.js'));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be within ${tolerance} of ${expected}`);

function dataAndMap() {
  const context = vm.createContext({});
  vm.runInContext(`${read('data/road-network.js')}\n${read('js/places.js')}\nthis.places = PLACES_DATA; this.roads = LOCME_ROADS;`, context);
  return context;
}

function workerHarness(options = {}) {
  const scope = options.scope || 'https://offline.test/locme/';
  const handlers = new Map();
  const network = { version: 'first', offline: false, failUrl: null, requests: [] };
  const storage = { putFailureUrl: null, putFailures: 0 };
  const cacheStores = options.cacheStores || new Map();
  const key = input => new URL(typeof input === 'string' ? input : input.url, scope).href;
  const memoryCaches = {
    async keys() { return [...cacheStores.keys()]; },
    async open(name) {
      if (!cacheStores.has(name)) cacheStores.set(name, new Map());
      const entries = cacheStores.get(name);
      return {
        async put(input, response) {
          const url = key(input);
          if (storage.putFailures && url === storage.putFailureUrl) {
            storage.putFailures--;
            throw new DOMException('Device storage quota exceeded', 'QuotaExceededError');
          }
          if (!(response instanceof Response)) throw new TypeError('Cache.put requires a Response');
          if (typeof input !== 'string' && input.method !== 'GET') throw new TypeError('Cache.put requires GET');
          entries.set(url, response.clone());
        },
        async match(input) { return entries.get(key(input))?.clone(); },
        async delete(input) { return entries.delete(key(input)); },
        async keys() { return [...entries.keys()].map(url => new Request(url)); }
      };
    },
    async match(input) {
      for (const entries of cacheStores.values()) if (entries.has(key(input))) return entries.get(key(input)).clone();
      return undefined;
    },
    async delete(name) { return cacheStores.delete(name); }
  };
  const lifecycle = { skipWaiting: 0, claim: 0, unregister: 0, notifications: [] };
  const context = vm.createContext({
    URL, Request, Response, Promise, Date, Math, console,
    caches: memoryCaches,
    async fetch(input) {
      const request = input instanceof Request ? input : new Request(new URL(input, scope));
      network.requests.push(request);
      if (network.offline) throw new TypeError('Network connection unavailable');
      if (request.url === network.failUrl) return new Response('Unavailable', { status: 503 });
      return new Response(`${network.version}:${request.url}`, { headers: { 'Content-Type': request.url.endsWith('.html') ? 'text/html' : 'text/plain' } });
    },
    self: {
      location: { origin: new URL(scope).origin, href: new URL('service-worker.js', scope).href },
      registration: { scope, async unregister() { lifecycle.unregister++; return true; } },
      clients: {
        async claim() { lifecycle.claim++; },
        async matchAll() { return (options.clients || []).map(url => ({ url, postMessage(payload) { lifecycle.notifications.push({ url, payload }); } })); }
      },
      async skipWaiting() { lifecycle.skipWaiting++; },
      addEventListener(name, handler) { handlers.set(name, handler); }
    }
  });
  const workerSource = options.version ? read('service-worker.js').replace("const APP_VERSION = 'v16';", `const APP_VERSION = '${options.version}';`) : read('service-worker.js');
  vm.runInContext(`${workerSource}\nthis.shell = APP_SHELL; this.prefix = CACHE_PREFIX; this.namespace = CACHE_NAMESPACE; this.version = APP_VERSION;`, context);
  async function dispatch(name, fields = {}) {
    const pending = [];
    let response;
    const event = { ...fields, waitUntil(promise) { pending.push(Promise.resolve(promise)); }, respondWith(promise) { response = Promise.resolve(promise); } };
    const handler = handlers.get(name);
    assert.ok(handler, `${name} listener must exist`);
    handler(event);
    await Promise.all(pending);
    return response ? await response : undefined;
  }
  async function message(type) {
    const replies = [];
    await dispatch('message', { data: { type }, ports: [{ postMessage(payload) { replies.push(payload); } }] });
    assert.equal(replies.length, 1, `${type} should reply once`);
    return replies[0];
  }
  async function snapshot() {
    const result = {};
    const status = await message('GET_STATUS');
    const cache = status.cacheName && await memoryCaches.open(status.cacheName);
    for (const file of context.shell) {
      const url = new URL(file, scope).href;
      const response = cache && await cache.match(url);
      result[url] = response && await response.text();
    }
    return result;
  }
  return { scope, shell: context.shell, prefix: context.prefix, namespace: context.namespace, version: context.version, network, storage, cacheStores, caches: memoryCaches, lifecycle, dispatch, message, snapshot };
}

// Navigation mode is browser-created and cannot be passed to the Request
// constructor. Shadowing this read-only property retains a real Request for
// every other part of the service worker/cache contract.
function navigationRequest(url) {
  const request = new Request(url);
  Object.defineProperty(request, 'mode', { value: 'navigate' });
  return request;
}

test('guide calculates distance and bearing independently of map illustration', () => {
  const origin = { lat: 0, lng: 0, name: 'Origin' };
  for (const [lat, lng, degrees, direction] of [[1, 0, 0, 'north'], [0, 1, 90, 'east'], [-1, 0, 180, 'south'], [0, -1, 270, 'west']]) {
    const destination = { lat, lng, name: 'Destination' };
    near(guide.distanceKm(origin, destination), 111.19492664455873);
    near(guide.bearing(origin, destination), degrees);
    assert.equal(guide.buildGuide(origin, destination).direction, direction);
  }
  const westOfDateLine = { lat: 0, lng: 179.9 }, eastOfDateLine = { lat: 0, lng: -179.9 };
  near(guide.distanceKm(westOfDateLine, eastOfDateLine), 22.238985328911923);
  near(guide.bearing(westOfDateLine, eastOfDateLine), 90);
  near(guide.distanceKm(origin, { lat: 0, lng: 180 }), 20015.086796020572);
  assert.equal(guide.formatDistance(0.345), '345 m');
  assert.equal(guide.formatDistance(2.345), '2.3 km');
});

test('guide handles the same starting point without suggesting travel', () => {
  const place = { name: 'Municipal Hall', lat: 14.1147, lng: 122.8688 };
  const result = guide.buildGuide(place, { ...place });
  assert.equal(result.distanceKm, 0);
  assert.ok(Number.isFinite(result.bearing));
  assert.equal(result.direction, 'At the starting location');
  assert.equal(result.steps.length, 2);
  assert.match(result.steps[0], /starting point and selected destination are both Municipal Hall/);
});

test('Favorites rejects corrupt shapes, unknown IDs and duplicates', () => {
  const available = new Set(['municipal-hall', 'mananap-falls']);
  for (const value of [null, undefined, '', 'municipal-hall', 42, {}, { id: 'municipal-hall' }]) assert.deepEqual(guide.validFavorites(value, available), []);
  assert.deepEqual(guide.validFavorites(['mananap-falls', 'missing', null, 5, {}, 'municipal-hall', 'mananap-falls'], available), ['mananap-falls', 'municipal-hall']);
});

test('destination registry retains Favorites IDs and uses source coordinates for geographic pins', () => {
  const { places, roads } = dataAndMap();
  const map = require(path.join(root, 'js/road-map.js'));
  const ids = new Set(places.map(place => place.id));
  assert.equal(ids.size, places.length);
  for (const id of ['mananap-falls', 'san-vicente-church', 'municipal-hall', 'public-market', 'san-vicente-bridge', 'maligaya-ecopark', 'kanap-kanapan-falls', 'rhu-health-center', 'san-vicente-school', 'poblacion-district-plaza', 'san-jose-chapel', 'inc-san-vicente']) assert.ok(ids.has(id), `${id} remains available to saved Favorites`);
  assert.ok(places.some(place => place.routeReady === true));
  for (const place of places) {
    assert.ok(place.name && place.description && place.shortDesc && Array.isArray(place.tags));
    for (const field of ['rating', 'reviewsCount', 'openHours', 'photo', 'driveMinutes', 'walkMinutes']) assert.ok(!(field in place), `${place.id} should not claim ${field}`);
    if (place.routeReady !== true) {
      assert.equal(place.routeReady, false);
      assert.equal(place.lat, null);
      assert.equal(place.lng, null);
      continue;
    }
    assert.ok(Number.isFinite(place.lat) && Number.isFinite(place.lng));
    const projected = map.project(place);
    assert.ok(Number.isFinite(projected.x) && Number.isFinite(projected.y));
    const sourceId = place.sourceUrl?.match(/\/(node|way)\/(\d+)$/);
    assert.ok(sourceId, `${place.id} identifies its mapped data source`);
    const source = roads.pois.find(poi => poi.type === sourceId[1] && String(poi.id) === sourceId[2]);
    assert.ok(source, `${place.id} exists in the bundled source`);
    assert.equal(place.lat, source.lat);
    assert.equal(place.lng, source.lng);
  }
});

test('install stores the entire locally available app before activating', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  assert.equal(worker.lifecycle.skipWaiting, 0, 'upgrades should wait until the page can reload');
  assert.equal(worker.network.requests.length, worker.shell.length);
  for (const file of worker.shell) {
    assert.ok(fs.existsSync(path.resolve(root, file === './' ? 'index.html' : file)), `${file} must exist locally`);
    const url = new URL(file, worker.scope).href;
    const response = await worker.caches.match(url);
    assert.ok(response, `${file} must be cached after installation`);
    assert.equal(await response.text(), `first:${url}`);
    assert.ok(worker.network.requests.some(request => request.url === url && request.cache === 'reload'));
  }
});

test('entry HTML, scripts and road data always come from one snapshot online and offline', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  worker.network.version = 'online';
  const requested = new URL('./index.html?visit=2', worker.scope).href;
  const online = await worker.dispatch('fetch', { request: navigationRequest(requested) });
  assert.equal(await online.text(), `first:${new URL('./index.html', worker.scope).href}`);
  worker.network.offline = true;
  const offline = await worker.dispatch('fetch', { request: navigationRequest(requested) });
  assert.equal(offline.status, 200);
  assert.equal(await offline.text(), `first:${new URL('./index.html', worker.scope).href}`);
  for (const file of ['./js/guide.js', './data/road-network.js', './js/routing.js', './js/road-map.js', './css/style.css']) {
    const assetUrl = new URL(file, worker.scope).href;
    const asset = await worker.dispatch('fetch', { request: new Request(`${assetUrl}?v16`) });
    assert.equal(await asset.text(), `first:${assetUrl}`);
  }
  assert.equal(worker.network.requests.length, worker.shell.length, 'complete snapshots should not fetch another build at navigation time');
});

test('activation removes obsolete Loc Me caches and preserves unrelated applications', async () => {
  const worker = workerHarness();
  for (const name of ['other-app-v1', 'locme-offline-v1', 'locme-digimap-v5']) {
    const cache = await worker.caches.open(name);
    await cache.put(new URL('./index.html', worker.scope).href, new Response(name));
  }
  await worker.dispatch('install');
  const saved = await worker.snapshot();
  await worker.dispatch('activate');
  const names = await worker.caches.keys();
  assert.ok(names.includes('other-app-v1'));
  assert.ok(!names.includes('locme-offline-v1'));
  assert.ok(!names.includes('locme-digimap-v5'));
  assert.deepEqual(await worker.snapshot(), saved);
  assert.equal(worker.lifecycle.claim, 1);
});

test('status and cleanup are isolated by application scope and build version', async () => {
  const old = workerHarness({ version: 'v13' });
  await old.dispatch('install');
  const sibling = workerHarness({ scope: 'https://offline.test/sibling/', cacheStores: old.cacheStores });
  await sibling.dispatch('install');
  const siblingStatus = await sibling.message('GET_STATUS');
  const worker = workerHarness({ cacheStores: old.cacheStores });
  assert.equal((await worker.message('GET_STATUS')).ready, false, 'another build or scope must not report this build ready');
  await worker.dispatch('install');
  const status = await worker.message('GET_STATUS');
  assert.equal(status.ready, true);
  assert.equal(status.version, 'v16');
  assert.equal(status.scope, worker.scope);
  assert.ok(status.cacheName.startsWith(`${worker.namespace}v16-snapshot-`));
  assert.equal((await old.message('GET_STATUS')).ready, true, 'the old build stays available until activation');
  await worker.dispatch('activate');
  assert.equal((await old.message('GET_STATUS')).ready, false);
  assert.equal((await sibling.message('GET_STATUS')).ready, true);
  assert.ok((await worker.caches.keys()).includes(siblingStatus.cacheName));
  await worker.message('CLEAR_OFFLINE');
  assert.equal((await sibling.message('GET_STATUS')).ready, true, 'clearing one app must preserve another app on the origin');
});

test('migration of old shared caches removes only this app files', async () => {
  const worker = workerHarness();
  const legacy = await worker.caches.open('locme-offline-v13-snapshot-shared');
  const ownHtml = new URL('./index.html?v13', worker.scope).href;
  const ownScript = new URL('./js/app.js?v13', worker.scope).href;
  const siblingHtml = 'https://offline.test/sibling/index.html';
  const unrelated = 'https://external.test/old-tile.png';
  for (const url of [ownHtml, ownScript, siblingHtml, unrelated]) await legacy.put(url, new Response(url));
  await worker.dispatch('install');
  await worker.dispatch('activate');
  assert.equal(await legacy.match(ownHtml), undefined);
  assert.equal(await legacy.match(ownScript), undefined);
  assert.equal(await (await legacy.match(siblingHtml)).text(), siblingHtml);
  assert.equal(await (await legacy.match(unrelated)).text(), unrelated);
  assert.ok((await worker.caches.keys()).includes('locme-offline-v13-snapshot-shared'));
});

test('offline navigation handles only the app entry paths', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  worker.network.offline = true;
  const count = worker.network.requests.length;
  for (const url of ['https://offline.test/another-app/', new URL('./unknown.html', worker.scope).href, new URL('./nested/', worker.scope).href]) {
    assert.equal(await worker.dispatch('fetch', { request: navigationRequest(url) }), undefined);
  }
  for (const file of ['./?destination=market', './index.html?destination=market']) {
    const response = await worker.dispatch('fetch', { request: navigationRequest(new URL(file, worker.scope)) });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), `first:${new URL('./index.html', worker.scope).href}`);
  }
  assert.equal(worker.network.requests.length, count);
});

test('updates activate on request and notify only this application windows', async () => {
  const scope = 'https://offline.test/locme/';
  const worker = workerHarness({ scope, clients: [scope, `${scope}index.html?view=map`, `${scope}unknown.html`, 'https://offline.test/sibling/'] });
  await worker.dispatch('install');
  assert.equal(worker.lifecycle.skipWaiting, 0);
  const reply = await worker.message('APPLY_UPDATE');
  assert.equal(reply.ok, true);
  assert.equal(reply.version, 'v16');
  assert.equal(worker.lifecycle.skipWaiting, 1);
  await worker.dispatch('activate');
  assert.equal(worker.lifecycle.notifications.length, 2);
  for (const { payload } of worker.lifecycle.notifications) {
    assert.equal(payload.type, 'LOCME_UPDATE_READY');
    assert.equal(payload.version, 'v16');
    assert.equal(payload.scope, scope);
  }
});

test('an incomplete snapshot cannot be reported ready or mixed into a network build', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  const status = await worker.message('GET_STATUS');
  const cache = await worker.caches.open(status.cacheName);
  await cache.delete(new URL('./js/routing.js', worker.scope).href);
  assert.equal((await worker.message('GET_STATUS')).ready, false);
  worker.network.version = 'fresh';
  const requested = new URL('./index.html', worker.scope).href;
  const response = await worker.dispatch('fetch', { request: navigationRequest(requested) });
  assert.equal(await response.text(), `fresh:${requested}`);
  const scriptUrl = new URL('./js/app.js?v16', worker.scope).href;
  const script = await worker.dispatch('fetch', { request: new Request(scriptUrl) });
  assert.equal(await script.text(), `fresh:${scriptUrl}`);
});

test('a failed installation remains inactive and does not advertise a partial download', async () => {
  const worker = workerHarness();
  worker.network.failUrl = new URL('./data/road-network.js', worker.scope).href;
  await assert.rejects(worker.dispatch('install'), /Could not store/);
  assert.equal(worker.lifecycle.skipWaiting, 0);
  assert.equal((await worker.message('GET_STATUS')).ready, false);
  assert.deepEqual(await worker.caches.keys(), []);
});

test('a failed network refresh preserves every existing offline file', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  const saved = await worker.snapshot();
  worker.network.version = 'replacement';
  worker.network.failUrl = new URL('./js/places.js', worker.scope).href;
  const reply = await worker.message('SAVE_OFFLINE');
  assert.equal(reply.ok, false);
  assert.deepEqual(await worker.snapshot(), saved);
  worker.network.offline = true;
  assert.equal((await worker.dispatch('fetch', { request: navigationRequest(new URL('./', worker.scope)) })).status, 200);
});

test('a storage-write failure preserves the previous complete offline snapshot', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  const saved = await worker.snapshot(), keysBefore = await worker.caches.keys();
  worker.network.version = 'replacement';
  worker.storage.putFailureUrl = new URL('./js/places.js', worker.scope).href;
  worker.storage.putFailures = 1;
  const reply = await worker.message('SAVE_OFFLINE');
  assert.equal(reply.ok, false);
  assert.deepEqual(await worker.snapshot(), saved);
  assert.deepEqual(await worker.caches.keys(), keysBefore, 'failed staging caches should be removed');
});

test('service worker ignores external requests, POSTs and unrelated local assets', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  const count = worker.network.requests.length;
  for (const request of [new Request('https://external.test/maps.png'), new Request(new URL('./submit', worker.scope), { method: 'POST', body: 'sample' }), new Request(new URL('./unrelated.txt', worker.scope))]) {
    assert.equal(await worker.dispatch('fetch', { request }), undefined);
  }
  assert.equal(worker.network.requests.length, count, 'ignored requests should not invoke worker fetch');
});

test('simultaneous offline saves from separate tabs retain a complete usable snapshot', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  worker.network.version = 'refreshed';
  const replies = await Promise.all([worker.message('SAVE_OFFLINE'), worker.message('SAVE_OFFLINE')]);
  assert.ok(replies.every(reply => reply.ok));
  for (const [url, contents] of Object.entries(await worker.snapshot())) assert.equal(contents, `refreshed:${url}`);
  worker.network.offline = true;
  const response = await worker.dispatch('fetch', { request: navigationRequest(new URL('./index.html', worker.scope)) });
  assert.equal(response.status, 200);
});

test('a save queued after removal cannot promise offline access from an unregistered worker', async () => {
  const worker = workerHarness();
  await worker.dispatch('install');
  const [removed, saved] = await Promise.all([worker.message('CLEAR_OFFLINE'), worker.message('SAVE_OFFLINE')]);
  assert.equal(removed.ok, true);
  assert.equal(saved.ok, false);
  assert.equal((await worker.message('GET_STATUS')).ready, false);
  assert.deepEqual(await worker.caches.keys(), []);
});

test('removing offline files keeps unrelated caches and gives a useful offline error', async () => {
  const worker = workerHarness();
  await worker.caches.open('other-app-v1');
  await worker.dispatch('install');
  assert.equal((await worker.message('CLEAR_OFFLINE')).ok, true);
  assert.deepEqual(await worker.caches.keys(), ['other-app-v1']);
  assert.equal(worker.lifecycle.unregister, 1);
  worker.network.offline = true;
  const response = await worker.dispatch('fetch', { request: navigationRequest(new URL('./index.html', worker.scope)) });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Reconnect/);
});

test('the active app uses only local assets and has no live-service dependency', () => {
  const html = read('index.html'), app = read('js/app.js'), css = read('css/style.css');
  for (const [, tag] of html.matchAll(/<(?:script|link|img|source|iframe|audio|video)\b([^>]*)>/g)) {
    for (const [, reference] of tag.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(!/^(?:https?:)?\/\//i.test(reference), `${reference} should be local`);
  }
  assert.doesNotMatch(css, /@import\s+|url\(\s*['"]?https?:\/\//i);
  assert.doesNotMatch(app, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(|navigator\.geolocation/);
  for (const pageId of ['pageMap', 'pageExplore', 'pageSaved', 'pageGuide']) assert.match(html, new RegExp(`id="${pageId}"`));
});

test('all HTML startup assets are included in the offline snapshot', () => {
  const worker = workerHarness();
  const urls = new Set(worker.shell.map(file => new URL(file, worker.scope).href));
  for (const [, tag] of read('index.html').matchAll(/<(?:script|link)\b([^>]*)>/g)) {
    const reference = tag.match(/(?:src|href)="([^"]+)"/)?.[1];
    if (!reference || /^(?:https?:)?\/\//i.test(reference)) continue;
    const url = new URL(reference, worker.scope);
    url.search = '';
    url.hash = '';
    assert.ok(urls.has(url.href), `${reference} must be present in APP_SHELL`);
  }
});
