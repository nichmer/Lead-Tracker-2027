// In-person "hubs": tight clusters of ~10 walk-in small businesses with no
// website, all within driving range of home base (Fenton, MO).
import crypto from 'node:crypto';
import { checkAll } from './sitecheck.js';

export const HOME = { lat: 38.5131, lng: -90.4360, label: 'Fenton, MO' };

// Commercial areas around Fenton to scout. Each is searched with a small circle.
const SEEDS = [
  ['Fenton', 38.5131, -90.4360], ['Arnold', 38.4328, -90.3776], ['High Ridge', 38.4589, -90.5368],
  ['House Springs', 38.4092, -90.5629], ['Imperial', 38.3700, -90.3790], ['Barnhart', 38.3445, -90.3935],
  ['Festus', 38.2206, -90.3959], ['Crystal City', 38.2212, -90.3793], ['Herculaneum', 38.2687, -90.3804],
  ['Pevely', 38.2834, -90.3951], ['Hillsboro', 38.2323, -90.5629], ['Valley Park', 38.5492, -90.4924],
  ['Eureka', 38.5026, -90.6279], ['Pacific', 38.4820, -90.7413], ['Ballwin', 38.5951, -90.5462],
  ['Manchester', 38.5970, -90.5093], ['Ellisville', 38.5925, -90.5871], ['Wildwood', 38.5828, -90.6629],
  ['Des Peres', 38.6009, -90.4329], ['Kirkwood', 38.5834, -90.4068], ['Webster Groves', 38.5926, -90.3573],
  ['Sunset Hills', 38.5389, -90.4073], ['Crestwood', 38.5570, -90.3818], ['Affton', 38.5506, -90.3332],
  ['Mehlville', 38.5084, -90.3229], ['Oakville', 38.4700, -90.3046], ['Lemay', 38.5334, -90.2793],
  ['Maplewood', 38.6126, -90.3243], ['Shrewsbury', 38.5903, -90.3368], ['Chesterfield', 38.6631, -90.5771],
  ['Town and Country', 38.6123, -90.4632], ['Brentwood', 38.6176, -90.3493], ['Richmond Heights', 38.6287, -90.3196],
  ['Cherokee Street', 38.5937, -90.2306], ['South Grand', 38.6066, -90.2434], ['The Hill', 38.6156, -90.2770],
  ['Dutchtown', 38.5727, -90.2412], ['Soulard', 38.6060, -90.2121], ['Clayton', 38.6426, -90.3237],
  ['The Loop', 38.6556, -90.3093], ['Columbia, IL', 38.4434, -90.2015], ['Waterloo, IL', 38.3359, -90.1499],
];

// Google "Table A" types, grouped so one busy category can't crowd out the rest
// (each Nearby Search returns at most 20 places).
const GROUPS = [
  { label: 'Personal care', types: ['barber_shop', 'hair_salon', 'hair_care', 'beauty_salon', 'nail_salon', 'body_art_service', 'tanning_studio', 'massage', 'spa', 'makeup_artist', 'skin_care_clinic'] },
  { label: 'Apparel & gifts', types: ['clothing_store', 'womens_clothing_store', 'shoe_store', 'jewelry_store', 'gift_shop', 'florist', 'thrift_store', 'tailor', 'cosmetics_store', 'sportswear_store'] },
  { label: 'Specialty shops', types: ['book_store', 'toy_store', 'pet_store', 'bicycle_store', 'sporting_goods_store', 'hardware_store', 'furniture_store', 'home_goods_store', 'garden_center', 'liquor_store', 'discount_store', 'general_store'] },
  { label: 'Phones & tech', types: ['cell_phone_store', 'electronics_store', 'telecommunications_service_provider', 'locksmith', 'laundry'] },
  { label: 'Sweets & coffee', types: ['bakery', 'donut_shop', 'ice_cream_shop', 'coffee_shop', 'cafe', 'candy_store', 'dessert_shop', 'butcher_shop', 'deli', 'juice_shop', 'bagel_shop', 'tea_store'] },
  { label: 'Auto', types: ['car_repair', 'car_wash', 'tire_shop', 'auto_parts_store'] },
  { label: 'Music store', text: 'music store' }, // no Google type exists for these
];

const NAMES = [
  'Copperhead Run', 'Thunder Row', 'The Iron Mile', 'Lost Arrow Loop', 'Wildfire Strip', 'Blackwater Crossing',
  "Dragon's Gulch", 'Gold Rush Alley', "Raven's Ridge", 'Midnight Market', 'Outlaw Junction', 'Silver Fox Trail',
  'Lionheart Lane', 'Stormbreak Square', 'Cobalt Canyon', 'Rogue River Run', 'Ember Point', 'Night Owl Circuit',
  'Rattlesnake Ridge', 'Big Muddy Bazaar', 'Steel Horse Stretch', 'Phoenix Rising', 'Timberwolf Trail', 'Neon Frontier',
  'Ghost Town Loop', "Bandit's Bend", 'Arrowhead Alley', 'Hurricane Hollow', 'Grizzly Gauntlet', 'Falcon Flats',
  'Comet Corner', 'Viking Village', 'Jackal Junction', 'Saber Strip', 'Mustang Mile', 'Tornado Terrace',
  'Wolfpack Way', 'Cyclone Circuit', 'Kingpin Crossing', 'Brass Knuckle Boulevard', 'Thunderbird Trail', 'Venom Valley',
  'Black Bear Bluff', 'Firefly Flats', 'Iron Eagle Run', 'Shadow Creek', 'Crimson Canyon', 'Last Chance Loop',
];

// Once the hand-picked names run out: hundreds more, e.g. "Scorpion Pass".
const ADJ = ['Scorpion', 'Thunder', 'Iron', 'Wildcat', 'Copper', 'Shadow', 'Blaze', 'Rebel', 'Granite', 'Midnight', 'Cobra', 'Storm', 'Ember', 'Raptor', 'Maverick', 'Outlaw', 'Silver', 'Hawk', 'Bison', 'Nova'];
const NOUN = ['Pass', 'Ridge', 'Run', 'Junction', 'Gulch', 'Trail', 'Crossing', 'Loop', 'Canyon', 'Outpost', 'Frontier', 'Stretch', 'Bluff', 'Hollow', 'Row'];
const COMBOS = ADJ.flatMap(a => NOUN.map(n => `${a} ${n}`));

const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.location', 'places.rating',
  'places.userRatingCount', 'places.websiteUri', 'places.nationalPhoneNumber', 'places.googleMapsUri',
  'places.businessStatus', 'places.primaryTypeDisplayName',
].join(',');

const SEED_RADIUS_M = 3000;  // circle searched around each seed
const HUB_RADIUS_MI = 1.0;   // every stop is within this of the hub's anchor
const HUB_SIZE = 10;
const MIN_HUB_SIZE = 7;
const KM_PER_MI = 1.609344;

export function createHubs({ db, save, searchText, distanceKm, socialLabel, cityFrom, DEMO, MAX_REQUESTS, PRICE_PER_REQUEST }) {
  db.hubs ||= { status: 'idle', hubs: [], scans: 0, requests: 0 };
  const H = db.hubs;
  if (H.status === 'scanning') H.status = 'done';
  if (!DEMO) H.hubs = H.hubs.filter(hub => !hub.demo); // sample hubs go once real data is on
  const mi = (a, b) => distanceKm(a, b) / KM_PER_MI;

  function estimate() {
    const requests = Math.min(SEEDS.length * GROUPS.length, MAX_REQUESTS);
    return { requests, cost: Math.round(requests * PRICE_PER_REQUEST * 100) / 100 };
  }

  // Later scans look a little off-center from each town so they turn up new shops.
  function seedPoints(scanNo) {
    if (scanNo === 0) return SEEDS.map(([town, lat, lng]) => ({ town, lat, lng }));
    const angle = (scanNo * 137.5 * Math.PI) / 180, km = 2.5 + (scanNo % 3);
    return SEEDS.map(([town, lat, lng]) => ({
      town,
      lat: lat + (km * Math.sin(angle)) / 111.32,
      lng: lng + (km * Math.cos(angle)) / (111.32 * Math.cos((lat * Math.PI) / 180)),
    }));
  }

  function toStop(p, group) {
    const social = p.websiteUri ? socialLabel(p.websiteUri) : null;
    const typeName = p.primaryTypeDisplayName?.text;
    return {
      id: crypto.randomUUID(), placeId: p.id,
      name: p.displayName?.text || 'Unnamed shop',
      category: group.text && (!typeName || /^store$/i.test(typeName)) ? group.label : (typeName || group.label),
      rating: p.rating ?? null, reviews: p.userRatingCount ?? 0,
      phone: p.nationalPhoneNumber || '',
      address: (p.formattedAddress || '').replace(/,?\s*USA$/, ''),
      city: cityFrom(p.formattedAddress),
      lat: p.location.latitude, lng: p.location.longitude,
      mapsUrl: p.googleMapsUri || '',
      social, socialUrl: social ? p.websiteUri : '',
      visited: false, visitedAt: null, note: '',
    };
  }

  // Greedy clustering: repeatedly take the shop with the most neighbours nearby
  // and make it a hub with its closest neighbours.
  function buildHubs(candidates) {
    const n = candidates.length;
    // Neighbour lists computed once; counts drop as shops get claimed by hubs.
    const near = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
      const d = mi(candidates[i], candidates[j]);
      if (d <= HUB_RADIUS_MI) { near[i].push([j, d]); if (i !== j) near[j].push([i, d]); }
    }
    const taken = new Uint8Array(n);
    const count = near.map(l => l.length);
    const hubs = [];
    for (;;) {
      let best = -1;
      for (let i = 0; i < n; i++) if (!taken[i] && (best < 0 || count[i] > count[best])) best = i;
      if (best < 0 || count[best] < MIN_HUB_SIZE) break;
      const group = near[best].filter(([j]) => !taken[j]).sort((a, b) => a[1] - b[1]).slice(0, HUB_SIZE).map(([j]) => j);
      for (const j of group) {
        taken[j] = 1;
        for (const [k] of near[j]) count[k]--;
      }
      hubs.push(makeHub(group.map(j => candidates[j])));
    }
    return hubs;
  }

  function makeHub(stops) {
    const center = { lat: avg(stops.map(s => s.lat)), lng: avg(stops.map(s => s.lng)) };
    // Route: start at the stop closest to home, then always the nearest next one.
    const left = [...stops], route = [];
    let cur = HOME;
    while (left.length) {
      left.sort((a, b) => mi(cur, a) - mi(cur, b));
      cur = left.shift();
      route.push(cur);
    }
    let spread = 0;
    for (const a of stops) for (const b of stops) spread = Math.max(spread, mi(a, b));
    const towns = {};
    for (const s of stops) if (s.city) towns[s.city] = (towns[s.city] || 0) + 1;
    const used = new Set(H.hubs.map(h => h.name));
    const free = n => !used.has(n) && !pendingNames.has(n);
    const name = NAMES.find(free) || COMBOS.find(free) || `Expedition ${H.hubs.length + pendingNames.size + 1}`;
    pendingNames.add(name);
    return {
      id: crypto.randomUUID(), name,
      town: Object.entries(towns).sort((a, b) => b[1] - a[1])[0]?.[0] || '',
      center,
      distanceMi: Math.round(mi(HOME, center) * 10) / 10,
      spreadMi: Math.round(spread * 10) / 10,
      createdAt: new Date().toISOString(),
      stops: route,
    };
  }
  const pendingNames = new Set();
  const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;

  async function scan() {
    H.status = 'scanning'; H.error = null; H.requests = 0;
    pendingNames.clear();
    const known = new Set(H.hubs.flatMap(h => h.stops.map(s => s.placeId)));
    const seen = new Set();
    const candidates = [];
    const tasks = [];
    for (const pt of seedPoints(H.scans || 0)) for (const g of GROUPS) tasks.push({ pt, g });
    H.progress = { done: 0, total: tasks.length };
    let fatal = null;

    async function run({ pt, g }) {
      if (H.requests >= MAX_REQUESTS) return;
      H.requests++;
      const circle = { center: { latitude: pt.lat, longitude: pt.lng }, radius: SEED_RADIUS_M };
      let data;
      if (g.text) {
        const dLat = SEED_RADIUS_M / 111320, dLng = dLat / Math.cos((pt.lat * Math.PI) / 180);
        data = await searchText({
          textQuery: g.text, pageSize: 20,
          locationRestriction: { rectangle: { low: { latitude: pt.lat - dLat, longitude: pt.lng - dLng }, high: { latitude: pt.lat + dLat, longitude: pt.lng + dLng } } },
        }, FIELDS);
      } else {
        data = await searchText({ includedTypes: g.types, maxResultCount: 20, rankPreference: 'DISTANCE', locationRestriction: { circle } }, FIELDS, 'searchNearby');
      }
      for (const p of data.places || []) {
        if (seen.has(p.id) || known.has(p.id)) continue;
        seen.add(p.id);
        if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') continue;
        if (!p.location) continue;
        if (p.websiteUri && !socialLabel(p.websiteUri)) continue; // has a real website
        candidates.push(toStop(p, g));
      }
    }
    async function worker() {
      while (tasks.length && !fatal) {
        const t = tasks.shift();
        try { await run(t); }
        catch (e) {
          if ([400, 401, 403].includes(e.status)) fatal = e;
          else console.warn('Hub search failed, skipping:', e.message);
        }
        H.progress.done++;
        save();
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    if (fatal) { H.status = 'error'; H.error = fatal.message; save(); return; }

    // Drop shops whose website we can find under their name; tag the unsure ones.
    H.phase = 'checking';
    H.progress = { done: 0, total: candidates.length };
    const verified = [];
    await checkAll(candidates, (stop, r) => {
      if (r.status !== 'match') {
        if (r.status === 'possible') stop.possibleSite = r.url;
        verified.push(stop);
      }
      H.progress.done++;
      save();
    });
    H.phase = null;
    H.removedWithSite = candidates.length - verified.length;
    const fresh = buildHubs(verified);
    H.hubs.push(...fresh);
    H.lastFound = fresh.length;
    H.scans = (H.scans || 0) + 1;
    H.status = 'done';
    save();
  }

  // ---------- demo ----------
  const DEMO_SHOPS = [
    ['Barber shop', ['Fade Factory', 'Kings Cuts', 'Old School Barbers', 'Sharp Edge Barbershop']],
    ['Music store', ['Riverside Guitars', 'Vinyl Vault', 'Backbeat Music', 'Fret & String']],
    ['Cell phone store', ['Phone Doctor', 'Cell Fix Pros', 'Wireless Hub', 'iRepair Plus']],
    ['Florist', ['Petal Pushers', 'Wildflower Studio', 'Bloom Room']],
    ['Nail salon', ['Polished Nail Bar', 'Glam Nails', 'Luxe Nails & Spa']],
    ['Tattoo shop', ['Black Anchor Tattoo', 'Ink Theory', 'Iron Rose Tattoo']],
    ['Bakery', ["Grandma Jo's Bakery", 'Rise & Shine Donuts', 'Sugar Mill Bakery']],
    ['Thrift store', ['Second Act Resale', 'Treasure Trove Thrift', 'Rewind Resale']],
    ['Pet store', ['Paws & Claws', 'Happy Tails Pet Supply']],
    ['Jewelry store', ['Gold Standard Jewelers', 'Heritage Jewelry']],
    ['Tailor', ['Stitch Perfect Alterations', 'Needle & Thread Tailoring']],
    ['Tire shop', ['Tread Masters', 'Discount Tire & Wheel']],
    ['Boutique', ['Rustic Rose Boutique', 'Bella Grace Boutique', 'Velvet & Vine']],
    ['Coffee shop', ['Bean There Coffee', 'Grind House Cafe']],
  ];
  async function demoScan() {
    H.status = 'scanning'; H.error = null; H.requests = 0;
    pendingNames.clear();
    const towns = SEEDS.slice((H.scans || 0) * 8 % SEEDS.length).slice(0, 10);
    H.progress = { done: 0, total: towns.length };
    const fresh = [];
    for (const [town, lat, lng] of towns) {
      await new Promise(r => setTimeout(r, 180));
      const count = Math.random() < 0.25 ? 8 : 10;
      const stops = Array.from({ length: count }, () => {
        const [category, names] = DEMO_SHOPS[Math.floor(Math.random() * DEMO_SHOPS.length)];
        const name = names[Math.floor(Math.random() * names.length)];
        const isSocial = Math.random() < 0.35;
        return {
          id: crypto.randomUUID(), placeId: '', name, category,
          rating: Math.random() < 0.9 ? Math.round((3.8 + Math.random() * 1.2) * 10) / 10 : null,
          reviews: Math.floor(Math.random() ** 2 * 180),
          phone: Math.random() < 0.9 ? `(636) 555-01${String(Math.floor(Math.random() * 100)).padStart(2, '0')}` : '',
          address: `${Math.floor(100 + Math.random() * 9000)} Main St, ${town}, MO`, city: town,
          lat: lat + (Math.random() - 0.5) * 0.02, lng: lng + (Math.random() - 0.5) * 0.02,
          mapsUrl: '', social: isSocial ? 'Facebook' : null, socialUrl: isSocial ? 'https://facebook.com' : '',
          visited: false, visitedAt: null, note: '',
        };
      });
      fresh.push({ ...makeHub(stops), demo: true });
      H.progress.done++;
      save();
    }
    H.hubs.push(...fresh);
    H.lastFound = fresh.length;
    H.scans = (H.scans || 0) + 1;
    H.status = 'done';
    save();
  }

  return {
    state: () => ({ ...H, home: HOME, estimate: DEMO ? { requests: 0, cost: 0 } : estimate() }),
    startScan() {
      if (H.status === 'scanning') return false;
      (DEMO ? demoScan() : scan()).catch(e => { H.status = 'error'; H.error = e.message; save(); });
      return true;
    },
    updateStop(hubId, stopId, body) {
      const hub = H.hubs.find(h => h.id === hubId);
      const stop = hub?.stops.find(s => s.id === stopId);
      if (!stop) return null;
      if (typeof body.visited === 'boolean') {
        stop.visited = body.visited;
        stop.visitedAt = body.visited ? new Date().toISOString() : null;
      }
      if (typeof body.note === 'string') stop.note = body.note.slice(0, 2000);
      save();
      return stop;
    },
    removeHub(hubId) {
      const before = H.hubs.length;
      H.hubs = H.hubs.filter(h => h.id !== hubId);
      save();
      return H.hubs.length < before;
    },
  };
}
