/*
 * Plane Radar web UI. Preact + htm (vendored, no build step); served gzipped
 * from flash by the device. API: src/services/web_api.cpp.
 */
(function () {
  'use strict';

  const { html, render, useState, useEffect, useRef, useMemo, useCallback } = window.htmPreact;
  const Roads = window.PRRoads;
  const Radar = window.PRRender;

  const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  const LEAFLET_JS_SRI = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=';
  const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  const LEAFLET_CSS_SRI = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=';
  const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

  const STATE_POLL_MS = 8000;
  const AIRCRAFT_POLL_MS = 3000;
  /** Ignore server echoes of settings for this long after a local edit. */
  const EDIT_GRACE_MS = 2500;

  const ROAD_SWATCHES = [
    ['Slate', '#6e82aa'], ['Grey', '#a0a0a0'], ['Teal', '#4fa3a3'], ['Green', '#6faf6f'],
    ['Olive', '#a8a060'], ['Amber', '#c8964a'], ['Rose', '#b07090'], ['Violet', '#8c78c0'],
  ];
  const WIDTH_OPTIONS = [[0, 'Thin'], [1, 'Bold major'], [2, 'Bold all']];

  // ------------------------------------------------------------------ helpers

  async function api(path, opts = {}) {
    const res = await fetch(path, opts);
    let body = null;
    try { body = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) throw new Error((body && body.error) || `HTTP ${res.status}`);
    return body;
  }

  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  function merge(a, b) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b || {})) out[k] = isObj(v) && isObj(a && a[k]) ? merge(a[k], v) : v;
    return out;
  }

  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const compassName = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
  const normDeg = (d) => ((Math.round(d) % 360) + 360) % 360;
  const pad3 = (n) => String(n).padStart(3, '0');

  function fmtBytes(n) {
    if (n == null) return '–';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / 1048576).toFixed(2)} MB`;
  }
  function fmtDuration(s) {
    if (s < 60) return `${Math.round(s)} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
    return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
  }
  const fmtDate = (unix) => (unix ? new Date(unix * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  const fmtCoord = (v) => (typeof v === 'number' ? v.toFixed(5) : '');

  /** Latest-wins sender: one request in flight; queued patches are merged. */
  function createSettingsSender(onResult, onError) {
    let inflight = false;
    let pending = null;
    async function pump() {
      if (inflight || !pending) return;
      const body = pending;
      pending = null;
      inflight = true;
      try {
        onResult(await api('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }));
      } catch (err) {
        onError(err);
      } finally {
        inflight = false;
        pump();
      }
    }
    const send = (patch, persist) => {
      pending = pending
        ? { ...merge(pending, patch), persist: pending.persist || persist }
        : { ...patch, persist };
      pump();
    };
    send.busy = () => inflight || pending !== null;
    return send;
  }

  function usePolling(fn, ms, deps = []) {
    const saved = useRef(fn);
    saved.current = fn;
    useEffect(() => {
      let timer = null;
      let stopped = false;
      const tick = async () => {
        if (!document.hidden) {
          try { await saved.current(); } catch (_) { /* reported by fn */ }
        }
        if (!stopped) timer = setTimeout(tick, ms);
      };
      tick();
      return () => { stopped = true; clearTimeout(timer); };
    }, deps); // eslint-disable-line
  }

  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (loadLeaflet.promise) return loadLeaflet.promise;
    loadLeaflet.promise = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      Object.assign(link, { rel: 'stylesheet', href: LEAFLET_CSS, integrity: LEAFLET_CSS_SRI, crossOrigin: '' });
      document.head.appendChild(link);
      const script = document.createElement('script');
      Object.assign(script, { src: LEAFLET_JS, integrity: LEAFLET_JS_SRI, crossOrigin: '' });
      const timer = setTimeout(() => reject(new Error('timed out')), 15000);
      script.onload = () => { clearTimeout(timer); resolve(window.L); };
      script.onerror = () => { clearTimeout(timer); reject(new Error('could not load the map library')); };
      document.head.appendChild(script);
    });
    loadLeaflet.promise.catch(() => { loadLeaflet.promise = null; });
    return loadLeaflet.promise;
  }

  // ------------------------------------------------------------------ small UI parts

  function Toasts({ items, dismiss }) {
    return html`<div class="toasts" role="status" aria-live="polite">
      ${items.map((t) => html`<div key=${t.id} class=${`toast ${t.kind}`} onClick=${() => dismiss(t.id)}>${t.text}</div>`)}
    </div>`;
  }

  const ICON_PATHS = {
    radar: 'M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 12l6.5-6.5M12 12h.01',
    display: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
    pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    road: 'M8 3L4 21M16 3l4 18M12 4v3M12 10.5v3M12 17v3',
    chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  };
  const Icon = ({ name }) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d=${ICON_PATHS[name]} /></svg>`;

  function Card({ title, subtitle, icon, children, actions, id }) {
    return html`<section class="card" id=${id}>
      <header class="card-head">
        <div>
          <h2>${icon && html`<${Icon} name=${icon} />`}${title}</h2>
          ${subtitle && html`<p class="muted">${subtitle}</p>`}
        </div>
        ${actions && html`<div class="card-actions">${actions}</div>`}
      </header>
      ${children}
    </section>`;
  }

  function Segmented({ options, value, onChange, label, disabled }) {
    return html`<div class="seg" role="radiogroup" aria-label=${label}>
      ${options.map(([v, text]) => html`<button type="button" role="radio" aria-checked=${v === value}
        class=${v === value ? 'on' : ''} disabled=${disabled} onClick=${() => onChange(v)}>${text}</button>`)}
    </div>`;
  }

  function Switch({ checked, onChange, label, hint, disabled }) {
    return html`<label class=${`row switch-row ${disabled ? 'disabled' : ''}`}>
      <span class="row-text"><span>${label}</span>${hint && html`<small class="muted">${hint}</small>`}</span>
      <span class="switch">
        <input type="checkbox" checked=${checked} disabled=${disabled} onChange=${(e) => onChange(e.target.checked)} />
        <span class="track"><span class="thumb"></span></span>
      </span>
    </label>`;
  }

  function Field({ label, hint, children }) {
    return html`<div class="field"><div class="field-label">${label}${hint && html`<small class="muted">${hint}</small>`}</div>${children}</div>`;
  }

  function SignalBars({ rssi }) {
    const bars = rssi >= -55 ? 4 : rssi >= -65 ? 3 : rssi >= -75 ? 2 : rssi >= -85 ? 1 : 0;
    return html`<span class="bars" title=${`${rssi} dBm`}>${[1, 2, 3, 4].map((i) => html`<i class=${i <= bars ? 'on' : ''} style=${`height:${i * 25}%`}></i>`)}</span>`;
  }

  // ------------------------------------------------------------------ radar preview + rotation dial

  const BEZEL = 30; // device px around the 240 px panel

  function drawBezel(ctx, k, rotation) {
    const c = (BEZEL + 120) * k;
    const rIn = 122 * k;
    const rOut = (120 + BEZEL - 2) * k;
    ctx.save();
    const grad = ctx.createRadialGradient(c, c, rIn, c, c, rOut);
    grad.addColorStop(0, '#1b2840');
    grad.addColorStop(1, '#0f1829');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(c, c, rOut, 0, Math.PI * 2);
    ctx.arc(c, c, rIn, 0, Math.PI * 2, true);
    ctx.fill();
    ctx.strokeStyle = '#2b3b5c';
    ctx.lineWidth = Math.max(1, k);
    ctx.beginPath();
    ctx.arc(c, c, rOut, 0, Math.PI * 2);
    ctx.stroke();

    // Compass ticks turn with the map.
    for (let b = 0; b < 360; b += 10) {
      const a = (b - rotation) * Math.PI / 180;
      const major = b % 90 === 0;
      const mid = b % 30 === 0;
      const len = (major ? 9 : mid ? 6 : 3.5) * k;
      const r0 = rIn + 3 * k;
      ctx.strokeStyle = major ? '#3ddc84' : mid ? '#7d8fb0' : '#46577a';
      ctx.lineWidth = (major ? 2 : 1) * k;
      ctx.beginPath();
      ctx.moveTo(c + Math.sin(a) * r0, c - Math.cos(a) * r0);
      ctx.lineTo(c + Math.sin(a) * (r0 + len), c - Math.cos(a) * (r0 + len));
      ctx.stroke();
      if (mid && !major) {
        ctx.fillStyle = '#7d8fb0';
        ctx.font = `600 ${7 * k}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const rt = r0 + 14 * k;
        ctx.fillText(String(b), c + Math.sin(a) * rt, c - Math.cos(a) * rt);
      }
    }
    // Fixed marker: the top of the device.
    ctx.fillStyle = '#ffb547';
    ctx.beginPath();
    ctx.moveTo(c, c - rIn + 1 * k);
    ctx.lineTo(c - 6 * k, c - rOut + 2 * k);
    ctx.lineTo(c + 6 * k, c - rOut + 2 * k);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function RadarPreview({ opts, onRotate, onRotateEnd }) {
    const canvasRef = useRef(null);
    const optsRef = useRef(opts);
    optsRef.current = opts;
    const drag = useRef(null);
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
      let raf = 0;
      let last = 0;
      const frame = (t) => {
        raf = requestAnimationFrame(frame);
        if (t - last < 80 && !drag.current) return; // ~12 fps idle, every frame while dragging
        last = t;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const cssSize = canvas.clientWidth || 300;
        const px = Math.round(cssSize * (window.devicePixelRatio || 1));
        if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
        const ctx = canvas.getContext('2d');
        const o = optsRef.current;
        const k = px / (240 + 2 * BEZEL);
        ctx.clearRect(0, 0, px, px);
        drawBezel(ctx, k, o.rotation || 0);
        if (o.ready) {
          Radar.drawRadar(ctx, k, BEZEL * k, BEZEL * k, o);
        } else {
          ctx.fillStyle = '#000';
          ctx.beginPath();
          ctx.arc((BEZEL + 120) * k, (BEZEL + 120) * k, 120 * k, 0, Math.PI * 2);
          ctx.fill();
        }
      };
      raf = requestAnimationFrame(frame);
      return () => cancelAnimationFrame(raf);
    }, []);

    const angleOf = (e) => {
      const rect = canvasRef.current.getBoundingClientRect();
      const x = e.clientX - rect.left - rect.width / 2;
      const y = e.clientY - rect.top - rect.height / 2;
      return Math.atan2(x, -y) * 180 / Math.PI; // clockwise from up
    };
    const onDown = (e) => {
      canvasRef.current.setPointerCapture(e.pointerId);
      const rot0 = optsRef.current.rotation || 0;
      drag.current = { a0: angleOf(e), rot0, last: rot0, moved: false };
      setDragging(true);
    };
    const onMove = (e) => {
      if (!drag.current) return;
      let delta = angleOf(e) - drag.current.a0;
      if (Math.abs(delta) > 0.5) drag.current.moved = true;
      // Grabbing the map and turning it clockwise brings a lower bearing to the top.
      const value = normDeg(drag.current.rot0 - delta);
      if (value !== drag.current.last) {
        drag.current.last = value;
        onRotate(value);
      }
    };
    const onUp = () => {
      if (!drag.current) return;
      const { moved, last, rot0 } = drag.current;
      drag.current = null;
      setDragging(false);
      if (moved && last !== rot0) onRotateEnd(last);
    };
    const onKey = (e) => {
      const step = e.shiftKey ? 15 : 1;
      const rot = optsRef.current.rotation || 0;
      let value = null;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') value = normDeg(rot + step);
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') value = normDeg(rot - step);
      if (value !== null) { onRotate(value); onRotateEnd(value); e.preventDefault(); }
    };

    return html`<div class=${`preview ${dragging ? 'dragging' : ''}`}>
      <canvas ref=${canvasRef} tabindex="0" role="slider" aria-label="Map rotation. Drag to turn the map."
        aria-valuemin="0" aria-valuemax="359" aria-valuenow=${opts.rotation || 0}
        onPointerDown=${onDown} onPointerMove=${onMove} onPointerUp=${onUp} onPointerCancel=${onUp}
        onKeyDown=${onKey}></canvas>
    </div>`;
  }

  function OrientationControls({ rotation, setRotation }) {
    const set = (v) => setRotation(normDeg(v), true);
    const [text, setText] = useState(String(rotation));
    useEffect(() => setText(String(rotation)), [rotation]);
    return html`<div class="orientation">
      <div class="facing">
        <span class="muted">Top of the display faces</span>
        <strong class="bearing">${pad3(rotation)}° <span>${compassName(rotation)}</span></strong>
      </div>
      <div class="rot-buttons">
        <button type="button" class="btn ghost sm" title="Turn map 15° anticlockwise" onClick=${() => set(rotation + 15)}>⟲ 15°</button>
        <button type="button" class="btn ghost sm" title="Turn map 1° anticlockwise" onClick=${() => set(rotation + 1)}>⟲ 1°</button>
        <input class="deg-input" type="number" min="0" max="359" inputmode="numeric" aria-label="Rotation in degrees"
          value=${text} onInput=${(e) => setText(e.target.value)}
          onChange=${(e) => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v)) set(v); }} />
        <button type="button" class="btn ghost sm" title="Turn map 1° clockwise" onClick=${() => set(rotation - 1)}>1° ⟳</button>
        <button type="button" class="btn ghost sm" title="Turn map 15° clockwise" onClick=${() => set(rotation - 15)}>15° ⟳</button>
      </div>
      <div class="quick">
        ${[['North', 0], ['East', 90], ['South', 180], ['West', 270]].map(([label, v]) => html`
          <button type="button" class=${`chip ${rotation === v ? 'on' : ''}`} onClick=${() => set(v)}>${label} up</button>`)}
      </div>
    </div>`;
  }

  // ------------------------------------------------------------------ location

  function LocationMap({ L, lat, lon, saved, ranges, rangeIndex, roadsInfo, onPick }) {
    const el = useRef(null);
    const map = useRef(null);
    const layers = useRef(null);
    const pickRef = useRef(onPick);
    pickRef.current = onPick;
    // Stable keys so the 8 s status poll doesn't rebuild the layers (or drop a drag).
    const rangesKey = ranges.map((r) => r.outer_km).join(',');
    const roadsKey = roadsInfo && roadsInfo.present ? `${roadsInfo.created}:${roadsInfo.lat}:${roadsInfo.lon}` : '';

    useEffect(() => {
      const m = L.map(el.current, { zoomControl: true, worldCopyJump: true });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: OSM_ATTRIBUTION, className: 'osm-tiles',
      }).addTo(m);
      layers.current = L.layerGroup().addTo(m);
      m.on('click', (e) => pickRef.current(e.latlng.lat, e.latlng.lng));
      const outer = ranges.length ? ranges[ranges.length - 1].outer_km * 1000 : 30000;
      m.fitBounds(L.latLng(lat, lon).toBounds(outer * 2.2));
      map.current = m;
      return () => m.remove();
    }, [L]); // eslint-disable-line

    useEffect(() => {
      const group = layers.current;
      if (!group) return;
      group.clearLayers();
      if (roadsInfo && roadsInfo.present && roadsInfo.levels && roadsInfo.levels.length) {
        const r = Math.max(...roadsInfo.levels.map((l) => l.radius_m));
        L.circle([roadsInfo.lat, roadsInfo.lon], {
          radius: r, color: '#ffb547', weight: 1, dashArray: '2 6', fillOpacity: 0.04, interactive: false,
        }).addTo(group);
      }
      ranges.forEach((range, i) => {
        L.circle([lat, lon], {
          radius: range.outer_km * 1000, color: i === rangeIndex ? '#3ddc84' : '#7d8fb0',
          weight: i === rangeIndex ? 2.5 : 1, opacity: i === rangeIndex ? 0.95 : 0.6,
          dashArray: i === rangeIndex ? null : '4 6', fill: false, interactive: false,
        }).addTo(group);
      });
      if (saved && (saved.lat !== lat || saved.lon !== lon)) {
        L.circleMarker([saved.lat, saved.lon], { radius: 4, color: '#7d8fb0', weight: 2, fillOpacity: 0.6, interactive: false })
          .bindTooltip('Saved location').addTo(group);
      }
      const marker = L.marker([lat, lon], {
        draggable: true, keyboard: true, title: 'Radar centre (drag to move)',
        icon: L.divIcon({ className: 'radar-pin', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11] }),
      }).addTo(group);
      marker.on('dragend', () => { const p = marker.getLatLng(); pickRef.current(p.lat, p.lng); });
    }, [lat, lon, saved && saved.lat, saved && saved.lon, rangeIndex, rangesKey, roadsKey]); // eslint-disable-line

    useEffect(() => {
      if (map.current && !map.current.getBounds().contains([lat, lon])) map.current.panTo([lat, lon]);
    }, [lat, lon]);

    return html`<div class="map" ref=${el}></div>`;
  }

  function LocationCard({ settings, state, online, onSave, toast }) {
    const saved = { lat: settings.lat, lon: settings.lon };
    const [pending, setPending] = useState(saved);
    const [L, setL] = useState(window.L || null);
    const [mapError, setMapError] = useState(null);
    const [query, setQuery] = useState('');
    const [results, setResults] = useState(null);
    const [searching, setSearching] = useState(false);
    const [latText, setLatText] = useState(fmtCoord(saved.lat));
    const [lonText, setLonText] = useState(fmtCoord(saved.lon));

    // Follow the device when nothing is being edited.
    const dirty = Math.abs(pending.lat - saved.lat) > 1e-7 || Math.abs(pending.lon - saved.lon) > 1e-7;
    useEffect(() => {
      if (!dirty) { setPending(saved); }
    }, [saved.lat, saved.lon]); // eslint-disable-line
    useEffect(() => { setLatText(fmtCoord(pending.lat)); setLonText(fmtCoord(pending.lon)); }, [pending.lat, pending.lon]);

    useEffect(() => {
      if (!online) return;
      loadLeaflet().then(setL, (err) => setMapError(err.message));
    }, [online]);

    const pick = (lat, lon) => setPending({ lat: +lat.toFixed(6), lon: +(((lon + 540) % 360) - 180).toFixed(6) });

    const search = async (e) => {
      e.preventDefault();
      if (!query.trim()) return;
      setSearching(true);
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query.trim())}`;
        const res = await fetch(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`search failed (HTTP ${res.status})`);
        const list = await res.json();
        setResults(list);
        if (list.length === 1) { pick(+list[0].lat, +list[0].lon); setResults(null); }
      } catch (err) {
        toast(`Place search: ${err.message}`, 'error');
      } finally {
        setSearching(false);
      }
    };

    const applyText = () => {
      const lat = parseFloat(latText);
      const lon = parseFloat(lonText);
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        setPending({ lat, lon });
      } else {
        toast('Latitude must be −90…90 and longitude −180…180', 'error');
      }
    };

    const geo = () => navigator.geolocation.getCurrentPosition(
      (p) => pick(p.coords.latitude, p.coords.longitude),
      (err) => toast(`Location unavailable: ${err.message}`, 'error'),
      { enableHighAccuracy: true, timeout: 10000 },
    );

    const movedKm = Roads.flatDistanceKm(saved.lat, saved.lon, pending.lat, pending.lon);

    return html`<${Card} id="location" icon="pin" title="Location" subtitle="The radar centre and the ADS-B search area.">
      ${online && !mapError && html`<form class="search" onSubmit=${search}>
        <input type="search" placeholder="Search for a place…" value=${query} aria-label="Search for a place"
          onInput=${(e) => setQuery(e.target.value)} />
        <button class="btn ghost" type="submit" disabled=${searching}>${searching ? 'Searching…' : 'Search'}</button>
        ${window.isSecureContext && navigator.geolocation && html`<button class="btn ghost" type="button" onClick=${geo} title="Use this device's location">⌖</button>`}
      </form>`}
      ${results && html`<ul class="results">
        ${results.length === 0 && html`<li class="muted">No places found.</li>`}
        ${results.map((r) => html`<li><button type="button" onClick=${() => { pick(+r.lat, +r.lon); setResults(null); }}>${r.display_name}</button></li>`)}
      </ul>`}
      ${online && L && !mapError
        ? html`<${LocationMap} L=${L} lat=${pending.lat} lon=${pending.lon} saved=${saved} ranges=${state.ranges}
            rangeIndex=${settings.range} roadsInfo=${state.roads} onPick=${pick} />`
        : html`<div class="map map-offline muted">${mapError
          ? `Map unavailable (${mapError}). Enter coordinates below.`
          : online ? 'Loading map…' : 'The map needs internet access. Enter coordinates below.'}</div>`}
      ${online && L && html`<p class="muted small">Tap the map or drag the pin. Rings show each range preset; the green one is active${state.roads && state.roads.present ? ', amber is the stored road map' : ''}.</p>`}
      <div class="coords">
        <label>Latitude<input type="number" step="0.000001" min="-90" max="90" value=${latText}
          onInput=${(e) => setLatText(e.target.value)} onChange=${applyText} /></label>
        <label>Longitude<input type="number" step="0.000001" min="-180" max="180" value=${lonText}
          onInput=${(e) => setLonText(e.target.value)} onChange=${applyText} /></label>
      </div>
      <div class="actions">
        ${dirty && html`<span class="muted small">Moves the radar ${movedKm < 1 ? `${Math.round(movedKm * 1000)} m` : `${movedKm.toFixed(1)} km`}</span>`}
        <button class="btn ghost" type="button" disabled=${!dirty} onClick=${() => setPending(saved)}>Revert</button>
        <button class="btn primary" type="button" disabled=${!dirty} onClick=${() => onSave(pending)}>Save location</button>
      </div>
    </${Card}>`;
  }

  // ------------------------------------------------------------------ roads

  function roadDetailText(key) {
    const d = Roads.DETAIL[key];
    const close = Roads.CLASS_NAMES[d.maxClass[0]];
    const far = Roads.CLASS_NAMES[d.maxClass[d.maxClass.length - 1]];
    return `Close in: down to ${close}. Zoomed out: down to ${far}.`;
  }

  function RoadsCard({ settings, state, online, change, refresh, toast, roadsFile }) {
    const style = settings.roads;
    const info = state.roads || { present: false };
    const [detail, setDetail] = useState(['low', 'medium', 'high'][info.detail] || 'medium');
    const [job, setJob] = useState(null); // {step, progress, error}
    const abortRef = useRef(null);
    const setup = state.mode === 'setup';
    const canDownload = online && !setup && !job;

    const driftKm = info.present ? Roads.flatDistanceKm(info.lat, info.lon, settings.lat, settings.lon) : 0;

    const download = async () => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setJob({ step: 'Preparing…', progress: null });
      try {
        const { buffer, stats } = await Roads.buildFromOsm({
          lat: settings.lat, lon: settings.lon, ranges: state.ranges, detail,
          outerRingPx: state.screen && state.screen.outer_radius, signal: ctrl.signal,
          onStatus: (step) => setJob({ step, progress: null }),
        });
        setJob({ step: `Uploading ${fmtBytes(stats.bytes)} to the radar…`, progress: 0 });
        await uploadRoadFile(buffer, (p) => setJob({ step: `Uploading ${fmtBytes(stats.bytes)} to the radar…`, progress: p }));
        setJob(null);
        toast(`Road map saved: ${stats.ways.toLocaleString()} roads, ${fmtBytes(stats.bytes)}`, 'ok');
        refresh();
      } catch (err) {
        if (ctrl.signal.aborted) { setJob(null); return; }
        setJob({ step: null, error: err.message || String(err) });
      }
    };

    const remove = async () => {
      if (!confirm('Remove the stored road map from the device?')) return;
      try {
        await api('/api/roads', { method: 'DELETE' });
        toast('Road map removed', 'ok');
        refresh();
      } catch (err) {
        toast(`Could not remove: ${err.message}`, 'error');
      }
    };

    const setStyle = (patch, persist = true) => change({ roads: patch }, persist);
    const tierColors = [3, 2, 1].map((t) => Radar.roadTierColor(style, t));

    return html`<${Card} id="roads" icon="road" title="Road map" subtitle="A subdued street background drawn under the radar.">
      <div class=${`road-status ${info.present ? '' : 'empty'}`}>
        ${info.present ? html`
          <div><strong>${fmtBytes(info.bytes)}</strong> stored · ${['Low', 'Medium', 'High'][info.detail] || '?'} detail · ${fmtDate(info.created)}</div>
          <div class="levels">${(info.levels || []).map((l, i) => html`<span class="chip static" title=${`${l.lines} lines, ${fmtBytes(l.bytes)}`}>
            ${state.ranges[i] ? state.ranges[i].label : `${Math.round(l.radius_m / 1000)} km`}: ${l.lines.toLocaleString()} lines</span>`)}</div>
          ${driftKm > 1 && html`<div class="warn">The radar has moved ${driftKm.toFixed(1)} km since this map was downloaded. Download again for full coverage.</div>`}
        ` : html`<div>No road map stored yet. Download one for your location below.</div>`}
      </div>

      <${Field} label="Detail" hint=${roadDetailText(detail)}>
        <${Segmented} label="Road detail" value=${detail} onChange=${setDetail} disabled=${!!job}
          options=${[['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]} />
      </${Field}>

      ${job && html`<div class=${`job ${job.error ? 'error' : ''}`}>
        ${job.error ? html`<span>⚠ ${job.error}</span>` : html`<span class="spinner" aria-hidden="true"></span><span>${job.step}</span>`}
        ${job.progress != null && html`<div class="progress"><i style=${`width:${Math.round(job.progress * 100)}%`}></i></div>`}
        ${job.error
          ? html`<button class="btn ghost sm" onClick=${() => setJob(null)}>Dismiss</button>`
          : job.progress == null && html`<button class="btn ghost sm" onClick=${() => abortRef.current && abortRef.current.abort()}>Cancel</button>`}
      </div>`}

      <div class="actions">
        ${info.present && html`<button class="btn danger ghost" type="button" disabled=${!!job} onClick=${remove}>Remove</button>`}
        <button class="btn primary" type="button" disabled=${!canDownload} onClick=${download}>
          ${info.present ? 'Download again' : 'Download road map'}
        </button>
      </div>
      <p class="muted small">
        ${setup ? 'Finish Wi-Fi setup first: downloading needs internet access. '
          : !online ? 'Your browser is offline. ' : ''}
        Your browser fetches roads from OpenStreetMap (Overpass API), simplifies them for each range and uploads the result
        (replacing the stored map). The radar keeps drawing while you do this, but may pause briefly during the upload.
      </p>

      <hr />
      <${Switch} label="Show roads" hint=${roadsFile ? null : 'Nothing to show until a road map is stored.'}
        checked=${style.enabled} onChange=${(v) => setStyle({ enabled: v })} />
      <${Field} label="Colour" hint="Snapped to the display's 256 colours.">
        <div class="swatches">
          ${ROAD_SWATCHES.map(([name, hex]) => html`<button type="button" title=${name} aria-label=${name}
            class=${`swatch ${style.color.toLowerCase() === hex ? 'on' : ''}`}
            style=${`--c:${Radar.roadTierColor({ ...style, color: hex, emphasize: false }, 3)}`}
            onClick=${() => setStyle({ color: hex })}></button>`)}
          <label class="swatch custom" title="Custom colour">
            <input type="color" value=${style.color} onInput=${(e) => setStyle({ color: e.target.value }, false)}
              onChange=${(e) => setStyle({ color: e.target.value })} />
          </label>
        </div>
      </${Field}>
      <${Field} label=${html`Brightness <output>${style.brightness}%</output>`}>
        <input type="range" min="10" max="100" step="5" value=${style.brightness}
          onInput=${(e) => setStyle({ brightness: +e.target.value }, false)}
          onChange=${(e) => setStyle({ brightness: +e.target.value })} />
      </${Field}>
      <${Field} label="Line width">
        <${Segmented} label="Line width" value=${style.width} options=${WIDTH_OPTIONS} onChange=${(v) => setStyle({ width: v })} />
      </${Field}>
      <${Switch} label="Emphasise major roads" hint="Minor roads dimmer than motorways."
        checked=${style.emphasize} onChange=${(v) => setStyle({ emphasize: v })} />
      <div class="legend">
        ${['Major', 'Medium', 'Minor'].map((name, i) => html`<span><i style=${`background:${tierColors[i]}`}></i>${name}</span>`)}
      </div>
      <p class="muted small attribution">Road data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, ODbL.</p>
    </${Card}>`;
  }

  function uploadRoadFile(buffer, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/roads?size=${buffer.byteLength}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText); } catch (_) { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new Error(body.error || `upload failed (HTTP ${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('upload failed: lost connection to the radar'));
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: 'application/octet-stream' }), 'roads.bin');
      xhr.send(form);
    });
  }

  // ------------------------------------------------------------------ device

  function DeviceCard({ state, toast }) {
    const s = state.status || {};
    const restart = async () => {
      if (!confirm('Restart the radar now?')) return;
      try {
        await api('/api/restart', { method: 'POST' });
        toast('Restarting… this page reconnects automatically.', 'ok');
      } catch (err) {
        toast(`Restart failed: ${err.message}`, 'error');
      }
    };
    const adsbAge = s.adsb_age_ms >= 0 ? `${fmtDuration(s.adsb_age_ms / 1000)} ago` : 'never';
    const rows = [
      ['Firmware', state.version],
      ['Wi-Fi', html`${s.ssid || '–'} <${SignalBars} rssi=${s.rssi} /> <span class="muted">${s.rssi} dBm</span>`],
      ['IP address', s.ip],
      ['Uptime', fmtDuration(s.uptime_s || 0)],
      ['Aircraft', html`${s.aircraft} <span class="muted">· updated ${adsbAge}</span>`],
      ['ADS-B fetches', html`${s.adsb_ok} ok${s.adsb_failed ? html` · <span class="warn-text">${s.adsb_failed} failed (last: ${s.adsb_last_error})</span>` : ''}`],
      ['Free memory', html`${fmtBytes(s.heap_free)} <span class="muted">· lowest ${fmtBytes(s.heap_min)} · largest block ${fmtBytes(s.heap_max_block)}</span>`],
      ['Storage', s.fs_total ? `${fmtBytes(s.fs_used)} of ${fmtBytes(s.fs_total)} used` : 'not formatted (first road map upload formats it)'],
      ['Firmware space', `${fmtBytes(s.sketch_size)} of ${fmtBytes(s.sketch_space)}`],
      ['Chip', `${s.chip || '–'}, ${fmtBytes(s.flash_size)} flash`],
    ];
    return html`<${Card} id="device" icon="chip" title="Device">
      <dl class="status">${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
      <div class="actions">
        <a class="btn ghost" href="/wifi">Wi-Fi settings</a>
        <button class="btn ghost" type="button" onClick=${restart}>Restart</button>
      </div>
      <p class="muted small">Factory reset: hold the BOOT button for 3 seconds (clears Wi-Fi, location, rotation and road map).</p>
    </${Card}>`;
  }

  // ------------------------------------------------------------------ app

  function App() {
    const [state, setState] = useState(null);
    const [settings, setSettings] = useState(null);
    const [error, setError] = useState(null);
    const [failures, setFailures] = useState(0);
    const [aircraft, setAircraft] = useState(null);
    const [runways, setRunways] = useState(null);
    const [roadsFile, setRoadsFile] = useState(null);
    const [toasts, setToasts] = useState([]);
    const [online, setOnline] = useState(navigator.onLine);
    const lastEdit = useRef(0);
    const roadsKey = useRef('');

    const toast = useCallback((text, kind = 'info') => {
      const id = Math.random();
      setToasts((t) => [...t.slice(-3), { id, text, kind }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
    }, []);

    const sender = useMemo(() => createSettingsSender(
      (st) => applyState(st),
      (err) => toast(`Could not save: ${err.message}`, 'error'),
    ), []); // eslint-disable-line

    function applyState(st) {
      setState(st);
      setError(null);
      setFailures(0);
      if (Date.now() - lastEdit.current > EDIT_GRACE_MS && !sender.busy()) setSettings(st.settings);
    }

    const refresh = useCallback(async () => {
      try {
        applyState(await api('/api/state'));
      } catch (err) {
        setFailures((n) => n + 1);
        setError(err.message);
      }
    }, []); // eslint-disable-line

    usePolling(refresh, STATE_POLL_MS);
    usePolling(async () => {
      if (!state || state.mode === 'setup') return;
      const data = await api('/api/aircraft');
      setAircraft({ list: data.ac, ageMs: data.age_ms, receivedAt: Date.now() });
    }, AIRCRAFT_POLL_MS, [!!state]);

    useEffect(() => {
      const up = () => setOnline(true);
      const down = () => setOnline(false);
      window.addEventListener('online', up);
      window.addEventListener('offline', down);
      return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
    }, []);

    // Runways near the saved location.
    const locKey = state ? `${state.settings.lat},${state.settings.lon}` : '';
    useEffect(() => {
      if (!locKey) return;
      api('/api/runways').then(setRunways, () => setRunways(null));
    }, [locKey]);

    // The stored road file, for the preview.
    useEffect(() => {
      if (!state) return;
      const info = state.roads || {};
      const key = info.present ? `${info.created}:${info.bytes}` : '';
      if (key === roadsKey.current) return;
      roadsKey.current = key;
      if (!key) { setRoadsFile(null); return; }
      fetch('/api/roads').then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
        .then((buf) => setRoadsFile(Roads.parseRoadFile(buf)))
        .catch(() => { setRoadsFile(null); roadsKey.current = ''; });
    }, [state]);

    const change = useCallback((patch, persist = true) => {
      lastEdit.current = Date.now();
      setSettings((s) => merge(s, patch));
      sender(patch, persist);
    }, [sender]);

    if (!state || !settings) {
      return html`<div class="boot">${error
        ? html`<div class="card"><h2>Can't reach the radar</h2><p class="muted">${error}. Retrying…</p></div>`
        : html`<div class="spinner big" aria-label="Loading"></div>`}</div>`;
    }

    const range = state.ranges[settings.range] || state.ranges[0];
    const previewOpts = {
      ready: true,
      lat: settings.lat, lon: settings.lon,
      outerKm: range.outer_km, ringLabel: range.label,
      rotation: settings.rotation,
      showRunways: settings.runways, runways,
      roads: roadsFile, roadStyle: settings.roads,
      aircraft,
    };
    const setRotation = (deg, persist) => change({ rotation: deg }, persist);
    const s = state.status || {};

    return html`
      <header class="top">
        <div class="brand">
          <svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" stroke-width="2"/>
            <circle cx="16" cy="16" r="8" fill="none" stroke="currentColor" stroke-width="1.5" opacity=".6"/>
            <path d="M16 16 L16 2 A14 14 0 0 1 28.1 9 Z" fill="currentColor" opacity=".35"/><circle cx="16" cy="16" r="2" fill="currentColor"/></svg>
          <div><h1>Plane Radar</h1><span class="muted small">${state.version}</span></div>
        </div>
        <div class=${`pill ${failures > 1 ? 'bad' : 'good'}`}>
          <i></i>${failures > 1 ? 'Offline' : `${s.aircraft ?? 0} aircraft`}
        </div>
      </header>
      ${failures > 1 && html`<div class="banner bad">Lost contact with the radar (${error}). Retrying…</div>`}
      ${state.mode === 'setup' && html`<div class="banner">You're on the radar's setup network. Map search and road downloads need internet:
        <a href="/">finish Wi-Fi setup</a>, then open <strong>http://plane-radar.local</strong> from your home network.</div>`}
      <main class="layout">
        <div class="col-preview">
          <${Card} id="preview" icon="radar" title="Live preview" subtitle="Drag the map to turn it to match the way the radar faces.">
            <${RadarPreview} opts=${previewOpts} onRotate=${(d) => setRotation(d, false)} onRotateEnd=${(d) => setRotation(d, true)} />
            <${OrientationControls} rotation=${settings.rotation} setRotation=${setRotation} />
          </${Card}>
        </div>
        <div class="col-settings">
          <${Card} id="display" icon="display" title="Display">
            <${Field} label="Range" hint="Ring 3 distance. The BOOT button also cycles this.">
              <${Segmented} label="Range" value=${settings.range} onChange=${(v) => change({ range: v })}
                options=${state.ranges.map((r, i) => [i, r.label])} />
            </${Field}>
            <${Field} label="Distance units">
              <${Segmented} label="Distance units" value=${settings.miles} onChange=${(v) => change({ miles: v })}
                options=${[[false, 'Kilometres'], [true, 'Miles']]} />
            </${Field}>
            <${Switch} label="Airport runways" hint="Major airports from OurAirports."
              checked=${settings.runways} onChange=${(v) => change({ runways: v })} />
          </${Card}>
          <${LocationCard} settings=${settings} state=${state} online=${online} toast=${toast}
            onSave=${(p) => { change({ lat: p.lat, lon: p.lon }); toast('Location saved', 'ok'); }} />
          <${RoadsCard} settings=${settings} state=${state} online=${online} change=${change}
            refresh=${refresh} toast=${toast} roadsFile=${roadsFile} />
          <${DeviceCard} state=${state} toast=${toast} />
        </div>
      </main>
      <footer class="muted small">Plane Radar · aircraft data from <a href="https://adsb.fi" target="_blank" rel="noopener">adsb.fi</a> · map data © OpenStreetMap contributors</footer>
      <${Toasts} items=${toasts} dismiss=${(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
    `;
  }

  render(html`<${App} />`, document.getElementById('app'));
})();
