/* DepthVision laptop dashboard (v2.4-demo). Polls /api/geo/latest and shows the newest
 * phone + object measurement on a map, a north-up radar and a table. No values are invented:
 * missing GPS / north calibration is shown as "—" with the reason. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const G = window.DepthVisionGeoMath;
  const POLL_MS = 1500, COLORS = ['#e8790c', '#9b51e0', '#d4537e', '#1d9e75', '#c8372d', '#7a5c00', '#0c7bb3', '#5f5e5a'];
  let map = null, layer = null, didFit = false, lastData = null, tilesFailed = false;

  // SECURITY: labels come from telemetry that anyone with the tunnel URL can post. Always escape.
  const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const fmt = (v, d = 2, unit = '') => (Number.isFinite(v) ? v.toFixed(d) + unit : '—');
  const ago = ms => (ms < 1500 ? 'just now' : ms < 60000 ? `${Math.round(ms / 1000)} s ago` : `${Math.round(ms / 60000)} min ago`);
  function pill(id, text, state) { $('p' + id).textContent = text; const d = $('d' + id); if (d) d.className = 'dot ' + (state || ''); }

  function initMap() {
    if (!window.L) { $('mapNote').textContent = 'Map library did not load. Table and radar still work.'; return; }
    map = L.map('map', { maxZoom: 22, zoomControl: true }).setView([28.4595, 77.0266], 18);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 22, maxNativeZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    tiles.on('tileerror', () => { if (!tilesFailed) { tilesFailed = true; $('mapNote').textContent = 'Map tiles need internet on this laptop. Markers and distances are still correct.'; } });
    layer = L.layerGroup().addTo(map);
    $('fitBtn').addEventListener('click', () => fit(true));
  }

  function fit(force) {
    if (!map || !lastData?.phone?.lat) return;
    if (didFit && !force) return;
    const pts = [[lastData.phone.lat, lastData.phone.lon], ...lastData.objects.filter(o => Number.isFinite(o.lat)).map(o => [o.lat, o.lon])];
    const b = L.latLngBounds(pts);
    const acc = lastData.phone.accuracyM || 5;
    map.fitBounds(b.pad(0.2), { maxZoom: acc > 15 ? 20 : 22 });
    didFit = true;
  }

  function renderMap(d) {
    if (!map) return;
    layer.clearLayers();
    const p = d.phone;
    if (!Number.isFinite(p.lat)) return;
    const pll = [p.lat, p.lon];
    if (Number.isFinite(p.accuracyM)) L.circle(pll, { radius: p.accuracyM, color: '#1f6fd1', weight: 1, dashArray: '5 5', fillOpacity: 0.05 }).addTo(layer);
    if (Number.isFinite(d.headingDeg) && G) {
      const tip = G.offsetLatLon(p.lat, p.lon, 6 * Math.sin(d.headingDeg * Math.PI / 180), 6 * Math.cos(d.headingDeg * Math.PI / 180));
      L.polyline([pll, [tip.lat, tip.lon]], { color: '#1f6fd1', weight: 2, opacity: 0.6 }).addTo(layer);
    }
    d.objects.forEach((o, i) => {
      if (!Number.isFinite(o.lat)) return;
      const c = COLORS[i % COLORS.length], oll = [o.lat, o.lon];
      L.polyline([pll, oll], { color: c, weight: 2, dashArray: '4 4' }).addTo(layer);
      L.circleMarker(oll, { radius: 7, color: '#fff', weight: 2, fillColor: c, fillOpacity: 1 }).addTo(layer)
        .bindTooltip(`${esc(o.label)} ${fmt(o.rangeMeters, 2, ' m')}`, { permanent: true, direction: ['right', 'bottom', 'top', 'left'][i % 4], offset: [[10, 0], [0, 10], [0, -10], [-10, 0]][i % 4] });
    });
    L.circleMarker(pll, { radius: 8, color: '#fff', weight: 2, fillColor: '#1f6fd1', fillOpacity: 1 }).addTo(layer)
      .bindTooltip('Phone (reference)', { direction: 'left', offset: [-8, 0] });
    fit(false);
  }

  function renderRadar(d) {
    const svg = $('radar'), cx = 160, cy = 160, R = 100;
    const objs = d.objects.filter(o => Number.isFinite(o.eastMeters) && Number.isFinite(o.northMeters));
    const maxG = Math.max(1, ...objs.map(o => o.groundMeters || 0));
    const scaleM = [0.5, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20].find(s => s >= maxG * 1.15) || Math.ceil(maxG);
    const k = R / scaleM;
    let h = `<rect width="320" height="320" fill="#fff"/>`;
    for (const f of [1, 0.5]) h += `<circle cx="${cx}" cy="${cy}" r="${R * f}" fill="none" stroke="#e3e5e8"/><text x="${cx + 4}" y="${cy - R * f + 13}" font-size="11" fill="#66707a">${+(scaleM * f).toFixed(2)} m</text>`;
    h += `<line x1="${cx}" y1="${cy - R}" x2="${cx}" y2="${cy + R}" stroke="#eef0f2"/><line x1="${cx - R}" y1="${cy}" x2="${cx + R}" y2="${cy}" stroke="#eef0f2"/>`;
    h += `<text x="${cx}" y="16" text-anchor="middle" font-size="12" font-weight="600" fill="#1d2228">N</text><text x="${cx + R - 8}" y="${cy - 5}" text-anchor="middle" font-size="11" fill="#66707a">E</text><text x="${cx - R + 8}" y="${cy - 5}" text-anchor="middle" font-size="11" fill="#66707a">W</text><text x="${cx}" y="${cy + R + 18}" text-anchor="middle" font-size="11" fill="#66707a">S</text>`;
    if (Number.isFinite(d.headingDeg)) {
      const a = d.headingDeg * Math.PI / 180, s = 22 * Math.PI / 180;
      const pt = (ang, r) => `${cx + r * Math.sin(ang)},${cy - r * Math.cos(ang)}`;
      h += `<path d="M${cx},${cy} L${pt(a - s, R)} A${R},${R} 0 0 1 ${pt(a + s, R)} Z" fill="#1f6fd1" fill-opacity="0.08" stroke="#1f6fd1" stroke-opacity="0.3"/>`;
    }
    const pts = objs.map(o => ({ o, i: d.objects.indexOf(o), x: cx + o.eastMeters * k, y: cy - o.northMeters * k }));
    for (const p of pts) h += `<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" stroke="${COLORS[p.i % COLORS.length]}" stroke-dasharray="3 3"/>`;
    // Labels sit outside the radar edge on the object's side, stacked so they never overlap.
    const placed = { L: [], R: [] };
    for (const p of [...pts].sort((a, b) => a.y - b.y)) {
      const side = p.x >= cx ? 'R' : 'L', lx = side === 'R' ? cx + R + 10 : cx - R - 10;
      let ly = Math.max(28, Math.min(300, p.y));
      for (const y of placed[side]) if (Math.abs(ly - y) < 30) ly = y + 30;
      placed[side].push(ly);
      const c = COLORS[p.i % COLORS.length], anchor = side === 'R' ? 'start' : 'end';
      h += `<line x1="${p.x}" y1="${p.y}" x2="${side === 'R' ? lx - 3 : lx + 3}" y2="${ly}" stroke="#c4c9ce" stroke-width="0.8"/>`;
      h += `<text x="${lx}" y="${ly - 3}" text-anchor="${anchor}" font-size="12" font-weight="600" fill="${c}">${esc(p.o.label)}</text><text x="${lx}" y="${ly + 11}" text-anchor="${anchor}" font-size="11" fill="#66707a">${fmt(p.o.groundMeters, 2, ' m')}</text>`;
    }
    for (const p of pts) h += `<circle cx="${p.x}" cy="${p.y}" r="6" fill="${COLORS[p.i % COLORS.length]}" stroke="#fff" stroke-width="2"/>`;
    h += `<circle cx="${cx}" cy="${cy}" r="7" fill="#1f6fd1" stroke="#fff" stroke-width="2"/>`;
    if (!objs.length) h += `<text x="${cx}" y="${cy + 30}" text-anchor="middle" font-size="12" fill="#b7791f">${d.objects.length ? 'Waiting for North calibration' : 'No objects yet'}</text>`;
    svg.innerHTML = h;
  }

  function renderTable(d) {
    const tb = $('rows'); tb.replaceChildren();
    $('empty').hidden = d.objects.length > 0;
    d.objects.forEach((o, i) => {
      const tr = document.createElement('tr');
      const dir = Number.isFinite(o.bearingDeg) ? `${G.compassName(o.bearingDeg)} ${o.bearingDeg.toFixed(0)}°` : '—';
      const status = !o.hasDepth ? ['wait', 'waiting for depth'] : !Number.isFinite(o.lat) ? ['wait', Number.isFinite(d.phone.lat) ? 'North calibrating' : 'GPS waiting'] : ['ok', 'live'];
      const cells = [`<span style="color:${COLORS[i % COLORS.length]}">●</span> ${esc(o.label)}`, fmt(o.rangeMeters, 2, ' m'), fmt(o.groundMeters, 2, ' m'),
        fmt(o.heightMeters, 2, ' m'), dir, fmt(o.lat, 7), fmt(o.lon, 7), fmt(o.uncertaintyM, 1), `<span class="tag ${status[0]}">${status[1]}</span>`];
      cells.forEach((c, j) => { const td = document.createElement('td'); if (j > 0 && j < 8) td.className = 'num'; td.innerHTML = c; tr.appendChild(td); });
      tb.appendChild(tr);
    });
  }

  function render(d) {
    if (!d.available) { pill('Phone', 'no data yet', 'bad'); renderRadar({ objects: [] }); renderTable({ objects: [], phone: {} }); return; }
    lastData = d;
    pill('Phone', d.live ? 'live' : `last seen ${ago(d.ageMs)}`, d.live ? 'ok' : 'warn');
    pill('Gps', Number.isFinite(d.phone.accuracyM) ? `±${Math.round(d.phone.accuracyM)} m` : 'waiting', !Number.isFinite(d.phone.accuracyM) ? 'bad' : d.phone.accuracyM <= 10 ? 'ok' : 'warn');
    pill('North', Number.isFinite(d.northOffsetDeg) ? `calibrated ±${Math.round(d.northSpreadDeg)}°` : 'calibrating', Number.isFinite(d.northOffsetDeg) ? (d.northSpreadDeg <= 10 ? 'ok' : 'warn') : 'bad');
    pill('Grav', Number.isFinite(d.gravityCheckDeg) ? `${Math.abs(d.gravityCheckDeg).toFixed(1)}° diff` : '—', Number.isFinite(d.gravityCheckDeg) ? (Math.abs(d.gravityCheckDeg) < 10 ? 'ok' : 'bad') : '');
    $('pVer').textContent = d.appVersion || '—';
    $('mLat').textContent = fmt(d.phone.lat, 7); $('mLon').textContent = fmt(d.phone.lon, 7);
    $('mHead').textContent = Number.isFinite(d.headingDeg) ? `${G.compassName(d.headingDeg)} ${d.headingDeg.toFixed(0)}°` : '—';
    $('mObj').textContent = `${d.objects.filter(o => o.hasDepth).length} / ${d.objects.length}`;
    $('tableNote').textContent = `Updated ${ago(d.ageMs)} · session ${String(d.sessionId || '').slice(0, 8)}`;
    renderMap(d); renderRadar(d); renderTable(d);
  }

  async function poll() {
    try { const r = await fetch('/api/geo/latest', { cache: 'no-store' }); render(await r.json()); }
    catch (_) { pill('Phone', 'server offline', 'bad'); }
  }
  initMap(); poll(); setInterval(poll, POLL_MS);
  window.__dvDashboard = { render };
})();
