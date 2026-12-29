/* Drove · a mileage book that writes itself. Open it at a stop and the trip is logged.
   Everything stays on this device (localStorage). Addresses and road miles come from the free
   OpenStreetMap services; only map points are sent, nothing about the person.
   Languages: English and Central American Spanish (drove-es.js). Help, Show me tours and Guide me are below. */
'use strict';
(() => {
const DEMO = new URLSearchParams(location.search).has('demo');   // the phone on unfunded.ai/drove: made-up trips, nothing saved, no location
const KEY = 'drove.v1';
const NEAR = 120;            // metres: a stop this close to a saved place is that place
const ROUGH = 150;           // metres: a location rougher than this is not used to log a stop
const STILL = 400;           // metres: moving less than this from the last stop (same job site) is not a trip
const MIN_MILES = 0.3;       // shorter automatic trips are not logged
const RECHECK_MS = 90 * 1000;
const NIGHT_MS = 10 * 60 * 60 * 1000;
const DAY_MS = 86400000;
const GEO_URL = 'https://nominatim.openstreetmap.org/';
const ROUTE_URL = 'https://router.project-osrm.org/route/v1/driving/';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const app = $('#app');

/* ---------- the made-up week for the demo phone ---------- */
function demoState() {
  const P = [['h', '', '1418 Cedar Ave', 'Cedar Ave', '1418', 38.950, -95.250], ['o', 'Oak Hill HOA', '2140 Oak Hill Dr', 'Oak Hill Dr', '2140', 38.970, -95.270],
    ['o2', '', '2160 Oak Hill Dr', 'Oak Hill Dr', '2160', 38.9705, -95.2716], ['y', 'Supply yard', '7700 Supply Ln', 'Supply Ln', '7700', 38.980, -95.240],
    ['r', 'Rivera Bakery', '55 Main St', 'Main St', '55', 38.940, -95.230], ['m', 'Maple Street office', '300 Maple St', 'Maple St', '300', 38.950, -95.220],
    ['g', 'Gym', '100 Fit Way', 'Fit Way', '100', 38.952, -95.255]];
  const places = P.map(([id, name, addr, street, number, lat, lon]) => ({ id, name, addr, street, number, city: '', lat, lon }));
  const day = k => { const d = new Date(); d.setDate(d.getDate() - k); return d; };
  const p2 = n => String(n).padStart(2, '0'), ds = d => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  const today = new Date(), back = (today.getDay() + 6) % 7;   // days since Monday
  const T = [];
  const add = (k, time, f, t, mi, kind) => { if (k > 0 && k <= back) T.push({ id: 'd' + T.length, date: ds(day(k)), time, fromId: f, toId: t, miles: mi, kind: kind || null, why: '', auto: true }); };
  add(back, '07:40', 'h', 'o', 14.2); add(back, '11:05', 'o', 'y', 6.5); add(back, '16:30', 'y', 'h', 9.8);
  add(back - 1, '08:10', 'h', 'r', 9.0); add(back - 1, '15:45', 'r', 'h', 9.0);
  add(back - 2, '07:55', 'h', 'm', 12.4); add(back - 2, '12:30', 'm', 'g', 3.1, 'personal');
  add(back - 3, '08:05', 'h', 'o', 14.2); add(back - 3, '15:10', 'o', 'h', 14.2);
  const tday = ds(today);
  T.push({ id: 'd' + T.length, date: tday, time: '07:50', fromId: 'h', toId: 'm', miles: 12.4, kind: null, why: '', auto: true });
  T.push({ id: 'd' + T.length, date: tday, time: '09:05', fromId: 'm', toId: 'o', miles: 5.6, kind: null, why: '', auto: true });
  const pairs = {}; for (const t of T) pairs[[t.fromId, t.toId].sort().join('|')] = t.miles;
  const lang = new URLSearchParams(location.search).get('lang') === 'es' ? 'es' : 'en';
  return { v: 1, onboarded: true, langChosen: true, settings: { name: 'Sam Rivera', rate: '', homeId: 'h', weekendPersonal: false, showTime: false, mode: 'auto', lang, reportLang: null },
    places, trips: T, last: { placeId: 'o', t: new Date().toISOString() }, pairs, lastBackup: Date.now(), nudgeAfter: null };
}

/* ---------- storage ---------- */
const fresh = () => ({ v: 1, onboarded: false,
  settings: { name: '', rate: '', homeId: null, workId: null, weekendPersonal: false, showTime: false, mode: 'auto', lang: (navigator.language || '').toLowerCase().startsWith('es') ? 'es' : 'en', reportLang: null },
  places: [], trips: [], last: null, pairs: {}, lastBackup: null, nudgeAfter: null });
let S;
try { S = Object.assign(fresh(), DEMO ? demoState() : JSON.parse(localStorage.getItem(KEY) || 'null') || {}); } catch (e) { S = fresh(); }
// 20 Dec 2026: people on call drive on weekends too, so every trip now starts as Work. Switched once for those who set up before.
if (!DEMO && !S.allWork) { S.settings.weekendPersonal = false; S.allWork = true; if (S.onboarded) try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
// 27 Dec 2026: the report goes to the office, so it is in English unless the person picks Español on the Send report sheet.
// Before, it followed the app's language without anyone choosing that. Switched once for those who set up before.
if (!DEMO && !S.reportEnglish) { S.settings = Object.assign({}, S.settings, { reportLang: 'en' }); S.reportEnglish = true; if (S.onboarded) try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
S.settings = Object.assign(fresh().settings, S.settings || {});
const U = { startStep: null, status: null, weekOffset: 0, lastCheck: 0, busy: false };
const auto = () => S.settings.mode !== 'manual';
// on a phone, Drove belongs on the Home Screen: the browser keeps its own separate copy of the trips
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const onPhone = () => /iPhone|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const needInstall = () => !DEMO && !S.onboarded && onPhone() && !standalone();
let installPrompt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; });
addEventListener('appinstalled', () => toast(tr('Drove is on your Home Screen. Open it from there.')));
function clearUndo() { if (U.status && U.status.kind === 'logged') U.status = null; }
function save() { if (DEMO) return; try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast(tr('Drove could not save. Is this phone full?')); } }

/* ---------- words ---------- */
const ES = window.DROVE_ES || {};
const es = () => S.settings.lang === 'es';
function tr(s, v) { let out = es() && ES[s] ? ES[s] : s; if (v) for (const k in v) out = out.split('{' + k + '}').join(v[k]); return out; }
function trIn(lang, s, v) { const keep = S.settings.lang; S.settings.lang = lang; const out = tr(s, v); S.settings.lang = keep; return out; }
const DAYS = { en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], es: ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] };
const MONTHS = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] };
const L = () => es() ? 'es' : 'en';

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const id = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const hm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const toMin = t => { const [h, m] = (t || '12:00').split(':').map(Number); return h * 60 + m; };
const fromMin = n => { n = Math.max(0, Math.min(1439, Math.round(n))); return pad(Math.floor(n / 60)) + ':' + pad(n % 60); };
const niceTime = t => { if (!t) return ''; let [h, m] = t.split(':').map(Number); const pm = h >= 12; h = h % 12 || 12; return h + ':' + pad(m) + (es() ? (pm ? ' p. m.' : ' a. m.') : (pm ? ' pm' : ' am')); };
const miles = n => n == null ? '…' : (Math.round(n * 10) / 10).toString().replace(/\.0$/, '') + (es() ? ' millas' : ' mi');   // Spanish readers take 'mi' for 'my'
const money = n => '$' + n.toFixed(2);
function metres(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const place = pid => S.places.find(p => p.id === pid);
const pname = pid => { const p = place(pid); if (!p) return tr('Unknown place'); if (pid === S.settings.homeId && !p.name) return tr('Home'); return p.name || p.addr || tr('Unnamed place'); };
const weekday = date => { const d = parseYmd(date).getDay(); return d > 0 && d < 6; };
// The everyday drive: straight between home and the place of work, either way. It starts as Personal, so it stays out of the report. Every other
// drive starts as Work, also the one home from anywhere else. Parking on the same site as the address (STILL) is the same place. Work or Personal chosen by hand always wins.
const samePlace = (a, b) => { if (!a || !b) return false; if (a === b) return true; const p = place(a), q = place(b); return !!p && !!q && p.lat != null && q.lat != null && metres(p, q) < STILL; };
const everyday = (from, to, home = S.settings.homeId, work = S.settings.workId) => !!home && !!work && !samePlace(from, to) && ((samePlace(from, home) && samePlace(to, work)) || (samePlace(from, work) && samePlace(to, home)));
const workBy = (date, from, to) => !everyday(from, to) && (weekday(date) || !S.settings.weekendPersonal);
const isWork = t => t.kind ? t.kind === 'work' : workBy(t.date, t.fromId, t.toId);
// IRS rate in tenths of a cent per mile, by trip date, newest first (the same table as Paid). A new rate goes in as soon as the IRS
// announces it: trips use it from its first day on, and Settings names it right away.
const IRS = [['2027-01-01', 765], ['2026-07-01', 760], ['2026-01-01', 725], ['2025-01-01', 700], ['2024-01-01', 670], ['', 655]];
const irsRate = date => IRS.find(([from]) => date >= from)[1];
const rateText = n => (n / 1000).toFixed(3).replace(/0$/, '');
function irsNow() {
  const today = ymd(new Date()), next = IRS.filter(([from]) => from > today).pop(), rate = rateText(irsRate(today));
  return next ? tr('IRS: {rate}. From {date}: {next}', { rate, date: parseYmd(next[0]).toLocaleDateString(L() === 'es' ? 'es-US' : 'en-US', { month: 'short', day: 'numeric' }), next: rateText(next[1]) }) : tr('IRS rate ({rate})', { rate });
}
function rateFor(date) { const r = parseFloat(S.settings.rate); return r > 0 ? r : irsRate(date) / 1000; }
// whole cents per trip, so totals add up to the rows. Worked out in whole numbers: with a rate like 0.765 half a cent comes up often, and it always goes up, as in Paid
const amount = (mi, rate) => Math.round(Math.round((mi || 0) * 10) * Math.round(rate * 10000) / 1000) / 100;
const worth = t => amount(t.miles, rateFor(t.date));
const pairKey = (a, b) => [a, b].sort().join('|');
const byTime = (x, y) => (x.date + (x.time || '')).localeCompare(y.date + (y.time || ''));

let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 2800); }

/* ---------- map services ---------- */
// The free map services ask for at most one question a second. Each service gets its own line, and Drove waits its turn.
const lineFor = {}, lastAsk = {};
function myTurn(host) {
  const turn = (lineFor[host] || Promise.resolve()).then(async () => {
    const wait = (lastAsk[host] || 0) + 1100 - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastAsk[host] = Date.now();
  });
  lineFor[host] = turn.catch(() => {});
  return turn;
}
let mapSilent = false;   // true when the map itself did not answer (busy, blocked or offline), as opposed to "place not found"
async function getJSON(url, ms = 9000) {
  await myTurn(new URL(url).host);
  const c = new AbortController(); const timer = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { signal: c.signal, headers: { 'Accept': 'application/json' } }); if (!r.ok) throw new Error(r.status); const j = await r.json(); mapSilent = false; return j; }
  catch (e) { mapSilent = true; throw e; }
  finally { clearTimeout(timer); }
}
function fromAddress(a, j) {
  const street = a.road || a.pedestrian || a.footway || a.street || '';
  const number = a.house_number || '';
  const city = a.city || a.town || a.village || a.hamlet || a.suburb || '';
  const addr = (number && street) ? number + ' ' + street : (street || (j && j.name) || city || '');
  return { addr, street, number, city };
}
async function lookUp(lat, lon) {
  try {
    const j = await getJSON(`${GEO_URL}reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`);
    const r = fromAddress(j.address || {}, j);
    r.label = j.name && j.name !== r.street ? j.name : '';
    return r;
  } catch (e) { return null; }
}
async function roadMiles(a, b) {
  try {
    const j = await getJSON(`${ROUTE_URL}${a.lon.toFixed(6)},${a.lat.toFixed(6)};${b.lon.toFixed(6)},${b.lat.toFixed(6)}?overview=false`);
    const m = j.routes && j.routes[0] && j.routes[0].distance;
    return typeof m === 'number' ? Math.round(m / 1609.344 * 10) / 10 : null;
  } catch (e) { return null; }
}
async function milesBetween(fromId, toId) {
  const k = pairKey(fromId, toId);
  if (S.pairs[k] != null) return S.pairs[k];
  const a = place(fromId), b = place(toId);
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const m = await roadMiles(a, b);
  if (m != null) { S.pairs[k] = m; save(); }
  return m;
}
async function fillAddress(p) {
  if (p.addr || p.lat == null) return;
  const r = await lookUp(p.lat, p.lon);
  if (r) { Object.assign(p, { addr: r.addr, street: r.street, number: r.number, city: r.city }); if (!p.name && r.label) p.name = r.label; save(); }
}
async function findPlace(p) {
  // a typed name or address: search OpenStreetMap near where this person usually drives
  if (!p || p.lat != null) return;
  const ref = (S.last && place(S.last.placeId)) || (S.settings.homeId && place(S.settings.homeId));
  let box = '';
  if (ref && ref.lat != null) box = `&viewbox=${(ref.lon - .6).toFixed(3)},${(ref.lat + .45).toFixed(3)},${(ref.lon + .6).toFixed(3)},${(ref.lat - .45).toFixed(3)}&bounded=1`;
  try {
    const j = await getJSON(`${GEO_URL}search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(p.name)}${box}`);
    if (j && j[0]) { p.lat = +j[0].lat; p.lon = +j[0].lon; Object.assign(p, fromAddress(j[0].address || {}, j[0])); save(); }
  } catch (e) {}
}
async function catchUp() {
  let changed = false;
  for (const p of S.places) if (!p.addr && p.lat != null) { await fillAddress(p); changed = true; }
  // miles still missing because the map did not answer: worked out the next time Drove is opened
  for (const t of S.trips) if (t.miles == null) { await findPlace(place(t.fromId)); await findPlace(place(t.toId)); const m = await milesBetween(t.fromId, t.toId); if (m != null) { t.miles = m; changed = true; } }
  if (changed) { save(); render(); }
}

/* ---------- location: opening Drove is the log ---------- */
function where() {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no({ code: 99 });
    navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }), no,
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 20000 });
  });
}
function nearest(here, maxM) {
  let best = null, bestD = Infinity;
  for (const p of S.places) { if (p.lat == null) continue; const d = metres(here, p); if (d < bestD) { best = p; bestD = d; } }
  return bestD <= maxM ? best : null;
}
function newPlace(here) { const p = { id: id(), lat: here.lat, lon: here.lon, name: '', addr: '', street: '', number: '', city: '' }; S.places.push(p); return p; }
const status = (kind, text, extra) => { U.status = Object.assign({ kind, text }, extra || {}); render(); };

async function checkIn(firstTime) {
  if (U.busy) return;
  U.busy = true; U.lastCheck = Date.now();
  status('wait', 'Finding where you are…');
  let here;
  try { here = await where(); }
  catch (e) {
    U.busy = false; U.lastCheck = 0;
    return status('off', e && e.code === 1 ? 'Location is off for Drove, so nothing was logged. Tap the question mark, then Allow Drove to see where you are. Or tap Add a trip.'
      : 'Drove could not find where you are right now, so nothing was logged. Try again outside, or write the trip in.');
  }
  if (here.acc > ROUGH) { U.busy = false; U.lastCheck = 0; return status('off', 'Drove can\'t get a clear location here, so nothing was logged. Step outside and open Drove again, or tap Add a trip.'); }
  const now = new Date(), today = ymd(now);
  let p = nearest(here, Math.max(NEAR, Math.min(here.acc, ROUGH)));
  const last = S.last;
  const done = (kind, text, vars) => { save(); U.busy = false; status(kind, text, { vars }); };
  // The same place as last time, but on another day: they slept at home and drove here again, so the day starts from home (below). Only after ten hours
  // and with nothing written down today: somebody who works through the night, or looks once more after midnight, has not driven.
  const backAgain = p && last && p.id !== S.settings.homeId && place(S.settings.homeId) && ymd(new Date(last.t)) < today && now - new Date(last.t) >= NIGHT_MS && !dayTrips(today).length;
  if (p && last && last.placeId === p.id && !backAgain) { S.last = { placeId: p.id, t: now.toISOString() }; return done('same', 'You\'re at {place}. Nothing new to log.', { place: pname(p.id) }); }
  let created = false;
  if (!p) { p = newPlace(here); created = true; save(); }
  if (!p.addr) { status('wait', 'Finding the address…'); await fillAddress(p); }
  if (!last || firstTime) {
    S.last = { placeId: p.id, t: now.toISOString() }; save(); U.busy = false;
    status('start', 'Starting point: {place}', { vars: { place: pname(p.id) } });
    return;
  }
  const lp = place(last.placeId);
  if (lp && lp.lat == null) await findPlace(lp);   // written in by hand and not looked up yet
  if (lp && lp.lat != null && metres(here, lp) < STILL && ymd(new Date(last.t)) === today) {
    if (created) S.places = S.places.filter(x => x.id !== p.id);
    S.last = { placeId: lp.id, t: now.toISOString() }; return done('same', 'You\'re still at {place}. Nothing new to log.', { place: pname(lp.id) });
  }
  let fromId = last.placeId;
  if (ymd(new Date(last.t)) < today && S.settings.homeId && place(S.settings.homeId)) fromId = S.settings.homeId;   // a new day starts at home
  if (fromId === p.id) { S.last = { placeId: p.id, t: now.toISOString() }; return done('same', 'You\'re at {place}. Nothing new to log.', { place: pname(p.id) }); }
  status('wait', 'Working out the miles…');
  const m = await milesBetween(fromId, p.id);
  if (m != null && m < MIN_MILES) { S.last = { placeId: p.id, t: now.toISOString() }; return done('same', 'You\'re at {place}. Too short a drive to log.', { place: pname(p.id) }); }
  const prev = dayTrips(today).pop(), at = toMin(hm(now)), ahead = prev ? toMin(prev.time) - at : -1, time = ahead >= 0 && ahead < 10 ? fromMin(toMin(prev.time) + 1) : hm(now);   // after a trip written in within the same minutes
  const trip = { id: id(), date: today, time, fromId, toId: p.id, miles: m, kind: null, why: '', auto: true };
  S.trips.push(trip);
  const undo = { tripId: trip.id, last, placeId: created ? p.id : null };
  S.last = { placeId: p.id, t: now.toISOString() }; save();
  U.busy = false; status('logged', '', { tripId: trip.id, undo });
}
// A trip written in by hand can be ahead of the last place the phone saw (S.last): somebody forgot to open Drove there. Then the next stop starts where
// that trip ended. Only for the newest trip of today, and only if there was time to drive it since the phone last looked (80 mph): a trip written in
// at home in the evening is history, and the next drive still starts at home. gps: the last place the phone really saw, by: the trip that moved it.
const sighting = () => !S.last ? null : S.last.by ? S.last.gps : { placeId: S.last.placeId, t: S.last.t };
function handMoved(t, driven) {
  const now = new Date(), gps = sighting();
  if (t.date !== ymd(now) || dayTrips(t.date).pop() !== t || (S.last && S.last.placeId === t.toId && ymd(new Date(S.last.t)) === t.date)) return;
  if (gps && now - new Date(gps.t) < driven * 45000) return;
  S.last = { placeId: t.toId, t: now.toISOString(), by: t.id, gps };
  const p = place(t.toId); if (p && p.lat == null) findPlace(p);
}
// the trip that moved it was taken out, or changed
function handUndone() {
  if (!S.last || !S.last.by) return;
  const t = dayTrips(ymd(new Date())).pop();
  if (t && !t.auto) S.last = Object.assign({}, S.last, { placeId: t.toId, by: t.id }); else S.last = S.last.gps;
}
function undoLast() {
  const st = U.status; if (!st || !st.undo) return;
  S.trips = S.trips.filter(t => t.id !== st.undo.tripId);
  S.last = st.undo.last;
  if (st.undo.placeId && !S.trips.some(t => t.fromId === st.undo.placeId || t.toId === st.undo.placeId) && S.settings.homeId !== st.undo.placeId && S.settings.workId !== st.undo.placeId)
    S.places = S.places.filter(p => p.id !== st.undo.placeId);
  U.lastCheck = 0; save(); status('undone', 'Taken out. Want it back? Close Drove and open it again. Or just drive on.');
}

/* ---------- weeks ---------- */
function weekStart(offset) { const d = new Date(); d.setHours(0, 0, 0, 0); const back = (d.getDay() + 6) % 7; d.setDate(d.getDate() - back + offset * 7); return d; }
function weekRange(offset) { const a = weekStart(offset), b = new Date(a); b.setDate(a.getDate() + 6); return [ymd(a), ymd(b), a, b]; }
function rangeText(a, b, lang = L()) {
  const M = MONTHS[lang];
  if (lang === 'es') return a.getMonth() === b.getMonth() ? `${a.getDate()} al ${b.getDate()} de ${M[b.getMonth()]}` : `${a.getDate()} de ${M[a.getMonth()]} al ${b.getDate()} de ${M[b.getMonth()]}`;
  return a.getMonth() === b.getMonth() ? `${M[a.getMonth()]} ${a.getDate()} to ${b.getDate()}` : `${M[a.getMonth()]} ${a.getDate()} to ${M[b.getMonth()]} ${b.getDate()}`;
}
function weekTrips(offset) { const [a, b] = weekRange(offset); return S.trips.filter(t => t.date >= a && t.date <= b).sort(byTime); }
function jumpTo(date) { for (let o = 0; o > -520; o--) { const [a, b] = weekRange(o); if (date >= a && date <= b) { U.weekOffset = o; return; } } }

/* ---------- backup reminder: once a month, a small card on Today ---------- */
function backupDue() {
  if (S.trips.length < 5) return false;
  const now = Date.now();
  if (S.nudgeAfter && now < S.nudgeAfter) return false;
  if (S.lastBackup) return now - S.lastBackup > 30 * DAY_MS;
  const first = S.trips.slice().sort(byTime)[0];
  return first && now - parseYmd(first.date).getTime() > 7 * DAY_MS;
}

/* ---------- pictures for the first screen (drawn here, no image files) ---------- */
const PIC = {
  job: `<svg viewBox="0 0 96 96" aria-hidden="true"><rect x="40" y="18" width="38" height="58" rx="4" fill="#E8E8ED"/><g fill="#fff"><rect x="47" y="26" width="9" height="9" rx="1.5"/><rect x="62" y="26" width="9" height="9" rx="1.5"/><rect x="47" y="41" width="9" height="9" rx="1.5"/><rect x="62" y="41" width="9" height="9" rx="1.5"/><rect x="54" y="58" width="10" height="18" rx="1.5"/></g><path d="M10 64h18l6 8v6H10z" fill="#0B0B0F"/><path d="M28 64l6 8h-6z" fill="#fff" opacity=".7"/><rect x="6" y="70" width="30" height="7" rx="2" fill="#0B0B0F"/><circle cx="14" cy="79" r="4.5" fill="#515154" stroke="#F5F5F7" stroke-width="2"/><circle cx="30" cy="79" r="4.5" fill="#515154" stroke="#F5F5F7" stroke-width="2"/><path d="M4 84h88" stroke="#D2D2D7" stroke-width="2" stroke-linecap="round"/></svg>`,
  open: `<svg viewBox="0 0 96 96" aria-hidden="true"><rect x="28" y="8" width="40" height="80" rx="9" fill="#0B0B0F"/><rect x="31" y="14" width="34" height="68" rx="5" fill="#F5F5F7"/><rect x="38" y="30" width="20" height="20" rx="5" fill="#0B0B0F"/><path d="M43.6 45a6.5 6.5 0 1 1 8.8 0" fill="none" stroke="#FF7A00" stroke-width="2.4"/><path d="M48 41l3-4" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/><circle cx="48" cy="41" r="1.4" fill="#fff"/><circle cx="58" cy="52" r="9" fill="#0B0B0F" opacity=".08"/><path d="M57 50c0-2 3-2 3 0v6l3-1c2 0 2 2 1 3l-4 5h-6l-2-6c0-2 2-2 3-1l2 2z" fill="#fff" stroke="#0B0B0F" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  logged: `<svg viewBox="0 0 96 96" aria-hidden="true"><rect x="28" y="8" width="40" height="80" rx="9" fill="#0B0B0F"/><rect x="31" y="14" width="34" height="68" rx="5" fill="#F5F5F7"/><rect x="34" y="26" width="28" height="18" rx="4" fill="#fff"/><circle cx="40" cy="35" r="3.6" fill="#0B0B0F"/><path d="M38.6 35l1 1.1 2-2.2" fill="none" stroke="#fff" stroke-width="1"/><rect x="46" y="31" width="13" height="2.6" rx="1.3" fill="#0B0B0F"/><rect x="46" y="36" width="9" height="2.4" rx="1.2" fill="#D2D2D7"/><g fill="#fff"><rect x="34" y="48" width="28" height="9" rx="2.5"/><rect x="34" y="59" width="28" height="9" rx="2.5"/></g><g fill="#D2D2D7"><rect x="37" y="51.5" width="14" height="2" rx="1"/><rect x="37" y="62.5" width="11" height="2" rx="1"/></g><g fill="#515154"><rect x="54" y="51.5" width="5" height="2" rx="1"/><rect x="54" y="62.5" width="5" height="2" rx="1"/></g></svg>`,
  write: `<svg viewBox="0 0 96 96" aria-hidden="true"><rect x="24" y="8" width="40" height="80" rx="9" fill="#0B0B0F"/><rect x="27" y="14" width="34" height="68" rx="5" fill="#F5F5F7"/><g fill="#fff"><rect x="30" y="22" width="28" height="10" rx="2.5"/><rect x="30" y="36" width="28" height="10" rx="2.5"/><rect x="30" y="50" width="28" height="10" rx="2.5"/></g><g fill="#0B0B0F"><rect x="33" y="25.7" width="13" height="2.6" rx="1.3"/><rect x="33" y="39.7" width="10" height="2.6" rx="1.3"/></g><rect x="33" y="53.7" width="8" height="2.6" rx="1.3" fill="#D2D2D7"/><rect x="30" y="66" width="28" height="11" rx="5.5" fill="#B9DE55"/><g transform="translate(50 54) rotate(45)" stroke="#0B0B0F" stroke-width="2.2" stroke-linejoin="round"><path d="M-4.500-9h9v-25h-9z" fill="#fff"/><path d="M-4.500-9h9L0 0z" fill="#0B0B0F"/><path d="M-4.500-34v-3.500a2.500 2.500 0 0 1 2.500-2.500h4a2.500 2.500 0 0 1 2.500 2.500v3.500z" fill="#0B0B0F"/></g></svg>`,
  send: `<svg viewBox="0 0 96 96" aria-hidden="true"><path d="M26 12h34l12 12v60H26z" fill="#fff" stroke="#D2D2D7" stroke-width="2" stroke-linejoin="round"/><path d="M60 12v12h12" fill="none" stroke="#D2D2D7" stroke-width="2" stroke-linejoin="round"/><rect x="33" y="26" width="20" height="4" rx="2" fill="#0B0B0F"/><g fill="#D2D2D7"><rect x="33" y="37" width="32" height="3" rx="1.5"/><rect x="33" y="44" width="32" height="3" rx="1.5"/><rect x="33" y="51" width="32" height="3" rx="1.5"/><rect x="33" y="58" width="24" height="3" rx="1.5"/></g><rect x="40" y="68" width="40" height="14" rx="7" fill="#0B0B0F"/><path d="M53 75h12m-4-4l4 4-4 4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
};

/* ---------- how it works: three moving pictures (drove-how.js, drove-how.css), each with written steps ----------
   A picture is one tap area that opens its steps. On the first screens it sits on the page. Everywhere else it opens in its own
   layer on top, so Help or a half-filled Send report is still there when it closes. */
const HOW = window.DROVE_HOW || null;
if (HOW) Object.assign(PIC, HOW.pics);
const howWords = t => t.replace(/\[\[([^\]]+)\]\]/g, (m, w) => { const [a, b] = w.split('|'); return esc(a.startsWith('mi:') ? miles(+a.slice(3)) : b ? tr(a, { place: tr(b) }) : tr(a)); });
const howLink = which => HOW ? `<button class="tint how-link" data-act="how" data-how="${which}">${tr('Show me how')}</button>` : '';
function howCard(which, onPage) {
  const h = HOW && HOW[which]; if (!h) return '';
  return `<div class="card how-card"${onPage ? ' id="how"' : ''}>
      <button class="how-play" data-act="howsteps" data-how="${which}" aria-label="${tr('Read the steps')}">
        <span class="how-pic">${howWords(h.svg)}</span>
        <span class="how-caps">${h.caps.map((c, i) => `<span class="${h.pre}-c${i + 1}">${tr(c)}</span>`).join('')}</span>
        <span class="how-line">${tr(h.line)}</span>
      </button>
      <button class="btn" data-act="howsteps" data-how="${which}">${tr('Read the steps')}</button>
    </div>`;
}
function howSteps(which) {
  const h = HOW[which]; let steps = h.steps;
  // a computer has no share menu: there Send saves the report as a file
  if (which === 'send' && !canShareFiles()) steps = steps.slice(0, 2).concat([['share', 'Tap Send', 'Send saves the report as a file. Then attach it to an email.']]);
  return `<div class="how">${steps.map(([pic, title, text], i) => `<div class="how-step"><div class="pic"><span class="num">${i + 1}</span>${PIC[pic]}</div><div><b>${tr(title)}</b><p>${tr(text)}</p></div></div>`).join('')}</div>
    <p class="small how-note">${tr(h.note)}</p>`;
}
// all three side by side, in Help and in Settings: a picture of what you do, a play mark, and the same word as on the button or the switch
const HOW_TILES = [['stops', 'open', 'At each stop'], ['byhand', 'write', 'By hand'], ['send', 'send', 'Send report']];
const howList = () => `<div class="how-tiles">${HOW_TILES.map(([w, pic, name]) => `<button class="how-tile" data-act="how" data-how="${w}"><span class="pic">${PIC[pic]}<span class="play"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.600 2.300v7.400L9.800 6z" fill="#fff" stroke="#fff" stroke-width="1.200" stroke-linejoin="round"/></svg></span></span><b>${tr(name)}</b></button>`).join('')}</div>`;
const howState = { which: null, view: null, picture: false };
function howOpen(which, view) {
  if (!HOW || !HOW[which]) return;
  endTour();
  let w = $('#how-wrap');
  if (!w) {
    w = document.createElement('div'); w.id = 'how-wrap'; w.hidden = true;
    w.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" id="how-sheet"></div>';
    w.addEventListener('click', e => { if (e.target === w) howClose(true); });
    document.body.appendChild(w);
  }
  if (view === 'picture') howState.picture = true; else if (w.hidden) howState.picture = false;
  howState.which = which; howState.view = view;
  const close = `<button class="tint" data-act="howclose">${tr('Close')}</button>`;
  $('#how-sheet').innerHTML = view === 'picture' ? head(tr(HOW[which].title), close) + howCard(which) : head(tr('The steps'), close) + howSteps(which);
  w.hidden = false; $('#how-sheet').scrollTop = 0;
}
// Close on the steps goes back to the picture it came from
function howClose(all) {
  const w = $('#how-wrap'); if (!w || w.hidden) return;
  if (!all && howState.view === 'steps' && howState.picture) return howOpen(howState.which, 'picture');
  w.hidden = true; $('#how-sheet').innerHTML = ''; howState.picture = false;
}

/* ---------- the picture: what to do every time you park (29 Dec 2026) ----------
   Three steps and nothing else. The last thing on the first start, the top of Help, and a picture file that can be sent to anybody.
   The two files are made from this same code by tools/drove/park_picture.py. Change a word here: run the tool, move sw.js on. */
const PARK_FILES = { en: ['when-you-park-en.png', 'Every time you park.png'], es: ['when-you-park-es.png', 'Cada vez que te parquees.png'] };
const canClose = () => `<p class="can-close">${tr('You can close Drove now.')}</p>`;
function parkSteps() {
  const step = (n, title, extra, more) => `<div class="park-step"><div class="park-row"><span class="num">${n}</span><b>${tr(title)}</b>${extra || ''}</div>${more || ''}</div>`;
  return `<div class="park">
      ${step(1, 'Open Drove', '<img class="park-icon" src="drove-icon.svg" alt="">')}
      ${step(2, 'Wait until you see this', '', `<div class="logged"><span class="ck"></span><div><b>${tr('Logged just now')}</b><p>Oak Hill HOA · ${miles(5.6)}</p>${canClose()}</div></div>`)}
      ${step(3, 'Done. Close Drove.')}
    </div>`;
}
// what goes into the picture file: the three steps, and what to do when one was forgotten
const parkPicture = () => `<h1 class="big">${tr('Every time you park')}</h1><p class="lead2">${tr('When you get home too.')}</p>${parkSteps()}
    <div class="park-step park-forgot"><b>${tr('Forgot to open it?')}</b><p>${tr('Open Drove at your next stop. Then tap <b>Add a trip</b> and type the place you forgot.')}</p></div>`;
const parkHelp = () => `<div class="card park-help" id="park"><h3>${tr('Every time you park')}</h3><p class="small">${tr('When you get home too.')}</p>${parkSteps()}
    <p class="small park-send">${tr(canShareFiles() ? 'Send this picture to someone' : 'Save this picture')}</p>
    <div class="pair">${(es() ? ['es', 'en'] : ['en', 'es']).map(l => `<button class="chip" data-park="${l}">${tr(l === 'en' ? 'In English' : 'In Spanish')}</button>`).join('')}</div></div>`;
const parkBlob = {};   // read when Help opens: a phone wants its share menu asked for right on the tap
const parkRead = l => parkBlob[l] ? Promise.resolve(parkBlob[l]) : fetch(PARK_FILES[l][0]).then(r => r.ok ? r.blob() : null).then(b => b && (parkBlob[l] = new Blob([b], { type: 'image/png' }))).catch(() => null);
async function parkSend(l) {
  const b = parkBlob[l] || await parkRead(l), menu = canShareFiles();
  if (!b) return toast(tr('The picture did not open. Try again when you are online.'));
  if (await shareFile(b, PARK_FILES[l][1]) && !menu) toast(tr('Picture saved'));
}

/* ---------- screens ---------- */
function header() {
  const started = S.onboarded;
  $('.top-buttons').innerHTML = `<button class="guide" data-act="guide">${tr('Guide me')}</button>
    ${started ? `<button class="round" data-act="settings" aria-label="${tr('Settings')}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M19.4 13a7.7 7.7 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4L6.6 11a7.7 7.7 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.6 7.6 0 0 0 1.7-1l2.4 1 2-3.4zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg></button>` : ''}
    <button class="round" data-act="help" aria-label="${tr('Help')}">?</button>`;
  document.documentElement.lang = L();
}
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
function render() {
  header();
  if (!S.onboarded) return renderStart();
  app.className = '';
  const today = ymd(new Date());
  const todays = S.trips.filter(t => t.date === today).sort(byTime);
  const total = todays.reduce((s, t) => s + (t.miles || 0), 0);
  const wk = weekTrips(U.weekOffset);
  const work = wk.filter(isWork);
  const wm = work.reduce((s, t) => s + (t.miles || 0), 0), wv = work.reduce((s, t) => s + worth(t), 0);
  const [, , a, b] = weekRange(U.weekOffset);
  const D = DAYS[L()], M = MONTHS[L()];
  const title = U.weekOffset === 0 ? tr('This week') : U.weekOffset === -1 ? tr('Last week') : tr('Week of {date}', { date: es() ? a.getDate() + ' de ' + M[a.getMonth()] : M[a.getMonth()] + ' ' + a.getDate() });
  app.innerHTML = `
  <section class="col" aria-label="${tr('Today')}" id="today">
    <h1 class="big">${tr('Today')}</h1>
    ${statusCard()}
    ${!S.settings.homeId && !DEMO ? `<div class="card nudge" id="nohome"><b>${tr('Add your home address')}</b><p class="small">${tr('Each day\'s first trip starts from home. Type your address once.')}</p>
      <div class="nudge-btns"><button class="btn" data-act="homeedit">${tr('Add my home address')}</button></div></div>` : ''}
    ${backupDue() ? `<div class="card nudge" id="nudge"><b>${tr('Your trips are only on this phone')}</b><p class="small">${tr('If the phone is lost, so is your mileage book. Save a backup file to your email or Drive. It takes ten seconds.')}</p>
      <div class="nudge-btns"><button class="btn" data-act="backup">${tr('Save a backup')}</button><button class="tint" data-act="nudgelater">${tr('Not now')}</button></div></div>` : ''}
    ${todays.length ? `<p class="sect">${tr(todays.length === 1 ? '{n} trip' : '{n} trips', { n: todays.length })} · ${miles(total)}</p>
    <div class="list today">${todays.map(t => `<button class="row" data-edit="${esc(t.id)}"><span class="t"><b>${tr('{from} to {to}', { from: esc(pname(t.fromId)), to: esc(pname(t.toId)) })}</b>${S.settings.showTime ? `<small>${niceTime(t.time)}</small>` : ''}</span><span class="m">${miles(t.miles)}</span></button>`).join('')}</div>`
    : U.status && U.status.kind === 'same' ? '' : `<div class="list today"><p class="empty">${tr(auto() ? 'No trips yet today.' : 'No trips yet today. Tap Add a trip.')}</p></div>`}
    <button class="btn add-hand" data-act="add">${tr('Add a trip')}</button>
  </section>
  <section class="col" aria-label="${tr('This week')}" id="week">
    <h1 class="big">${title}</h1>
    <p class="sub">${rangeText(a, b)} · ${tr('Work')} ${miles(wm)} · ${money(wv)}</p>
    <div class="week-nav"><button class="chip" data-act="prev">${tr('Previous week')}</button><button class="chip" data-act="next" ${U.weekOffset >= 0 ? 'disabled' : ''}>${tr('Next week')}</button></div>
    ${wk.length ? `<p class="sect">${tr(S.settings.homeId && S.settings.workId ? 'Home to work and back counts as Personal' : S.settings.weekendPersonal ? 'Weekday trips count as Work' : 'All trips count as Work unless you say so')}</p>
    <div class="list week">${wk.map(t => { const d = parseYmd(t.date), w = isWork(t);
      return `<div class="row"><button class="t" data-edit="${esc(t.id)}"><b>${esc(pname(t.toId))}</b><small>${D[d.getDay()]} · ${miles(t.miles)} · ${tr('from {place}', { place: esc(pname(t.fromId)) })}</small></button>
      <div class="seg" role="group" aria-label="${tr('Work or personal')}"><button data-kind="work" data-trip="${esc(t.id)}" aria-pressed="${w}">${tr('Work')}</button><button data-kind="personal" data-trip="${esc(t.id)}" aria-pressed="${!w}">${tr('Personal')}</button></div></div>`; }).join('')}</div>`
    : `<div class="list week"><p class="empty">${tr('No trips this week yet.')}</p></div>`}
    <div class="dock"><div><button class="btn go${S.trips.length ? '' : ' off'}" data-act="send">${tr('Send report')}</button></div></div>
  </section>`;
}
function statusCard() {
  const st = U.status; if (!st) return '';
  if (st.kind === 'logged') {
    const t = S.trips.find(x => x.id === st.tripId); if (!t) return '';
    return `<div class="logged" id="logged"><span class="ck"></span><div><b>${tr('Logged just now')}</b><p>${esc(pname(t.toId))} · ${miles(t.miles)}</p>${t.miles == null && (place(t.fromId) || {}).lat == null ? `<p>${tr('Drove doesn\'t know how far that was. Press the trip here below and type the miles.')}</p>` : canClose()}</div><button class="tint" data-act="undo">${tr('Undo')}</button></div>`;
  }
  if (st.kind === 'wait') return `<div class="logged wait"><span class="ck"></span><div><b>${tr(st.text)}</b></div><span></span></div>`;
  if (st.kind === 'start') return `<div class="logged"><span class="ck"></span><div><b>${tr('You\'re all set')}</b><p>${esc(tr(st.text, st.vars))}. ${tr('Every time you park, open Drove.')}</p>${howLink('stops')}</div><span></span></div>`;
  if (st.kind === 'same') {
    const head = /still/.test(st.text) ? "You're still at {place}." : "You're at {place}.";
    if (/Too short/.test(st.text)) return `<div class="card next" id="nextstep"><b>${esc(tr(head, st.vars))}</b><p class="small">${tr('That drive was too short to count, so nothing was logged.')}</p>${canClose()}</div>`;
    if (S.last && S.last.placeId !== S.settings.homeId && S.trips.some(t => t.date === ymd(new Date()))) return `<div class="card next" id="nextstep"><b>${esc(tr(head, st.vars))}</b><p class="small">${tr('Nothing new to log. Next time you park, open Drove. Also when you get home.')}</p>${canClose()}${howLink('stops')}</div>`;
    return `<div class="card next" id="nextstep"><b>${esc(tr(head, st.vars))}</b><p class="small">${tr('Just drive. The trip starts here. When you park, open Drove.')}</p>${canClose()}${howLink('stops')}</div>`;
  }
  return `<div class="card small">${esc(tr(st.text, st.vars))}${st.how ? howLink(st.how) : ''}</div>`;
}
function renderStart() {
  app.className = 'one';
  if (!S.langChosen) {
    // the very first screen: the language, so the rest can be read
    app.innerHTML = `<section class="col">
      <h1 class="big">Choose your language<br><span class="soft">Elige tu idioma</span></h1>
      <div class="list choices" id="langs">
        <button class="choice lang-choice" data-pick-lang="en"><div><b>English</b></div><span class="chev"></span></button>
        <button class="choice lang-choice" data-pick-lang="es"><div><b>Español</b></div><span class="chev"></span></button>
      </div>
      <p class="small" style="padding:0 6px;margin-top:6px">Moving from another phone? · ¿Vienes de otro celular?</p>
      <button class="btn" data-act="restore">Open a backup file · Abrir copia de seguridad</button>
    </section>`;
    return;
  }
  if (needInstall()) {
    // opened in the browser on a phone: first put Drove on the Home Screen, or trips would be kept in the browser instead
    const ua = navigator.userAgent, android = /Android/.test(ua);
    const ios = /CriOS/.test(ua) ? 'chrome' : /FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA\/|Instagram|FBAN|FBAV/.test(ua) ? 'other' : 'safari';
    const IC = {
      dots: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="18" cy="12" r="1.9" fill="currentColor"/></svg>',
      share: '<svg viewBox="0 0 24 24"><path d="M12 3v11M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 10H6.5A1.5 1.5 0 0 0 5 11.5v8A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 17.5 10H16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
      plus: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 8.5v7M8.5 12h7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
      safari: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15.5 8.5l-2 5-5 2 2-5z" fill="currentColor"/></svg>',
      app: '<img src="drove-icon.svg" alt="">' };
    const li = (ic, text) => `<li><span class="inst-ic">${IC[ic]}</span><span>${text}</span></li>`;
    const steps = android ? `
        ${li('plus', tr('Tap <b>Install Drove</b> below, then <b>Install</b>.'))}
        ${li('dots', tr('No button? Tap the <b>three dots</b> at the top right of Chrome, then <b>Install app</b> or <b>Add to Home screen</b>.'))}
        ${li('app', tr('Open Drove from its new icon on your Home Screen.'))}`
      : ios === 'chrome' ? `
        ${li('share', tr('Tap <b>Share</b>, the square with the arrow, at the right end of the address bar.'))}
        ${li('plus', tr('Scroll down a little. Tap <b>Add to Home Screen</b>.'))}
        ${li('app', tr('Tap <b>Add</b>. Then open Drove from its new icon on your Home Screen.'))}`
      : ios === 'other' ? `
        ${li('safari', tr('Open this page in <b>Safari</b>. Tap Copy the address, open Safari and paste it at the top.'))}
        ${li('share', tr('In Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>, then <b>Add</b>.'))}
        ${li('app', tr('Open Drove from its new icon on your Home Screen.'))}`
      : `
        ${li('dots', tr('Tap the <b>three dots</b> next to the address, at the bottom of the screen. No dots? Skip to the next step.'))}
        ${li('share', tr('Tap <b>Share</b>, the square with the arrow.'))}
        ${li('plus', tr('Scroll down a little. Tap <b>Add to Home Screen</b>. Leave <b>Open as Web App</b> on.'))}
        ${li('app', tr('Tap <b>Add</b>. Then open Drove from its new icon on your Home Screen.'))}`;
    app.innerHTML = `<section class="col">
      <button class="tint back" data-act="langback">${tr('Language')}</button>
      <h1 class="big">${tr('Put Drove on your Home Screen')}</h1>
      <p class="lead2">${tr('Then Drove is an app with its own icon, and your trips are kept safe inside it. It takes ten seconds.')}</p>
      <ol class="inst" id="inst">${steps}</ol>
      ${android ? `<button class="btn start" data-act="install">${tr('Install Drove')}</button>` : ''}
      ${ios === 'other' && !android ? `<button class="btn" data-act="copyaddr">${tr('Copy the address')}</button>` : ''}
      <div class="card inst-last"><b>${tr('Then close this browser.')}</b><p class="small">${tr('From now on, always open Drove from its icon on your Home Screen. This page in the browser is not the app: trips saved here stay here.')}</p></div>
    </section>`;
    return;
  }
  if (!U.startStep) {
    // the first question: at each stop (recommended since 27 Dec 2026, now that a moving picture explains it) or by hand
    app.innerHTML = `<section class="col">
      <button class="tint back" data-act="langback">${tr('Language')}</button>
      <h1 class="big">${tr('Your mileage book.')}<br>${tr('Almost no work.')}</h1>
      <p class="lead">${tr('How do you want to keep your miles?')}</p>
      <div class="list choices" id="choices">
        <button class="choice" data-choose="auto"><div class="pic">${PIC.open}</div><div><b>${tr('At each stop')}</b><span class="rec">${tr('(Recommended)')}</span><p>${tr('Every time you park, open Drove. It saves the trip by itself. Forgot one? You can add it later.')}</p></div><span class="chev"></span></button>
        <button class="choice" data-choose="manual"><div class="pic">${PIC.write}</div><div><b>${tr('I\'ll write them in myself')}</b><p>${tr('Type each trip when it suits you. Drove finds the miles.')}</p></div><span class="chev"></span></button>
      </div>
      <p class="small" style="padding:0 6px">${tr('You can change this later in Settings.')}</p>
    </section>`;
    return;
  }
  if (U.homeStep && U.workStep && U.parkStep) {
    app.innerHTML = `<section class="col">
      <button class="tint back" data-act="parkback">${tr('Back')}</button>
      <h1 class="big">${tr('Every time you park')}</h1>
      <p class="lead2">${tr('When you get home too.')}</p>
      ${parkSteps()}
      <div class="dock"><div><button class="btn start" data-act="begin">${tr('Start')}</button></div></div>
    </section>`;
    return;
  }
  if (U.homeStep && U.workStep) {
    const has = !!S.settings.workId, stops = U.startStep === 'auto';
    app.innerHTML = `<section class="col">
      <button class="tint back" data-act="workback">${tr('Back')}</button>
      <h1 class="big">${tr('Where do you work?')}</h1>
      <p class="lead">${tr('The drive between home and work stays out of your report. All other drives go in.')}</p>
      ${has ? `<div class="card" id="h-set"><p class="small">${tr('Place of work')}</p><b>${esc(workText())}</b><button class="tint quiet" data-act="workchange" style="display:block;padding:0;margin-top:10px">${tr('Change')}</button></div>` : homeBox()}
      <p class="small" style="padding:0 6px">${tr(stops ? 'No fixed place of work? Tap Next. You can add one any time in Settings.' : 'No fixed place of work? Tap Start. You can add one any time in Settings.')}</p>
      <div class="dock"><div><button class="btn start" data-act="${stops ? 'topark' : 'begin'}">${tr(stops ? 'Next' : 'Start')}</button></div></div>
    </section>`;
    return;
  }
  if (U.homeStep) {
    const has = !!S.settings.homeId;
    app.innerHTML = `<section class="col">
      <button class="tint back" data-act="homeback">${tr('Back')}</button>
      <h1 class="big">${tr('Where is home?')}</h1>
      <p class="lead">${tr('Each day\'s first trip starts from home, so you never log leaving the house. Type your address once. You can change it any time in Settings.')}</p>
      ${has ? `<div class="card" id="h-set"><p class="small">${tr('Home')}</p><b>${esc(homeText())}</b><button class="tint quiet" data-act="homechange" style="display:block;padding:0;margin-top:10px">${tr('Change')}</button></div>` : homeBox()}
      <p class="small" style="padding:0 6px">${tr('Drove looks the address up on OpenStreetMap, a free map, and keeps it on this phone.')}</p>
      <div class="dock"><div>${has ? '' : `<p class="small" style="text-align:center;margin-bottom:10px">${tr(H.hits && H.hits.length ? 'Tap your address in the list above.' : 'Type your address and tap Find this address.')}</p>`}<button class="btn start" data-act="towork" ${has ? '' : 'disabled'}>${tr('Next')}</button></div></div>
    </section>`;
    return;
  }
  const isAuto = U.startStep === 'auto';
  app.innerHTML = `<section class="col">
    <button class="tint back" data-act="startback">${tr('Back')}</button>
    <h1 class="big">${tr(isAuto ? 'At each stop' : 'I\'ll write them in myself')}</h1>
    ${howCard(isAuto ? 'stops' : 'byhand', true)}
    <p class="small" style="padding:0 6px">${tr(isAuto ? 'Drove asks once to see where you are. It looks only when you open it, and everything stays on your phone.' : 'Everything stays on your phone.')}</p>
    <div class="dock"><div><button class="btn start" data-act="tohome">${tr('Next')}</button></div></div>
  </section>`;
}

/* who made the app: quiet grey, near the top of Help and at the bottom of Settings only. Never on a first screen and never on anything the app makes. */
const credit = () => `<p class="credit">${tr('Made by {site}', { site: `<a href="https://unfunded.ai/${es() ? 'es/' : ''}" target="_blank" rel="noopener">unfunded.ai</a>` })}</p>`;
/* The credit link in the app on an iPhone or iPad Home Screen. There the phone shows an outside link in a sheet over the app.
   This hands the link to Safari instead, so the app stays as it was. Everywhere else the link opens a new tab by itself.
   iOS 17.4 and later know the address x-safari-https. If Safari did not come up, the next tap opens the link the old way. */
let creditOldWay = false;
document.addEventListener('click', e => {
  const a = e.target.closest ? e.target.closest('.credit a') : null;
  if (!a || creditOldWay || navigator.standalone !== true || typeof Promise.withResolvers !== 'function') return;
  e.preventDefault();
  let left = false;
  const gone = () => { left = true; };
  const signs = [[document, 'visibilitychange'], [window, 'pagehide'], [window, 'blur']];
  signs.forEach(([on, what]) => on.addEventListener(what, gone));
  setTimeout(() => {
    signs.forEach(([on, what]) => on.removeEventListener(what, gone));
    if (!left && !document.hidden) creditOldWay = true;
  }, 1500);
  location.href = 'x-safari-' + a.href;
}, true);

/* ---------- sheets ---------- */
const sheetState = {};
function openSheet(html, mode) {
  endTour();
  sheetState.mode = mode;
  $('#sheet').innerHTML = html; $('#sheet').dataset.mode = mode || ''; $('#sheet-wrap').hidden = false; $('#sheet').scrollTop = 0;
  const f = $('#sheet input.field:not([type=date]):not([type=time])'); if (f && matchMedia('(min-width:700px) and (pointer:fine)').matches) f.focus();
}
function closeSheet() { endTour(); $('#sheet-wrap').hidden = true; $('#sheet').innerHTML = ''; sheetState.mode = null; }
// Settings: what is typed is kept as soon as it is typed, so tapping Español, Backup or Change the address never loses it
function keepSettings() {
  if (sheetState.mode !== 'settings' || !$('#st-name')) return;
  const rate = val('#st-rate').replace(',', '.');
  S.settings.name = val('#st-name'); if (!rate || parseFloat(rate) > 0) S.settings.rate = rate;
  S.settings.weekendPersonal = $('#st-weekend').checked; S.settings.showTime = $('#st-time').checked; save();
}
const head = (title, right) => `<div class="sheet-head"><h2>${title}</h2>${right === undefined ? `<span class="head-actions"><button class="guide" data-act="guide">${tr('Guide me')}</button><button class="tint" data-act="close">${tr('Close')}</button></span>` : right}</div>`;
const seg = (attr, on, a, b) => `<div class="seg wide" role="group"><button ${attr}="${a[0]}" aria-pressed="${on === a[0]}">${a[1]}</button><button ${attr}="${b[0]}" aria-pressed="${on === b[0]}">${b[1]}</button></div>`;

/* ---------- home: an address you type, and change any time. It never comes from the phone's location.
   Found on OpenStreetMap with a Find button (its rules don't allow searching on every key). */
const H = { q: '', hits: null, busy: false, what: 'home', list: false };   // what: 'home' or 'work', the address being typed
const addrText = pid => { const h = pid && place(pid); return h ? (h.addr ? h.addr + (h.city ? ', ' + h.city : '') : pname(h.id)) : ''; };
const homeText = () => addrText(S.settings.homeId);
const workText = () => { const w = S.settings.workId && place(S.settings.workId); return w && w.name && w.addr ? w.name + ' · ' + w.addr : addrText(S.settings.workId); };
const WORK_RULE = 'The drive straight between home and work stays out of your report. Every other drive goes in, also when you drive home from another place.';
function homeBox() {
  const work = H.what === 'work', typedOk = !work || U.startStep === 'manual' || (S.onboarded && !auto());   // At each stop has to find the place of work on the map, or it could never tell that you are there
  const rows = H.hits === null ? '' : H.hits.length
    ? `<p class="small strong">${tr('Tap your address')}</p><div class="list">${H.hits.map((h, i) => `<button class="row" data-homepick="${i}"><span class="t"><b>${esc(h.addr)}</b><small>${esc([h.city, h.state].filter(Boolean).join(', '))}</small></span></button>`).join('')}</div>
      ${typedOk ? `<button class="tint quiet" data-homepick="typed" style="justify-self:start;padding:0">${tr('Not in the list? Use it as I typed it')}</button>` : ''}`
    : !typedOk ? `<p class="note-bad">${tr(H.silent ? 'The free map did not answer just now. Try again in a minute.' : 'Drove could not find that address. Add the city, or check the spelling.')}</p>
      <p class="small">${tr('Or open Drove when you are at work. Then come back here in Settings and pick it from your places.')}</p>`
    : `<p class="note-bad">${tr(H.silent ? 'The free map did not answer just now. Try again in a minute, or use the address as you typed it.' : 'Drove could not find that address. Add the city, or check the spelling.')}</p>
      <button class="tint quiet" data-homepick="typed" style="justify-self:start;padding:0">${tr('Use it as I typed it')}</button>`;
  return `<div class="group" id="h-box"><label class="f">${tr(!work ? 'Your home address' : H.list ? 'Not in the list? Type the address.' : 'The address where you work')}<input class="field" id="h-q" autocomplete="${work ? 'off' : 'street-address'}" enterkeyhint="search" placeholder="${tr('Like: 1234 Main St, Van Nuys')}" value="${esc(H.q)}"></label>
    <button class="btn" data-act="homefind" ${H.busy ? 'disabled' : ''}>${tr(H.busy ? 'Looking…' : 'Find this address')}</button>
    <p class="note-bad" id="f-err" hidden></p><div id="h-res" class="group">${rows}</div></div>`;
}
async function homeFind() {
  H.q = val('#h-q'); if (!H.q) return setErr(tr(H.what === 'work' ? 'Type the address first.' : 'Type your home address first.'));
  H.busy = true; redrawHome();
  const ref = (S.last && place(S.last.placeId)) || null;
  const box = ref && ref.lat != null ? `&viewbox=${(ref.lon - .8).toFixed(3)},${(ref.lat + .6).toFixed(3)},${(ref.lon + .8).toFixed(3)},${(ref.lat - .6).toFixed(3)}` : '';
  try {
    const j = await getJSON(`${GEO_URL}search?format=jsonv2&limit=6&addressdetails=1&countrycodes=us&q=${encodeURIComponent(H.q)}${box}`);
    const seen = new Set();
    H.hits = (j || []).map(r => Object.assign({ lat: +r.lat, lon: +r.lon, state: (r.address || {}).state || '' }, fromAddress(r.address || {}, r)))
      .filter(h => h.addr && !seen.has(h.addr + h.city) && seen.add(h.addr + h.city)).slice(0, 5);
    H.silent = false;
  } catch (e) { H.hits = []; H.silent = true; }
  H.busy = false; redrawHome();
}
function redrawHome() { const b = $('#h-box'); if (b) { b.outerHTML = homeBox(); } }
// A new address, after moving or changing jobs, is for the drives from now on: the ones already in the book keep counting the way they did.
function keepOldDrives(home, work) {
  const { homeId, workId } = S.settings; if (!homeId || !workId) return;
  for (const t of S.trips) if (!t.kind && (everyday(t.fromId, t.toId) || everyday(t.fromId, t.toId, home, work))) t.kind = isWork(t) ? 'work' : 'personal';
}
function addressPlace(hit) {
  let p = hit.lat != null ? nearest({ lat: hit.lat, lon: hit.lon }, 40) : null;
  if (!p) { p = { id: id(), lat: hit.lat ?? null, lon: hit.lon ?? null, name: '', addr: hit.addr, street: hit.street || '', number: hit.number || '', city: hit.city || '' }; S.places.push(p); }
  return p;
}
function setHome(hit) { const p = addressPlace(hit); if (S.settings.homeId !== p.id) keepOldDrives(p.id, S.settings.workId); S.settings.homeId = p.id; H.q = ''; H.hits = null; save(); }
function setWork(pid) {
  if (samePlace(pid, S.settings.homeId)) { setErr(tr('That is your home address.')); return false; }
  if (S.settings.workId !== pid) keepOldDrives(S.settings.homeId, pid);
  S.settings.workId = pid; H.q = ''; H.hits = null; save(); return true;
}
function homeSheet() {
  H.q = ''; H.hits = null; H.what = 'home';
  openSheet(`${head(tr('Home'))}
    <p class="small">${tr('Each day\'s first trip starts from home. Drove looks the address up on OpenStreetMap, a free map, and keeps it on this phone.')}</p>
    ${S.settings.homeId ? `<div class="card"><p class="small">${tr('Home now')}</p><b>${esc(homeText())}</b></div>` : ''}
    ${homeBox()}`, 'home');
}
// places Drove already knows, the most visited first: one tap instead of typing, and it is exactly where they park
function workPlaces() {
  const n = {}; for (const t of S.trips) { n[t.fromId] = (n[t.fromId] || 0) + 1; n[t.toId] = (n[t.toId] || 0) + 1; }
  return S.places.filter(p => n[p.id] && p.id !== S.settings.workId && !samePlace(p.id, S.settings.homeId) && (p.lat != null || !auto())).sort((a, b) => n[b.id] - n[a.id]).slice(0, 5);
}
function workSheet() {
  H.q = ''; H.hits = null; H.what = 'work';
  const known = workPlaces(); H.list = known.length > 0;
  const has = S.settings.workId && place(S.settings.workId);
  openSheet(`${head(tr('Place of work'), `<button class="tint" data-act="close">${tr('Close')}</button>`)}
    <p class="small">${tr(WORK_RULE)}</p>
    ${has ? `<div class="card" id="w-now"><p class="small">${tr('Place of work now')}</p><b>${esc(workText())}</b><button class="tint quiet" data-act="workoff" style="display:block;padding:0;margin-top:10px">${tr('I have no fixed place of work')}</button></div>` : ''}
    ${known.length ? `<div class="group" id="w-known"><span class="small strong">${tr('Tap where you work')}</span><div class="list">${known.map(p => `<button class="row" data-workpick="${esc(p.id)}"><span class="t"><b>${esc(pname(p.id))}</b><small>${esc([p.name ? p.addr : '', p.city].filter(Boolean).join(', '))}</small></span></button>`).join('')}</div></div>
` : ''}
    ${homeBox()}`, 'work');
}

function placeGroups() {
  const groups = new Map();
  for (const p of S.places) {
    const key = p.street && p.number ? 'st:' + p.street.toLowerCase() : 'p:' + p.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  return [...groups.values()];
}
function suggest(q) {
  q = q.trim().toLowerCase(); if (!q) return [];
  const hit = p => [pname(p.id), p.name, p.addr, p.street, p.city, p.id === S.settings.homeId ? tr('Home') : ''].some(x => x && x.toLowerCase().includes(q));
  return placeGroups().filter(g => g.some(hit)).slice(0, 6);
}
function acHtml(groups, target) {
  if (!groups.length) return '';
  return `<div class="ac">${groups.map(g => {
    if (g.length === 1) { const p = g[0]; return `<button type="button" class="ac-row" data-pick="${esc(p.id)}" data-for="${target}"><span><b>${esc(pname(p.id))}</b><small>${esc(p.addr && p.addr !== pname(p.id) ? p.addr : p.city || '')}</small></span></button>`; }
    const named = g.find(p => p.name);
    return `<div class="ac-row"><button type="button" class="ac-pick" data-pick-group data-for="${target}"><b>${esc(named ? named.name : g[0].street)}</b><small>${esc(g[0].street)} · ${tr('{n} buildings', { n: g.length })}</small></button>
      <select aria-label="${tr('Which building')}" data-group-select data-for="${target}">${g.map(p => `<option value="${esc(p.id)}">${esc(p.number ? tr('No. {n}', { n: p.number }) : pname(p.id))}</option>`).join('')}</select></div>`;
  }).join('')}</div>`;
}

// Work or Personal on Add a trip follows the date, From and To, until the person picks one
function showKind() {
  if (sheetState.mode !== 'add' || sheetState.kindSet || !$('#f-to')) return;
  const w = workBy($('#f-date').value || ymd(new Date()), knownId(val('#f-from')) || sheetState.fromId, knownId(val('#f-to')) || sheetState.toId);
  $$('#sheet [data-sk]').forEach(b => b.setAttribute('aria-pressed', (b.dataset.sk === 'work') === w));
}
const dayTrips = date => S.trips.filter(t => t.date === date).sort(byTime);
// From: where the day's last trip ended (by hand, each trip starts where the last one stopped), else home
function startOf(date) { const last = dayTrips(date).pop(); return last ? last.toId : (date === ymd(new Date()) && auto() && S.last?.placeId) || S.settings.homeId || null; }
function addSheet() {
  const today = ymd(new Date()), w = workBy(today), lastToday = dayTrips(today).pop();
  Object.assign(sheetState, { kindSet: false, timeSet: false, fromId: startOf(today), toId: null, kind: null, autoMi: null, placed: false, ask: null });
  const showT = S.settings.showTime || !!lastToday;   // the day has trips: show when, so a forgotten trip can go in its place
  openSheet(`${head(tr('Add a trip'))}
    <div class="${showT ? 'pair' : ''}"><label class="f">${tr('Date')}<input class="field" type="date" id="f-date" value="${today}" max="${today}"></label>
    <label class="f" ${showT ? '' : 'hidden'}>${tr('Arrived')}<input class="field" type="time" id="f-time" value="${placeTime(today, sheetState.fromId, null)}"></label></div>
    <div class="ac-wrap"><label class="f">${tr('From')}<input class="field" id="f-from" autocomplete="off" placeholder="${tr('Where you started')}" value="${sheetState.fromId ? esc(pname(sheetState.fromId)) : ''}"></label><div id="ac-from"></div></div>
    <div class="ac-wrap"><label class="f">${tr('To')}<input class="field" id="f-to" autocomplete="off" placeholder="${tr('Where you went')}"></label><div id="ac-to"></div></div>
    <label class="f">${tr('Miles')}<input class="field" id="f-miles" inputmode="decimal" placeholder="${tr('Drove works it out')}"></label>
    <div class="miles-row"><button class="tint quiet" data-act="map" style="justify-self:start;padding:0">${tr('Check the miles on a map')}</button>
    <label class="switch" id="f-back-row">${tr('And back')}<input type="checkbox" id="f-back"></label></div>
    <div class="seg wide" role="group" id="f-kind" aria-label="${tr('Work or personal')}"><button data-sk="work" aria-pressed="${w}">${tr('Work')}</button><button data-sk="personal" aria-pressed="${!w}">${tr('Personal')}</button></div>
    <label class="f">${tr('Why, if you like')}<input class="field" id="f-why" placeholder="${tr('Like: Job at Oak Hill')}"></label>
    <p class="note-bad" id="f-err" hidden></p>
    <button class="btn go" data-act="saveadd">${tr('Save')}</button>`, 'add');
}
function editSheet(tid) {
  const t = S.trips.find(x => x.id === tid); if (!t) return;
  Object.assign(sheetState, { kindSet: false, tripId: tid, kind: t.kind });
  const w = isWork(t);
  openSheet(`${head(tr('Trip'))}
    <div class="${S.settings.showTime ? 'pair' : ''}"><label class="f">${tr('Date')}<input class="field" type="date" id="f-date" value="${esc(t.date)}" max="${ymd(new Date())}"></label>
    <label class="f" ${S.settings.showTime ? '' : 'hidden'}>${tr('Arrived')}<input class="field" type="time" id="f-time" value="${esc(t.time || '12:00')}"></label></div>
    <label class="f">${tr('From')}<input class="field" id="f-fromname" value="${esc(pname(t.fromId))}"></label>
    <label class="f">${tr('To')}<input class="field" id="f-toname" value="${esc(pname(t.toId))}"></label>
    <p class="small" style="margin-top:-8px">${tr('Type another place you\'ve been to, or give this place a name like Oak Hill job.')}</p>
    <label class="f">${tr('Miles')}<input class="field" id="f-miles" inputmode="decimal" value="${esc(t.miles ?? '')}" placeholder="0"></label>
    <div class="seg wide" role="group" id="f-kind" aria-label="${tr('Work or personal')}"><button data-sk="work" aria-pressed="${w}">${tr('Work')}</button><button data-sk="personal" aria-pressed="${!w}">${tr('Personal')}</button></div>
    <label class="f">${tr('Why, if you like')}<input class="field" id="f-why" value="${esc(t.why)}" placeholder="${tr('Like: Job at Oak Hill')}"></label>
    <p class="note-bad" id="f-err" hidden></p>
    <div><button class="btn go" data-act="saveedit">${tr('Save')}</button><button class="btn" data-act="missed">${tr('I stopped somewhere on the way')}</button><button class="btn" data-act="deltrip">${tr('Delete this trip')}</button></div>`, 'edit');
}
/* ---------- a stop that was forgotten ----------
   Someone who taps at each stop and forgot one adds it later with Add a trip. Only they know when they were there, so Drove asks,
   with the day's own stops as the answers, and splits the trip that skipped it. Asked only when the day leaves room for doubt:
   From is still as Drove filled it in (the day's last stop), or it is a place Drove already wrote down another trip from. */
function stopChoices(date, fromId, toId) {
  const day = dayTrips(date), last = day[day.length - 1], f = $('#f-from');
  if (!last || ($('#f-back') && $('#f-back').checked)) return null;
  const fits = t => t.fromId !== toId && t.toId !== toId;
  if (fromId !== last.toId) {
    if (sheetState.timeSet) return null;   // they said what time it was, and that puts it in its place
    const c = day.filter(t => t.fromId === fromId && fits(t));
    return c.length ? { c, after: null } : null;
  }
  if (!auto() || !day.some(t => t.auto) || toId === S.settings.homeId || f.value !== f.defaultValue) return null;
  const c = day.filter(fits);
  return c.length ? { c, after: last.toId } : null;
}
function askWhen(toId, { c, after }) {
  sheetState.ask = { ids: c.map(t => t.id), toId };
  const row = (act, i, text) => `<button class="row how-row" data-act="${act}" data-i="${i}"><span class="t"><b>${text}</b></span><span class="chev"></span></button>`;
  const q = document.createElement('div'); q.id = 'ask';
  q.innerHTML = `${head(tr('When did you stop at {place}?', { place: esc(pname(toId)) }), `<button class="tint" data-act="askback">${tr('Back')}</button>`)}
    <p class="small" id="ask-note">${tr('Tap one. Drove fixes the miles.')}</p>
    <div class="list">${c.map((t, i) => row('between', i, tr('Between {from} and {to}', { from: esc(pname(t.fromId)), to: esc(pname(t.toId)) }))).join('')}${row('notbetween', '', after ? tr('After {place}', { place: esc(pname(after)) }) : tr('It was a trip of its own'))}</div>`;
  askBack(); $('#sheet').appendChild(q); $('#sheet').scrollTop = 0;
}
function askBack() { const q = $('#ask'); if (q) q.remove(); return !!q; }
// One trip becomes two, with the stop in between. Both miles are worked out first, then the trip is changed.
async function splitTrip(t, bId, more = {}) {
  await findPlace(place(bId));
  const a = await milesBetween(t.fromId, bId), b = await milesBetween(bId, t.toId);
  const prev = dayTrips(t.date).filter(x => x.id !== t.id && toMin(x.time) < toMin(t.time)).pop();
  const start = prev ? toMin(prev.time) : toMin(t.time) - 60, at = more.time && toMin(more.time) > start && toMin(more.time) < toMin(t.time) ? more.time : fromMin((start + toMin(t.time)) / 2);
  S.trips.push({ id: id(), date: t.date, time: at, fromId: t.fromId, toId: bId, miles: a, kind: more.kind || t.kind, why: more.why || '', auto: false });
  t.fromId = bId; t.miles = b;
  return a != null && b != null;
}
function missedSheet(tid) {
  const t = S.trips.find(x => x.id === tid); if (!t) return;
  Object.assign(sheetState, { tripId: tid, stopId: null });
  openSheet(`${head(tr('A stop you missed'))}
    <p class="small">${tr('This trip went from {from} to {to}. Where did you stop on the way? Drove splits it into two trips and works out the miles.', { from: esc(pname(t.fromId)), to: esc(pname(t.toId)) })}</p>
    <div class="ac-wrap"><label class="f">${tr('Stopped at')}<input class="field" id="f-stop" autocomplete="off" placeholder="${tr('Like: Oak Hill job')}"></label><div id="ac-stop"></div></div>
    <p class="note-bad" id="f-err" hidden></p>
    <button class="btn go" data-act="savemissed">${tr('Save')}</button>`, 'missed');
}
// What the report covers: 1 week, 2 weeks or 1 month (people send it each week, each pay period or each month), or dates typed in
function periodRange(p) {
  const [, , a, b] = weekRange(U.weekOffset);
  if (p === '2weeks') { const s = new Date(a); s.setDate(s.getDate() - 7); return [ymd(s), ymd(b)]; }
  if (p === 'month') {
    const t = U.weekOffset === 0 ? new Date() : b;
    let y = t.getFullYear(), m = t.getMonth();
    if (U.weekOffset === 0 && t.getDate() <= 7) { m--; if (m < 0) { m = 11; y--; } }   // early in the month: last month is the one to send
    return [ymd(new Date(y, m, 1)), ymd(new Date(y, m + 1, 0))];
  }
  return [ymd(a), ymd(b)];
}
const rangeTrips = (from, to) => S.trips.filter(t => t.date >= from && t.date <= to && isWork(t)).sort(byTime);
function sendSum() {
  const from = sheetState.from, to = sheetState.to, wk = rangeTrips(from, to);
  const r = parseFloat(val('#s-rate').replace(',', '.'));
  const m = wk.reduce((s, t) => s + (t.miles || 0), 0), v = wk.reduce((s, t) => s + amount(t.miles, r > 0 ? r : rateFor(t.date)), 0);
  const a = parseYmd(from), b = parseYmd(to);
  const box = $('#s-sum'); if (!box) return;
  box.innerHTML = `<div class="row"><span>${tr('Dates')}</span><b>${rangeText(a, b)}, ${b.getFullYear()}</b></div><div class="row"><span>${tr('Work trips')}</span><b>${wk.length}</b></div><div class="row"><span>${tr('Miles')}</span><b>${miles(m)}</b></div><div class="row"><span>${tr('Total')}</span><b id="s-total">${money(v)}</b></div>`;
  const send = $('[data-act=dosend]'); if (send) send.disabled = !wk.length;
  const none = $('#s-none'); if (none) none.hidden = !!wk.length;
}
function sendSheet() {
  const p = ['week', '2weeks', 'month'].includes(S.settings.period) ? S.settings.period : 'week';
  [sheetState.from, sheetState.to] = periodRange(p);
  // early in a new week there is nothing yet: open last week instead
  if (p === 'week' && U.weekOffset === 0 && !rangeTrips(sheetState.from, sheetState.to).length) { const a = parseYmd(sheetState.from), b = parseYmd(sheetState.to); a.setDate(a.getDate() - 7); b.setDate(b.getDate() - 7); if (rangeTrips(ymd(a), ymd(b)).length) [sheetState.from, sheetState.to] = [ymd(a), ymd(b)]; }
  sheetState.format = sheetState.format || 'csv';
  openSheet(`${head(tr('Send report'))}
    ${howLink('send')}
    <div class="group" id="s-period"><span class="small strong">${tr('The report covers')}</span>
      <div class="seg wide three" role="group"><button data-period="week" aria-pressed="${p === 'week'}">${tr('1 week')}</button><button data-period="2weeks" aria-pressed="${p === '2weeks'}">${tr('2 weeks')}</button><button data-period="month" aria-pressed="${p === 'month'}">${tr('1 month')}</button></div>
      <div class="pair"><label class="f">${tr('From')}<input class="field" type="date" id="s-from" value="${esc(sheetState.from)}"></label><label class="f">${tr('To')}<input class="field" type="date" id="s-to" value="${esc(sheetState.to)}"></label></div></div>
    <div class="list" id="s-sum"></div>
    <p class="note-bad" id="s-none" hidden>${tr('No Work trips in these dates.')}</p>
    <label class="f">${tr('Your name, for the report')}<input class="field" id="s-name" value="${esc(S.settings.name)}" placeholder="${tr('Your name')}"></label>
    <label class="f">${tr('Rate per mile')}<input class="field" id="s-rate" inputmode="decimal" value="${esc(S.settings.rate)}" placeholder="${irsRate(sheetState.from) !== irsRate(sheetState.to) ? tr('IRS rate, by trip date') : tr('IRS rate ({rate})', { rate: rateText(irsRate(sheetState.to)) })}"></label>
    <p class="small" style="margin-top:-8px">${tr('Leave it empty to use the IRS rate, or type the rate your company pays.')}</p>
    <div class="group" id="s-format"><span class="small strong">${tr('Send it as')}</span>${seg('data-fmt', sheetState.format, ['pdf', 'PDF'], ['csv', tr('Spreadsheet')])}</div>
    <div class="group" id="s-lang"><span class="small strong">${tr('Report language')}</span>${seg('data-rlang', S.settings.reportLang === 'es' ? 'es' : 'en', ['en', 'English'], ['es', 'Español'])}</div>
    <p class="small" id="s-why-note" style="margin-top:-8px" ${whyNote().show ? '' : 'hidden'}>${esc(whyNote().text)}</p>
    <p class="small">${tr('Only Work trips go in. Personal trips stay on this phone.')} ${tr(canShareFiles() ? 'Send opens your phone’s share menu: pick email or text, and who gets it.' : 'Send saves the report as a file. Then attach it to an email.')}</p>
    <button class="btn go" data-act="dosend">${tr('Send')}</button>`, 'send');
  sendSum();
}
// (27 Dec 2026) said on the Send report sheet only when the report is in another language than the app: that is the only time the notes are sent off
function whyNote() {
  const r = S.settings.reportLang === 'es' ? 'es' : 'en', a = S.settings.lang === 'es' ? 'es' : 'en';
  return { show: !DEMO && r !== a, text: tr(r === 'en' ? 'What you typed under Why is translated into English for this report. Only those words go to unfunded.ai for that. Nothing is kept.' : 'What you typed under Why is translated into Spanish for this report. Only those words go to unfunded.ai for that. Nothing is kept.') };
}
function settingsSheet() {
  const home = S.settings.homeId && place(S.settings.homeId), work = S.settings.workId && place(S.settings.workId);
  const last = S.lastBackup ? new Date(S.lastBackup) : null;
  const M = MONTHS[L()];
  const lastText = last ? tr('Last backup: {date}', { date: es() ? last.getDate() + ' de ' + M[last.getMonth()] : M[last.getMonth()] + ' ' + last.getDate() }) : tr('No backup yet.');
  openSheet(`${head(tr('Settings'))}
    <div class="group" id="st-lang"><span class="small strong">${tr('Language')}</span>${seg('data-lang', S.settings.lang, ['en', 'English'], ['es', 'Español'])}</div>
    <div class="group" id="st-mode"><span class="small strong">${tr('Trips are saved')}</span>${seg('data-mode', S.settings.mode === 'manual' ? 'manual' : 'auto', ['auto', tr('At each stop')], ['manual', tr('By hand')])}</div>
    ${HOW ? `<div class="group" id="st-how"><span class="small strong">${tr('Watch how it works')}</span>${howList()}</div>` : ''}
    <label class="f">${tr('Your name, for reports')}<input class="field" id="st-name" value="${esc(S.settings.name)}" placeholder="${tr('Your name')}"></label>
    <label class="f">${tr('Rate per mile')}<input class="field" id="st-rate" inputmode="decimal" value="${esc(S.settings.rate)}" placeholder="${irsNow()}"></label>
    <div class="list"><label class="switch" id="st-weekend-row">${tr('Weekend trips count as Personal')}<input type="checkbox" id="st-weekend" ${S.settings.weekendPersonal ? 'checked' : ''}></label><label class="switch" id="st-time-row">${tr('Show the time of each trip')}<input type="checkbox" id="st-time" ${S.settings.showTime ? 'checked' : ''}></label></div>
    <div class="card" id="st-home"><p class="small">${tr('Home')}</p><b>${home ? esc(homeText()) : tr('Not set yet')}</b>
      <p class="small" style="margin-top:8px">${tr('Each day\'s first trip starts from home.')}</p>
      <button class="btn" data-act="homeedit" style="margin-top:14px">${tr(home ? 'Change the address' : 'Add your home address')}</button></div>
    <div class="card" id="st-work"><p class="small">${tr('Place of work')}</p><b>${work ? esc(workText()) : tr('Not set yet')}</b>
      <p class="small" style="margin-top:8px">${tr(WORK_RULE)}</p>
      <button class="btn" data-act="workedit" style="margin-top:14px">${tr(work ? 'Change the address' : 'Add your place of work')}</button></div>
    <div class="card" id="st-backup"><b>${tr('Backup')}</b>
      <p class="small" style="margin-top:6px">${tr('Everything is kept on this phone only. Save a backup file now and then, and send it to your own email or Drive, so a lost phone doesn\'t mean a lost mileage book.')}</p>
      <p class="small strong" style="margin-top:8px">${lastText}</p>
      <div style="margin-top:14px"><button class="btn go" data-act="backup">${tr('Save a backup file')}</button><button class="btn" data-act="restore">${tr('Open a backup file')}</button></div></div>
    <button class="btn go" data-act="savesettings">${tr('Save')}</button>
    <button class="tint center" data-act="wipe" style="color:var(--bad)">${tr('Delete everything')}</button>
    ${credit()}
`, 'settings');
}

/* ---------- help ---------- */
// Each topic: group, title, extra search words, steps, and an optional Show me tour.
const TOPICS = [
  { g: 'Start here', t: 'How Drove works', k: 'start begin how works open log automatic empezar como funciona use explain learn morning leave every day each stop @how usar explicar @when understand', s: [
    'At each stop: every time you park, open Drove. It writes the trip down by itself.',
    'Open it when you get back home too.',
    'Forgot a stop? Tap Add a trip and type where you went. Drove asks when you were there and fixes the miles.',
    'You never have to close Drove. If it is already showing when you unlock your phone, you don\'t have to tap anything.',
    'Each day starts from home by itself. Nothing to tap in the morning.',
    'By hand: after a job, or at the end of the day, tap Add a trip and type where you went. Drove finds the miles.',
    'When your report is due, check the list and tap Send report.'], show: 'main' },
  { g: 'Start here', t: 'Do I press anything inside Drove?', k: 'push press button tap open closed background automatic nothing inside boton tocar abrir cerrada adentro automatico touch click do locked lock pocket screen again @when', s: [
    'No. Every time you park, open Drove. That\'s all.',
    'To open Drove, press the Drove picture on your Home Screen, like any other app. Drove sees where you are and saves the drive by itself.',
    'Wait until it says Logged just now. Then put your phone away.',
    'It doesn\'t matter if Drove was closed, or still open from before. Is Drove already on the screen when you unlock your phone? Then you do nothing.',
    'Drove can\'t see you while you drive. If you don\'t open it where you park, it doesn\'t know that you stopped.'] },
  { g: 'Start here', t: 'Can I close Drove?', k: 'close shut leave keep open background swipe pocket done finished after when @close cerrar dejar abierta @logged finished worked wait esperar long', s: [
    'Yes. Wait until it says Logged just now. Then close it, or leave it open. It doesn\'t matter.',
    'At your next stop, open Drove again.'] },
  { g: 'Start here', t: 'Which drives go in the report', k: 'count counts commute home work errand place of work office headquarters report which personal cuenta cuentan casa trabajo oficina mandado reporte @count why not included missing empty store groceries lunch shop personal errand end of day pagan @own @fixedwork', s: [
    'Put your home and your place of work in Settings. Then Drove knows by itself.',
    'Straight between home and work: not in the report.',
    'Home to another place, from there to work, or from there back home: in the report.',
    'Stopped for something of your own, like groceries? Don\'t open Drove there.',
    'Is one wrong? Press Work or Personal next to it in the week list.',
    'No fixed place of work? Leave it empty. Then every drive is in the report until you press Personal.'], show: 'work' },
  { g: 'Start here', t: 'At each stop or by hand', k: 'automatic manual by hand choose mode type write each stop automatico mano parada @hand switch turn off stop change mode myself yourself', s: [
    'At each stop: every time you park, open Drove, and it saves the trip for you.',
    'By hand: tap Add a trip and type where you went. Drove finds the miles.',
    'Change it any time: open Settings and pick By hand or At each stop under Trips are saved.'], show: 'mode' },
  { g: 'Start here', t: 'Put Drove on your Home Screen', k: 'install home screen icon add app iphone android safari chrome instalar icono pantalla @install find download app store where lost icon descargar bajar encontrar', s: [
    'iPhone or iPad: tap Share. In Safari, look at the bottom or under More. In Chrome, look at the top next to the address. In other browsers, open the menu.',
    'Tap Add to Home Screen, turn on Open as Web App if you see it, then tap Add.',
    'Android: tap the menu (three dots) and choose Install app or Add to Home screen.',
    'From now on, open Drove from its icon. Everything is saved inside that icon.'] },
  { g: 'Start here', t: 'Allow Drove to see where you are', k: 'location permission allow gps where denied not allowed ubicacion permiso @gps turn on off ask says cannot find activar permitir', s: [
    'The first time, your phone asks if Drove may use your location. Tap Allow.',
    'iPhone: if you tapped Don\'t Allow, open Settings, then Privacy & Security, then Location Services. Turn it on, and allow it While Using for the browser you used to add Drove (Safari Websites or Chrome).',
    'Android: press and hold the Drove icon, tap App info, then Permissions, then Location, and choose Allow only while using the app.',
    'Drove only looks when you open it. It never follows you.'] },
  { g: 'Every day', t: 'Going to a different place today', k: 'different another other building office headquarters errand far usual normal new address elsewhere otro lugar edificio oficina sede mandado lejos distinto @other two places supplies materials pick up client customer visit instead comprar materiales cliente visitar', s: [
    'Not going to your usual place? Do the same as every day. Park, then open Drove.',
    'Drove sees where you are. It doesn\'t matter if you have never been there before.',
    'Going on to work after that? Open Drove again when you park at work.',
    'Open it when you get home too.',
    'By hand: tap Add a trip and type the address under To. Drove finds the miles.'] },
  { g: 'Every day', t: 'Forgot to open Drove', k: 'forgot forget missed tap late remember olvide abrir tocar tarde @forgot @later yesterday next day didnt open never ayer dia siguiente', s: [
    'Still parked there? Open Drove now. It\'s not too late.',
    'Already gone? Open Drove at your next stop, like always.',
    'Then tap Add a trip and type the place you forgot. Drove asks when you were there and fixes the miles.'], show: 'add' },
  { g: 'Every day', t: 'Undo a stop logged by mistake', k: 'undo mistake wrong opened by accident remove deshacer error @undo delete trip cancel take out get rid duplicate twice borrar viaje quitar doble @logged', s: [
    'Right after Drove logs a stop, a card says Logged just now.',
    'Tap Undo on that card. The trip is taken out.',
    'Later, tap the trip and choose Delete this trip.'], show: 'undo' },
  { g: 'Every day', t: 'Why nothing was logged', k: 'nothing logged not working same place short rough no funciona @notlog broken problem empty missing record save show guardo anoto registro falla', s: [
    'You opened Drove at the same place as last time.',
    'You only moved to another building on the same job site.',
    'The drive was very short.',
    'Your device only knows roughly where you are, like most computers.',
    'Drove is not allowed to see where you are. See Allow Drove to see where you are.'] },
  { g: 'Every day', t: 'Add a trip', k: 'add manual type write forgot trip back return round agregar escribir olvide regreso vuelta @hand @back both ways there missing enter put in myself ida @typemiles @why', s: [
    'Tap Add a trip, under Today.',
    'Type where you started and where you went. Places you have been to before show up as you type. Tap one.',
    'Drove fills in the miles. If it can\'t, type them or tap Check the miles on a map.',
    'Drove back the same way? Turn on And back, and Drove saves the trip back too.',
    'Tap Save.'], show: 'add' },
  { g: 'Every day', t: 'Forgot the trip from home in the morning', k: 'forgot morning home first trip order chronological drag olvide manana casa orden @morning', s: [
    'Tap Add a trip.',
    'From: Home (Drove may fill in where your last trip ended; change it to Home). To: your first job.',
    'Tap Save. The trip goes before your first job of the day by itself.'], show: 'add' },
  { g: 'Every day', t: 'A stop you missed on the way', k: 'missed stop split between forgot to open parada dividir @between middle two trips one camino medio', s: [
    'Tap the trip that skipped the stop.',
    'Tap I stopped somewhere on the way.',
    'Type the place and tap Save. Drove splits it into two trips with the right miles.'], show: 'missed' },
  { g: 'Every day', t: 'Change a trip', k: 'edit change fix miles time date wrong cambiar corregir @edit correct incorrect update address place number delete editar arreglar mal direccion equivocado @typemiles @why reason motivo', s: [
    'Tap the trip in Today or in the week list.',
    'Change the date, places, miles or the reason.',
    'Tap Save. If you change the miles, Drove remembers them for next time.'], show: 'edit' },
  { g: 'Places', t: 'Give a place a name', k: 'name rename place job address nombre lugar @name call called shows label llamar', s: [
    'Tap a trip that goes to the place.',
    'In To, type a name you will recognize, like Oak Hill job.',
    'Tap Save. A place with no name yet gets the name on every trip to it.'], show: 'edit' },
  { g: 'Places', t: 'Job sites with several buildings', k: 'building buildings campus hoa complex number edificio @campus walk walked next same property many address caminar mismo varios', s: [
    'Moving between buildings on the same site is not logged as a trip.',
    'When you add a trip by hand, buildings on the same street show up once, with a small list to pick the building.'] },
  { g: 'Places', t: 'Home', k: 'home house address start of day move moved casa direccion @moved live new address change where leave vivo nueva cambie mude', s: [
    'You type your home address when you start Drove.',
    'Each day\'s first trip starts from home, so you never log leaving the house.',
    'Moved? Tap Settings, then Change the address. Type the new address, tap Find this address, then tap it in the list.'], show: 'home' },
  { g: 'Places', t: 'Place of work', k: 'work job office headquarters company address commute trabajo oficina empresa direccion @workplace set add enter put fixed new office change where poner donde nueva @fixedwork', s: [
    'Tap Settings, then Add your place of work.',
    'Tap it in the list if you have been there with Drove. Or type the address, tap Find this address, then tap it in the list.',
    'New job? Tap Change the address. The drives already in your book stay the way they are.'], show: 'work' },
  { g: 'The week', t: 'Work or personal', k: 'work personal switch business private trabajo @personal private own mark change not @own', s: [
    'Every trip in the week list has a Work and a Personal switch.',
    'Trips start as Work, weekends too. Only the drive straight between home and your place of work starts as Personal.',
    'Is one wrong? Tap the other one.',
    'Only Work trips go in your report.'], show: 'week' },
  { g: 'The week', t: 'Show the time of each trip', k: '@time clock hour arrived hora when o clock see hours que horas', s: [
    'Drove keeps your trips in order without showing the time.',
    'If you want to see the time, open Settings and turn on Show the time of each trip.'], show: 'showtime' },
  { g: 'The week', t: 'Weekend trips', k: '@weekend weekend saturday sunday fin de semana sabado domingo on call guardia', s: [
    'Weekend trips start as Work too, for when you are on call.',
    'If you never drive for work on weekends, open Settings and turn on Weekend trips count as Personal.'], show: 'weekend' },
  { g: 'The week', t: 'Send the report', k: 'send report pdf spreadsheet excel email boss company enviar reporte jefe @send print hand in give turn office hr name how get where file mandar imprimir correo entregar oficina archivo nombre', s: [
    'Tap Send report, under the week.',
    'Pick what it covers: 1 week, 2 weeks or 1 month. Or set the dates yourself.',
    'Check your name and the rate per mile.',
    'Choose PDF or Spreadsheet and the report language, then tap Send.',
    'Your phone\'s share menu opens. Pick email, text or save.'], show: 'send' },
  { g: 'The week', t: 'Rate per mile', k: 'rate irs money cents per mile pay tarifa dinero @rate how much paid reimburse reimbursement amount dollars worth cuanto pagan pago reembolso', s: [
    'Leave the rate empty and Drove uses the IRS rate for each trip\'s date.',
    'If your company pays a different rate, type it in Settings or on the Send report screen, like 0.70.'], show: 'rate' },
  { g: 'The week', t: 'Last week and older weeks', k: 'last week previous older history semana pasada see look find old before month past ver antes mes anterior @older', s: [
    'Under the week\'s title, tap Previous week or Next week.',
    'You can send the report for any week.'], show: 'weeks' },
  { g: 'Your data', t: 'Back up your mileage book', k: 'backup back up save copy lost phone respaldo copia @lost stolen broken gone keep safe perder perdi robaron guardar gone', s: [
    'Your trips are kept on this phone only. If the phone is lost or broken, they are gone.',
    'Open Settings and tap Save a backup file.',
    'Your phone\'s share menu opens. Send the file to your own email, or save it in Google Drive or iCloud.',
    'Once a month, Drove reminds you with a small card on Today.'], show: 'backup' },
  { g: 'Your data', t: 'Move to a new phone', k: 'new phone restore move open backup nuevo telefono celular @newphone lost broken stolen get back transfer switch recuperar pasar cambiar', s: [
    'On the new phone, open Drove and put it on the Home Screen.',
    'Open Settings and tap Open a backup file.',
    'Pick the backup file from your email or Drive. All your trips are back.'], show: 'backup' },
  { g: 'Your data', t: 'What Drove sends', k: 'privacy data map openstreetmap send track privacidad @privacy boss see watch spy follow know where am safe secret jefe ver espiar seguir saber donde seguro', s: [
    'Drove looks at where you are only when you open it.',
    'To find addresses and road miles, it asks the free OpenStreetMap service. It sends the map points and the places you type, never your name.',
    'Your trips and reports never leave your phone unless you send them.',
    'If you send a report in a different language than you use Drove in, only the words you typed under Why go to unfunded.ai, to be translated. Nothing is kept.',
    'Addresses and miles © OpenStreetMap contributors.'] },
  { g: 'Your data', t: 'Español', k: 'spanish espanol idioma language @lang english ingles change translate cambiar traducir', s: [
    'Open Settings and choose Español under Language.',
    'The report can be in English or Spanish. Choose it on the Send report screen.'], show: 'lang' },
  { g: 'Your data', t: 'Delete everything', k: 'delete erase wipe start over borrar todo @wipe reset clear all fresh again empezar nuevo reiniciar', s: [
    'Open Settings and tap Delete everything at the bottom.',
    'Save a backup file first if you might want your trips back.'] }
];
/* ---------- the search in Help: ask it the way you would say it (29 Dec 2026) ----------
   People type a whole problem, like in Google. The small words are skipped, words that mean the same count as one, a typing mistake is forgiven,
   and the best answer comes up already open. When it is not sure, the closest three. It never says only "nothing found".
   Everything happens here in the app: what somebody types is not sent or kept. */
const plain = x => String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’`]/g, '').replace(/<[^>]+>/g, ' ').replace(/[^a-z0-9@]+/g, ' ').replace(/home ?screen/g, 'homescreen').trim();
const SMALL = new Set(('a i no not dont didnt doesnt isnt wasnt wont cant cannot couldnt anything never idea back today hoy someone all an the to my me we our ours us you your yours it its is are was were be been being am im ive id ill do does did done if then than when what whats how why where who which can could should would will shall may might must '
  + 'have has had having need needs want wants for of on in at with that thats this these those there theres here so and or but because just also too very really get gets getting got go goes going went from by about any some as into out up she her hers he his him they them their '
  + 'drove app application thing things please help hi hello say says said tell know think make makes made put use one lets let still even only like time day days way every all let trip trips drive drives drove driving driven ride rides '
  + 'el la los las lo un una unos unas de del al a en y o que como cuando donde por para con sin mi mis me tu tus te su sus se es son soy estoy esta estan estaba era fue fui ser si yo ella ellos nos hay ha he han tengo tiene tener quiero quiere puedo puede hago hacer hace debo voy va van ir ya muy mas pero porque cual cuales eso esto ese este aplicacion viaje viajes manejo manejar algun alguna algo cada dia dias vez cosa ayuda').split(' '));
// what a whole phrase means. The mark on the right stands in the words (k) of the topics it belongs to.
const SAYS = [
  [/\b(not|isnt|doesnt|dont|didnt|wont|cant|never|no|nothing|nunca|nada)( \w+){0,3} (sav\w*|record\w*|log\w*|show\w*|regist\w*|guard\w*|anot\w*|grab\w*|appear\w*|sale|aparec\w*|sali\w*|count\w*)\b(?! in)/, '@notlog'],
  [/\b(trip|drive|one|stop|viaje|parada)s?( is| was| are)? missing\b|\bwhere (did|is|are|were) (my|the) (trips?|drives?|miles)\b|\bfalta\w*( \w+){0,2} viajes?\b/, '@notlog'],
  [/\b(not|isnt|doesnt|dont|didnt|wont|stopped|no|never) (really |even )?(working|work|funciona\w*|sirve)\b(?! (on|in|at|there|here|for)\b)/, '@notlog'],
  [/\b(you ?re|youre|estas) (still )?(at|en)\b|\bnothing (new|happen\w*)\b|\bnada nuevo\b|\bya estoy en\b|\b(doesnt|dont|didnt|not|no) (do|doing|hace) (anything|nothing|nada)( when i open| when you open|$)/, '@notlog'],
  [/\b(leave|leaving|left|keep|stay\w*|remain\w*|have it|has to be|needs? to be|must be|deja\w*|queda\w*)( \w+){0,3} (open|closed|running|on|abiert\w*|cerrad\w*)\b/, '@close'],
  [/\b(clos\w+|shut|swip\w+|quit|cerr\w+|cierr\w+)\b/, '@close'],
  [/\b(start|starting|begin) (all )?(over|again|fresh)\b|\bfrom scratch\b|\b(delete|erase|clear|borra\w*) (everything|all|todo\w*)\b|\bde nuevo\b|\bdesde cero\b/, '@wipe'],
  [/\b(there and back|round ?trip|both ways|and back|ida y vuelta|de regreso|same way|regrese|volvi)\b/, '@back'],
  [/\b(weekends?|saturdays?|sundays?|sabados?|domingos?|fin de semana|on call)\b/, '@weekend'],
  [/\b(on (my|the|our) way|in ?between|between|along the way|en el camino|entre)\b/, '@between'],
  [/\b(parking lot|estacionamiento|parqueo)\b|\b(same|next|many|several|multiple|mismo|misma|varios|muchos)( \w+){0,2} (site|address|property|buildings?|complex|edificios?|direccion|propiedad)\b|\bbuildings\b( \w+){0,4} \bsame\b/, '@campus'],
  [/\b(track\w*|follow\w*|spy\w*|watch\w*|see\w*|sees|know\w*|espi\w*|sigue\w*|ver|sabe\w*|ve)( \w+){0,3} (me|where i am|where i go|where im|donde estoy|donde voy|donde ando)\b|\b(track\w*|spy\w*|spies|privacy|private|privacidad|rastre\w*)\b/, '@privacy'],
  [/\b(not|isnt|arent|no es) (mine|ours|my usual|my normal|mio|mia|nuestro)\b|\b(not|instead of|other than|different from|no es|en vez de|en lugar de|not to|not at)( \w+){0,2} (work|office|hq|headquarters|workplace|job|trabajo|oficina|sede)\b/, '@other'],
  [/\b(another|other|different|new|two|three|otro|otra|otros|distint\w*|diferente|dos|tres)( \w+){0,2} (place|places|building|buildings|location|locations|site|sites|job|jobs|office|property|properties|town|city|lugar|lugares|edificio|edificios|sitio|trabajo|propiedad)\b(?! address)|\bsomewhere else\b|\belsewhere\b/, '@other'],
  [/\b(no|not|stop|dont want|turn off|quitar)( \w+){0,4} automatic\w*\b|\b(by hand|manual\w*|myself|yourself|type (it|them|a trip|my trips)|write (it|them)|a mano|yo mismo|yo misma)\b/, '@hand'],
  [/\bon (my|an|a|the|her|his) (ipad|tablet|android|samsung)\b|\b(homescreen|install\w*|download\w*|pantalla de inicio|descarg\w*|instal\w*)\b|\b(cant|cannot|dont|where|no) (find|see|is|encuentro) (it|the app|the icon|drove|la app|la aplicacion)\b/, '@install'],
  [/\b(next day|yesterday|last night|the day after|ayer|al otro dia|dia siguiente|anoche)\b/, '@later'],
  [/\b(forg\w+|forot|didnt open|did not open|doesnt open|never opened|not open|olvid\w+|no abri\w*|no lo abri|no la abri)\b/, '@forgot'],
  [/\b(count\w*|get paid|included?|in the report|in my report|(not|isnt|no esta) (in|on|en) (there|it|the list|the report|la lista|el reporte)|cuent\w+|en el reporte|incluye\w*)\b/, '@count'],
  [/\b(gps|dont allow|didnt allow|not allowed|allow|permitir|locations? (is |was )?(off|on|services?|permission)|(turn|allow|enable|give)( \w+){0,3} location|ubicacion|permiso|location)\b/, '@gps'],
  [/\b(new|another|other|different|switch\w*|changed|nuevo|otro|cambie de) (cell ?)?(phone|cellphone|iphone|celular|telefono)\b/, '@newphone'],
  [/\b(lost|lose|stolen|broke|broken|dropped|perd\w+|rob\w+|rompi\w*|dan[oa]\w*)( \w+){0,3} (phone|iphone|cellphone|celular|telefono)\b|\b(phone|celular|telefono)( \w+){0,2} (lost|stolen|broke|broken|died|gone|perdi\w*|roto|robado)\b/, '@lost'],
  [/\b(moved|moving)(?! (my|the) (car|truck|van))\b|\b(new house|new home|new address|me mude|nos mudamos|cambi\w+ de casa|casa nueva|nueva casa)\b(?! to a new office)/, '@moved'],
  [/\b(wrong|incorrect|fix|edit|correct|not right|mal|incorrect\w*|equivocad\w*|corregir|corrij\w*|corrige\w*|me equivoque|arregl\w+|too many miles|too few miles)\b/, '@edit'],
  [/\bnever (made|did|drove|went)\b|\b((delete|remove)d?(?!( \w+){0,2} (icon|app)\b)|cancel|undo|get rid of|take out|by mistake|by accident|accident\w*|twice|borr\w+|quit(ar|o)|elimin\w+|por error|sin querer|deshacer)\b/, '@undo'],
  [/\bshow (it|this|them|my boss|the boss|my manager)\b|\b(e?mail\w*|text (it|this|my|the)|send\w*|submit\w*|turn (it |this )?in|hand (it |this )?in|share|print\w*|pdf|excel|spreadsheet|mand\w+|envi\w+|entreg\w+|imprim\w+)\b/, '@send'],
  [/\b0 \d\d\d?\b|\b(how much|cents|rate|irs|reimburs\w*|per mile|a mile|dollars|cuanto|centavos|tarifa|por milla|la milla)\b/, '@rate'],
  [/\b(personal|private trip|not (for )?work|not a work|my own)\b/, '@personal'],
  [/\b(spanish|english|language|espanol|ingles|idioma)\b/, '@lang'],
  [/\b(trips?|miles|everything|all|data|book|viajes?|millas|todo)( \w+){0,3} (gone|disappear\w*|vanish\w*|lost|empty now|desapareci\w*|perdi\w*|se fueron)\b|\bse (me )?(borr\w+|perdi\w+)\b|\b(deleted?|removed?|erased?|borr\w+|quit\w+)( \w+){0,2} (icon|icono|app|aplicacion)\b/, '@lost'],
  [/\b(put|get|have|install|set up|pon\w*)( \w+){0,3} on (my|the|her|his|their) (phone|iphone|android|samsung|galaxy|pixel|motorola|ipad|tablet)\b|\b(deleted?|removed?|borr\w+)( \w+){0,2} (icon|icono)\b/, '@install'],
  [/\b(type|put|enter|write|change|escrib\w*|pon\w*|cambi\w*)( \w+){0,3} (miles|millas)\b/, '@typemiles'],
  [/\b(but|and) (it|drove|the app) (says?|said|shows?|put|has|gives?)\b|\bpero (dice|sale|pone|puso)\b/, '@edit'],
  [/\b(gas|gasoline|coffee|eat|ate|comer|lunch|breakfast|dinner|food|store|grocer\w*|shopping|kids?|daughter|son|school|dentist|doctor|gym|church|friend|gasolina|cafe|almuerzo|comida|tienda|hijos?|hijas?|escuela|dentista|iglesia|amig[oa])\b/, '@own'],
  [/\b(when|before|after|cuando|antes|despues)( \w+){0,3} (open|abr\w+|park\w*|parque\w*|estacion\w*|lleg\w*|leave|arrive|start|drive|manej\w+)\b|\bopen (it|drove|the app)( \w+){0,2} (when|before|after)\b/, '@when'],
  [/\b(what is (this|it|drove)( app)? for|para que (es|sirve)|connect\w*|bluetooth|carplay|plug\w*|conect\w*)\b/, '@how'],
  [/\b(january|february|march|april|may|june|july|august|september|october|november|december|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|last (week|month|year)|old(er)? (trips?|weeks?|months?)|(semana|mes|ano) pasad[oa]|weeks? ago)\b(?! i\b)/, '@older'],
  [/\b(complicated|complicado|difficult|dificil|too hard|no idea|confus\w*|dont (understand|get it|know (what|how))|not sure (what|how)|no (entiendo|se (que|como))|what (am i|do i|should i|to)( \w+){0,2} do|end of the day|al final del dia)\b|\b(two|three|four|five|several|many|multiple|dos|tres|cuatro|varias|muchas) (\w+ )?(stops|paradas)\b/, '@how'],
  [/\bopen\w*( \w+){0,5} home\b|\babri\w*( \w+){0,5} casa\b/, '@how'],
  [/\b(logged just now|just now|anotado ahorita)\b/, '@logged'],
  [/\b(reason|purpose|note|notes|why (i|we|she|he) (went|was|drove)|motivo|razon|por que fui)\b/, '@why'],
  [/\b(start|count|counts|counted|pay|pays|paid|cuent\w+|pag\w+|empez\w+)( \w+){0,3} (from|desde) (\w+ )?(hq|headquarters|work|office|oficina|sede|trabajo)\b|\b(dont|no) (have|tengo)( \w+){0,2} (office|workplace|hq|headquarters|oficina|trabajo)\b/, '@fixedwork'],
  [/\b(went|go|drive|drove|had to go|going)( \w+){1,6} for (work|the company|my job|my boss)\b|\b(client|customer|meeting|cliente|junta|reunion)\b/, '@other'],
  [/\b(who|quien|quienes)( \w+){0,2} (sees?|ve|ven|knows?|sabe|watch\w*|gets?)\b|\b(my|our|the|mi|mis) (information|info|personal data|datos|informacion)\b|\b(que|dont want)( \w+){0,2} (vean|see)\b|\b(vigil\w*|monitor\w*|surveil\w*)\b/, '@privacy'],
  [/\b(phone|battery|celular|telefono|bateria)( \w+){0,3} (off|dead|at home|in the car|apagad[oa]|en casa)\b|\bleft my (phone|cell)|\bse me (fue|paso)\b|\bin a (hurry|rush)\b/, '@forgot'],
  [/\b(what|the|show|see|exact|arrival|que|la) (time|hours?|hora|horas)\b(?! i (forget|forgot))|\bo ?clock\b/, '@time'],
  [/\b(in the morning|every morning|this morning|por la manana|en la manana|leave the house|leave home|salgo de (la )?casa)\b/, '@morning'],
  [/\b(name|nombre|rename|call it|llam\w+)\b/, '@name'],
  [/\b(where|address|add|enter|set|change|donde|direccion|agreg\w*|pon\w*)( \w+){0,4} (i work|my work|work|office|workplace|job|headquarters|hq|trabajo|oficina|sede)\b|\bwork address\b|\b(new|nueva|nuevo) (office|work|job|workplace|trabajo|oficina|empleo)\b/, '@workplace'],
  [/\b(how does (it|this|the app|drove)( \w+)? work|how (do i|to) (use|start)|what do i do|como (funciona|se usa|lo uso|la uso)|explain)\b/, '@how']];
// words that mean the same. The first one stands for all of them.
const SAME = {};
for (const line of ['close closed closing shut quit swipe cerrar cerrada cerrado cierro cierra cerre', 'open opened opening opens launch abrir abro abre abri abierta abierto', 'press pressed push pushed tap tapped click clicked button buttons touch touched tocar toco toca boton botones apretar presionar aprieto',
  'forget forgot forgotten forgetting forgets olvide olvido olvida olvidar olvidado olvidaste', 'miss missed missing skipped skip', 'different another other elsewhere otro otra otros otras distinto diferente', 'building buildings edificio edificios', 'place places spot lugar lugares sitio location locations',
  'work job jobs workplace trabajo trabajos empleo', 'office hq headquarters sede oficina', 'home house casa hogar', 'count counts counted counting cuenta cuentan contar', 'send sending sent email mail emailed submit share enviar envio mandar mando manda correo', 'boss manager supervisor hr jefe jefa patron', 'company employer empresa compania',
  'mile miles mileage distance millas milla distancia kilometers', 'wrong incorrect mal incorrecto equivocado', 'mistake accident accidentally error', 'delete remove erase cancel borrar borro quitar eliminar', 'change changed changing edit fix correct update cambiar cambio corregir arreglar editar', 'phone phones cell cellphone iphone android celular telefono movil',
  'new nuevo nueva', 'lost lose losing stolen broke broken perdi perdio perder robaron roto', 'save saved saving record recorded recording log logged logging register registered guardar guardo guarda anotar anoto registrar', 'report reports reporte reportes', 'pay pays paid paying reimburse reimbursed reimbursement pagan paga pago reembolso', 'rate cents irs tarifa centavos',
  'week weeks semana semanas', 'weekend saturday sunday saturdays sundays sabado domingo sabados domingos', 'last previous older past pasada pasado anterior', 'address direccion', 'name names called nombre rename', 'personal private', 'store stores groceries grocery shopping shop lunch gas tienda compras mandado mandados errand errands', 'supplies supply materials material parts depot materiales comprar',
  'morning manana', 'stop stops stopped parada paradas pare paro parar', 'park parked parking parqueo parquear parqueado estacionar', 'allow permission permiso permitir', 'see look view ver veo', 'copy backup copia respaldo', 'hour hours clock hora horas', 'walk walked walking caminar camine', 'automatic automatically automatico', 'start begin empezar empiezo comenzar', 'yesterday ayer', 'install download instalar descargar bajar', 'add enter agregar agrego anadir']) {
  const w = line.split(' '); for (const x of w) SAME[x] = w[0];
}
const stem = w => SAME[w] || (w.length > 4 && SAME[w.replace(/(ing|ed|es|s)$/, '')]) || (w.length > 4 ? w.replace(/(ing|ed|s)$/, '') : w);
// how far apart two words are: a wrong, missing, extra or swapped letter counts as one
function apart(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let two = [], one = Array.from({ length: b.length + 1 }, (x, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const now = [i];
    for (let j = 1; j <= b.length; j++) {
      now[j] = Math.min(one[j] + 1, now[j - 1] + 1, one[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) now[j] = Math.min(now[j], two[j - 2] + 1);
    }
    two = one; one = now;
  }
  return one[b.length];
}
let helpIndex = null;
function buildHelpIndex() {
  const bag = x => new Set(plain(x).split(' ').filter(w => w && !SMALL.has(w)).map(w => w[0] === '@' ? w : stem(w)));
  const topics = TOPICS.map(t => ({ t, title: bag(t.t + ' ' + trIn('es', t.t)), keys: bag(t.k), steps: bag(t.s.concat(t.s.map(x => trIn('es', x))).join(' ')) }));
  const df = {}; for (const x of topics) for (const w of new Set([...x.title, ...x.keys])) df[w] = (df[w] || 0) + 1;
  const words = new Set(Object.keys(SAME).concat([...SMALL])); for (const t of TOPICS) for (const w of plain([t.t, trIn('es', t.t), t.k, ...t.s, ...t.s.map(x => trIn('es', x))].join(' ')).split(' ')) if (w && w[0] !== '@') words.add(w);
  return { topics, df, words };
}
// { sure, list }: the topics in the order of how well they fit, and if the first one stands out
function askHelp(q) {
  const X = helpIndex || (helpIndex = buildHelpIndex());
  let raw = plain(q).split(' ').filter(Boolean);
  const typing = /[a-z0-9\u00e0-\u00ff]$/i.test(q);   // the last word may be half typed
  raw = raw.map((w, i) => {
    if (X.words.has(w) || w.length < 4 || (typing && i === raw.length - 1 && [...X.words].some(x => x.startsWith(w)))) return w;
    const max = w.length > 7 ? 2 : 1; let best = w, d = max + 1;
    for (const x of X.words) { if (x.length < 3 || x[0] !== w[0] && max < 2) continue; const n = apart(w, x, max); if (n < d) { d = n; best = x; } }
    return best;
  });
  const said = raw.join(' '), tokens = new Map();
  for (const [re, mark] of SAYS) if (re.test(said)) tokens.set(mark, 1);
  raw.forEach((w, i) => {
    if (SMALL.has(w)) return;
    if (typing && i === raw.length - 1 && !X.words.has(w) && w.length > 1) { for (const x of X.words) if (x.startsWith(w) && !SMALL.has(x)) { const s = stem(x); if (!tokens.has(s)) tokens.set(s, .6); } }
    else tokens.set(stem(w), 1);
  });
  const N = X.topics.length, idf = w => Math.log(1 + N / (X.df[w] || N));
  const list = X.topics.map(x => {
    let s = 0;
    for (const [w, much] of tokens) s += much * idf(w) * (x.title.has(w) ? (x.keys.has(w) ? 3.4 : 3) : x.keys.has(w) ? (w[0] === '@' ? 4 : 2.2) : x.steps.has(w) ? .5 : 0);
    return { t: x.t, s };
  }).filter(x => x.s > 1).sort((a, b) => b.s - a.s);
  const many = raw.filter(w => !SMALL.has(w)).length > 1;
  return { many, list, sure: !!list.length && list[0].s >= 5 && (list.length === 1 || list[0].s >= list[1].s * (many ? 1.12 : 1.5)) };
}
const topicRow = (t, open) => `<details class="topic"${open ? ' open' : ''}><summary>${tr(t.t)}</summary><ol>${t.s.map(x => `<li>${tr(x)}</li>`).join('')}</ol>${t.show ? `<button class="btn" data-show="${t.show}">${tr('Show me')}</button>` : ''}</details>`;
const topicList = (title, topics, open) => `<p class="sect help-g">${tr(title)}</p><div class="list${open ? ' best' : ''}">${topics.map(t => topicRow(t, open)).join('')}</div>`;
function helpList(q) {
  if (!plain(q)) return (HOW ? `<p class="sect help-g">${tr('Watch how it works')}</p>${howList()}` : '') + [...new Set(TOPICS.map(t => t.g))].map(g => topicList(g, TOPICS.filter(t => t.g === g))).join('');
  const a = askHelp(q), top = a.list.map(x => x.t);
  if (!top.length) return `<p class="small help-none">${tr('Drove has no answer for that yet. Try it with other words. This is what people ask most:')}</p>` + topicList('Start here', ['How Drove works', 'Forgot to open Drove', 'Going to a different place today'].map(n => TOPICS.find(t => t.t === n)));
  if (a.sure) return topicList('The answer', top.slice(0, 1), true) + (top.length > 1 ? topicList('Or did you mean', top.slice(1, 3)) : '');
  return topicList(a.many ? 'Did you mean one of these?' : 'Pick one', top.slice(0, a.many ? 3 : 8));
}
function helpSheet() {
  const stops = S.onboarded ? auto() : U.startStep !== 'manual';   // somebody who writes trips in by hand does not open Drove at every stop
  if (stops) { parkRead('en'); parkRead('es'); }
  openSheet(`${head(tr('Help'), `<button class="tint" data-act="close">${tr('Close')}</button>`)}
    <input class="field" id="help-q" type="search" enterkeyhint="search" placeholder="${tr('Ask in your own words')}" aria-label="${tr('Search help')}" autocomplete="off">
    <div id="help-rest">${stops ? parkHelp() : ''}
    <button class="btn guide-big" data-act="guide">${tr('Guide me through Drove')}</button>
    ${credit()}</div>
    <div id="help-list">${helpList('')}</div>`, 'help');
}

/* ---------- tours: a ring on the real control and a small card ---------- */
let tourState = null;
function endTour() { if (!tourState) return; $$('.ring').forEach(e => e.classList.remove('ring')); const c = $('#tour'); if (c) c.remove(); tourState = null; }
function tour(steps, opts = {}) {
  endTour();
  steps = steps.filter(s => !s.sel || $(s.sel));
  if (!steps.length) return;
  tourState = { steps, i: 0, check: !!opts.check };
  showStep();
}
function showStep() {
  const T = tourState; if (!T) return;
  $$('.ring').forEach(e => e.classList.remove('ring'));
  const st = T.steps[T.i], el = st.sel && $(st.sel);
  if (el) { el.classList.add('ring'); el.scrollIntoView({ block: innerWidth > 700 ? 'center' : 'start', behavior: 'smooth' }); }
  let card = $('#tour');
  if (!card) { card = document.createElement('div'); card.id = 'tour'; card.setAttribute('role', 'dialog'); document.body.appendChild(card); }
  const last = T.i === T.steps.length - 1;
  card.innerHTML = `<div class="tour-top"><small>${tr('Step {n} of {total}', { n: T.i + 1, total: T.steps.length })}</small><button class="tint" data-tour="end">${tr('Close')}</button></div>
    <p>${tr(st.text)}</p><p class="note-bad" id="tour-err" hidden></p>
    <div class="tour-btns"><button class="chip" data-tour="back" ${T.i ? '' : 'disabled'}>${tr('Back')}</button><button class="chip dark" data-tour="next">${tr(last ? 'Done' : 'Next')}</button></div>`;
  card.style.visibility = 'hidden';
  setTimeout(() => { placeCard(card, el); card.style.visibility = ''; }, 320);
}
function placeCard(card, el) {
  if (!card) return;
  const vh = innerHeight, vw = innerWidth, ch = card.offsetHeight, cw = card.offsetWidth;
  let top = vh - ch - 16, left = (vw - cw) / 2;
  // phone: the card sits at the bottom, or at the top when the control it points at is in the lower half
  if (el && vw <= 700) { const r = el.getBoundingClientRect(); if (r.top + r.height / 2 > vh * .5) { card.classList.add('up'); } else card.classList.remove('up'); }
  if (el && vw > 700) {
    const r = el.getBoundingClientRect();
    // a field with a pick list opens its list below, so the card goes above it
    const above = el.closest('.ac-wrap') && r.top - 14 - ch > 8;
    if (above) top = r.top - 14 - ch; else if (r.bottom + 14 + ch < vh - 8) top = r.bottom + 14; else if (r.top - 14 - ch > 8) top = r.top - 14 - ch;
    if (vw > 700) left = Math.min(Math.max(12, r.left), vw - cw - 12);
  }
  card.style.top = Math.max(8, top) + 'px'; card.style.left = Math.max(8, left) + 'px';
}
function tourNext() {
  const T = tourState; if (!T) return;
  const st = T.steps[T.i];
  if (T.check && st.need && !st.need()) { const e = $('#tour-err'); e.textContent = tr(st.miss || 'Fill this in first, then tap Next.'); e.hidden = false; return; }
  if (T.i === T.steps.length - 1) return endTour();
  T.i++; showStep();
}
const val = sel => (($(sel) || {}).value || '').trim();
const GUIDES = {
  start: () => [
    { sel: '#langs', text: 'Pick English or Español.' },
    { sel: '[data-choose=auto]', text: 'At each stop: every time you park, open Drove, and it saves the trip for you.' },
    { sel: '[data-choose=manual]', text: 'Or type your trips yourself. Tap the one you want.' },
    { sel: '#how', text: 'Watch how it goes. Or tap Read the steps.' },
    { sel: '[data-act=tohome]', text: 'Tap Next.' },
    { sel: '#h-q', text: H.what === 'work' ? 'Have a fixed place of work? Type the address, with the city. If not, leave it empty.' : 'Type your home address, with the city.' },
    { sel: '[data-act=homefind]', text: H.what === 'work' ? 'Tap Find this address, then tap it in the list.' : 'Tap Find this address, then tap your address in the list.' },
    { sel: '[data-act=towork]', text: 'Tap Next.' },
    { sel: '[data-act=topark]', text: 'Tap Next.' },
    { sel: '[data-act=begin]', text: U.startStep === 'auto' ? 'Tap Start. Your phone asks if Drove may see where you are. Tap Allow.' : 'Tap Start.' }],
  main: () => [
    { sel: '#logged', text: 'When you open Drove at a stop, this card shows the trip it just wrote down. Tap Undo if it was a mistake.' },
    { sel: '#nudge', text: 'Your trips are only on this phone. Tap Save a backup and send the file to your own email.' },
    { sel: '#today .list', text: 'Today\'s trips. Tap one to change it.' },
    { sel: '[data-act=add]', text: auto() ? 'Forgot to open Drove somewhere? Add the trip here.' : 'After each job, tap here and type where you went.' },
    { sel: '#week .seg', text: 'Each trip is Work or Personal. Is one wrong? Tap the other one.' },
    { sel: '[data-act=prev]', text: 'Look at last week or older weeks here.' },
    { sel: '[data-act=send]', text: 'When your report is due, tap Send report to send your Work trips.' },
    { sel: '[data-act=settings]', text: 'Settings: your name, the rate per mile, Español, and the backup.' },
    { sel: '[data-act=help]', text: 'Questions? Tap the question mark for help on everything.' }],
  add: () => [
    { sel: '#f-date', text: S.settings.showTime ? 'Pick the day of the trip, and the time you got there.' : 'Pick the day of the trip.' },
    { sel: '#f-from', text: 'Where you started. Type a few letters and tap a place from the list.', need: () => val('#f-from'), miss: 'Type where you started, then tap Next.' },
    { sel: '#f-to', text: 'Where you went. Places you have been to before show up as you type.', need: () => val('#f-to'), miss: 'Type where you went, then tap Next.' },
    { sel: '#f-miles', text: 'Drove fills in the miles for places it knows. You can also type them.' },
    { sel: '#f-back-row', text: 'Drove back the same way? Turn this on and the trip back is saved too.' },
    { sel: '#f-kind', text: 'Work or Personal. Only Work trips go in your report.' },
    { sel: '#f-why', text: 'A reason if your company asks for one, like Job at Oak Hill. You can leave it empty.' },
    { sel: '[data-act=saveadd]', text: 'Tap Save. The trip goes in the right place in the day.' }],
  edit: () => [
    { sel: '#f-date', text: S.settings.showTime ? 'Change the day or the time you got there.' : 'Change the day of the trip.' },
    { sel: '#f-toname', text: 'Type another place you\'ve been to, or give this place a name like Oak Hill job.' },
    { sel: '#f-miles', text: 'Fix the miles if they are wrong. Drove remembers them for next time.' },
    { sel: '#f-kind', text: 'Work or Personal.' },
    { sel: '[data-act=missed]', text: 'Stopped somewhere on the way without opening Drove? Tap this to split the trip in two.' },
    { sel: '[data-act=saveedit]', text: 'Tap Save when you are done.' }],
  missed: () => [
    { sel: '#f-stop', text: 'Type the place where you stopped and tap it in the list.', need: () => val('#f-stop'), miss: 'Type where you stopped, then tap Next.' },
    { sel: '[data-act=savemissed]', text: 'Tap Save. Drove splits the trip into two and works out the miles.' }],
  send: () => [
    { sel: '#s-period', text: 'Pick what the report covers: 1 week, 2 weeks or 1 month. Or set the dates yourself.' },
    { sel: '#s-sum', text: 'The Work trips, miles and total for these dates.' },
    { sel: '#s-name', text: 'Type your name. It goes on the report, so your company knows whose it is.' },
    { sel: '#s-rate', text: 'Leave it empty for the IRS rate, or type the rate your company pays.' },
    { sel: '#s-format', text: 'PDF to read and print, Spreadsheet for the office.' },
    { sel: '#s-lang', text: 'The language of the report itself.' },
    { sel: '[data-act=dosend]', text: 'Tap Send. Your phone\'s share menu opens. Pick email, text or save.' }],
  settings: () => [
    { sel: '#st-lang', text: 'English or Español.' },
    { sel: '#st-mode', text: 'Type your trips by hand, or open Drove each time you park.' },
    { sel: '#st-name', text: 'Your name goes on your reports.' },
    { sel: '#st-rate', text: 'Leave it empty for the IRS rate, or type your company\'s rate.' },
    { sel: '#st-weekend-row', text: 'Never work weekends? Turn this on.' },
    { sel: '#st-home', text: 'Home. Each day\'s first trip starts here. Moved? Tap Change the address.' },
    { sel: '#st-work', text: 'Your place of work. The drive straight between home and work stays out of your report.' },
    { sel: '#st-backup', text: 'Tap Save a backup file and send it to your own email. On a new phone, open Drove and tap Open a backup file on the very first screen.' },
    { sel: '[data-act=savesettings]', text: 'Tap Save.' }],
  home: () => [
    { sel: '#h-q', text: 'Type your home address, with the city.', need: () => val('#h-q'), miss: 'Type your address, then tap Next.' },
    { sel: '[data-act=homefind]', text: 'Tap Find this address. Then tap your address in the list.' }],
  help: () => [{ sel: '#help-q', text: 'Type your question here, the way you would say it.' }, { sel: '.topic', text: 'Tap a question to open it. Many have a Show me button that points at the real button.' }]
};
function guide() {
  let mode = !$('#sheet-wrap').hidden ? sheetState.mode : (S.onboarded ? 'main' : 'start');
  if (mode === 'help') { closeSheet(); mode = S.onboarded ? 'main' : 'start'; }
  const g = GUIDES[mode]; if (!g) return;
  setTimeout(() => tour(g(), { check: ['add', 'missed', 'send', 'home'].includes(mode) }), 120);
}
function showMe(what) {
  closeSheet();
  const last = S.trips.slice().sort(byTime).pop();
  const inSheet = (open, steps, check) => { open(); setTimeout(() => tour(steps, { check }), 320); };
  const pick = {
    main: () => tour(S.onboarded ? GUIDES.main() : GUIDES.start()),
    undo: () => tour([{ sel: '#logged', text: 'This card shows the trip Drove just wrote down. Tap Undo if it was a mistake.' }, { sel: '#today .list', text: 'When there is no card, tap the trip here and choose Delete this trip.' }]),
    add: () => inSheet(addSheet, GUIDES.add(), true),
    edit: () => last ? inSheet(() => editSheet(last.id), GUIDES.edit()) : toast(tr('Add a trip first.')),
    missed: () => last ? inSheet(() => editSheet(last.id), [GUIDES.edit()[4]]) : toast(tr('Add a trip first.')),
    home: () => inSheet(settingsSheet, [GUIDES.settings()[5]]),
    weekend: () => inSheet(settingsSheet, [GUIDES.settings()[4]]),
    mode: () => inSheet(settingsSheet, [{ sel: '#st-mode', text: 'Pick By hand or At each stop.' }]),
    showtime: () => inSheet(settingsSheet, [{ sel: '#st-time-row', text: 'Turn this on to see the time of each trip.' }]),
    rate: () => inSheet(settingsSheet, [GUIDES.settings()[3]]),
    work: () => inSheet(settingsSheet, [GUIDES.settings()[6]]),
    backup: () => inSheet(settingsSheet, [GUIDES.settings()[7]]),
    lang: () => inSheet(settingsSheet, [GUIDES.settings()[0]]),
    week: () => tour([{ sel: '#week .seg', text: 'Tap Work or Personal on each trip.' }]),
    weeks: () => tour([{ sel: '[data-act=prev]', text: 'Tap here for last week, and again for older weeks.' }]),
    send: () => tour([{ sel: '[data-act=send]', text: 'Tap Send report when your report is due.' }])
  }[what];
  if (pick) setTimeout(pick, 150);
}

/* ---------- a backup file is only data ----------
   Before a file is opened, every trip and place is checked: ids are plain letters and numbers, dates are dates,
   times are times, miles are numbers. Anything else in a tampered file is dropped, so it can never reach the screen as code. */
function checkedBackup(d) {
  const isId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v);
  const text = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const numOrNull = v => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null; };
  const out = Object.assign({}, d);
  out.places = (Array.isArray(d.places) ? d.places : []).filter(p => p && isId(p.id)).map(p => Object.assign({}, p, {
    name: text(p.name, 120), addr: text(p.addr, 200), street: text(p.street, 120), number: text(String(p.number ?? ''), 20), city: text(p.city, 80),
    lat: numOrNull(p.lat), lon: numOrNull(p.lon) }));
  const known = new Set(out.places.map(p => p.id));
  out.trips = d.trips.filter(t => t && isId(t.id) && /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') && isId(t.fromId) && isId(t.toId)).map(t => Object.assign({}, t, {
    time: /^\d{2}:\d{2}$/.test(t.time || '') ? t.time : '', miles: numOrNull(t.miles), why: text(t.why, 200) }));
  out.pairs = {};
  if (d.pairs && typeof d.pairs === 'object') for (const k of Object.keys(d.pairs)) { const n = numOrNull(d.pairs[k]); if (n != null && /^[A-Za-z0-9_|:-]{1,90}$/.test(k)) out.pairs[k] = n; }
  out.last = d.last && known.has(d.last.placeId) ? { placeId: d.last.placeId, t: text(d.last.t, 40) } : null;
  const st = out.settings = Object.assign({}, d.settings && typeof d.settings === 'object' ? d.settings : {});
  st.name = text(st.name, 80); st.rate = st.rate == null || st.rate === '' ? '' : String(numOrNull(st.rate) ?? '');
  if (!known.has(st.homeId)) delete st.homeId;
  if (!known.has(st.workId)) delete st.workId;
  if (st.reportLang !== 'en' && st.reportLang !== 'es') delete st.reportLang;
  out.lastBackup = numOrNull(d.lastBackup); out.nudgeAfter = numOrNull(d.nudgeAfter);
  return out;
}

/* ---------- reports ---------- */
function reportRows(from, to) {
  return rangeTrips(from, to).map(t => ({ date: t.date, from: pname(t.fromId), to: pname(t.toId), why: t.why || '', miles: t.miles || 0, rate: rateFor(t.date), amount: worth(t) }));
}
function csvReport(rows, name, label, lang) {
  // A note or place that starts like a formula (= + - @) gets a leading apostrophe, so a spreadsheet shows it as plain text.
  const q = v => { let s = String(v).replace(/[\u0000-\u001f\u007f]+/g, ' '); if (/^\s*[=+\-@＝＋－＠]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }, T = s => trIn(lang, s);
  const lines = [[T('Mileage report'), name, label].map(q).join(','), '', [T('Date'), T('From'), T('To'), T('Why'), T('Miles'), T('Rate'), T('Amount')].map(q).join(',')];
  for (const r of rows) lines.push([r.date, r.from, r.to, r.why, r.miles.toFixed(1), r.rate.toFixed(3), r.amount.toFixed(2)].map(q).join(','));
  const m = rows.reduce((s, r) => s + r.miles, 0), v = rows.reduce((s, r) => s + r.amount, 0);
  lines.push([T('Total'), '', '', '', m.toFixed(1), '', v.toFixed(2)].map(q).join(','));
  return new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
}
function pdfReport(rows, name, label, lang) {
  const T = s => trIn(lang, s), M = MONTHS[lang];
  const { jsPDF } = window.jspdf; const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const W = 612, Lx = 54, R = W - 54, BOTTOM = 730; let y = 72;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.text(T('Mileage report'), Lx, y); y += 24;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(80);
  if (name) { doc.text(name, Lx, y); y += 16; }
  doc.text(label, Lx, y); y += 30; doc.setTextColor(0);
  // Date · From · To · Why (wraps to two lines) · Miles · Rate · Amount
  const C = { date: Lx, from: Lx + 52, to: Lx + 150, why: Lx + 248, miles: R - 108, rate: R - 58, amount: R };
  const WHY_W = C.miles - 36 - C.why, PLACE_W = 90;
  const header = () => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text(T('Date'), C.date, y); doc.text(T('From'), C.from, y); doc.text(T('To'), C.to, y); doc.text(T('Why'), C.why, y);
    doc.text(T('Miles'), C.miles, y, { align: 'right' }); doc.text(T('Rate'), C.rate, y, { align: 'right' }); doc.text(T('Amount'), C.amount, y, { align: 'right' });
    y += 8; doc.setDrawColor(200); doc.line(Lx, y, R, y); y += 16; doc.setFont('helvetica', 'normal');
  };
  const lines = (s, w, max) => { const out = doc.splitTextToSize(String(s || ''), w); if (out.length > max) { out.length = max; let l = out[max - 1]; while (l && doc.getTextWidth(l + '…') > w) l = l.slice(0, -1); out[max - 1] = l + '…'; } return out; };
  header();
  const years = new Set(rows.map(r => r.date.slice(0, 4))).size > 1;
  for (const r of rows) {
    doc.setFontSize(10);
    const from = lines(r.from, PLACE_W, 3), to = lines(r.to, PLACE_W, 3), why = lines(r.why || '-', WHY_W, 99);
    const h = Math.max(from.length, to.length, why.length) * 12 + 8;
    if (y + h > BOTTOM) { doc.addPage(); y = 72; header(); doc.setFontSize(10); }
    const d = parseYmd(r.date);
    const day = (lang === 'es' ? `${d.getDate()} ${M[d.getMonth()]}` : `${M[d.getMonth()]} ${d.getDate()}`) + (years ? ' ' + String(d.getFullYear()).slice(2) : '');
    doc.text(day, C.date, y); doc.text(from, C.from, y); doc.text(to, C.to, y);
    if (!r.why) doc.setTextColor(150); doc.text(why, C.why, y); doc.setTextColor(0);
    doc.text(r.miles.toFixed(1), C.miles, y, { align: 'right' }); doc.text(r.rate.toFixed(3), C.rate, y, { align: 'right' }); doc.text(money(r.amount), C.amount, y, { align: 'right' });
    y += h;
  }
  if (y + 60 > BOTTOM) { doc.addPage(); y = 72; }
  y += 4; doc.line(Lx, y, R, y); y += 20; doc.setFont('helvetica', 'bold');
  const m = rows.reduce((s, r) => s + r.miles, 0), v = rows.reduce((s, r) => s + r.amount, 0);
  doc.text(T('Total'), Lx, y); doc.text(m.toFixed(1), C.miles, y, { align: 'right' }); doc.text(money(v), C.amount, y, { align: 'right' });
  y += 26; doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(110);
  const custom = parseFloat(S.settings.rate) > 0;
  doc.text(custom ? trIn(lang, 'Rate: ${rate} a mile.', { rate: parseFloat(S.settings.rate).toFixed(3) }) : T('Rate: the IRS standard mileage rate for each trip\'s date.'), Lx, y); y += 13;
  doc.text(trIn(lang, rows.length === 1 ? '{n} work trip.' : '{n} work trips.', { n: rows.length }), Lx, y);
  const pages = doc.getNumberOfPages();
  if (pages > 1) for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(9); doc.setTextColor(110); doc.text(trIn(lang, 'Page {i} of {n}', { i, n: pages }), R, 760, { align: 'right' }); }
  return doc.output('blob');
}
// A report in another language than the app: the Why notes go into the report in the report's language. Only those words and the language
// are sent, to unfunded.ai, which keeps nothing. The Send report sheet says so right where that language is picked (whyNote).
// The report is never held up for it: offline, an error, a slow or odd answer, and the note goes in as typed. The record on the phone is not touched.
// The wait stays under the few seconds a phone allows between the tap on Send and its share menu.
const WHY_WAIT_MS = 3800;
async function translateWhy(rows, lang) {
  if (lang === (S.settings.lang === 'es' ? 'es' : 'en')) return rows;   // a report in the app's own language: nothing is sent, the notes go in as typed
  if (DEMO || navigator.onLine === false || !/(^|\.)unfunded\.ai$/.test(location.hostname)) return rows;   // a copy anywhere else sends nothing
  const notes = [...new Set(rows.map(r => r.why).filter(w => /\p{L}/u.test(w) && w.length <= 200))].slice(0, 100);
  if (!notes.length) return rows;
  const done = new Map(), c = new AbortController(), timer = setTimeout(() => c.abort(), WHY_WAIT_MS);
  const ask = async part => {
    try {
      const r = await fetch('/api/drove-translate', { method: 'POST', credentials: 'omit', cache: 'no-store', signal: c.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: lang, notes: part }) });
      const j = r.ok ? await r.json() : null;
      if (j && Array.isArray(j.notes) && j.notes.length === part.length)
        part.forEach((n, i) => { const t = j.notes[i]; if (typeof t === 'string' && t.trim() && t.length <= 300) done.set(n, t); });
    } catch (e) {}
  };
  const parts = []; for (let i = 0; i < notes.length; i += 25) parts.push(notes.slice(i, i + 25));
  await Promise.all(parts.map(ask));
  clearTimeout(timer);
  return rows.map(r => done.has(r.why) ? Object.assign({}, r, { why: done.get(r.why) }) : r);
}
// (22 Dec 2026, three testers: "who gets the report?") Send hands the file to the phone's share menu when it can, else it saves it.
function canShareFiles() { try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'report.pdf', { type: 'application/pdf' })] })); } catch (e) { return false; } }
async function shareFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: filename }); return true; } }
  catch (e) { if (e && e.name === 'AbortError') return false; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); return true;
}

/* ---------- saving forms ---------- */
function setErr(msg) { const e = $('#f-err'); if (!e) return; e.textContent = msg; e.hidden = !msg; }
function parseMiles(v) { v = String(v).trim().replace(',', '.').replace(/\s*(mi|miles?|millas?)\.?$/i, ''); if (!v) return null; if (!/^\d*\.?\d+$/.test(v)) return NaN; const n = parseFloat(v); return n > 0 && n < 2000 ? Math.round(n * 10) / 10 : NaN; }
function resolvePlace(text, chosenId) {
  text = text.trim(); if (!text) return null;
  if (chosenId && pname(chosenId).toLowerCase() === text.toLowerCase()) return chosenId;
  const hit = S.places.find(p => pname(p.id).toLowerCase() === text.toLowerCase() || (p.addr && p.addr.toLowerCase() === text.toLowerCase()));
  if (hit) return hit.id;
  const p = { id: id(), lat: null, lon: null, name: text, addr: '', street: '', number: '', city: '' }; S.places.push(p); return p.id;
}
// Where a new trip goes in its day: after the last trip when it starts where that one ended; before the trip that starts
// where it ends (a forgotten trip); a trip from home goes first; otherwise after the last trip.
function placeTime(date, fromId, toId) {
  const day = S.trips.filter(t => t.date === date).sort(byTime), today = date === ymd(new Date()), now = toMin(hm(new Date()));
  if (!day.length) return today ? hm(new Date()) : '12:00';
  const first = day[0], last = day[day.length - 1], after = () => fromMin(Math.min(1439, today ? Math.max(now, toMin(last.time) + 1) : toMin(last.time) + 1));
  if (fromId && fromId === last.toId) return after();
  const before = toId && day.find(t => t.fromId === toId && !day.some(u => u.toId === toId && toMin(u.time) < toMin(t.time)));
  if (before) return fromMin(Math.max(0, toMin(before.time) - 15));
  if (fromId && fromId === S.settings.homeId && first.fromId !== S.settings.homeId) return fromMin(Math.max(0, toMin(first.time) - 15));
  return after();
}
const knownId = text => { text = (text || '').trim().toLowerCase(); if (!text) return null; const p = S.places.find(p => pname(p.id).toLowerCase() === text || (p.addr && p.addr.toLowerCase() === text)); return p ? p.id : null; };
function suggestTime() {
  const tf = $('#f-time'), df = $('#f-date'); if (!tf || !df || sheetState.mode !== 'add' || sheetState.timeSet) return;
  const box = tf.closest('label'), has = S.settings.showTime || S.trips.some(t => t.date === df.value);
  box.hidden = !has; if (box.parentElement) box.parentElement.className = has ? 'pair' : '';
  tf.value = placeTime(df.value, sheetState.fromId || knownId(val('#f-from')), sheetState.toId || knownId(val('#f-to')));
}
async function autoMiles() {
  const f = $('#f-from'), t = $('#f-to'), m = $('#f-miles'); if (!f || !t || !m) return;
  suggestTime(); showKind();
  const a = sheetState.fromId && pname(sheetState.fromId) === f.value.trim() ? sheetState.fromId : null;
  const b = sheetState.toId && pname(sheetState.toId) === t.value.trim() ? sheetState.toId : null;
  if (!a || !b || m.value) return;
  m.placeholder = tr('Working it out…');
  const n = await milesBetween(a, b);
  m.placeholder = tr('Drove works it out'); if (n != null && !m.value && sheetState.fromId === a && sheetState.toId === b) { m.value = n; sheetState.autoMi = String(n); if (document.activeElement === m) markNumber(m); }
}
// miles Drove filled in belong to the two places they were worked out for: another From or To means working them out again. Typed miles stay.
function dropMiles() { const m = $('#f-miles'); if (m && sheetState.autoMi != null && m.value === sheetState.autoMi) m.value = ''; sheetState.autoMi = null; sheetState.placed = false; }
function pickPlace(tgt, pid) { if (tgt !== 'stop') dropMiles(); sheetState[tgt + 'Id'] = pid; const f = $('#f-' + tgt); if (f) f.value = pname(pid); const box = $('#ac-' + tgt); if (box) box.innerHTML = ''; autoMiles(); }

const actions = {
  begin: () => { S.settings.mode = U.startStep === 'manual' ? 'manual' : 'auto'; S.onboarded = true; save(); render(); scrollTo(0, 0); if (auto()) checkIn(true); else status('off', 'Tap Add a trip after each job, or at the end of the day.', { how: 'byhand' }); },
  topark: () => { U.parkStep = true; render(); scrollTo(0, 0); },
  parkback: () => { U.parkStep = false; render(); scrollTo(0, 0); },
  startback: () => { U.startStep = null; U.homeStep = U.workStep = U.parkStep = false; render(); },
  install: async () => { if (installPrompt) { installPrompt.prompt(); installPrompt = null; } else toast(tr('Tap the three dots at the top right, then Install app.')); },
  copyaddr: el => { const u = location.origin + location.pathname.replace(/Drove\.html$/, ''); try { navigator.clipboard.writeText(u).then(() => el.textContent = tr('Copied. Now open Safari and paste.')); } catch (e) { el.textContent = u; } },
  langback: () => { S.langChosen = false; save(); render(); },
  close: closeSheet,
  how: el => howOpen(el.dataset.how, 'picture'),
  howsteps: el => howOpen(el.dataset.how, 'steps'),
  howclose: () => howClose(),
  tohome: () => { U.homeStep = true; H.q = ''; H.hits = null; H.what = 'home'; render(); scrollTo(0, 0); },
  towork: () => { U.workStep = true; H.q = ''; H.hits = null; H.what = 'work'; H.list = false; render(); scrollTo(0, 0); },
  workback: () => { U.workStep = false; H.q = ''; H.hits = null; H.what = 'home'; render(); scrollTo(0, 0); },
  workchange: () => { S.settings.workId = null; save(); render(); },
  workedit: workSheet,
  workoff: () => { S.settings.workId = null; save(); closeSheet(); render(); toast(tr('Place of work taken out')); },
  homeback: () => { U.homeStep = false; render(); scrollTo(0, 0); },
  homechange: () => { S.settings.homeId = null; save(); render(); },
  homefind: homeFind,
  homeedit: homeSheet,
  undo: undoLast,
  add: addSheet,
  prev: () => { U.weekOffset--; render(); },
  next: () => { if (U.weekOffset < 0) U.weekOffset++; render(); },
  send: () => S.trips.length ? sendSheet() : toast(tr('Add a trip first. Then you can send the report.')),
  settings: settingsSheet,
  help: helpSheet,
  guide,
  missed: () => missedSheet(sheetState.tripId),
  nudgelater: () => { S.nudgeAfter = Date.now() + 7 * DAY_MS; save(); render(); },
  map: () => {
    const f = val('#f-from'), t = val('#f-to');
    const loc = (txt, pid) => { const p = pid && place(pid); return p && p.lat != null ? p.lat + ',' + p.lon : txt; };
    if (!f || !t) return setErr(tr('Fill in From and To first.'));
    window.open('https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=' + encodeURIComponent(loc(f, sheetState.fromId)) + '&destination=' + encodeURIComponent(loc(t, sheetState.toId)), '_blank', 'noopener');
  },
  async saveadd(el) {
    const date = $('#f-date').value || ymd(new Date());
    if (date > ymd(new Date())) return setErr(tr('That day hasn\'t come yet. Pick today or an earlier day.'));
    const from = $('#f-from').value, to = $('#f-to').value, mi = parseMiles($('#f-miles').value);
    if (!to.trim()) return setErr(tr('Type where you went.'));
    if (!from.trim()) return setErr(tr('Type where you started.'));
    if (Number.isNaN(mi)) return setErr(tr('Miles must be a number above 0 and under 2,000, like 14 or 14.5.'));
    const fromId = resolvePlace(from, sheetState.fromId), toId = resolvePlace(to, sheetState.toId);
    if (fromId === toId) return setErr(tr('From and To are the same place.'));
    const doubt = sheetState.placed ? null : stopChoices(date, fromId, toId);
    if (doubt) { setErr(''); return askWhen(toId, doubt); }
    let m = mi;
    if (m == null) { el.disabled = true; el.textContent = tr('Working out the miles…'); await findPlace(place(fromId)); await findPlace(place(toId)); m = await milesBetween(fromId, toId); el.disabled = false; el.textContent = tr('Save'); }
    if (m == null) return setErr(tr(navigator.onLine === false ? 'No internet right now, so Drove can\'t work out the miles. Type the miles yourself, or save the trip when you are back online.' : (mapSilent ? 'The free map did not answer just now. Type the miles yourself, or tap Check the miles on a map.' : 'Drove couldn\'t find one of these places on the map. Type the miles, or tap Check the miles on a map.')));
    if (mi != null) S.pairs[pairKey(fromId, toId)] = mi;
    const time = (sheetState.timeSet && $('#f-time').value) || placeTime(date, fromId, toId);   // a time the person set wins; otherwise the trip's place in the day
    const nt = { id: id(), date, time, fromId, toId, miles: m, kind: sheetState.kindSet ? sheetState.kind : null, why: val('#f-why'), auto: false };
    S.trips.push(nt);
    // And back: the same drive the other way, right after this one, with the same miles
    const back = !!($('#f-back') && $('#f-back').checked);
    if (back) S.trips.push({ id: id(), date, time: fromMin(toMin(time) + 1), fromId: toId, toId: fromId, miles: m, kind: nt.kind, why: nt.why, auto: false });
    // repair the chain: if the next trip that day still starts where this one started, it really started here
    const next = S.trips.filter(t => t.date === date && t.id !== nt.id && toMin(t.time) > toMin(time)).sort(byTime)[0];
    let fixed = '';
    if (!back && next && next.fromId === fromId && next.toId !== toId) { const nm = await milesBetween(toId, next.toId); if (nm != null) { next.fromId = toId; next.miles = nm; fixed = pname(toId); } }
    handMoved(S.trips[S.trips.length - 1], m * (back ? 2 : 1));
    clearUndo(); jumpTo(date); save(); closeSheet(); render(); toast(fixed ? tr('Saved. The next trip now starts at {place}.', { place: fixed }) : tr(back ? 'Saved, there and back' : 'Trip saved'));
  },
  askback: () => { askBack(); },
  notbetween: () => { askBack(); sheetState.placed = true; return actions.saveadd($('[data-act=saveadd]')); },
  async between(el) {
    const { ids, toId } = sheetState.ask || {}, t = S.trips.find(x => x.id === (ids || [])[+el.dataset.i]); if (!t) return askBack();
    $$('#ask button').forEach(b => { b.disabled = true; }); $('#ask-note').textContent = tr('Working out the miles…');
    const mi = parseMiles(val('#f-miles')), fromId = resolvePlace($('#f-from').value, sheetState.fromId);
    if (mi > 0) S.pairs[pairKey(fromId, toId)] = mi;   // miles they typed count for that drive
    const all = await splitTrip(t, toId, { why: val('#f-why'), kind: sheetState.kindSet ? sheetState.kind : null, time: sheetState.timeSet ? val('#f-time') : null });
    clearUndo(); jumpTo(t.date); save(); closeSheet(); render();
    toast(tr(all ? 'Saved. Drove fixed the miles.' : 'Split in two. Tap a trip to type its miles.'));
  },
  saveedit() {
    const t = S.trips.find(x => x.id === sheetState.tripId); if (!t) return closeSheet();
    const mi = parseMiles($('#f-miles').value);
    const nd0 = $('#f-date').value || t.date; if (nd0 > ymd(new Date())) return setErr(tr('That day hasn\'t come yet. Pick today or an earlier day.'));
    if (Number.isNaN(mi) || mi == null) return setErr(tr('Miles must be a number above 0 and under 2,000, like 14 or 14.5.'));
    const change = (key, v) => {
      v = v.trim(); const pid = t[key]; if (!v || v === pname(pid)) return true;
      const other = S.places.find(p => p.id !== pid && (pname(p.id).toLowerCase() === v.toLowerCase() || (p.addr && p.addr.toLowerCase() === v.toLowerCase())));
      if (other) { t[key] = other.id; return true; }
      const p = place(pid); if (!p) return true;
      if (!p.name && pid !== S.settings.homeId) { p.name = v; return true; }
      // a named place (or home) stays as it is on every other trip: this trip gets a new place with that name
      const np = { id: id(), lat: null, lon: null, name: v, addr: '', street: '', number: '', city: '' }; S.places.push(np); t[key] = np.id; return true;
    };
    if (!change('fromId', $('#f-fromname').value) || !change('toId', $('#f-toname').value)) return;
    if (t.fromId === t.toId) return setErr(tr('From and To are the same place.'));
    const nd = $('#f-date').value || t.date; if (nd > ymd(new Date())) return setErr(tr('That day hasn\'t come yet. Pick today or an earlier day.'));
    t.time = $('#f-time').value || t.time; t.date = nd;
    if (t.miles !== mi) S.pairs[pairKey(t.fromId, t.toId)] = mi;
    t.miles = mi; t.why = val('#f-why'); if (sheetState.kindSet) t.kind = sheetState.kind;
    if (S.last && S.last.by === t.id) handUndone();
    clearUndo(); jumpTo(t.date); save(); closeSheet(); render(); toast(tr('Saved'));
  },
  async savemissed(el) {
    const t = S.trips.find(x => x.id === sheetState.tripId); if (!t) return closeSheet();
    const txt = $('#f-stop').value; if (!txt.trim()) return setErr(tr('Type where you stopped.'));
    const bId = resolvePlace(txt, sheetState.stopId);
    if (bId === t.fromId || bId === t.toId) return setErr(tr('That is where this trip starts or ends. Pick the place in between.'));
    el.disabled = true; el.textContent = tr('Working out the miles…');
    const all = await splitTrip(t, bId);
    clearUndo(); save(); closeSheet(); render();
    toast(tr(all ? 'Split in two trips' : 'Split in two. Tap a trip to type its miles.'));
  },
  deltrip: () => { if (confirm(tr('Delete this trip?'))) { S.trips = S.trips.filter(x => x.id !== sheetState.tripId); if (S.last && S.last.by === sheetState.tripId) handUndone(); clearUndo(); save(); closeSheet(); render(); } },
  async dosend(el) {
    if (sheetState.sending) return;
    const name = val('#s-name'), rate = val('#s-rate').replace(',', '.');
    if (rate && !(parseFloat(rate) > 0)) return toast(tr('Type the rate like 0.70, or leave it empty.'));
    S.settings.name = name; S.settings.rate = rate; save();
    const lang = S.settings.reportLang === 'es' ? 'es' : 'en';   // English unless Español was picked on this sheet
    const keep = S.settings.lang; S.settings.lang = lang; let rows = reportRows(sheetState.from, sheetState.to); S.settings.lang = keep;
    if (!rows.length) return toast(tr('No Work trips in these dates.'));
    const a = parseYmd(sheetState.from), b = parseYmd(sheetState.to);
    const label = rangeText(a, b, lang) + ', ' + b.getFullYear();
    const fname = `${trIn(lang, 'Mileage')} ${ymd(a)} ${trIn(lang, 'to')} ${ymd(b)}${name ? ' ' + name.replace(/[^\p{L}\p{N} ._-]/gu, '') : ''}`;
    const format = sheetState.format;
    if (format !== 'csv' && !window.jspdf) return toast(tr('One moment, the PDF maker is still loading.'));
    sheetState.sending = true; el.disabled = true;
    const slow = setTimeout(() => { el.textContent = tr('Making the report…'); }, 400);
    try {
      rows = await translateWhy(rows, lang);
      clearTimeout(slow);
      if (!el.isConnected) return;   // the sheet was closed while the notes were away
      const blob = format === 'csv' ? csvReport(rows, name, label, lang) : pdfReport(rows, name, label, lang);
      if (await shareFile(blob, fname + (format === 'csv' ? '.csv' : '.pdf'))) { closeSheet(); toast(tr('Report ready')); }
    } finally {
      clearTimeout(slow); sheetState.sending = false;
      if (el.isConnected) { el.disabled = false; el.textContent = tr('Send'); }
    }
  },
  savesettings() {
    keepSettings();
    const rate = val('#st-rate').replace(',', '.');
    if (rate && !(parseFloat(rate) > 0)) return toast(tr('Type the rate like 0.70, or leave it empty.'));
    S.settings.name = val('#st-name'); S.settings.rate = rate; S.settings.weekendPersonal = $('#st-weekend').checked; S.settings.showTime = $('#st-time').checked;
    save(); closeSheet(); render(); toast(tr('Saved'));
  },
  async backup() {
    keepSettings(); const keptB = S.lastBackup; S.lastBackup = Date.now();   // the file itself records that it is a backup
    const blob = new Blob([JSON.stringify({ app: 'Drove', saved: new Date().toISOString(), data: S }, null, 1)], { type: 'application/json' });
    if (await shareFile(blob, `Drove backup ${ymd(new Date())}.json`)) {
      S.nudgeAfter = null; save();
      if (sheetState.mode === 'settings') settingsSheet(); render(); toast(tr('Backup saved'));
    } else S.lastBackup = keptB;
  },
  restore: () => $('#restore-file').click(),
  wipe: () => { if (confirm(tr('Delete every trip and place on this phone? This cannot be undone.'))) { const lang = S.settings.lang; localStorage.removeItem(KEY); S = fresh(); S.settings.lang = lang; U.status = null; save(); closeSheet(); render(); } }
};

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const el = e.target.closest('button,[data-edit]'); if (!el) return;
  if (sheetState.mode === 'settings' && el.closest('#sheet') && !el.matches('[data-act=close]')) keepSettings();
  if (el.dataset.tour) { if (el.dataset.tour === 'end') endTour(); else if (el.dataset.tour === 'back') { tourState.i--; showStep(); } else tourNext(); return; }
  if (el.dataset.homepick) {
    const hit = el.dataset.homepick === 'typed' ? { addr: H.q || val('#h-q'), lat: null, lon: null } : H.hits[+el.dataset.homepick];
    if (!hit || !hit.addr) return setErr(tr(H.what === 'work' ? 'Type the address first.' : 'Type your home address first.'));
    if (H.what === 'work') { if (!setWork(addressPlace(hit).id)) return; toast(tr('Place of work saved')); }
    else { setHome(hit); toast(tr('Home saved')); }
    if (sheetState.mode === 'home' || sheetState.mode === 'work') closeSheet();
    render(); return;
  }
  if (el.dataset.workpick) { if (setWork(el.dataset.workpick)) { closeSheet(); render(); toast(tr('Place of work saved')); } return; }
  if (el.dataset.pick) return pickPlace(el.dataset.for, el.dataset.pick);
  if (el.hasAttribute('data-pick-group')) return pickPlace(el.dataset.for, el.parentElement.querySelector('select').value);
  if (el.dataset.pickLang) { S.settings.lang = el.dataset.pickLang; S.langChosen = true; save(); render(); scrollTo(0, 0); return; }
  if (el.dataset.choose) { endTour(); U.startStep = el.dataset.choose; render(); scrollTo(0, 0); return; }
  if (el.dataset.park) return parkSend(el.dataset.park);
  if (el.dataset.show) return showMe(el.dataset.show);
  if (el.dataset.edit) { endTour(); return editSheet(el.dataset.edit); }
  if (el.dataset.kind) { const t = S.trips.find(x => x.id === el.dataset.trip); if (t) { t.kind = el.dataset.kind; save(); render(); } return; }
  const press = () => el.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === el));
  if (el.dataset.sk) { press(); sheetState.kind = el.dataset.sk; sheetState.kindSet = true; return; }
  if (el.dataset.fmt) { press(); sheetState.format = el.dataset.fmt; return; }
  if (el.dataset.period) { press(); S.settings.period = el.dataset.period; save(); [sheetState.from, sheetState.to] = periodRange(el.dataset.period); $('#s-from').value = sheetState.from; $('#s-to').value = sheetState.to; sendSum(); return; }
  if (el.dataset.mode) { press(); const was = auto(); S.settings.mode = el.dataset.mode; save(); if (!was && auto()) { closeSheet(); checkIn(false); } else render(); return; }
  if (el.dataset.rlang) { press(); S.settings.reportLang = el.dataset.rlang; save(); const n = $('#s-why-note'); if (n) { const w = whyNote(); n.hidden = !w.show; n.textContent = w.text; } return; }
  if (el.dataset.lang) {
    S.settings.lang = el.dataset.lang; save();   // the report's language is its own choice, on the Send report sheet
    if (sheetState.mode === 'settings') { render(); settingsSheet(); } else render();
    return;
  }
  const act = el.dataset.act; if (act && actions[act]) { if (tourState && act !== 'guide') endTour(); await actions[act](el); }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'restore-file') {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text()); if (!j || j.app !== 'Drove' || !j.data || !Array.isArray(j.data.trips)) throw 0;
      j.data = checkedBackup(j.data);
      if (!confirm(tr('Open this backup with {n} trips? It replaces what is on this phone now.', { n: j.data.trips.length }))) return;
      const lang = S.settings.lang;
      S = Object.assign(fresh(), j.data); S.settings = Object.assign(fresh().settings, S.settings || {}); S.settings.lang = lang; S.onboarded = true; S.langChosen = true;
      U.status = null; save(); closeSheet();
      const newest = S.trips.map(t => t.date).sort().pop(); if (newest) jumpTo(newest);
      render(); toast(tr(S.trips.length === 1 ? 'Backup opened: 1 trip.' : 'Backup opened: {n} trips.', { n: S.trips.length }));
    } catch (err) { toast(tr('That file is not a Drove backup.')); }
    e.target.value = '';
  }
  if (e.target.id === 'f-date' && sheetState.mode === 'add') {
    // another day: From follows that day, as long as it is still what Drove filled in
    const f = $('#f-from'), from = startOf(e.target.value || ymd(new Date()));
    if (f.value === f.defaultValue && from && from !== sheetState.fromId) { dropMiles(); sheetState.fromId = from; f.value = f.defaultValue = pname(from); autoMiles(); }
    sheetState.placed = false; suggestTime();
  }
  if (e.target.id === 'f-date') showKind();
  if ((e.target.id === 's-from' || e.target.id === 's-to') && e.target.value) {
    sheetState[e.target.id.slice(2)] = e.target.value;
    if (sheetState.from > sheetState.to) { const x = sheetState.from; sheetState.from = sheetState.to; sheetState.to = x; $('#s-from').value = sheetState.from; $('#s-to').value = sheetState.to; }
    $$('[data-period]').forEach(b => b.setAttribute('aria-pressed', 'false')); sendSum();
  }
  if (e.target.matches('[data-group-select]')) pickPlace(e.target.dataset.for, e.target.value);
});
document.addEventListener('input', e => {
  const id_ = e.target.id;
  if (id_ === 'f-time') sheetState.timeSet = true;
  if (e.target.closest && e.target.closest('#sheet') && $('#f-err') && !$('#f-err').hidden) setErr('');
  if (id_ === 'f-from' || id_ === 'f-to') dropMiles();
  if (id_ === 'f-from' || id_ === 'f-to' || id_ === 'f-stop') { const tgt = id_.slice(2); sheetState[tgt + 'Id'] = null; $('#ac-' + tgt).innerHTML = acHtml(suggest(e.target.value), tgt); }
  if (id_ === 'help-q') { $('#help-list').innerHTML = helpList(e.target.value); $('#help-rest').hidden = !!plain(e.target.value); }
  if (id_ === 's-rate') sendSum();
});
document.addEventListener('toggle', e => {
  // house rule: one help question open at a time
  if (e.target.matches && e.target.matches('details.topic') && e.target.open) $$('details.topic[open]').forEach(d => { if (d !== e.target) d.open = false; });
}, true);
// A tap on the miles box marks the number in it, so typing replaces it: a filled-in 10 and then 12 is 12, not 1012. A second tap puts the cursor where it lands.
let marked = null;
function markNumber(el) { marked = el.value ? el : null; if (marked) el.setSelectionRange(0, el.value.length); }
document.addEventListener('focusin', e => { if (e.target.id === 'f-miles') markNumber(e.target); });
document.addEventListener('pointerdown', e => { if (e.target === marked) marked = null; }, true);
document.addEventListener('click', e => { if (marked && e.target === marked) markNumber(marked); }, true);   // lifting the finger or the mouse would unmark it
document.addEventListener('keydown', e => { if (e.target === marked && /^(Arrow|Home|End)/.test(e.key)) marked = null; }, true);
document.addEventListener('beforeinput', e => {
  if (e.target !== marked) return;
  // a phone that dropped the mark by itself: the first digit still replaces the number
  if (e.inputType === 'insertText' && /^\d/.test(e.data || '') && marked.selectionStart === marked.selectionEnd) marked.value = '';
  marked = null;
}, true);
document.addEventListener('focusout', e => {
  const id_ = e.target.id;
  if (e.target === marked) marked = null;
  if (id_ === 'f-from' || id_ === 'f-to' || id_ === 'f-stop') setTimeout(() => { const tgt = id_.slice(2), box = $('#ac-' + tgt); if (box && !(document.activeElement && document.activeElement.closest('#ac-' + tgt))) box.innerHTML = ''; autoMiles(); }, 200);
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'h-q') { e.preventDefault(); homeFind(); return; } if (e.key === 'Enter' && e.target.id === 'help-q') { e.target.blur(); return; } if (e.key === 'Escape') { if (tourState) endTour(); else if (askBack()) return; else if ($('#how-wrap') && !$('#how-wrap').hidden) howClose(); else if (!$('#sheet-wrap').hidden) closeSheet(); } });
$('#sheet-wrap').addEventListener('click', e => {
  if (e.target.id !== 'sheet-wrap') return;
  // a form with typing in it stays open: only Close or Save closes it, so nothing typed is lost
  if (['add', 'edit', 'missed', 'home', 'work'].includes(sheetState.mode) && $$('#sheet input.field').some(i => i.type !== 'date' && i.type !== 'time' && i.value !== i.defaultValue)) return;
  closeSheet();
});
addEventListener('resize', () => { if (tourState) { const st = tourState.steps[tourState.i]; placeCard($('#tour'), st.sel && $(st.sel)); } });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !S.onboarded) return;
  // at the next stop with a moving picture, Help or Settings still open: put it away, so the trip is saved (what was typed in Settings is kept)
  if (auto() && Date.now() - U.lastCheck > RECHECK_MS) { howClose(true); if (['help', 'settings'].includes(sheetState.mode)) { keepSettings(); closeSheet(); } }
  if (auto() && Date.now() - U.lastCheck > RECHECK_MS && $('#sheet-wrap').hidden) checkIn(false).then(catchUp); else catchUp();
});

/* ---------- start ---------- */
if (DEMO) { const last = S.trips[S.trips.length - 1]; U.status = { kind: 'logged', tripId: last.id, undo: { tripId: last.id, last: { placeId: last.fromId, t: new Date().toISOString() }, placeId: null } }; }
render();
if (!DEMO && S.onboarded && auto()) checkIn(false).then(catchUp); else if (!DEMO && S.onboarded) catchUp();
if (!DEMO && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
// unfunded.ai counts openings: Drove asks for one empty address, and no place, trip or name is in it. A copy anywhere else counts nothing.
try { if (!DEMO && self === top && /(^|\.)unfunded\.ai$/.test(location.hostname)) new Image().src = '/opened/drove'; } catch (e) {}
window.__drove = { state: () => S, checkIn, ui: U, parkPicture, askHelp, topics: TOPICS, guides: GUIDES, tr };
})();
