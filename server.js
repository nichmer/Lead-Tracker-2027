// Lead Tracker — local server.
// Scans Google Places for contractors with no website inside a radius,
// stores each scan as a list, and serves the UI from /public.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createHubs } from './hubs.js';
import { checkAll } from './sitecheck.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch {}

const PORT = Number(process.env.PORT) || 5190;
const API_KEY = (process.env.GOOGLE_PLACES_API_KEY || '').trim();
const DEMO = process.env.DEMO === '1' || !API_KEY;
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS_PER_SCAN) || 1500;
const MAX_RADIUS_MI = 500;
const PRICE_PER_REQUEST = 0.035; // Text Search Enterprise list price, USD
const CELL_KM = 80;              // starting grid cell; dense cells split down to 20 km
const MAX_DEPTH = 2;
const CONCURRENCY = 4;
// On Railway, point DATA_DIR at the mounted volume (e.g. /data) so lists survive redeploys.
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

export const NICHES = [
  { id: 'roofing',     label: 'Roofing',            query: 'roofing contractor' },
  { id: 'hvac',        label: 'HVAC',               query: 'hvac contractor' },
  { id: 'plumbing',    label: 'Plumbing',           query: 'plumber' },
  { id: 'electrical',  label: 'Electrical',         query: 'electrician' },
  { id: 'foundation',  label: 'Foundation',         query: 'foundation repair' },
  { id: 'washing',     label: 'Pressure Washing',   query: 'pressure washing' },
  { id: 'landscaping', label: 'Landscaping',        query: 'landscaping' },
  { id: 'concrete',    label: 'Concrete',           query: 'concrete contractor' },
  { id: 'remodeling',  label: 'Remodeling',         query: 'kitchen and bath remodeling' },
  { id: 'tree',        label: 'Tree Service',       query: 'tree service' },
];
const NICHE_BY_ID = Object.fromEntries(NICHES.map(n => [n.id, n]));

// Links that mean "no real website" — still a lead, tagged.
const SOCIAL = [
  ['facebook.com', 'Facebook'], ['fb.com', 'Facebook'], ['instagram.com', 'Instagram'],
  ['yelp.com', 'Yelp'], ['nextdoor.com', 'Nextdoor'], ['linktr.ee', 'Linktree'],
  ['business.site', 'Google Site'], ['angi.com', 'Angi'], ['homeadvisor.com', 'HomeAdvisor'],
  ['thumbtack.com', 'Thumbtack'], ['bbb.org', 'BBB'], ['google.com', 'Google'],
  ['g.page', 'Google'], ['tiktok.com', 'TikTok'], ['x.com', 'X'], ['twitter.com', 'X'],
];
function socialLabel(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    const hit = SOCIAL.find(([d]) => host === d || host.endsWith('.' + d));
    return hit ? hit[1] : null;
  } catch { return null; }
}

// ---------- storage ----------
let db = { lists: [] };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch {}
for (const l of db.lists) if (l.status === 'scanning') { l.status = 'done'; l.interrupted = true; }
if (!DEMO) db.lists = db.lists.filter(l => !l.demo); // sample lists go once real data is on
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  }, 250);
}

// ---------- geo ----------
const KM_PER_MI = 1.609344;
const toRad = d => d * Math.PI / 180;
function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
// Rectangles of ~sizeKm covering a circle. Places Text Search caps results
// at 60 per query, so a big radius has to be searched in tiles.
function gridCells(center, radiusKm, sizeKm) {
  const latStep = sizeKm / 111.32;
  const lngStep = sizeKm / (111.32 * Math.cos(toRad(center.lat)));
  const latR = radiusKm / 111.32, lngR = radiusKm / (111.32 * Math.cos(toRad(center.lat)));
  const nLat = Math.ceil((2 * latR) / latStep), nLng = Math.ceil((2 * lngR) / lngStep);
  const lat0 = center.lat - (nLat * latStep) / 2, lng0 = center.lng - (nLng * lngStep) / 2;
  const cells = [];
  for (let i = 0; i < nLat; i++) for (let j = 0; j < nLng; j++) {
    const low = { lat: lat0 + i * latStep, lng: lng0 + j * lngStep };
    const high = { lat: low.lat + latStep, lng: low.lng + lngStep };
    const nearest = {
      lat: Math.min(Math.max(center.lat, low.lat), high.lat),
      lng: Math.min(Math.max(center.lng, low.lng), high.lng),
    };
    if (distanceKm(center, nearest) <= radiusKm) cells.push({ low, high });
  }
  return cells;
}
function splitCell({ low, high }) {
  const mLat = (low.lat + high.lat) / 2, mLng = (low.lng + high.lng) / 2;
  return [
    { low, high: { lat: mLat, lng: mLng } },
    { low: { lat: low.lat, lng: mLng }, high: { lat: mLat, lng: high.lng } },
    { low: { lat: mLat, lng: low.lng }, high: { lat: high.lat, lng: mLng } },
    { low: { lat: mLat, lng: mLng }, high },
  ];
}
function estimate(radiusMi, nicheCount, lat = 38.5) {
  const cells = gridCells({ lat, lng: -90 }, radiusMi * KM_PER_MI, CELL_KM).length;
  // ~1.6 requests per cell on average once paging and metro splits are counted.
  const requests = Math.round(cells * nicheCount * 1.6);
  const money = n => Math.round(n * PRICE_PER_REQUEST * 100) / 100;
  return { requests, cost: money(requests), cap: MAX_REQUESTS, capCost: money(MAX_REQUESTS) };
}

// ---------- Google Places (New) ----------
const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.location',
  'places.rating', 'places.userRatingCount', 'places.websiteUri', 'places.nationalPhoneNumber',
  'places.googleMapsUri', 'places.businessStatus', 'nextPageToken',
].join(',');

async function searchText(body, fieldMask = FIELDS, method = 'searchText') {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://places.googleapis.com/v1/places:${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': API_KEY, 'X-Goog-FieldMask': fieldMask },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    // A fresh page token can briefly be invalid; rate limits ease with a pause.
    if ((res.status === 429 || res.status >= 500 || (body.pageToken && res.status === 400)) && attempt < 2) {
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    let msg = text;
    try { msg = JSON.parse(text).error.message; } catch {}
    const err = new Error(msg || `Google returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
}

async function geocode(location) {
  if (DEMO) return { lat: 38.5131, lng: -90.4360, label: location.trim() };
  const data = await searchText({ textQuery: location, pageSize: 1 },
    'places.location,places.formattedAddress');
  const p = data.places?.[0];
  if (!p) throw new Error(`Couldn't find “${location}”. Try a city and state or a ZIP code.`);
  return {
    lat: p.location.latitude, lng: p.location.longitude,
    label: p.formattedAddress.replace(/,?\s*USA$/, ''),
  };
}

function cityFrom(address = '') {
  const parts = address.replace(/,?\s*USA$/, '').split(',').map(s => s.trim());
  return parts.length >= 3 ? parts[parts.length - 2] : parts.length === 2 ? parts[0] : '';
}

async function scan(list) {
  const center = list.center, radiusKm = list.radiusMi * KM_PER_MI;
  const seen = new Set();
  const queue = [];
  for (const nid of list.niches)
    for (const cell of gridCells(center, radiusKm, CELL_KM)) queue.push({ nid, cell, depth: 0 });
  // Nearest tiles first, so if the request cap is hit it trims the far edge, not your backyard.
  const away = c => distanceKm(center, { lat: (c.low.lat + c.high.lat) / 2, lng: (c.low.lng + c.high.lng) / 2 });
  queue.sort((a, b) => away(a.cell) - away(b.cell));
  list.progress = { done: 0, total: queue.length };
  let fatal = null;

  function consider(p, nid) {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') return;
    const loc = { lat: p.location?.latitude, lng: p.location?.longitude };
    const dKm = distanceKm(center, loc);
    if (!(dKm <= radiusKm)) return;
    const social = p.websiteUri ? socialLabel(p.websiteUri) : null;
    if (p.websiteUri && !social) return; // has a real website
    list.leads.push({
      id: p.id,
      name: p.displayName?.text || 'Unnamed business',
      niche: nid,
      phone: p.nationalPhoneNumber || '',
      address: (p.formattedAddress || '').replace(/,?\s*USA$/, ''),
      city: cityFrom(p.formattedAddress),
      rating: p.rating ?? null,
      reviews: p.userRatingCount ?? 0,
      mapsUrl: p.googleMapsUri || '',
      social, socialUrl: social ? p.websiteUri : '',
      distanceMi: Math.round((dKm / KM_PER_MI) * 10) / 10,
      called: false, calledAt: null, note: '',
    });
  }

  async function runTask(t) {
    const niche = NICHE_BY_ID[t.nid];
    const rect = {
      low: { latitude: t.cell.low.lat, longitude: t.cell.low.lng },
      high: { latitude: t.cell.high.lat, longitude: t.cell.high.lng },
    };
    let token = null, pages = 0, lastLen = 0;
    do {
      if (list.requests >= MAX_REQUESTS) { list.capped = true; return; }
      const body = { textQuery: niche.query, pageSize: 20, locationRestriction: { rectangle: rect } };
      if (token) body.pageToken = token;
      list.requests++;
      const data = await searchText(body);
      const places = data.places || [];
      for (const p of places) consider(p, t.nid);
      lastLen = places.length; pages++;
      token = data.nextPageToken;
    } while (token && pages < 3);
    // 60 results is Google's ceiling — the cell is dense, so search it in quarters.
    if (pages === 3 && lastLen === 20 && t.depth < MAX_DEPTH) {
      queue.unshift(...splitCell(t.cell).map(c => ({ nid: t.nid, cell: c, depth: t.depth + 1 })));
      list.progress.total += 4;
    }
  }

  async function worker() {
    while (queue.length && !fatal && !list.cancelled) {
      const t = queue.shift();
      try { await runTask(t); }
      catch (e) {
        if ([400, 401, 403].includes(e.status)) fatal = e;
        else console.warn('Search failed, skipping a tile:', e.message);
      }
      list.progress.done++;
      save();
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (fatal) { list.status = 'error'; list.error = fatal.message; }
  else {
    await verifyLeads(list);
    list.status = 'done';
  }
  list.finishedAt = new Date().toISOString();
  save();
}

// Second pass: look for websites Google doesn't list. Confirmed sites are
// dropped (unless you already called them); unconfirmed ones get tagged.
async function verifyLeads(list) {
  const todo = list.leads.filter(l => !l.siteChecked);
  if (!todo.length || list.cancelled) return;
  list.phase = 'checking';
  list.progress = { done: 0, total: todo.length };
  list.removedWithSite = list.removedWithSite || 0;
  save();
  await checkAll(todo, (lead, r) => {
    lead.siteChecked = true;
    if (r.status === 'match' && !lead.called) {
      list.leads = list.leads.filter(l => l !== lead);
      list.removedWithSite++;
    } else if (r.status !== 'none') {
      lead.possibleSite = r.url;
      lead.siteConfirmed = r.status === 'match';
    }
    list.progress.done++;
    save();
  });
  list.phase = null;
}

// ---------- demo data (no key) ----------
const DEMO_PREFIX = ['Gateway', 'Meramec', 'Riverbend', 'Ozark', 'Show-Me', 'Big River', 'Heartland',
  'Arch City', 'Valley', 'Northside', 'Jefferson', 'Hilltop', 'Two Brothers', 'Summit', 'Liberty',
  'Bluff', 'Iron County', 'Cedar', 'Old Town', 'Lone Oak', 'Midwest', 'Precision', 'Family'];
const DEMO_SUFFIX = {
  roofing: ['Roofing', 'Roof Pros', 'Roofing & Gutters'], hvac: ['Heating & Cooling', 'HVAC', 'Comfort Air'],
  plumbing: ['Plumbing', 'Plumbing & Drain', 'Rooter'], electrical: ['Electric', 'Electrical Services'],
  foundation: ['Foundation Repair', 'Basement Waterproofing'], washing: ['Pressure Washing', 'Soft Wash'],
  landscaping: ['Landscaping', 'Lawn & Landscape', 'Hardscapes'], concrete: ['Concrete', 'Concrete & Flatwork'],
  remodeling: ['Remodeling', 'Kitchen & Bath', 'Home Improvement'], tree: ['Tree Service', 'Tree Care'],
};
const DEMO_CITIES = [['Fenton', 2], ['Arnold', 9], ['High Ridge', 7], ['Festus', 22], ['Eureka', 14],
  ['Ballwin', 11], ['Pacific', 21], ['Hillsboro', 25], ['De Soto', 33], ['Union', 41], ['Washington', 46],
  ['St. Clair', 38], ['Sullivan', 58], ['Farmington', 62], ['Bonne Terre', 49], ['Ste. Genevieve', 55],
  ['Cuba', 79], ['Rolla', 98], ['Columbia', 128], ['Cape Girardeau', 112], ['Hermann', 70], ['Troy', 61]];
async function demoScan(list) {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const total = list.niches.length * 6;
  list.progress = { done: 0, total };
  for (let step = 0; step < total; step++) {
    await new Promise(r => setTimeout(r, 120));
    const nid = list.niches[step % list.niches.length];
    for (let k = 0; k < Math.round(rnd(0, 3)); k++) {
      const [city, mi] = DEMO_CITIES[Math.floor(Math.random() * DEMO_CITIES.length)];
      if (mi > list.radiusMi) continue;
      const name = `${DEMO_PREFIX[Math.floor(Math.random() * DEMO_PREFIX.length)]} ${DEMO_SUFFIX[nid][Math.floor(Math.random() * DEMO_SUFFIX[nid].length)]}`;
      const isSocial = Math.random() < 0.3;
      list.leads.push({
        id: crypto.randomUUID(), name, niche: nid,
        phone: Math.random() < 0.92 ? `(636) 555-01${String(Math.floor(rnd(0, 100))).padStart(2, '0')}` : '',
        address: `${Math.floor(rnd(100, 9999))} Main St, ${city}, MO`, city,
        rating: Math.random() < 0.9 ? Math.round(rnd(3.6, 5) * 10) / 10 : null,
        reviews: Math.floor(Math.random() ** 2 * 240),
        mapsUrl: '', social: isSocial ? 'Facebook' : null,
        socialUrl: isSocial ? 'https://facebook.com' : '',
        distanceMi: Math.round(rnd(Math.max(0, mi - 4), mi + 4) * 10) / 10,
        called: false, calledAt: null, note: '',
      });
    }
    list.requests++;
    list.progress.done++;
    save();
  }
  list.status = 'done';
  list.finishedAt = new Date().toISOString();
  save();
}

// ---------- in-person hubs ----------
const hubs = createHubs({ db, save, searchText, distanceKm, socialLabel, cityFrom, DEMO, MAX_REQUESTS, PRICE_PER_REQUEST });

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw new Error('Body too large'); }
  return s ? JSON.parse(s) : {};
}
const summary = l => ({
  id: l.id, name: l.name, radiusMi: l.radiusMi, status: l.status, createdAt: l.createdAt,
  leadCount: l.leads.length, calledCount: l.leads.filter(x => x.called).length,
});

// ---------- password ----------
// Set APP_PASSWORD when the app is online. Left empty (local use), no login is asked.
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const sessionToken = () => crypto.createHmac('sha256', APP_PASSWORD).update('leads-session-v1').digest('hex');
const sameText = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
function isAuthed(req) {
  if (!APP_PASSWORD) return true;
  const m = /(?:^|;\s*)leads_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return !!m && sameText(m[1], sessionToken());
}
const failures = new Map(); // ip -> { count, until }
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
}
const PUBLIC_FILES = new Set(['/login', '/styles.css', '/icon.png']);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const ip = clientIp(req), f = failures.get(ip);
      if (f && f.count >= 8 && f.until > Date.now())
        return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const { password } = await readBody(req);
      if (!APP_PASSWORD || !sameText(password || '', APP_PASSWORD)) {
        const n = (f && f.until > Date.now() ? f.count : 0) + 1;
        failures.set(ip, { count: n, until: Date.now() + 15 * 60 * 1000 });
        return send(res, 401, { error: 'Wrong password.' });
      }
      failures.delete(ip);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `leads_session=${sessionToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/login') {
      if (!APP_PASSWORD || isAuthed(req)) { res.writeHead(302, { Location: '/' }); return res.end(); }
      url.pathname = '/login.html';
    } else if (!isAuthed(req) && !PUBLIC_FILES.has(url.pathname)) {
      if (parts[0] === 'api') return send(res, 401, { error: 'Sign in first.' });
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }

    if (parts[0] === 'api') {
      if (req.method === 'GET' && url.pathname === '/api/config')
        return send(res, 200, { demo: DEMO, niches: NICHES.map(({ id, label }) => ({ id, label })), maxRequests: MAX_REQUESTS, maxRadiusMi: MAX_RADIUS_MI });

      if (req.method === 'GET' && url.pathname === '/api/estimate') {
        const r = Math.min(Math.max(Number(url.searchParams.get('radius')) || 150, 5), MAX_RADIUS_MI);
        const n = Math.min(Math.max(Number(url.searchParams.get('niches')) || 0, 0), NICHES.length);
        return send(res, 200, DEMO ? { requests: 0, cost: 0, cap: MAX_REQUESTS } : estimate(r, n));
      }

      if (parts[1] === 'hubs') {
        if (req.method === 'GET' && parts.length === 2) return send(res, 200, hubs.state());
        if (req.method === 'POST' && parts[2] === 'scan') {
          hubs.startScan();
          return send(res, 202, hubs.state());
        }
        if (req.method === 'PATCH' && parts[3] === 'stops' && parts[4]) {
          const stop = hubs.updateStop(parts[2], parts[4], await readBody(req));
          return stop ? send(res, 200, stop) : send(res, 404, { error: 'Stop not found.' });
        }
        if (req.method === 'DELETE' && parts.length === 3)
          return hubs.removeHub(parts[2]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Hub not found.' });
      }

      if (parts[1] === 'lists') {
        const list = parts[2] && db.lists.find(l => l.id === parts[2]);
        if (req.method === 'GET' && !parts[2])
          return send(res, 200, db.lists.map(summary).reverse());
        if (req.method === 'POST' && !parts[2]) {
          const body = await readBody(req);
          const radiusMi = Math.min(Math.max(Number(body.radiusMi) || 150, 5), MAX_RADIUS_MI);
          const niches = (body.niches || []).filter(id => NICHE_BY_ID[id]);
          if (!niches.length) return send(res, 400, { error: 'Pick at least one niche.' });
          if (!String(body.location || '').trim()) return send(res, 400, { error: 'Enter a location.' });
          const where = await geocode(String(body.location));
          const newList = {
            id: crypto.randomUUID(), name: where.label, query: body.location,
            center: { lat: where.lat, lng: where.lng }, radiusMi, niches,
            createdAt: new Date().toISOString(), status: 'scanning',
            progress: { done: 0, total: 1 }, requests: 0, leads: [], demo: DEMO,
          };
          db.lists.push(newList);
          save();
          (DEMO ? demoScan(newList) : scan(newList)).catch(e => {
            newList.status = 'error'; newList.error = e.message; save();
          });
          return send(res, 201, { id: newList.id });
        }
        if (!list) return send(res, 404, { error: 'List not found.' });
        if (req.method === 'GET' && parts.length === 3) return send(res, 200, list);
        if (req.method === 'DELETE' && parts.length === 3) {
          list.cancelled = true;
          db.lists = db.lists.filter(l => l !== list);
          save();
          return send(res, 200, { ok: true });
        }
        if (req.method === 'PATCH' && parts[3] === 'leads' && parts[4]) {
          const lead = list.leads.find(x => x.id === parts[4]);
          if (!lead) return send(res, 404, { error: 'Lead not found.' });
          const body = await readBody(req);
          if (typeof body.called === 'boolean') {
            lead.called = body.called;
            lead.calledAt = body.called ? new Date().toISOString() : null;
          }
          if (typeof body.note === 'string') lead.note = body.note.slice(0, 2000);
          save();
          return send(res, 200, lead);
        }
      }
      return send(res, 404, { error: 'Not found.' });
    }

    // static
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(ROOT, 'public', path.normalize(rel));
    if (!file.startsWith(path.join(ROOT, 'public'))) return send(res, 403, { error: 'Forbidden' });
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

// HOST=0.0.0.0 (default) lets your phone reach it over the same Wi-Fi.
// Set HOST=127.0.0.1 in .env to keep it on this Mac only.
const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, async () => {
  console.log(`\n  Lead Tracker → http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    const { networkInterfaces } = await import('node:os');
    const ip = Object.values(networkInterfaces()).flat()
      .find(i => i && i.family === 'IPv4' && !i.internal)?.address;
    if (ip) console.log(`  On your phone (same Wi-Fi) → http://${ip}:${PORT}`);
  }
  console.log(DEMO ? '  Demo mode (no GOOGLE_PLACES_API_KEY in .env) — sample data only.\n' : '  Live mode — searching Google Places.\n');
});
