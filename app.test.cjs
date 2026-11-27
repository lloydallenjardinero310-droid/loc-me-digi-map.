'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { appHarness, memoryStorage } = require('./dom-harness.cjs');
const routing = require('../js/routing.js');
const roadMap = require('../js/road-map.js');
const active = app => app.document.querySelector('.page.active').id;
function assertRouteVisible(app, points) {
  const [x, y, width, height] = app.el('vectorRoutePath').parentElement.parentElement.getAttribute('viewBox').split(' ').map(Number);
  const padding = roadMap.safePadding(400, 760);
  for (const point of points) {
    const projected = roadMap.project(point), px = (projected.x - x) / width * 400, py = (projected.y - y) / height * 760;
    assert.ok(px >= padding.left - .02 && px <= 400 - padding.right + .02, 'route is inside the horizontal camera area');
    assert.ok(py >= padding.top - .02 && py <= 760 - padding.bottom + .02, 'route is below the header and above navigation');
  }
}

test('actual app boots with its HTML, renders mapped pins and browses destinations', async () => {
  const app = await appHarness(), { places } = app.getData();
  assert.equal(active(app), 'pageMap');
  assert.equal(app.document.querySelectorAll('.vector-poi').length, places.filter(place => place.routeReady).length);
  assert.equal(app.el('vectorRoutePath').getAttribute('d'), '');
  app.click('#navExplore');
  assert.equal(active(app), 'pageExplore');
  assert.equal(app.el('exploreCardsList').querySelectorAll('.place-card').length, places.length);
  app.change('exploreCategorySelect', 'church');
  assert.equal(app.el('exploreCardsList').querySelectorAll('.place-card').length, places.filter(place => place.categoryType === 'church').length);
});

test('Explore Route calculates road instructions, displays the exact route geometry and fits its map', async () => {
  const app = await appHarness(), { network, places } = app.getData();
  app.click('#navExplore'); app.click('[data-route="mananap-resort"]');
  assert.equal(active(app), 'pageGuide');
  assert.equal(app.el('guideDestinationName').textContent, 'Mananap Resort');
  assert.equal(app.el('guideStatus').textContent, 'Road route ready');
  const origin = places.find(place => place.id === 'municipal-hall'), destination = places.find(place => place.id === 'mananap-resort');
  const expected = routing.createRouter(network).route(origin, destination, { mode: 'walk' });
  assert.equal(app.el('guideDistance').textContent, routing.formatDistance(expected.networkDistanceM));
  assert.equal(app.el('guideSteps').querySelectorAll('li').length, expected.steps.length);
  assert.match(app.el('guideSteps').textContent, /follow it/);
  app.click('#guideViewOnMapBtn');
  assert.equal(active(app), 'pageMap');
  assert.equal(app.el('vectorRoutePath').getAttribute('d'), roadMap.pathFor(expected.path));
  assert.equal(app.el('vectorRoutePath').getAttribute('stroke-dasharray'), null);
  assert.ok((app.el('vectorRoutePath').getAttribute('d').match(/[ML]/g) || []).length > 50, 'the route follows many road vertices rather than one straight connector');
  assert.equal(app.document.activeElement.id, 'recenterBtn');
  assertRouteVisible(app, [...expected.path, origin, destination]);
});

test('route selectors, mode, swap and clear recompute the actual route and persist the selection', async () => {
  const app = await appHarness(), { network, places } = app.getData(), router = routing.createRouter(network);
  const find = id => places.find(place => place.id === id);
  app.click('#navExplore'); app.click('[data-route="public-market"]');
  const walkDistance = app.el('guideDistance').textContent;
  app.change('guideModeSelect', 'drive');
  assert.equal(app.el('guideBearing').textContent, 'Vehicle');
  assert.equal(app.el('guideDistance').textContent, routing.formatDistance(router.route(find('municipal-hall'), find('public-market'), { mode: 'drive' }).networkDistanceM));
  assert.notEqual(app.el('guideDistance').textContent, walkDistance, 'pedestrian access and vehicle access take different mapped paths');
  app.change('guideOriginSelect', 'san-vicente-school'); app.change('guideDestinationSelect', 'mananap-resort');
  assert.equal(app.el('guideDistance').textContent, routing.formatDistance(router.route(find('san-vicente-school'), find('mananap-resort'), { mode: 'drive' }).networkDistanceM));
  app.click('#guideSwapBtn');
  assert.equal(app.el('guideOriginSelect').value, 'mananap-resort');
  assert.equal(app.el('guideDestinationSelect').value, 'san-vicente-school');
  assert.deepEqual(JSON.parse(app.storage.getItem('locme_route')), { origin: 'mananap-resort', destination: 'san-vicente-school', mode: 'drive' });
  const reopened = await appHarness(app.storage);
  const restored = router.route(find('mananap-resort'), find('san-vicente-school'), { mode: 'drive' });
  assert.equal(reopened.el('vectorRoutePath').getAttribute('d'), roadMap.pathFor(restored.path));
  assertRouteVisible(reopened, [...restored.path, find('mananap-resort'), find('san-vicente-school')]);
  reopened.click('#navGuide');
  assert.equal(reopened.el('guideDestinationName').textContent, 'San Vicente Central School');
  assert.equal(reopened.el('guideModeSelect').value, 'drive');
  reopened.click('#guideClearBtn');
  assert.equal(reopened.el('guideActiveContainer').style.display, 'none');
  assert.equal(reopened.el('guideEmptyState').style.display, 'flex');
  assert.equal(reopened.el('vectorRoutePath').getAttribute('d'), '');
  assert.deepEqual(JSON.parse(app.storage.getItem('locme_route')), {});
});

test('Favorites save, survive a reload, and remove through the actual card events', async () => {
  const app = await appHarness(); app.click('#navExplore'); app.click('[data-save="mananap-resort"]');
  assert.deepEqual(JSON.parse(app.storage.getItem('locme_saved_places')), ['mananap-resort']);
  const reopened = await appHarness(app.storage); reopened.click('#navSaved');
  assert.equal(reopened.el('savedCountBadge').textContent, '1 saved');
  assert.equal(reopened.el('savedEmptyState').style.display, 'none');
  assert.match(reopened.el('savedCardsList').textContent, /Mananap Resort/);
  reopened.click(reopened.el('savedCardsList').querySelector('[data-save="mananap-resort"]'));
  assert.equal(reopened.el('savedEmptyState').style.display, 'flex');
  assert.deepEqual(JSON.parse(app.storage.getItem('locme_saved_places')), []);
});

test('search results open details, Directions closes the panel safely, and clearing search removes stale Enter targets', async () => {
  const app = await appHarness(); app.input('searchInput', 'Mananap Resort');
  assert.equal(app.el('searchResults').querySelectorAll('button').length, 1);
  app.click('[data-search-place="mananap-resort"]');
  assert.ok(app.el('placeDetailPanel').classList.contains('open'));
  assert.equal(app.el('placeDetailName').textContent, 'Mananap Resort');
  app.click('#directionsPlaceBtn');
  assert.equal(active(app), 'pageGuide');
  assert.equal(app.el('placeDetailPanel').classList.contains('open'), false);
  assert.equal(app.el('guideStatus').textContent, 'Road route ready');
  app.input('searchInput', 'market'); app.click('#searchClearBtn'); app.key('searchInput', 'Enter');
  assert.equal(app.el('searchResults').querySelectorAll('button').length, 0);
  assert.equal(app.el('placeDetailPanel').classList.contains('open'), false);
});

test('unconfirmed destinations cannot generate a made-up route or a map pin', async () => {
  const app = await appHarness(); app.click('#navExplore');
  const missing = app.document.querySelector('[data-route="mananap-falls"]');
  assert.equal(missing.disabled, true);
  assert.equal(app.click(missing), false);
  assert.equal(active(app), 'pageExplore');
  app.click('[data-view="mananap-falls"]');
  assert.equal(app.el('directionsPlaceBtn').disabled, true);
  assert.equal(app.el('showPlaceOnMapBtn').disabled, true);
  assert.match(app.el('placeDetailGuideNote').textContent, /confirmed map coordinate/);
  assert.equal(app.document.querySelector('.vector-poi[data-id="mananap-falls"]'), null);
});

test('a storage failure keeps the session-only warning instead of claiming the Favorite was persisted', async () => {
  const storage = memoryStorage(); storage.failWrites = true;
  const app = await appHarness(storage); app.click('#navExplore'); app.click('[data-save="mananap-resort"]');
  assert.match(app.el('appToast').textContent, /storage is unavailable.*session/);
  assert.equal(storage.getItem('locme_saved_places'), null);
  app.click('#navSaved'); assert.equal(app.el('savedCountBadge').textContent, '1 saved');
  const reopened = await appHarness(storage); reopened.click('#navSaved'); assert.equal(reopened.el('savedCountBadge').textContent, '0 saved');
});

test('Show on map focuses the selected place and removes an unrelated displayed road route', async () => {
  const app = await appHarness(); app.click('#navExplore'); app.click('[data-route="mananap-resort"]'); app.click('#guideViewOnMapBtn');
  assert.notEqual(app.el('vectorRoutePath').getAttribute('d'), '');
  app.click('#navExplore'); app.click('[data-view="public-market"]'); app.click('#showPlaceOnMapBtn');
  assert.equal(active(app), 'pageMap');
  assert.equal(app.el('placeDetailPanel').classList.contains('open'), false);
  assert.equal(app.el('vectorRoutePath').getAttribute('d'), '');
  assert.equal(app.document.querySelector('.vector-poi[data-id="public-market"]').classList.contains('highlighted'), true);
  assert.equal(app.document.activeElement.id, 'recenterBtn');
});

test('search detail close and menu dialogs restore focus and keep background controls inert', async () => {
  const app = await appHarness(); app.input('searchInput', 'market'); app.click('[data-search-place="public-market"]');
  assert.equal(app.el('viewportToggle').inert, true);
  app.click('#placeDetailClose');
  assert.equal(app.document.activeElement.id, 'searchInput');
  assert.equal(app.el('viewportToggle').inert, false);
  app.click('#menuBtn');
  assert.equal(app.el('sideMenu').classList.contains('open'), true);
  assert.equal(app.el('viewportToggle').inert, true);
  app.click('.menu-item[data-action="settings"]');
  assert.equal(app.el('sideMenu').classList.contains('open'), false);
  assert.equal(app.el('modalSettings').classList.contains('open'), true);
  assert.equal(app.el('viewportToggle').inert, true);
  app.key(app.document.activeElement.id || 'offlineDownloadBtn', 'Escape');
  assert.equal(app.el('modalSettings').classList.contains('open'), false);
  assert.equal(app.document.activeElement.id, 'menuBtn');
  assert.equal(app.el('viewportToggle').inert, false);
});
