/*
 * Road map pipeline (runs in the browser; also loadable from Node for tests).
 *
 *   OpenStreetMap (Overpass API)  ->  project + clip + simplify per zoom level
 *   ->  compact binary file (format: include/data/road_format.h)  ->  device
 *
 * The device can't download or parse OSM data itself (not enough RAM), so the
 * browser does the heavy lifting and uploads a small, ready-to-draw file.
 */
(function (root) {
  'use strict';

  const KM_PER_DEG = 111.0; // must match the firmware's flat projection
  const UNIT_M = 10;        // file coordinate unit (metres)
  const MAX_POINTS = 0x1fff;
  const MAX_FILE_BYTES = 700 * 1024;
  const OUTER_RING_PX = 107; // overwritten from /api/state when available

  // OSM highway=* → class (0 most important). Keep in sync with RoadClass.
  const CLASS_OF = {
    motorway: 0, motorway_link: 0,
    trunk: 1, trunk_link: 1,
    primary: 2, primary_link: 2,
    secondary: 3, secondary_link: 3,
    tertiary: 4, tertiary_link: 4,
    residential: 5, unclassified: 5, living_street: 5,
  };
  const CLASS_TAGS = [
    ['motorway', 'motorway_link'],
    ['trunk', 'trunk_link'],
    ['primary', 'primary_link'],
    ['secondary', 'secondary_link'],
    ['tertiary', 'tertiary_link'],
    ['residential', 'unclassified', 'living_street'],
  ];
  const CLASS_NAMES = ['motorways', 'trunk roads', 'primary roads',
    'secondary roads', 'tertiary roads', 'residential streets'];

  /** Most detailed class shown at each range preset (closest zoom first). */
  const DETAIL = {
    low:    { id: 0, label: 'Low',    maxClass: [3, 2, 2, 1] },
    medium: { id: 1, label: 'Medium', maxClass: [4, 3, 2, 2] },
    high:   { id: 2, label: 'High',   maxClass: [5, 4, 3, 2] },
  };

  const OVERPASS_ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];

  /**
   * One level per range preset: radius just past the outer ring, the classes
   * worth drawing at that zoom, and a simplification tolerance of half a pixel.
   */
  function levelPlan(ranges, detailKey, outerRingPx) {
    const detail = DETAIL[detailKey] || DETAIL.medium;
    const ringPx = outerRingPx || OUTER_RING_PX;
    return ranges.map((r, i) => {
      const outerM = r.outer_km * 1000;
      const classes = detail.maxClass;
      return {
        radius_m: Math.ceil(outerM * 1.04),
        max_class: classes[Math.min(i, classes.length - 1)],
        tol_m: 0.5 * (outerM / ringPx),
      };
    });
  }

  function bbox(lat, lon, radiusM) {
    const dLat = radiusM / (KM_PER_DEG * 1000);
    const dLon = radiusM / (KM_PER_DEG * 1000 * Math.max(0.05, Math.cos(lat * Math.PI / 180)));
    const f = (v) => v.toFixed(5);
    return `${f(lat - dLat)},${f(lon - dLon)},${f(lat + dLat)},${f(lon + dLon)}`;
  }

  /** Overpass QL: each class fetched only as far out as some level shows it. */
  function buildOverpassQuery(lat, lon, plan) {
    const groups = new Map(); // radius -> [tags]
    for (let c = 0; c < CLASS_TAGS.length; c++) {
      let radius = 0;
      for (const level of plan) {
        if (level.max_class >= c) radius = Math.max(radius, level.radius_m);
      }
      if (radius === 0) continue;
      if (!groups.has(radius)) groups.set(radius, []);
      groups.get(radius).push(...CLASS_TAGS[c]);
    }
    const lines = [];
    for (const [radius, tags] of groups) {
      lines.push(`  way["highway"~"^(${tags.join('|')})$"]["area"!="yes"](${bbox(lat, lon, radius)});`);
    }
    return `[out:json][timeout:120];\n(\n${lines.join('\n')}\n);\nout geom qt;`;
  }

  /** POST the query, trying mirrors in turn. Resolves to parsed OSM JSON. */
  async function fetchOverpass(query, { signal, onStatus } = {}) {
    let lastError = null;
    for (const url of OVERPASS_ENDPOINTS) {
      try {
        onStatus && onStatus(`Asking ${new URL(url).host} for roads…`);
        const res = await fetch(url, {
          method: 'POST',
          body: 'data=' + encodeURIComponent(query),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal,
        });
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(`${new URL(url).host} is busy (HTTP ${res.status})`);
          continue;
        }
        if (!res.ok) throw new Error(`Overpass error HTTP ${res.status}`);
        onStatus && onStatus('Receiving road data…');
        const json = await res.json();
        if (json.remark && /runtime error|timed out/i.test(json.remark)) {
          lastError = new Error('OpenStreetMap server timed out: ' + json.remark);
          continue;
        }
        return json;
      } catch (err) {
        if (signal && signal.aborted) throw err;
        lastError = err;
      }
    }
    throw lastError || new Error('Could not reach OpenStreetMap');
  }

  // ------------------------------------------------------------ geometry

  function projector(lat0, lon0) {
    const mPerDegLat = KM_PER_DEG * 1000;
    const mPerDegLon = mPerDegLat * Math.cos(lat0 * Math.PI / 180);
    return (lat, lon) => [(lon - lon0) * mPerDegLon, (lat - lat0) * mPerDegLat];
  }

  /** Split a polyline into runs inside the circle, keeping one point beyond. */
  function clipRuns(pts, radius) {
    const r2 = radius * radius;
    const inside = pts.map(([x, y]) => x * x + y * y <= r2);
    const runs = [];
    let run = null;
    for (let i = 0; i < pts.length; i++) {
      const keep = inside[i] || (i > 0 && inside[i - 1]) || (i + 1 < pts.length && inside[i + 1]) ||
        // segment passes through the circle with both ends outside
        (i + 1 < pts.length && segmentHitsCircle(pts[i], pts[i + 1], r2)) ||
        (i > 0 && segmentHitsCircle(pts[i - 1], pts[i], r2));
      if (keep) {
        if (!run) { run = []; runs.push(run); }
        run.push(pts[i]);
      } else {
        run = null;
      }
    }
    return runs.filter((r) => r.length >= 2);
  }

  function segmentHitsCircle(a, b, r2) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return a[0] * a[0] + a[1] * a[1] <= r2;
    let t = -(a[0] * dx + a[1] * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const x = a[0] + dx * t;
    const y = a[1] + dy * t;
    return x * x + y * y <= r2;
  }

  /** Douglas–Peucker (iterative). */
  function simplify(pts, tol) {
    if (pts.length <= 2) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    const tol2 = tol * tol;
    while (stack.length) {
      const [s, e] = stack.pop();
      const [ax, ay] = pts[s];
      const [bx, by] = pts[e];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let maxD = -1;
      let idx = -1;
      for (let i = s + 1; i < e; i++) {
        const [px, py] = pts[i];
        let d2;
        if (len2 === 0) {
          d2 = (px - ax) ** 2 + (py - ay) ** 2;
        } else {
          const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
          d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
        }
        if (d2 > maxD) { maxD = d2; idx = i; }
      }
      if (maxD > tol2) {
        keep[idx] = 1;
        stack.push([s, idx], [idx, e]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }

  /** Metres → int16 file units, dropping repeats. */
  function quantize(pts) {
    const out = [];
    let lx = null;
    let ly = null;
    for (const [x, y] of pts) {
      const qx = Math.max(-32768, Math.min(32767, Math.round(x / UNIT_M)));
      const qy = Math.max(-32768, Math.min(32767, Math.round(y / UNIT_M)));
      if (qx === lx && qy === ly) continue;
      out.push(qx, qy);
      lx = qx;
      ly = qy;
    }
    return out;
  }

  // ------------------------------------------------------------ encode

  /** Turn Overpass JSON into ways: [{cls, pts:[[x,y] metres]}]. */
  function osmToWays(osm, lat0, lon0) {
    const project = projector(lat0, lon0);
    const ways = [];
    for (const el of (osm && osm.elements) || []) {
      if (el.type !== 'way' || !el.geometry || !el.tags) continue;
      const cls = CLASS_OF[el.tags.highway];
      if (cls === undefined) continue;
      const pts = [];
      for (const g of el.geometry) {
        if (g && typeof g.lat === 'number') pts.push(project(g.lat, g.lon));
      }
      if (pts.length >= 2) ways.push({ cls, pts });
    }
    return ways;
  }

  /**
   * Build the road file. Returns { buffer: ArrayBuffer, stats }.
   * `ways` from osmToWays(); `plan` from levelPlan().
   */
  function encodeRoadFile(ways, { lat, lon, plan, detailId = 1, createdUnix }) {
    const levels = plan.map((level) => {
      const lines = [];
      let points = 0;
      for (const way of ways) {
        if (way.cls > level.max_class) continue;
        for (const run of clipRuns(way.pts, level.radius_m * 1.05)) {
          const q = quantize(simplify(run, level.tol_m));
          if (q.length < 4) continue;
          // Split very long lines (13-bit point count), sharing the joint.
          for (let start = 0; start < q.length / 2 - 1; start += MAX_POINTS - 1) {
            const end = Math.min(q.length / 2, start + MAX_POINTS);
            const chunk = q.slice(start * 2, end * 2);
            if (chunk.length >= 4) {
              lines.push({ cls: way.cls, q: chunk });
              points += chunk.length / 2;
            }
          }
        }
      }
      // Draw major roads last so they sit on top (device keeps the max anyway).
      lines.sort((a, b) => b.cls - a.cls);
      return { ...level, lines: lines.slice(0, 0xffff), points };
    });

    const headerBytes = 32 + 16 * levels.length;
    let total = headerBytes;
    for (const level of levels) {
      level.bytes = level.lines.reduce((n, l) => n + 2 + l.q.length * 2, 0);
      level.offset = total;
      total += level.bytes;
    }

    const buffer = new ArrayBuffer(total);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    bytes.set([0x50, 0x52, 0x52, 0x44], 0); // "PRRD"
    view.setUint8(4, 1);                     // version
    view.setUint8(5, levels.length);
    view.setUint16(6, UNIT_M, true);
    view.setInt32(8, Math.round(lat * 1e7), true);
    view.setInt32(12, Math.round(lon * 1e7), true);
    view.setUint32(16, createdUnix >>> 0, true);
    view.setUint8(20, detailId);

    levels.forEach((level, i) => {
      const o = 32 + i * 16;
      view.setUint32(o, level.radius_m, true);
      view.setUint32(o + 4, level.offset, true);
      view.setUint32(o + 8, level.bytes, true);
      view.setUint16(o + 12, level.lines.length, true);
      view.setUint8(o + 14, level.max_class);
      let p = level.offset;
      for (const line of level.lines) {
        view.setUint16(p, (line.cls << 13) | (line.q.length / 2), true);
        p += 2;
        for (const v of line.q) {
          view.setInt16(p, v, true);
          p += 2;
        }
      }
    });

    return {
      buffer,
      stats: {
        bytes: total,
        levels: levels.map((l) => ({
          radius_m: l.radius_m, max_class: l.max_class,
          lines: l.lines.length, points: l.points, bytes: l.bytes,
        })),
      },
    };
  }

  // ------------------------------------------------------------ decode

  /** Parse a road file for the browser preview. */
  function parseRoadFile(buffer) {
    const view = new DataView(buffer);
    const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
    if (buffer.byteLength < 32 || magic !== 'PRRD') throw new Error('not a road map file');
    const levelCount = view.getUint8(5);
    const unit = view.getUint16(6, true);
    const file = {
      version: view.getUint8(4),
      unit_m: unit,
      lat: view.getInt32(8, true) / 1e7,
      lon: view.getInt32(12, true) / 1e7,
      created: view.getUint32(16, true),
      detail: view.getUint8(20),
      bytes: buffer.byteLength,
      levels: [],
    };
    for (let i = 0; i < levelCount; i++) {
      const o = 32 + i * 16;
      const level = {
        radius_m: view.getUint32(o, true),
        offset: view.getUint32(o + 4, true),
        length: view.getUint32(o + 8, true),
        count: view.getUint16(o + 12, true),
        max_class: view.getUint8(o + 14),
        lines: [],
      };
      let p = level.offset;
      const end = level.offset + level.length;
      for (let n = 0; n < level.count && p + 2 <= end; n++) {
        const head = view.getUint16(p, true);
        p += 2;
        const count = head & MAX_POINTS;
        if (p + count * 4 > end) break;
        const pts = new Float32Array(count * 2);
        for (let k = 0; k < count * 2; k++) {
          pts[k] = view.getInt16(p, true) * unit / 1000; // km
          p += 2;
        }
        level.lines.push({ cls: head >> 13, pts });
      }
      file.levels.push(level);
    }
    return file;
  }

  /** Smallest level covering `neededM`, else the largest (same as firmware). */
  function pickLevel(file, neededM) {
    let best = null;
    let largest = null;
    for (const level of file.levels) {
      if (!largest || level.radius_m > largest.radius_m) largest = level;
      if (level.radius_m >= neededM * 0.98 && (!best || level.radius_m < best.radius_m)) best = level;
    }
    return best || largest;
  }

  /** Mask tier (1 minor, 2 medium, 3 major) for a class, as on the device. */
  function tierOf(cls) {
    if (cls <= 1) return 3;
    if (cls <= 3) return 2;
    return 1;
  }

  /** Distance in km between two lat/lon points (flat, fine for a few km). */
  function flatDistanceKm(lat1, lon1, lat2, lon2) {
    const dx = (lon2 - lon1) * KM_PER_DEG * Math.cos(lat1 * Math.PI / 180);
    const dy = (lat2 - lat1) * KM_PER_DEG;
    return Math.hypot(dx, dy);
  }

  /** Full pipeline: download, build, check size. */
  async function buildFromOsm({ lat, lon, ranges, detail, outerRingPx, signal, onStatus }) {
    const plan = levelPlan(ranges, detail, outerRingPx);
    const query = buildOverpassQuery(lat, lon, plan);
    const osm = await fetchOverpass(query, { signal, onStatus });
    onStatus && onStatus('Simplifying roads…');
    await new Promise((r) => setTimeout(r, 0)); // let the UI paint
    const ways = osmToWays(osm, lat, lon);
    if (!ways.length) throw new Error('OpenStreetMap returned no roads for this area');
    const result = encodeRoadFile(ways, {
      lat, lon, plan,
      detailId: (DETAIL[detail] || DETAIL.medium).id,
      createdUnix: Math.floor(Date.now() / 1000),
    });
    result.stats.ways = ways.length;
    if (result.stats.bytes > MAX_FILE_BYTES) {
      throw new Error(`Road map is ${Math.round(result.stats.bytes / 1024)} KB, more than the ` +
        `${MAX_FILE_BYTES / 1024} KB the device can store. Choose a lower detail level.`);
    }
    return result;
  }

  const api = {
    KM_PER_DEG, UNIT_M, MAX_FILE_BYTES, CLASS_NAMES, DETAIL,
    levelPlan, buildOverpassQuery, fetchOverpass, osmToWays, encodeRoadFile,
    parseRoadFile, pickLevel, tierOf, flatDistanceKm, buildFromOsm,
    _internal: { simplify, clipRuns, quantize, projector },
  };
  root.PRRoads = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
