'use strict';

/* =========================================================
   Trip Log: business / private mileage tracker (PWA)
   All data lives in localStorage on the phone.
   ========================================================= */

const STORE_KEY = 'triplog.v1';
const KM_PER_MI = 1.609344;
const MAX_ACCURACY_M = 50;     // ignore fixes worse than this
const MAX_SPEED_MS = 70;       // ~250 km/h, anything faster is a GPS glitch
const GAP_MS = 60 * 1000;      // no fix for this long = tracking gap (e.g. app in background)
const MIN_ROUTE_GAP_M = 300;   // shorter gaps aren't worth a road-distance lookup

/* ---------------- State ---------------- */

const defaultState = () => ({
  profile: null,               // { name, email }
  permsDone: false,
  setup: null,                 // { units: 'km'|'mi', odometerKm }
  trips: [],
  active: null,
  reportUrl: '',               // Google Apps Script web app address (daily email)
  deletedIds: [],              // deletions waiting to reach the script
  lastSync: null,
});

let state = load();
function load() {
  try { return Object.assign(defaultState(), JSON.parse(localStorage.getItem(STORE_KEY)) || {}); }
  catch { return defaultState(); }
}
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }

/* ---------------- Helpers ---------------- */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const units = () => (state.setup && state.setup.units) || 'km';
const kmToUnit = km => units() === 'mi' ? km / KM_PER_MI : km;
const unitToKm = v => units() === 'mi' ? v * KM_PER_MI : v;
const fmtDist = (km, d = 1) => kmToUnit(km).toFixed(d);
const fmtOdo = km => Math.round(kmToUnit(km)).toLocaleString() + ' ' + units();
const pad = n => String(n).padStart(2, '0');
const fmtDuration = ms => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
};
const localDate = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localTime = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function haversineM(a, b) {
  const R = 6371008.8, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------------- Navigation ---------------- */

let current = null;
function show(name) {
  $$('.screen').forEach(s => { s.hidden = s.id !== 'screen-' + name; });
  current = name;
  if (name === 'main') renderMain();
  if (name === 'history') renderHistory();
  if (name === 'settings') fillSettings();
  if (name === 'confirm') refreshPerms();
  if (name === 'register') {
    $('#install-hint').hidden = isStandalone();
    if (state.profile) { $('#form-register').name.value = state.profile.name; $('#form-register').email.value = state.profile.email; }
  }
}
function route() {
  if (!state.profile) return show('register');
  if (!state.permsDone) return show('confirm');
  if (!state.setup) return show('setup');
  show('main');
}
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/* ---------------- Keep screen awake ---------------- */

let wakeLock = null;
let wakeSupported = 'wakeLock' in navigator;
async function keepAwake() {
  if (!wakeSupported) { setWakePill(); return false; }
  if (document.visibilityState !== 'visible') return false;
  if (wakeLock && !wakeLock.released) return true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', setWakePill);
    setWakePill();
    return true;
  } catch (e) {
    setWakePill();
    return false;
  }
}
function setWakePill() {
  const p = $('#wake-pill');
  const on = wakeLock && !wakeLock.released;
  p.className = 'pill ' + (on ? 'ok' : wakeSupported ? 'warn' : 'bad');
  p.querySelector('b').textContent = on ? 'Screen on' : wakeSupported ? 'Tap to keep on' : 'Auto-Lock: set Never';
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    keepAwake();
    if (state.setup) startWatch();
  }
});
// Safari may need a user gesture: retry on any touch.
document.addEventListener('pointerdown', () => { if (state.setup) keepAwake(); }, { passive: true });

/* ---------------- GPS ---------------- */

let watchId = null;
let lastFix = null;          // most recent fix (any accuracy)
function startWatch() {
  if (watchId !== null || !('geolocation' in navigator)) return;
  watchId = navigator.geolocation.watchPosition(onFix, onFixError, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 30000,
  });
}
function onFixError(err) {
  const p = $('#gps-pill');
  p.className = 'pill bad';
  p.querySelector('b').textContent = err.code === 1 ? 'GPS denied' : 'No GPS';
  if (err.code === 1) toast('Location is off. Enable it in Settings → Privacy → Location Services → Safari Websites.', 6000);
}
function onFix(pos) {
  const c = pos.coords;
  lastFix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, t: pos.timestamp || Date.now() };
  const p = $('#gps-pill');
  p.className = 'pill ' + (c.accuracy <= MAX_ACCURACY_M ? 'ok' : 'warn');
  p.querySelector('b').textContent = `GPS ±${Math.round(c.accuracy)} m`;
  if (state.active) accumulate(lastFix);
}

function accumulate(fix, final = false) {
  const a = state.active;
  // The stopping fix may come straight after waking up, before the GPS has settled.
  if (fix.acc > (final ? 150 : MAX_ACCURACY_M)) return;
  if (!a.last) { a.last = fix; save(); return; }
  const d = haversineM(a.last, fix);
  const dt = Math.max(1, (fix.t - a.last.t) / 1000);
  // Ignore jitter while standing still: wait until we've moved past the error radius.
  if (d < Math.max(10, fix.acc, a.last.acc)) return;
  if (d / dt > MAX_SPEED_MS) return;
  if (fix.t - a.last.t > GAP_MS) {
    // No GPS while the app was in the background (or no signal). Count the straight
    // line for now; resolveGaps() swaps in the driving distance when it can.
    a.gaps = (a.gaps || 0) + 1;
    (a.gapSegs = a.gapSegs || []).push({
      from: { lat: a.last.lat, lon: a.last.lon }, to: { lat: fix.lat, lon: fix.lon },
      straightM: d, roadM: d < MIN_ROUTE_GAP_M ? d : null,
    });
    setTimeout(resolveGaps, 0);
  }
  a.distanceM += d;
  a.last = fix;
  save();
  renderLive();
}

/* ---------------- Road distance for gaps ---------------- */

async function roadDistanceM(from, to) {
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=false`);
  if (!r.ok) throw new Error('route ' + r.status);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes || !j.routes.length) return null;
  return j.routes[0].distance;
}

const gapNote = t => {
  if (!t.gaps) return '';
  const pending = (t.gapSegs || []).some(g => g.roadM == null);
  return `${t.gaps} GPS gap(s): ` + (pending ? 'straight line for now, road distance pending' : 'road distance estimated');
};

let resolvingGaps = false;
async function resolveGaps() {
  if (resolvingGaps || !navigator.onLine) return;
  resolvingGaps = true;
  let addedKm = 0;
  try {
    const owners = [state.active, ...state.trips].filter(o => o && o.gapSegs && o.gapSegs.some(g => g.roadM == null));
    for (const owner of owners) {
      for (const seg of owner.gapSegs.filter(g => g.roadM == null)) {
        let road;
        try { road = await roadDistanceM(seg.from, seg.to); } catch { return; }   // offline or service down: retry later
        // Unusable or implausible route: keep the straight line.
        const ok = road != null && road <= seg.straightM * 3 + 5000;
        seg.roadM = ok ? Math.max(road, seg.straightM) : seg.straightM;
        const extraKm = (seg.roadM - seg.straightM) / 1000;
        // The trip may have been stopped while we waited: credit whichever object holds the gap now.
        if (state.active && state.active.gapSegs && state.active.gapSegs.includes(seg)) {
          state.active.distanceM += extraKm * 1000;
        } else {
          const t = state.trips.find(x => x.gapSegs && x.gapSegs.includes(seg));
          if (t) {
            t.distanceKm += extraKm; t.endOdoKm += extraKm;
            state.setup.odometerKm += extraKm;
            touch(t);
          }
        }
        addedKm += extraKm;
        save();
        await sleep(1100);   // the public routing server asks for at most 1 request per second
      }
    }
  } finally {
    resolvingGaps = false;
    if (addedKm > 0.05) toast(`Added ${fmtDist(addedKm)} ${units()} driven while Trip Log was in the background`, 5000);
    if (current === 'main') renderMain();
    if (current === 'history') renderHistory();
    syncPending();
  }
}
window.addEventListener('online', resolveGaps);

function getFix(timeoutMs = 15000) {
  // Use a fresh watch fix if we have one, otherwise ask the GPS.
  if (lastFix && Date.now() - lastFix.t < 20000 && lastFix.acc <= 100) return Promise.resolve(lastFix);
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp || Date.now() }),
      e => lastFix ? resolve(lastFix) : reject(e),
      { enableHighAccuracy: true, maximumAge: 10000, timeout: timeoutMs });
  });
}

/* ---------------- Nearest town (reverse geocoding) ---------------- */

async function nearestTown(lat, lon) {
  const lang = (navigator.language || 'en').split('-')[0];
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=12&lat=${lat}&lon=${lon}&accept-language=${lang}`);
    if (r.ok) {
      const j = await r.json(), a = j.address || {};
      const town = a.city || a.town || a.village || a.hamlet || a.suburb || a.municipality || a.county;
      if (town) return town;
    }
  } catch {}
  try {
    const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=${lang}`);
    if (r.ok) {
      const j = await r.json();
      const town = j.city || j.locality || j.principalSubdivision;
      if (town) return town;
    }
  } catch {}
  return null;
}

// Fill in any town names that couldn't be looked up (e.g. no signal at the time).
let resolving = false;
async function resolvePendingPlaces() {
  if (resolving || !navigator.onLine) return;
  resolving = true;
  try {
    for (const t of state.trips) {
      if (!t.startPlace && t.startLat != null) { t.startPlace = await nearestTown(t.startLat, t.startLon); if (t.startPlace) touch(t); save(); await sleep(1100); }
      if (!t.endPlace && t.endLat != null) { t.endPlace = await nearestTown(t.endLat, t.endLon); if (t.endPlace) touch(t); save(); await sleep(1100); }
    }
    const a = state.active;
    if (a && !a.startPlace && a.startLat != null) { a.startPlace = await nearestTown(a.startLat, a.startLon); save(); renderLive(); }
  } finally { resolving = false; }
  if (current === 'history') renderHistory();
  syncPending();
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
window.addEventListener('online', resolvePendingPlaces);

/* ---------------- Trips ---------------- */

let busy = false;
async function startTrip(type) {
  if (state.active || busy) return;
  busy = true; renderMain();
  try {
    startWatch();
    const fix = await getFix();
    state.active = {
      id: uid(), type,
      startTime: Date.now(),
      startLat: fix.lat, startLon: fix.lon, startPlace: null,
      startOdoKm: state.setup.odometerKm,
      distanceM: 0, gaps: 0,
      last: fix.acc <= MAX_ACCURACY_M ? fix : null,
    };
    save();
    keepAwake();
    if (navigator.vibrate) navigator.vibrate(30);
    const id = state.active.id;
    nearestTown(fix.lat, fix.lon).then(place => {
      if (state.active && state.active.id === id && place) { state.active.startPlace = place; save(); renderLive(); }
    });
  } catch (e) {
    toast('Could not get a GPS position. Check that Location is allowed and try again.', 5000);
  } finally { busy = false; renderMain(); }
}

async function stopTrip(type) {
  const a = state.active;
  if (!a || a.type !== type || busy) return;
  busy = true; renderMain();
  let fix;
  try { fix = await getFix(8000); accumulate(fix, true); } catch { fix = a.last || { lat: a.startLat, lon: a.startLon }; }
  const distanceKm = a.distanceM / 1000;
  const trip = {
    id: a.id, type: a.type,
    startTime: a.startTime, endTime: Date.now(),
    startLat: a.startLat, startLon: a.startLon, startPlace: a.startPlace,
    endLat: fix.lat, endLon: fix.lon, endPlace: null,
    distanceKm,
    startOdoKm: a.startOdoKm, endOdoKm: a.startOdoKm + distanceKm,
    gaps: a.gaps || 0,
    gapSegs: a.gapSegs || [],
    rev: 1,
  };
  state.trips.unshift(trip);
  state.setup.odometerKm = trip.endOdoKm;
  state.active = null;
  save();
  busy = false;
  renderMain();
  toast(`${cap(type)} trip saved: ${fmtDist(distanceKm)} ${units()}`);
  trip.endPlace = await nearestTown(fix.lat, fix.lon);
  if (!trip.startPlace) trip.startPlace = await nearestTown(trip.startLat, trip.startLon);
  touch(trip);
  save();
  renderMain();
  if (trip.gapSegs.some(g => g.roadM == null)) resolveGaps(); else syncPending();
}

/* ---------------- Rendering: main ---------------- */

let tick;
function renderMain() {
  $('#odo-value').textContent = state.setup ? fmtOdo(state.setup.odometerKm) : '—';
  const a = state.active;
  $$('.trip-card').forEach(card => {
    const type = card.dataset.type;
    const isActive = a && a.type === type;
    card.classList.toggle('active', !!isActive);
    card.classList.toggle('locked', !!a && !isActive);
    $('.card-state', card).textContent = isActive ? '● Recording' : (a ? 'Other trip running' : 'Ready');
    $('.btn-start', card).disabled = !!a || busy;
    $('.btn-stop', card).disabled = !isActive || busy;
    $('.big-distance .u', card).textContent = units();
    const last = state.trips.find(t => t.type === type);
    $('.idle-line', card).textContent = last
      ? `Last: ${last.startPlace || '…'} → ${last.endPlace || '…'} · ${fmtDist(last.distanceKm)} ${units()}`
      : `No ${type} trips yet`;
  });
  renderLive();
  clearInterval(tick);
  if (a) tick = setInterval(renderLive, 1000);
}
function renderLive() {
  const a = state.active;
  if (!a || current !== 'main') return;
  const card = $(`.trip-card[data-type="${a.type}"]`);
  $('.big-distance .num', card).textContent = fmtDist(a.distanceM / 1000, a.distanceM < 100000 ? 1 : 0);
  $('.timer', card).textContent = fmtDuration(Date.now() - a.startTime);
  $('.from', card).textContent = a.startPlace ? `from ${a.startPlace}` : 'finding town…';
}

/* ---------------- Rendering: history ---------------- */

function filteredTrips() {
  const type = $('#type-filter input:checked').value;
  const from = $('#f-from').value, to = $('#f-to').value;
  return state.trips.filter(t =>
    (type === 'all' || t.type === type) &&
    (!from || localDate(t.startTime) >= from) &&
    (!to || localDate(t.startTime) <= to));
}
function renderHistory() {
  const list = filteredTrips();
  const sum = ty => list.filter(t => !ty || t.type === ty).reduce((s, t) => s + t.distanceKm, 0);
  const tot = km => fmtDist(km, kmToUnit(km) < 1000 ? 1 : 0);
  $('#totals').innerHTML = `
    <div class="total"><span>Total</span><strong>${tot(sum())}</strong> ${units()}</div>
    <div class="total biz"><span>Business</span><strong>${tot(sum('business'))}</strong> ${units()}</div>
    <div class="total pri"><span>Private</span><strong>${tot(sum('private'))}</strong> ${units()}</div>`;
  $('#trip-empty').hidden = list.length > 0;
  $('#trip-list').innerHTML = list.map(t => `
    <li class="trip-item ${t.type}" data-id="${t.id}">
      <span class="trip-dot"></span>
      <div class="trip-main">
        <span class="trip-route">${esc(t.startPlace || '…')} → ${esc(t.endPlace || '…')}</span>
        <span class="trip-sub">${new Date(t.startTime).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · ${localTime(t.startTime)}–${localTime(t.endTime)}</span>
      </div>
      <span class="trip-dist">${fmtDist(t.distanceKm)} ${units()}</span>
    </li>`).join('');
}

let sheetTrip = null;
function openSheet(id) {
  const t = state.trips.find(x => x.id === id);
  if (!t) return;
  sheetTrip = t;
  $('#sheet-body').innerHTML = `
    <div class="detail-head"><span class="badge ${t.type}">${cap(t.type)}</span><strong>${new Date(t.startTime).toLocaleDateString(undefined, { dateStyle: 'full' })}</strong></div>
    <dl class="detail-grid">
      <dt>From</dt><dd>${esc(t.startPlace || 'Unknown')}</dd>
      <dt>To</dt><dd>${esc(t.endPlace || 'Unknown')}</dd>
      <dt>Start</dt><dd>${localTime(t.startTime)}</dd>
      <dt>End</dt><dd>${localTime(t.endTime)}</dd>
      <dt>Duration</dt><dd>${fmtDuration(t.endTime - t.startTime)}</dd>
      <dt>Distance</dt><dd>${fmtDist(t.distanceKm)} ${units()}</dd>
      <dt>Odometer</dt><dd>${fmtOdo(t.startOdoKm)} → ${fmtOdo(t.endOdoKm)}</dd>
      ${t.gaps ? `<dt>GPS gaps</dt><dd>${t.gaps} · ${(t.gapSegs || []).some(g => g.roadM == null) ? 'road distance pending' : 'road distance added'}</dd>` : ''}
      ${state.reportUrl ? `<dt>Daily email</dt><dd>${needsSync(t) ? 'Waiting to sync' : 'Synced'}</dd>` : ''}
    </dl>`;
  $('[data-action="toggle-type"]').textContent = `Make ${t.type === 'business' ? 'private' : 'business'}`;
  $('#sheet').hidden = false;
}
const closeSheet = () => { $('#sheet').hidden = true; sheetTrip = null; };

/* ---------------- Daily email: sync trips to Google Apps Script ---------------- */

// A trip needs sending when its revision is newer than the one last sent.
const touch = t => { t.rev = (t.rev || 0) + 1; };
const needsSync = t => (t.rev || 0) !== (t.syncedRev || 0) || t.syncedRev === undefined;
const pendingCount = () => state.reportUrl ? state.trips.filter(needsSync).length + state.deletedIds.length : 0;

function tripPayload(t) {
  const f5 = v => v == null ? '' : v.toFixed(5);
  return {
    id: t.id, type: cap(t.type),
    date: localDate(t.startTime), startTime: localTime(t.startTime), endTime: localTime(t.endTime),
    durationMin: Math.round((t.endTime - t.startTime) / 60000),
    startPlace: t.startPlace || '', endPlace: t.endPlace || '',
    distance: fmtDist(t.distanceKm, 2), units: units(),
    startOdometer: kmToUnit(t.startOdoKm).toFixed(1), endOdometer: kmToUnit(t.endOdoKm).toFixed(1),
    startLat: f5(t.startLat), startLon: f5(t.startLon), endLat: f5(t.endLat), endLon: f5(t.endLon),
    driver: state.profile.name, email: state.profile.email,
    notes: gapNote(t),
  };
}

async function postToScript(body, url = state.reportUrl) {
  // text/plain keeps this a "simple" request, which Apps Script accepts cross-origin.
  const r = await fetch(url, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...body, email: state.profile.email }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Script error');
  return j;
}

let syncing = false;
async function syncPending() {
  if (syncing || !state.reportUrl || !navigator.onLine) return;
  syncing = true;
  try {
    while (state.deletedIds.length) {
      await postToScript({ action: 'delete', id: state.deletedIds[0] });
      state.deletedIds.shift(); save();
    }
    for (const t of state.trips.filter(needsSync)) {
      const rev = t.rev || 0;
      await postToScript({ action: 'upsert', trip: tripPayload(t) });
      t.syncedRev = rev;      // a change made meanwhile bumps rev and is sent next time
      save();
    }
    state.lastSync = Date.now(); save();
  } catch (e) {
    // Offline or script unreachable: everything stays queued for the next attempt.
  } finally {
    syncing = false;
    if (current === 'settings') renderSyncStatus();
  }
}
window.addEventListener('online', syncPending);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncPending(); });
setInterval(syncPending, 60000);

function renderSyncStatus() {
  const el = $('#sync-status');
  if (!state.reportUrl) { el.textContent = 'Off. Add your Google script address to turn on the daily email.'; return; }
  const n = pendingCount();
  const last = state.lastSync ? new Date(state.lastSync).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'never';
  el.textContent = n ? `${n} change(s) waiting to sync · last sync ${last}` : `On · all trips synced · last sync ${last}`;
}

/* ---------------- CSV export ---------------- */

function buildCsv(trips) {
  const u = units();
  const head = ['Type', 'Date', 'Start time', 'End time', 'Duration (min)', 'Start location', 'End location',
    `Distance (${u})`, `Start odometer (${u})`, `End odometer (${u})`,
    'Start latitude', 'Start longitude', 'End latitude', 'End longitude', 'Driver', 'Email', 'Notes'];
  const q = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [...trips].sort((a, b) => a.startTime - b.startTime).map(t => [
    cap(t.type), localDate(t.startTime), localTime(t.startTime), localTime(t.endTime),
    Math.round((t.endTime - t.startTime) / 60000),
    t.startPlace || '', t.endPlace || '',
    fmtDist(t.distanceKm, 2), kmToUnit(t.startOdoKm).toFixed(1), kmToUnit(t.endOdoKm).toFixed(1),
    t.startLat?.toFixed(5), t.startLon?.toFixed(5), t.endLat?.toFixed(5), t.endLon?.toFixed(5),
    state.profile.name, state.profile.email,
    gapNote(t),
  ]);
  return '\ufeff' + [head, ...rows].map(r => r.map(q).join(',')).join('\r\n');
}

async function exportCsv() {
  const trips = filteredTrips();
  if (!trips.length) return toast('No trips to export for this filter.');
  const csv = buildCsv(trips);
  const name = `trips-${localDate(Date.now())}.csv`;
  const file = new File([csv], name, { type: 'text/csv' });
  // iOS share sheet: Save to Files, Mail, AirDrop, Messages…
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Trip log', text: `Trip log for ${state.profile.name}` });
      return;
    } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------------- Onboarding ---------------- */

const perm = { gps: false, wake: null, storage: null };
function setPerm(id, ok, label) {
  const el = $('#perm-' + id);
  el.classList.toggle('ok', ok === true);
  el.classList.toggle('bad', ok === false);
  $('.btn-chip', el).textContent = label;
}
async function refreshPerms() {
  if (navigator.permissions) {
    try {
      const p = await navigator.permissions.query({ name: 'geolocation' });
      if (p.state === 'granted') { perm.gps = true; setPerm('gps', true, 'Allowed'); }
    } catch {}
  }
  if (!wakeSupported) { perm.wake = false; setPerm('wake', false, 'Not available'); $('#wake-fallback').hidden = false; }
  $('#btn-confirm-next').disabled = !perm.gps;
}

$('#form-register').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  state.profile = { name: f.name.value.trim(), email: f.email.value.trim() };
  save(); route();
});

function setUnitLabels(form) {
  const u = form.querySelector('input[name=units]:checked').value;
  $$('.unit-label', form).forEach(el => { el.textContent = u; });
}
$$('#form-setup input[name=units], #form-settings input[name=units]').forEach(r =>
  r.addEventListener('change', e => setUnitLabels(e.target.form)));

$('#form-setup').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, u = f.querySelector('input[name=units]:checked').value;
  const val = parseFloat(f.odometer.value) || 0;
  state.setup = { units: u, odometerKm: u === 'mi' ? val * KM_PER_MI : val };
  save();
  startWatch(); keepAwake();
  route();
});

function fillSettings() {
  const f = $('#form-settings');
  f.name.value = state.profile.name;
  f.email.value = state.profile.email;
  f.querySelector(`input[name=units][value=${units()}]`).checked = true;
  f.odometer.value = kmToUnit(state.setup.odometerKm).toFixed(1);
  f.reportUrl.value = state.reportUrl || '';
  setUnitLabels(f);
  renderSyncStatus();
}
const validScriptUrl = u => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec\/?$/.test(u);
$('#form-settings').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, u = f.querySelector('input[name=units]:checked').value;
  const val = parseFloat(f.odometer.value) || 0;
  state.profile = { name: f.name.value.trim(), email: f.email.value.trim() };
  state.setup.units = u;
  state.setup.odometerKm = u === 'mi' ? val * KM_PER_MI : val;
  const url = f.reportUrl.value.trim();
  if (url && !validScriptUrl(url)) {
    return toast('That address doesn\'t look right. It should start with https://script.google.com/macros/s/ and end with /exec', 6000);
  }
  if (url && !state.reportUrl) {
    // Turning it on: send today's trips; older trips stay on the phone only.
    const today = localDate(Date.now());
    state.trips.forEach(t => { if (localDate(t.startTime) === today) { t.syncedRev = undefined; } else { t.syncedRev = t.rev || 0; } });
    state.deletedIds = [];
  }
  state.reportUrl = url;
  save();
  syncPending();
  toast('Saved');
  show('main');
});

/* ---------------- Actions ---------------- */

document.addEventListener('click', async e => {
  const item = e.target.closest('.trip-item');
  if (item) return openSheet(item.dataset.id);
  if (e.target.closest('#wake-pill')) return keepAwake();
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  switch (btn.dataset.action) {
    case 'start': return startTrip(btn.dataset.type);
    case 'stop': return stopTrip(btn.dataset.type);
    case 'open-history': return show('history');
    case 'open-settings': return show('settings');
    case 'back': return show('main');
    case 'export': return exportCsv();
    case 'close-sheet': return closeSheet();
    case 'toggle-type':
      if (sheetTrip) { sheetTrip.type = sheetTrip.type === 'business' ? 'private' : 'business'; touch(sheetTrip); save(); openSheet(sheetTrip.id); renderHistory(); syncPending(); }
      return;
    case 'delete-trip':
      if (sheetTrip && confirm('Delete this trip? The odometer is not changed.')) {
        if (state.reportUrl && sheetTrip.syncedRev !== undefined) state.deletedIds.push(sheetTrip.id);
        state.trips = state.trips.filter(t => t !== sheetTrip); save(); closeSheet(); renderHistory(); syncPending();
      }
      return;
    case 'reset':
      if (confirm('Erase your profile and every trip on this phone? Export first if you need them.')) {
        localStorage.removeItem(STORE_KEY); location.reload();
      }
      return;
    case 'allow-gps':
      setPerm('gps', null, 'Asking…');
      navigator.geolocation.getCurrentPosition(
        () => { perm.gps = true; setPerm('gps', true, 'Allowed'); $('#btn-confirm-next').disabled = false; },
        err => { perm.gps = false; setPerm('gps', false, err.code === 1 ? 'Denied' : 'Retry');
          if (err.code === 1) toast('Location was denied. Allow it in Settings → Privacy → Location Services → Safari Websites, then retry.', 6000); },
        { enableHighAccuracy: true, timeout: 20000 });
      return;
    case 'allow-wake': {
      const ok = await keepAwake();
      perm.wake = ok;
      setPerm('wake', ok, ok ? 'Working' : 'Not available');
      $('#wake-fallback').hidden = ok;
      return;
    }
    case 'allow-storage': {
      let ok = false;
      try { ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch {}
      setPerm('storage', ok ? true : null, ok ? 'Allowed' : 'OK');
      return;
    }
    case 'test-report': {
      const url = $('#form-settings').reportUrl.value.trim();
      if (!validScriptUrl(url)) return toast('Paste the Web app URL from Google first. It ends with /exec', 5000);
      btn.disabled = true; btn.textContent = 'Testing…';
      try { await postToScript({ action: 'ping' }, url); toast('Connected to your Google script. Tap Save to turn it on.', 5000); }
      catch (e) { toast('Could not reach the script. Check the address and that access is set to "Anyone".', 6000); }
      finally { btn.disabled = false; btn.textContent = 'Test connection'; }
      return;
    }
    case 'confirm-next':
      state.permsDone = true; save(); route();
      return;
  }
});
$$('#type-filter input, #f-from, #f-to').forEach(el => el.addEventListener('change', renderHistory));
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

/* ---------------- Boot ---------------- */

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
setWakePill();
route();
if (state.setup) { startWatch(); keepAwake(); resolvePendingPlaces(); resolveGaps(); syncPending(); }
if (state.active) toast(`${cap(state.active.type)} trip still recording`);
