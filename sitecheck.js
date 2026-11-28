// Checks whether a business has a website Google doesn't know about.
// Guesses a few domains from the business name (e.g. "Gateway Roofing LLC" →
// gatewayroofing.com) and, if one loads, confirms it's *this* business by
// looking for its phone number, or its name plus its town, on the page.
//
// Result: { status: 'match', url }    → it has a site; drop the lead
//         { status: 'possible', url } → a site exists under that name but we
//                                       couldn't confirm it's theirs; keep, tag it
//         { status: 'none' }
import dns from 'node:dns/promises';

const DROP = new Set(['llc', 'inc', 'co', 'corp', 'corporation', 'company', 'ltd', 'the', 'of', 'pllc', 'lc']);
const PARKED = /domain (is|may be) for sale|buy this domain|this domain is parked|parked free|domain has expired|godaddy\.com\/domainsearch|sedo|hugedomains|dan\.com/i;

export function domainGuesses(name) {
  const words = name.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim().split(/\s+/)
    .filter(w => w && !DROP.has(w));
  if (!words.length) return [];
  const full = words.join('');
  const noAnd = words.filter(w => w !== 'and').join('');
  const first2 = words.filter(w => w !== 'and').slice(0, 2).join('');
  const slugs = [...new Set([full, noAnd, first2])].filter(s => s.length >= 6 && s.length <= 40);
  return slugs.map(s => `${s}.com`);
}

async function exists(domain) {
  try { await dns.lookup(domain); return true; } catch { return false; }
}

async function fetchPage(domain) {
  for (const url of [`https://${domain}`, `https://www.${domain}`, `http://${domain}`]) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(7000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LeadTracker/1.0)', Accept: 'text/html' },
      });
      if (!res.ok) continue;
      const text = (await res.text()).slice(0, 600_000);
      return { url: res.url || url, text };
    } catch {}
  }
  return null;
}

const strip = html => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');

export async function checkWebsite({ name, phone, city }) {
  const digits = (phone || '').replace(/\D/g, '').slice(-10);
  const nameWords = name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 3 && !DROP.has(w));
  let possible = null;
  for (const domain of domainGuesses(name)) {
    if (!(await exists(domain))) continue;
    const page = await fetchPage(domain);
    if (!page) { possible ||= `https://${domain}`; continue; } // exists but wouldn't load
    if (PARKED.test(page.text)) continue;
    const text = strip(page.text).toLowerCase();
    const pageDigits = page.text.replace(/\D/g, '');
    const phoneHit = digits.length === 10 && pageDigits.includes(digits);
    const townHit = city && text.includes(city.toLowerCase());
    const nameHit = nameWords.length > 0 && nameWords.every(w => text.includes(w));
    const stateHit = /\b(mo|missouri|il|illinois)\b/.test(text);
    if (phoneHit || (nameHit && townHit && stateHit)) return { status: 'match', url: page.url };
    possible ||= page.url;
  }
  return possible ? { status: 'possible', url: possible } : { status: 'none' };
}

// Runs checks with a small pool so a list of hundreds finishes in a few minutes.
export async function checkAll(items, onEach, concurrency = 10) {
  const queue = [...items];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length) {
      const item = queue.shift();
      let result = { status: 'none' };
      try { result = await checkWebsite(item); } catch {}
      onEach(item, result);
    }
  }));
}
