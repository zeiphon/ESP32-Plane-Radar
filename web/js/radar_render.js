/*
 * Browser mirror of the device's radar drawing (src/ui/radar_display.cpp,
 * runway_overlay.cpp, road_layer.cpp) for the live preview. Geometry is in
 * device pixels (240 × 240) and scaled to the canvas; colours are snapped to
 * RGB332 like the device's frame buffer.
 */
(function (root) {
  'use strict';

  const DEG = Math.PI / 180;
  const KM_PER_DEG = 111.0;

  // include/ui/radar_theme.h
  const DEV = {
    size: 240, cx: 120, cy: 120, outerR: 107, rings: 4,
    noseLen: 8, tailLen: 3, tailHalf: 4,
    trackHorizonSec: 60, trackRefOuterKm: 13.3, trackLenScale: 1.5 / 5, vecMin: 2,
    insideInset: 8 + 4 + 1, rimMargin: 2, rimDotR: 4, centerDotR: 2,
    scaleGap: 6, cardinalH: 14, tagH: 13, runwayLabelGap: 3,
  };
  const COLORS = {
    bg: [4, 10, 28], grid: [16, 100, 32], label: [255, 255, 255],
    aircraft: [255, 0, 0], track: [255, 0, 255],
    tagType: [255, 200, 0], tagAlt: [90, 200, 255],
    runway: [56, 150, 170], runwayLabel: [110, 210, 230],
  };

  /** Snap to RGB332 (3-3-2 bits) and expand back, as the panel shows it. */
  function q332([r, g, b]) {
    const r3 = r >> 5;
    const g3 = g >> 5;
    const b2 = b >> 6;
    return [Math.round(r3 * 255 / 7), Math.round(g3 * 255 / 7), Math.round(b2 * 255 / 3)];
  }
  const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  const devColor = (c) => css(q332(c));

  function hexToRgb(hex) {
    const v = parseInt(String(hex || '#6e82aa').replace('#', ''), 16) || 0;
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  /** Same maths as tierColor332() in road_layer.cpp. Returns css colour. */
  function roadTierColor(style, tier) {
    const tierScale = [0, 0.55, 0.8, 1.0];
    let scale = style.brightness / 100;
    if (style.emphasize) scale *= tierScale[tier];
    const [r, g, b] = hexToRgb(style.color).map((v) => Math.min(255, v * scale));
    // Nearest RGB332 level (truncating turns dim slate into olive).
    let r3 = Math.round(r * 7 / 255);
    let g3 = Math.round(g * 7 / 255);
    let b2 = Math.round(b * 3 / 255);
    if (r3 === 0 && g3 === 0 && b2 === 0) {
      if (r >= g && r >= b) r3 = 1; else if (g >= b) g3 = 1; else b2 = 1;
    }
    return css([Math.round(r3 * 255 / 7), Math.round(g3 * 255 / 7), Math.round(b2 * 255 / 3)]);
  }

  /** Projection with rotation; see include/ui/radar_projection.h. */
  function makeProjection(lat0, lon0, outerKm, rotationDeg) {
    const cosLat = Math.cos(lat0 * DEG);
    const s = Math.sin(rotationDeg * DEG);
    const c = Math.cos(rotationDeg * DEG);
    const ppk = DEV.outerR / outerKm;
    const offset = (lat, lon) => {
      const e = (lon - lon0) * KM_PER_DEG * cosLat;
      const n = (lat - lat0) * KM_PER_DEG;
      return [e, n];
    };
    const kmToScreen = (e, n) => {
      const right = e * c - n * s;
      const up = e * s + n * c;
      return [DEV.cx + right * ppk, DEV.cy - up * ppk];
    };
    return {
      offset, kmToScreen, ppk, rotationDeg, cosLat,
      toScreen: (lat, lon) => kmToScreen(...offset(lat, lon)),
      bearingUnit: (b) => [Math.sin((b - rotationDeg) * DEG), -Math.cos((b - rotationDeg) * DEG)],
      screenRad: (b) => (b - rotationDeg) * DEG,
    };
  }

  /** Dead-reckon like extrapolatedLatLon() in radar_display.cpp. */
  function extrapolate(ac, elapsedMs, lat0) {
    const [lat, lon, track, , gs, posAge] = ac;
    if (!(gs > 0)) return [lat, lon];
    const km = gs * 1.852 * ((elapsedMs + posAge) / 3600000);
    const r = track * DEG;
    const kmPerDegLon = KM_PER_DEG * Math.cos(lat0 * DEG);
    return [lat + km * Math.cos(r) / KM_PER_DEG, lon + km * Math.sin(r) / kmPerDegLon];
  }

  function font(ctx, px) {
    ctx.font = `700 ${px}px "Noto Sans", "Segoe UI", system-ui, sans-serif`;
  }

  /**
   * Draw the radar. `k` = canvas px per device px; (ox, oy) = canvas offset of
   * the device's (0, 0).
   *
   * opts: { lat, lon, outerKm, ringLabel, rotation, showRunways, runways,
   *         roads (parsed file), roadStyle, aircraft:{list, receivedAt, ageMs} }
   */
  function drawRadar(ctx, k, ox, oy, opts) {
    const P = makeProjection(opts.lat, opts.lon, opts.outerKm, opts.rotation || 0);
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(k, k);

    // Round panel
    ctx.save();
    ctx.beginPath();
    ctx.arc(DEV.cx, DEV.cy, DEV.size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = devColor(COLORS.bg);
    ctx.fillRect(0, 0, DEV.size, DEV.size);

    // Roads (clipped to the outer ring)
    if (opts.roads && opts.roadStyle && opts.roadStyle.enabled) {
      drawRoads(ctx, P, opts);
    }

    // Rings
    ctx.strokeStyle = devColor(COLORS.grid);
    ctx.lineWidth = 2;
    for (let i = 1; i <= DEV.rings; i++) {
      ctx.beginPath();
      ctx.arc(DEV.cx, DEV.cy, (DEV.outerR * i) / DEV.rings - 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Spokes (turn with the map)
    for (const b of [0, 90]) {
      const [ux, uy] = P.bearingUnit(b);
      ctx.beginPath();
      ctx.moveTo(DEV.cx - ux * DEV.outerR, DEV.cy - uy * DEV.outerR);
      ctx.lineTo(DEV.cx + ux * DEV.outerR, DEV.cy + uy * DEV.outerR);
      ctx.stroke();
    }

    if (opts.showRunways && opts.runways) drawRunways(ctx, P, opts.runways);

    // Centre dot
    ctx.fillStyle = devColor(COLORS.label);
    ctx.beginPath();
    ctx.arc(DEV.cx, DEV.cy, DEV.centerDotR, 0, Math.PI * 2);
    ctx.fill();

    drawCardinals(ctx, P);
    drawScaleLabel(ctx, opts.ringLabel || '');
    if (opts.aircraft) drawAircraft(ctx, P, opts);

    ctx.restore(); // panel clip
    ctx.restore();
  }

  function drawRoads(ctx, P, opts) {
    const file = opts.roads;
    const level = root.PRRoads.pickLevel(file, opts.outerKm * 1000);
    if (!level) return;
    const style = opts.roadStyle;
    // File centre relative to the radar centre (moves if the location changed).
    const [offE, offN] = P.offset(file.lat, file.lon);
    const bold = (tier) => style.width === 2 || (style.width === 1 && tier === 3);

    ctx.save();
    ctx.beginPath();
    ctx.arc(DEV.cx, DEV.cy, DEV.outerR, 0, Math.PI * 2);
    ctx.clip();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const tier of [1, 2, 3]) {
      ctx.strokeStyle = roadTierColor(style, tier);
      ctx.lineWidth = bold(tier) ? 2 : 1;
      ctx.beginPath();
      for (const line of level.lines) {
        if (root.PRRoads.tierOf(line.cls) !== tier) continue;
        const pts = line.pts;
        for (let i = 0; i < pts.length; i += 2) {
          const [x, y] = P.kmToScreen(offE + pts[i], offN + pts[i + 1]);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawRunways(ctx, P, data) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(DEV.cx, DEV.cy, DEV.outerR, 0, Math.PI * 2);
    ctx.clip();
    ctx.strokeStyle = devColor(COLORS.runway);
    ctx.lineWidth = 2;
    const shown = new Set();
    for (const [la1, lo1, la2, lo2, ap] of data.runways) {
      const [x0, y0] = P.toScreen(la1, lo1);
      const [x1, y1] = P.toScreen(la2, lo2);
      if (Math.hypot(x0 - DEV.cx, y0 - DEV.cy) > DEV.outerR + 40 &&
          Math.hypot(x1 - DEV.cx, y1 - DEV.cy) > DEV.outerR + 40) continue;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      if (ap !== undefined) shown.add(ap);
    }
    ctx.restore();

    font(ctx, DEV.cardinalH);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const idx of shown) {
      const a = data.airports[idx];
      let [x, y] = P.toScreen(a.lat, a.lon);
      let dx = x - DEV.cx;
      let dy = y - DEV.cy;
      const d = Math.hypot(dx, dy);
      if (d > DEV.outerR) { x = DEV.cx + dx / d * DEV.outerR; y = DEV.cy + dy / d * DEV.outerR; dx = x - DEV.cx; dy = y - DEV.cy; }
      const len = Math.hypot(dx, dy) || 1;
      x += dx / len * DEV.runwayLabelGap;
      y += dy / len * DEV.runwayLabelGap;
      const w = ctx.measureText(a.id).width;
      ctx.fillStyle = devColor(COLORS.bg);
      ctx.fillRect(x - w / 2 - 2, y - DEV.cardinalH - 2, w + 4, DEV.cardinalH + 2);
      ctx.fillStyle = devColor(COLORS.runwayLabel);
      ctx.fillText(a.id, x, y);
    }
  }

  function drawCardinals(ctx, P) {
    font(ctx, 17);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const halfH = 8.5;
    const baseR = DEV.cy + 1 - halfH;
    for (const [text, b] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]]) {
      const a = P.screenRad(b);
      const r = baseR - 3 * Math.abs(Math.sin(2 * a));
      const [ux, uy] = P.bearingUnit(b);
      const x = DEV.cx + ux * r;
      const y = DEV.cy + uy * r;
      const w = ctx.measureText(text).width;
      ctx.fillStyle = devColor(COLORS.bg);
      ctx.fillRect(x - w / 2 - 1, y - halfH, w + 2, halfH * 2);
      ctx.fillStyle = devColor(COLORS.label);
      ctx.fillText(text, x, y + 1);
    }
  }

  function drawScaleLabel(ctx, text) {
    if (!text) return;
    font(ctx, 12);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const x = DEV.cx + DEV.outerR - DEV.scaleGap;
    const w = ctx.measureText(text).width;
    ctx.fillStyle = devColor(COLORS.bg);
    ctx.fillRect(x - w - 3, DEV.cy - 9, w + 6, 18);
    ctx.fillStyle = devColor(COLORS.grid);
    ctx.fillText(text, x, DEV.cy + 1);
  }

  function drawAircraft(ctx, P, opts) {
    const { list, receivedAt, ageMs } = opts.aircraft;
    if (!list || !list.length) return;
    const elapsed = Date.now() - receivedAt + (ageMs || 0);
    const innerKm = opts.outerKm * (DEV.outerR - DEV.insideInset) / DEV.outerR;
    const rimR = DEV.cx - DEV.rimMargin;
    const inside = [];

    for (const ac of list) {
      const [lat, lon] = extrapolate(ac, elapsed, opts.lat);
      const [e, n] = P.offset(lat, lon);
      const dist = Math.hypot(e, n);
      if (dist <= innerKm) {
        const [x, y] = P.kmToScreen(e, n);
        inside.push({ ac, x, y, d: (x - DEV.cx) ** 2 + (y - DEV.cy) ** 2 });
      } else if (dist > 0.01) {
        const [x, y] = P.kmToScreen(e / dist * 1000, n / dist * 1000);
        const ux = (x - DEV.cx) / Math.hypot(x - DEV.cx, y - DEV.cy);
        const uy = (y - DEV.cy) / Math.hypot(x - DEV.cx, y - DEV.cy);
        ctx.fillStyle = devColor(COLORS.aircraft);
        ctx.beginPath();
        ctx.arc(DEV.cx + ux * rimR, DEV.cy + uy * rimR, DEV.rimDotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    inside.sort((a, b) => b.d - a.d);

    const vecPerKnot = 1.852 * DEV.trackHorizonSec / 3600 * DEV.outerR / DEV.trackRefOuterKm * DEV.trackLenScale;
    for (const { ac, x, y } of inside) {
      const [, , track, nose, gs] = ac;
      const nr = P.screenRad(nose);
      const tip = [x + Math.sin(nr) * DEV.noseLen, y - Math.cos(nr) * DEV.noseLen];
      if (gs > 0) {
        const len = Math.max(DEV.vecMin, Math.round(gs * vecPerKnot));
        const tr = P.screenRad(track);
        ctx.save();
        ctx.beginPath();
        ctx.arc(DEV.cx, DEV.cy, DEV.outerR, 0, Math.PI * 2);
        ctx.clip();
        ctx.strokeStyle = devColor(COLORS.track);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tip[0], tip[1]);
        ctx.lineTo(tip[0] + Math.sin(tr) * len, tip[1] - Math.cos(tr) * len);
        ctx.stroke();
        ctx.restore();
      }
      const base = [x - Math.sin(nr) * DEV.tailLen, y + Math.cos(nr) * DEV.tailLen];
      const wing = [Math.cos(nr) * DEV.tailHalf, Math.sin(nr) * DEV.tailHalf];
      ctx.fillStyle = devColor(COLORS.aircraft);
      ctx.beginPath();
      ctx.moveTo(tip[0], tip[1]);
      ctx.lineTo(base[0] + wing[0], base[1] + wing[1]);
      ctx.lineTo(base[0] - wing[0], base[1] - wing[1]);
      ctx.closePath();
      ctx.fill();
    }

    font(ctx, DEV.tagH);
    ctx.textBaseline = 'top';
    const half = DEV.noseLen + DEV.tailHalf;
    for (const { ac, x, y } of inside) {
      const [, , , , , , cs, type, alt] = ac;
      const right = x < DEV.cx;
      ctx.textAlign = right ? 'left' : 'right';
      const lineH = DEV.tagH + 2;
      let ly = Math.max(1, Math.min(y - (lineH * 3) / 2, DEV.size - lineH * 3 - 1));
      const ax = right ? x + half + 1 : x - half - 1;
      [[cs, COLORS.label], [type, COLORS.tagType], [alt, COLORS.tagAlt]].forEach(([t, c]) => {
        if (t) {
          ctx.fillStyle = devColor(c);
          ctx.fillText(t, ax, ly);
        }
        ly += lineH;
      });
    }
  }

  const api = { DEV, COLORS, q332, roadTierColor, makeProjection, drawRadar, hexToRgb, devColor };
  root.PRRender = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
