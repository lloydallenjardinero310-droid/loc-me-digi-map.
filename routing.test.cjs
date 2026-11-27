'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const routing = require('../js/routing.js');
const point = pair => ({ lat: pair[0], lng: pair[1] });
const road = (id, points, extra = {}) => ({ id, points, highway: 'residential', ...extra });
const near = (a, b, tolerance = 0.5) => assert.ok(Math.abs(a - b) < tolerance, `${a} should be within ${tolerance} of ${b}`);
const route = (network, start, end, options = {}) => routing.createRouter(network).route(point(start), point(end), { mode: 'drive', ...options });

test('a road route preserves bends and has road length rather than straight-line distance', () => {
  const nodes = [[14, 122], [14, 122.002], [14.002, 122.002]];
  const result = route({ nodes, ways: [road(1, [0, 1, 2], { name: 'Town Road' })] }, nodes[0], nodes[2]);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.path, nodes.map(point));
  near(result.networkDistanceM, routing.distance(point(nodes[0]), point(nodes[1])) + routing.distance(point(nodes[1]), point(nodes[2])));
  assert.ok(result.distanceM > routing.distance(point(nodes[0]), point(nodes[2])) * 1.35);
  assert.equal(result.steps[0].road, 'Town Road');
  assert.equal(result.steps.filter(step => step.road).length, 1, 'a bend on the same road remains one follow-road instruction');
});

test('the shortest connected branch is chosen, preserving actual junction nodes', () => {
  const nodes = [[14, 122], [14, 122.002], [14.002, 122.002], [14.004, 121.998]];
  const result = route({ nodes, ways: [road(1, [0, 3, 2]), road(2, [0, 1, 2])] }, nodes[0], nodes[2]);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.path, [nodes[0], nodes[1], nodes[2]].map(point));
});

test('snapping starts and ends within a road segment instead of detouring to its vertices', () => {
  const nodes = [[14, 122], [14, 122.004]];
  const start = [14, 122.001], end = [14, 122.003];
  const result = route({ nodes, ways: [road(1, [0, 1])] }, start, end);
  assert.equal(result.status, 'ok');
  assert.equal(result.path.length, 2);
  near(result.path[0].lng, start[1], 1e-8);
  near(result.path[1].lng, end[1], 1e-8);
  near(result.networkDistanceM, routing.distance(point(start), point(end)));
  near(result.startSnap.distanceM, 0);
  near(result.endSnap.distanceM, 0);
});

test('one-way roads block reverse driving but allow walking unless foot direction is restricted', () => {
  const nodes = [[14, 122], [14, 122.004]], network = { nodes, ways: [road(1, [0, 1], { oneway: 'yes' })] };
  assert.equal(route(network, [14, 122.001], [14, 122.003]).status, 'ok');
  assert.equal(route(network, [14, 122.003], [14, 122.001]).status, 'unreachable');
  assert.equal(route(network, [14, 122.003], [14, 122.001], { mode: 'walk' }).status, 'ok');
  assert.equal(route({ nodes, ways: [road(1, [0, 1], { 'oneway:foot': 'yes' })] }, [14, 122.003], [14, 122.001], { mode: 'walk' }).status, 'unreachable');
});

test('reverse one-way and roundabout tags are respected', () => {
  const nodes = [[14, 122], [14, 122.004]];
  const reverse = { nodes, ways: [road(1, [0, 1], { oneway: '-1' })] };
  assert.equal(route(reverse, [14, 122.003], [14, 122.001]).status, 'ok');
  assert.equal(route(reverse, [14, 122.001], [14, 122.003]).status, 'unreachable');
  const roundabout = { nodes, ways: [road(1, [0, 1], { junction: 'roundabout' })] };
  assert.equal(route(roundabout, [14, 122.003], [14, 122.001]).status, 'unreachable');
});

test('a legal reverse route follows a connected loop rather than violating a one-way', () => {
  const nodes = [[14, 122], [14, 122.002], [14.002, 122.001]];
  const network = { nodes, ways: [road(1, [0, 1], { oneway: 'yes' }), road(2, [1, 2, 0], { oneway: 'yes' })] };
  const result = route(network, nodes[1], nodes[0]);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.path, [nodes[1], nodes[2], nodes[0]].map(point));
});

test('walking paths and steps are excluded from ordinary vehicle routes', () => {
  const nodes = [[14, 122], [14, 122.002]];
  for (const highway of ['path', 'footway', 'steps', 'cycleway', 'pedestrian']) {
    const network = { nodes, ways: [road(1, [0, 1], { highway })] };
    assert.equal(route(network, nodes[0], nodes[1]).status, 'off-network');
    assert.equal(route(network, nodes[0], nodes[1], { mode: 'walk' }).status, 'ok');
  }
});

test('mode-specific access permissions override general access and motor restrictions are enforced', () => {
  const nodes = [[14, 122], [14, 122.002]];
  const privateRoad = { nodes, ways: [road(1, [0, 1], { access: 'private' })] };
  assert.equal(route(privateRoad, nodes[0], nodes[1]).status, 'off-network');
  assert.equal(route(privateRoad, nodes[0], nodes[1], { mode: 'walk' }).status, 'off-network');
  const footAccess = { nodes, ways: [road(1, [0, 1], { access: 'private', foot: 'yes' })] };
  assert.equal(route(footAccess, nodes[0], nodes[1], { mode: 'walk' }).status, 'ok');
  assert.equal(route(footAccess, nodes[0], nodes[1]).status, 'off-network');
  const motorForbidden = { nodes, ways: [road(1, [0, 1], { motor_vehicle: 'no' })] };
  assert.equal(route(motorForbidden, nodes[0], nodes[1]).status, 'off-network');
  const vehicleForbidden = { nodes, ways: [road(1, [0, 1], { vehicle: 'no' })] };
  assert.equal(route(vehicleForbidden, nodes[0], nodes[1]).status, 'off-network');
  const pedestrianAllowed = { nodes, ways: [road(1, [0, 1], { highway: 'pedestrian', motorcar: 'yes' })] };
  assert.equal(route(pedestrianAllowed, nodes[0], nodes[1]).status, 'ok');
});

test('disconnected roads return a clear failure without a fabricated connector route', () => {
  const nodes = [[14, 122], [14, 122.001], [14.004, 122], [14.004, 122.001]];
  const result = route({ nodes, ways: [road(1, [0, 1]), road(2, [2, 3])] }, nodes[0], nodes[3]);
  assert.equal(result.status, 'unreachable');
  assert.deepEqual(result.path, []);
  assert.match(result.message, /No connected vehicle route/);
});

test('crossing line geometry does not create a junction without a shared OSM node', () => {
  const nodes = [[14, 122], [14, 122.004], [13.998, 122.002], [14.002, 122.002]];
  const result = route({ nodes, ways: [road(1, [0, 1]), road(2, [2, 3])] }, nodes[0], nodes[3]);
  assert.equal(result.status, 'unreachable');
  assert.deepEqual(result.path, []);
});

test('off-network places fail beyond the snap limit and nearby access distances stay separate', () => {
  const nodes = [[14, 122], [14, 122.004]], network = { nodes, ways: [road(1, [0, 1])] };
  const failed = route(network, [14.02, 122.001], nodes[1]);
  assert.equal(failed.status, 'off-network');
  assert.deepEqual(failed.path, []);
  const start = [14.0003, 122.001], end = [14.0002, 122.003], result = route(network, start, end);
  assert.equal(result.status, 'ok');
  assert.ok(result.startSnap.distanceM > 30);
  assert.ok(result.endSnap.distanceM > 20);
  near(result.distanceM, result.networkDistanceM + result.startSnap.distanceM + result.endSnap.distanceM);
  assert.equal(result.path[0].lat, 14, 'road geometry does not draw an access line as a road');
  assert.ok(result.steps.some(step => step.maneuver === 'access'));
});

test('identical starting and destination points need no travel, including away from roads', () => {
  const same = [14.4, 122.4], result = route({ nodes: [], ways: [] }, same, same);
  assert.equal(result.status, 'ok');
  assert.equal(result.distanceM, 0);
  assert.equal(result.networkDistanceM, 0);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].maneuver, 'arrive');
});

test('road changes produce turn instructions while consecutive same-name ways are grouped', () => {
  const nodes = [[14, 122], [14.001, 122], [14.002, 122], [14.002, 122.001]];
  const network = { nodes, ways: [road(1, [0, 1], { name: 'Main Street' }), road(2, [1, 2], { name: 'Main Street' }), road(3, [2, 3], { name: 'Market Street' })] };
  const result = route(network, nodes[0], nodes[3]);
  assert.equal(result.status, 'ok');
  const roadSteps = result.steps.filter(step => step.road);
  assert.equal(roadSteps.length, 2);
  assert.equal(roadSteps[1].maneuver, 'right');
  assert.match(roadSteps[1].instruction, /Turn right onto Market Street/);
});

test('invalid coordinates and an empty network return useful failures', () => {
  const router = routing.createRouter({ nodes: [], ways: [] });
  assert.equal(router.route({ lat: NaN, lng: 122 }, { lat: 14, lng: 122 }).status, 'off-network');
  assert.equal(router.route({ lat: 14, lng: 122 }, { lat: 14.001, lng: 122 }).status, 'off-network');
});

test('the bundled road dataset can be loaded and produces connected road geometry', { skip: !fs.existsSync(path.join(__dirname, '../data/road-network.js')) }, () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../data/road-network.js'), 'utf8') + '\nthis.network = LOCME_ROADS;', context);
  const network = context.network;
  assert.ok(network.nodes.length > 10);
  assert.ok(network.ways.length > 1);
  const way = network.ways.find(item => item.points.length >= 3 && item.highway === 'residential' && !item.access);
  assert.ok(way, 'a normal multi-point road should exist in the bundled dataset');
  const start = network.nodes[way.points[0]], end = network.nodes[way.points.at(-1)];
  const result = route(network, start, end, { mode: 'walk' });
  assert.equal(result.status, 'ok');
  assert.ok(result.networkDistanceM > 0);
  assert.ok(result.path.length >= 2);
});

test('all matched destinations have connected routes in both modes and unmapped entries cannot receive fabricated routes', { skip: !fs.existsSync(path.join(__dirname, '../data/road-network.js')) }, () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../data/road-network.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '../js/places.js'), 'utf8') + '\nthis.network = LOCME_ROADS; this.places = PLACES_DATA;', context);
  const router = routing.createRouter(context.network), origin = context.places.find(place => place.id === 'municipal-hall');
  const mapped = context.places.filter(place => place.routeReady);
  assert.ok(mapped.length >= 10, 'the verified OSM directory includes ten usable mapped destinations');
  for (const place of mapped) {
    for (const mode of ['walk', 'drive']) {
      const result = router.route(origin, place, { mode });
      assert.equal(result.status, 'ok', `${place.name} should have a ${mode} route`);
      assert.ok(result.startSnap.distanceM < 100 && result.endSnap.distanceM < 100, `${place.name} should have a nearby mapped road approach`);
      const geometryLength = result.path.slice(1).reduce((sum, point, index) => sum + routing.distance(result.path[index], point), 0);
      near(result.networkDistanceM, geometryLength, 0.01);
      if (place.id === 'mananap-resort') {
        assert.ok(result.networkDistanceM > 4000, 'the resort route follows the local road network for several kilometers');
        assert.ok(result.path.length > 50, 'the resort route retains intermediate road geometry');
      }
    }
  }
  for (const place of context.places.filter(place => !place.routeReady)) {
    assert.equal(place.lat, null);
    assert.equal(place.lng, null);
    const result = router.route(origin, place, { mode: 'walk' });
    assert.equal(result.status, 'off-network');
    assert.deepEqual(result.path, []);
  }
});
