'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { appHarness, Event } = require('./dom-harness.cjs');

const root = path.resolve(__dirname, '..');

async function runTests() {
  console.log('--- Starting Offline Alignment & San Vicente Churches Tests ---');

  // Test 0: Verify Zero External CDN/Online URLs in HTML, CSS, App JS (100% Offline Requirement)
  console.log('Test 0: Strictly offline assets check (Zero external URLs)');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  const smartJs = fs.readFileSync(path.join(root, 'js/smart-routing.js'), 'utf8');
  for (const [, tag] of html.matchAll(/<(?:script|link|img|source|iframe)\b([^>]*)>/g)) {
    for (const [, ref] of tag.matchAll(/(?:src|href)="([^"]+)"/g)) {
      assert.ok(!/^(?:https?:)?\/\//i.test(ref), `External URL forbidden in offline HTML: ${ref}`);
    }
  }
  assert.doesNotMatch(css, /@import\s+|url\(\s*['"]?https?:\/\//i, 'External URL forbidden in offline CSS');
  assert.doesNotMatch(appJs + '\n' + smartJs, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(|navigator\.geolocation/, 'Live network requests forbidden in offline JS');

  const { document, el, click, change, input, storage } = await appHarness();

  // Test 1: Default Active Page & Map POIs (OSM Road Network + 11 Sacred Locations)
  console.log('Test 1: Offline OSM Road Map renders 11 church POIs');
  assert.equal(el('pageMap').classList.contains('active'), true);
  const pois = document.querySelectorAll('.vector-poi');
  assert.equal(pois.length, 11, `Expected 11 church POIs, found ${pois.length}`);
  assert.ok(!document.querySelectorAll('#vectorMapContainer image').length, 'Map uses pure vector paths without remote images');

  // Test 2: Zoom & Recenter Controls
  console.log('Test 2: Zoom In/Out & Recenter controls');
  const svg = el('vectorMapContainer').querySelector('svg');
  const vb0 = svg.getAttribute('viewBox');
  click('#zoomInBtn');
  assert.notEqual(svg.getAttribute('viewBox'), vb0, 'Zoom in changes viewBox');
  click('#recenterBtn');
  assert.equal(svg.getAttribute('viewBox'), vb0, 'Recenter restores initial viewBox');

  // Test 3: Explore Churches Directory
  console.log('Test 3: Explore tab renders all 11 church cards with offline SVG banners');
  click('#navExplore');
  assert.equal(el('pageExplore').classList.contains('active'), true);
  assert.equal(document.querySelectorAll('#churchCardsList .church-card').length, 11);
  assert.ok(document.querySelector('.church-card[data-id="san-vicente-church"] svg'));

  // Test 4: Favorites Save, Display, Remove, & LocalStorage Persistence
  console.log('Test 4: Save & Remove Favorites persists to localStorage');
  click('#favoritesPanel #savedBrowseBtn') || true;
  click('#navExplore');
  const saveParishBtn = document.querySelector('#churchCardsList .church-card[data-id="san-vicente-church"] [data-save]');
  saveParishBtn.dispatchEvent(new Event('click'));
  click('#navFavorites');
  assert.equal(el('pageFavorites').classList.contains('active'), true);
  assert.equal(el('savedCountNum').textContent, '1');
  assert.equal(document.querySelectorAll('#savedCardsList .church-card').length, 1);
  assert.ok(JSON.parse(storage.getItem('locme_saved_places')).includes('san-vicente-church'));

  // Test 5: Visita Iglesia 7-Church Pilgrimage Checklist & Progress
  console.log('Test 5: Visita checklist inside Favorites subtab');
  click('#favTabVisita');
  assert.equal(document.querySelectorAll('#visitaStationsList .visita-station-card').length, 7);
  const checkAsdum = document.querySelector('.visita-station-card[data-id="asdum-chapel"] [data-check]');
  checkAsdum.dispatchEvent(new Event('click'));
  assert.equal(el('visitaProgressCount').textContent, '1 of 7 Chapels Visited');
  assert.ok(JSON.parse(storage.getItem('locme_visita_progress')).includes('asdum-chapel'));

  // Test 6: Church Detail Bottom Sheet
  console.log('Test 6: Opening Church Detail Sheet & verified diocesan background');
  document.querySelector('.visita-station-card[data-id="san-vicente-church"]').dispatchEvent(new Event('click'));
  assert.equal(el('placeDetailPanel').classList.contains('open'), true);
  assert.equal(el('placeDetailName').textContent, 'Parish of St. Vincent Ferrer');
  assert.ok(el('placeDetailDesc').textContent.includes('1877'));

  // Test 7: Offline Direction Guide via Dijkstra Road Router (real OSM road distance + steps)
  console.log('Test 7: Offline Direction Guide calculates real OSM road routes');
  click('#directionsPlaceBtn');
  assert.equal(el('pageGuide').classList.contains('active'), true);
  change('guideOriginSelect', 'san-vicente-church');
  change('guideDestinationSelect', 'asdum-chapel');
  assert.equal(el('guideActiveContainer').style.display, 'block');
  assert.equal(el('guideStatus').textContent, 'Road route calculated from stored OSM roads');
  assert.ok(el('guideDistance').textContent.includes('km'), `Expected km distance, got ${el('guideDistance').textContent}`);
  assert.ok(document.querySelectorAll('#guideSteps li').length >= 3, 'Should produce multi-step road directions');

  // Test 8: Direction Mode Toggle (Walk vs Vehicle) & Swap Endpoints
  console.log('Test 8: Swap endpoints and switch to Vehicle mode');
  click('#modeDriveBtn');
  assert.equal(el('guideModeLabel').textContent, 'Vehicle');
  click('#swapEndpointsBtn');
  assert.equal(el('guideDestinationSelect').value, 'san-vicente-church');

  // Test 9: Plot Visita Trail & View Route on Offline Map
  console.log('Test 9: View Route on Offline Map draws road geometry');
  click('#guideViewOnMapBtn');
  assert.equal(el('pageMap').classList.contains('active'), true);
  const routePath = document.getElementById('vectorRoutePath');
  assert.ok(routePath && routePath.getAttribute('d').length > 20, 'OSM route path geometry must be populated');

  // Test 10: Search Churches
  console.log('Test 10: Live offline search filters stored churches');
  input('searchInput', 'Iglesia');
  const results = document.querySelectorAll('#searchResults .search-item');
  assert.ok(results.length >= 1, 'Should find INC house of worship');
  assert.equal(results[0].getAttribute('data-id'), 'inc-san-vicente');

  // Test 11: Category Filter Chips (Parish / Visita / Worship)
  console.log('Test 11: Filter chips update visible map pins and Explore list');
  click('#chipParish');
  const visiblePois = [...document.querySelectorAll('.vector-poi')].filter(p => p.style.display !== 'none');
  assert.equal(visiblePois.length, 1);
  assert.equal(visiblePois[0].getAttribute('data-id'), 'san-vicente-church');

  // Test 12: Proposal Staff & About Modal
  console.log('Test 12: About modal aligns strictly with Proposal Staff table');
  click('#menuBtn');
  document.querySelector('.menu-item[data-action="about"]').dispatchEvent(new Event('click'));
  assert.equal(el('modalAbout').classList.contains('open'), true);
  assert.ok(el('modalAbout').textContent.includes('Llyod Allen Jardinero'));
  assert.ok(el('modalAbout').textContent.includes('Gian Joshua Barcelona'));
  click('#modalAbout .modal-close');

  // Test 13: Zoom In / Zoom Out for Churches & Accurate Barangay Pinpoint HUD
  console.log('Test 13: Church Zoom In/Out & Barangay Pinpoint HUD + Custom Pin Persistence');
  click('#navMap');
  click('#chipAll');
  click('#navExplore');
  const locateCalabagas = document.querySelector('#churchCardsList .church-card[data-id="calabagas-chapel"] [data-locate]');
  assert.ok(locateCalabagas, 'Explore church card must expose Zoom Pin button');
  locateCalabagas.dispatchEvent(new Event('click'));
  assert.equal(el('pageMap').classList.contains('active'), true);
  assert.equal(el('mapFocusCard').style.display, 'flex');
  assert.equal(el('focusBarangayName').textContent, 'Barangay Calabagas');

  const focusedSpan = Number(svg.getAttribute('viewBox').split(' ')[2]);
  assert.ok(focusedSpan < 500, `Expected zoomed street span < 500m, got ${focusedSpan}`);

  click('#focusZoomInBtn');
  const deeperSpan = Number(svg.getAttribute('viewBox').split(' ')[2]);
  assert.ok(deeperSpan < focusedSpan, 'Focus Zoom In must zoom closer');

  click('#focusZoomOutBtn');
  const widerSpan = Number(svg.getAttribute('viewBox').split(' ')[2]);
  assert.ok(widerSpan > deeperSpan, 'Focus Zoom Out must widen barangay context');

  click('#zoomAllBtn');
  const allBarangaysSpan = Number(svg.getAttribute('viewBox').split(' ')[2]);
  assert.ok(allBarangaysSpan > 3000, `Zoom All Barangays must frame wide municipal extent, got ${allBarangaysSpan}`);

  // Drop custom refined pin offline in Calabagas and reset back to bundled OSM ref
  click('#focusPinModeBtn');
  assert.equal(el('focusPinModeBtn').getAttribute('aria-pressed'), 'true');
  el('vectorMapContainer').dispatchEvent(Object.assign(new Event('click'), { clientX: 210, clientY: 390 }));
  const savedPins = JSON.parse(storage.getItem('locme_custom_pins'));
  assert.ok(savedPins['calabagas-chapel'] && Number.isFinite(savedPins['calabagas-chapel'].lat));
  assert.equal(el('focusResetPinBtn').style.display, 'inline-flex');
  assert.ok(el('focusAccuracyText').textContent.includes('User-pinned'));

  click('#focusResetPinBtn');
  assert.equal(JSON.parse(storage.getItem('locme_custom_pins'))['calabagas-chapel'], undefined);
  assert.ok(el('focusAccuracyText').textContent.includes('OSM'));

  // Test 14: Emerging Tech - Smart Routing (Nearest Church & Nearest Unvisited Visita Iglesia)
  console.log('Test 14: Smart Routing nearest church & Visita Iglesia suggestions from current location');
  click('#navGuide');
  change('smartLocationSelect', 'brgy-fabrica');
  assert.equal(el('smartNearestAnyName').textContent, 'Barangay Fabrica Chapel Area');
  assert.equal(el('smartNearestVisitaName').textContent, 'Barangay San Jose Chapel Area', 'Must suggest nearest Visita station instead of non-Visita Fabrica chapel');
  assert.ok(document.querySelectorAll('#smartNearbyList .smart-nearby-item').length >= 3, 'Should list top nearby churches');

  // Route straight to Nearest Visita Church
  click('#smartRouteVisitaBtn');
  assert.equal(el('guideDestinationSelect').value, 'san-jose-chapel');
  assert.equal(el('guideStatus').textContent, 'Road route calculated from stored OSM roads');

  // Skips visited stations: Asdum was marked visited in Test 5, so from Asdum it recommends Calabagas instead
  change('smartLocationSelect', 'brgy-asdum');
  assert.equal(el('smartNearestAnyName').textContent, 'Barangay Asdum Catholic Chapel');
  assert.equal(el('smartNearestVisitaName').textContent, 'Barangay Calabagas Chapel Area', 'Must skip already-visited Asdum for next Bisita stop');

  // Interactive Pick Current Location on Offline Map & Plot Smart Bisita Order
  click('#smartPickLocationBtn');
  assert.equal(el('pageMap').classList.contains('active'), true);
  assert.equal(el('smartPickBanner').style.display, 'flex');
  el('vectorMapContainer').dispatchEvent(Object.assign(new Event('click'), { clientX: 200, clientY: 380 }));
  assert.equal(el('pageGuide').classList.contains('active'), true);
  assert.equal(el('smartLocationSelect').value, 'custom-map-spot');
  assert.ok(JSON.parse(storage.getItem('locme_smart_spot')).lat);

  click('#smartPlotVisitaOrderBtn');
  assert.equal(el('pageMap').classList.contains('active'), true);
  assert.ok(el('visitaTrailSvgPath').getAttribute('d').length > 20, 'Smart Bisita order must draw trail on offline map');

  console.log('=== All 15 offline alignment, church zoom & smart routing tests passed! ===');
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
