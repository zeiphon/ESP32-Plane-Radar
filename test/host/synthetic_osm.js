// Synthetic OpenStreetMap data in Overpass "out geom" shape: a street grid,
// radial roads and ring roads around (lat0, lon0). Used by the host tests and
// as a stand-in Overpass response when testing the web UI offline.
'use strict';

module.exports = function syntheticOsm(LAT0, LON0) {
  const KM_PER_DEG = 111.0;
  const mPerLat = KM_PER_DEG * 1000;
  const mPerLon = mPerLat * Math.cos(LAT0 * Math.PI / 180);
  let id = 1;
  const elements = [];
  function way(highway, pts) {
    elements.push({
      type: 'way', id: id++, tags: { highway },
      geometry: pts.map(([x, y]) => ({ lat: LAT0 + y / mPerLat, lon: LON0 + x / mPerLon })),
    });
  }
  function line(highway, x0, y0, x1, y1, steps = 40) {
    const pts = [];
    for (let i = 0; i <= steps; i++) pts.push([x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]);
    way(highway, pts);
  }
  // residential grid every 400 m within 6 km, tertiary every 1.6 km within 12 km
  for (let v = -6000; v <= 6000; v += 400) {
    line('residential', v, -6000, v, 6000);
    line('residential', -6000, v, 6000, v);
  }
  for (let v = -12000; v <= 12000; v += 1600) {
    line('tertiary', v, -12000, v, 12000);
    line('tertiary', -12000, v, 12000, v);
  }
  // secondary radials, primary ring (r 9 km), motorway ring (r 20 km) + a crossing
  for (let a = 0; a < 360; a += 30) {
    const r = a * Math.PI / 180;
    line('secondary', 0, 0, Math.sin(r) * 25000, Math.cos(r) * 25000, 60);
  }
  const ring = (highway, radius) => {
    const pts = [];
    for (let a = 0; a <= 360; a += 3) pts.push([Math.sin(a * Math.PI / 180) * radius, Math.cos(a * Math.PI / 180) * radius]);
    way(highway, pts);
  };
  ring('primary', 9000);
  ring('motorway', 20000);
  line('motorway', -60000, -30000, 60000, 30000, 200);
  line('trunk_link', 100000, 100000, 101000, 101000); // far away: must be dropped
  elements.push({ type: 'node', id: id++ });          // ignored
  return { version: 0.6, generator: 'synthetic', elements };
};
