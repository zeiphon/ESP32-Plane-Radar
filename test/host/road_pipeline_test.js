// Encoder/decoder round-trip for web/js/roads.js on a synthetic city, and
// writes the file for road_raster_host.cpp. Run via test/host/run_tests.sh.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require(path.join(__dirname, '../../web/js/roads.js'));

const LAT0 = 52.3676;
const LON0 = 4.9041;
const outFile = process.argv[2] || path.join(__dirname, 'roads_test.bin');

const elements = require('./synthetic_osm.js')(LAT0, LON0).elements;

// --- simplify keeps straight lines to two points
const { simplify, clipRuns } = R._internal;
assert.deepStrictEqual(simplify([[0, 0], [1, 0.01], [2, 0], [3, 0]], 0.5), [[0, 0], [3, 0]]);
assert.strictEqual(simplify([[0, 0], [1, 5], [2, 0]], 0.5).length, 3);
// clipping keeps the boundary neighbours and splits separate runs
assert.strictEqual(clipRuns([[-100, 0], [-50, 0], [0, 0], [50, 0], [100, 0]], 60).length, 1);
assert.strictEqual(clipRuns([[0, 0], [500, 0], [1000, 0], [1500, 0], [0, 10]], 100).length, 2);

// --- encode
const ranges = [5, 10, 15, 25].map((k) => ({ ring_km: k, outer_km: k * 4 / 3 }));
for (const detail of ['low', 'medium', 'high']) {
  const plan = R.levelPlan(ranges, detail, 107);
  const q = R.buildOverpassQuery(LAT0, LON0, plan);
  assert(q.includes('out geom qt;'), 'query shape');
  assert(q.includes('motorway'), 'query has motorways');
  if (detail === 'high') assert(q.includes('residential'));
  if (detail === 'low') assert(!q.includes('residential') && !q.includes('tertiary'));
}

const plan = R.levelPlan(ranges, 'high', 107);
const ways = R.osmToWays({ elements }, LAT0, LON0);
assert.strictEqual(ways.length, elements.filter((e) => e.type === 'way').length);
const { buffer, stats } = R.encodeRoadFile(ways, {
  lat: LAT0, lon: LON0, plan, detailId: 2, createdUnix: 1700000000,
});
assert.strictEqual(buffer.byteLength, stats.bytes);
assert(stats.bytes < R.MAX_FILE_BYTES, 'fits the device');

// --- decode round trip
const file = R.parseRoadFile(buffer);
assert.strictEqual(file.levels.length, 4);
assert(Math.abs(file.lat - LAT0) < 1e-6 && Math.abs(file.lon - LON0) < 1e-6);
assert.strictEqual(file.created, 1700000000);
assert.strictEqual(file.detail, 2);
file.levels.forEach((level, i) => {
  assert.strictEqual(level.lines.length, stats.levels[i].lines, `level ${i} lines`);
  const pts = level.lines.reduce((n, l) => n + l.pts.length / 2, 0);
  assert.strictEqual(pts, stats.levels[i].points, `level ${i} points`);
  assert(level.lines.every((l) => l.cls <= plan[i].max_class), `level ${i} classes`);
  // the far-away trunk link never makes it in
  assert(level.lines.every((l) => Math.abs(l.pts[0]) < 60), `level ${i} extent`);
});
// zoomed out drops minor roads
assert(file.levels[3].lines.every((l) => l.cls <= 2));
assert(file.levels[0].lines.some((l) => l.cls === 5));

// level selection mirrors the firmware
assert.strictEqual(R.pickLevel(file, 6667).radius_m, plan[0].radius_m);
assert.strictEqual(R.pickLevel(file, 33333).radius_m, plan[3].radius_m);
assert.strictEqual(R.pickLevel(file, 99999).radius_m, plan[3].radius_m);

fs.writeFileSync(outFile, Buffer.from(buffer));
console.log(`roads.js OK: ${stats.bytes} bytes, levels ${stats.levels.map((l) => `${l.lines}/${l.points}`).join(' ')}`);
// expected point counts per level for the C++ check
fs.writeFileSync(outFile + '.points', stats.levels.map((l) => l.points).join(' '));
