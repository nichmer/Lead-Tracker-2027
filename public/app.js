const $ = s => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const state = {
  config: null,
  lists: [],
  list: null,
  niche: 'all',
  sort: store.get('sort', 'rating'),
  hideCalled: store.get('hideCalled', false),
  open: null, // lead id with note open
};
let pollTimer = null;

const api = async (url, opts = {}) => {
  const res = await fetch(url, {
    ...opts,
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { location.replace('/login'); throw new Error('Signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nicheLabel = id => state.config.niches.find(n => n.id === id)?.label || id;
const fmt = n => n.toLocaleString('en-US');

// ---------- boot ----------
async function boot() {
  state.config = await api('/api/config');
  $('#demoBanner').hidden = !state.config.demo;
  buildNicheGrid();
  bindStatic();
  await refreshLists();
  const last = store.get('lastList', null);
  const pick = state.lists.find(l => l.id === last) || state.lists[0];
  if (pick) await loadList(pick.id);
  else { renderEmptyApp(); openSheet(); }
}

async function refreshLists() {
  state.lists = await api('/api/lists');
  const sel = $('#listSelect');
  sel.innerHTML = state.lists.map(l =>
    `<option value="${l.id}">${esc(shortName(l.name))} · ${l.radiusMi} mi</option>`).join('');
  sel.closest('.switcher').hidden = state.lists.length < 2;
  if (state.list) sel.value = state.list.id;
}
const shortName = name => name.replace(/\s+\d{5}(-\d{4})?$/, '');

async function loadList(id) {
  state.list = await api(`/api/lists/${id}`);
  store.set('lastList', id);
  if (state.niche !== 'all' && !state.list.leads.some(l => l.niche === state.niche)) state.niche = 'all';
  $('#listSelect').value = id;
  render();
  clearTimeout(pollTimer);
  if (state.list.status === 'scanning') pollTimer = setTimeout(() => poll(id), 1200);
}

async function poll(id) {
  if (!state.list || state.list.id !== id) return;
  try {
    const fresh = await api(`/api/lists/${id}`);
    // keep local edits the server hasn't echoed yet
    const local = new Map(state.list.leads.map(l => [l.id, l]));
    fresh.leads = fresh.leads.map(l => local.has(l.id) ? { ...l, called: local.get(l.id).called, note: local.get(l.id).note } : l);
    state.list = fresh;
    if (!document.activeElement?.classList.contains('note')) render();
    if (fresh.status === 'scanning') pollTimer = setTimeout(() => poll(id), 1200);
    else refreshLists();
  } catch { pollTimer = setTimeout(() => poll(id), 3000); }
}

// ---------- render ----------
function renderEmptyApp() {
  $('#hero').hidden = false;
  $('#hero').className = 'hero';
  $('#eyebrow').textContent = 'Get started';
  $('#title').textContent = 'Find contractors without a website.';
  $('#meta').textContent = 'Pick a location and a radius. Every business you call gets checked off.';
  $('#progressFill').style.transform = 'scaleX(0)';
  $('#errorMsg').hidden = true;
  $('#controls').hidden = true;
  $('#foot').hidden = true;
  $('#leads').innerHTML = '';
  $('#empty').hidden = true;
}

function render() {
  const L = state.list;
  if (!L) return renderEmptyApp();
  const scanning = L.status === 'scanning';
  const total = L.leads.length;
  const called = L.leads.filter(l => l.called).length;

  $('#hero').hidden = false;
  $('#hero').className = 'hero' + (scanning ? ' scanning' : '');
  $('#title').textContent = shortName(L.name);
  if (scanning) {
    const pct = Math.round((L.progress.done / Math.max(L.progress.total, 1)) * 100);
    $('#eyebrow').textContent = `Searching · ${pct}%`;
    $('#meta').innerHTML = `<strong>${fmt(total)}</strong> found so far within ${L.radiusMi} miles`;
    $('#progressFill').style.transform = `scaleX(${pct / 100})`;
  } else {
    $('#eyebrow').textContent = `${L.radiusMi} mile radius${L.capped ? ' · stopped at search limit' : ''}${L.interrupted ? ' · scan interrupted' : ''}`;
    $('#meta').innerHTML = total
      ? `<strong>${fmt(total)}</strong> without a website · <strong>${fmt(called)}</strong> called`
      : 'No businesses without a website turned up here.';
    $('#progressFill').style.transform = `scaleX(${total ? called / total : 0})`;
  }
  $('#errorMsg').hidden = !L.error;
  $('#errorMsg').textContent = L.error ? `Google said: ${L.error}` : '';

  // chips — only niches that actually have leads
  const counts = {};
  for (const l of L.leads) counts[l.niche] = (counts[l.niche] || 0) + 1;
  const chipNiches = state.config.niches.filter(n => counts[n.id]);
  $('#chips').innerHTML = [`<button class="chip" data-niche="all" aria-pressed="${state.niche === 'all'}">All<span class="count">${total}</span></button>`]
    .concat(chipNiches.map(n => `<button class="chip" data-niche="${n.id}" aria-pressed="${state.niche === n.id}">${esc(n.label)}<span class="count">${counts[n.id]}</span></button>`))
    .join('');
  $('#controls').hidden = total === 0;
  document.querySelectorAll('.segmented button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.sort === state.sort)));
  $('#hideCalled').checked = state.hideCalled;

  const rows = visibleLeads();
  $('#leads').innerHTML = rows.map(rowHtml).join('');
  $('#empty').hidden = rows.length > 0 || total === 0;
  if (!rows.length && total) $('#empty').textContent = state.hideCalled ? 'Everything here has been called. Nice work.' : 'Nothing in this niche.';
  $('#foot').hidden = scanning && total === 0;
}

function visibleLeads() {
  const byRating = (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.reviews - a.reviews;
  const byReviews = (a, b) => b.reviews - a.reviews || (b.rating ?? -1) - (a.rating ?? -1);
  return state.list.leads
    .filter(l => state.niche === 'all' || l.niche === state.niche)
    .filter(l => !(state.hideCalled && l.called))
    .sort((a, b) => (a.called - b.called) || (state.sort === 'reviews' ? byReviews(a, b) : byRating(a, b)) || a.name.localeCompare(b.name));
}

const CHECK = `<svg viewBox="0 0 24 24" width="14" height="14"><path d="M5.5 12.5l4 4 9-9" stroke="currentColor" stroke-width="2.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const GOOGLE = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="#4285F4" d="M22.6 12.3c0-.8-.1-1.6-.2-2.3H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.8h3.6c2.1-1.9 3.3-4.8 3.3-8.1z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.8c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.9A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7H2.1a11 11 0 0 0 0 10l3.7-2.9z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7l3.7 2.9C6.7 7.3 9.1 5.4 12 5.4z"/></svg>`;
const ARROW = `<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7M8 7h9v9"/></svg>`;
// Google Maps listing = the business's Google profile. Fall back to a search if Google gave no link.
const profileUrl = l => l.mapsUrl ||
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${l.name} ${l.address}`)}`;

const shown = new Set(); // rows already on screen don't replay the entrance
function rowHtml(l) {
  const bits = [];
  if (l.rating != null) bits.push(`<span class="stars">★ ${l.rating.toFixed(1)}</span>`);
  bits.push(`<span>${fmt(l.reviews)} review${l.reviews === 1 ? '' : 's'}</span>`);
  if (state.niche === 'all') bits.push(`<span>${esc(nicheLabel(l.niche))}</span>`);
  if (l.city) bits.push(`<span>${esc(l.city)}</span>`);
  bits.push(`<span>${l.distanceMi} mi</span>`);
  const sub = bits.join('<span class="dot">·</span>');
  const open = state.open === l.id;
  const tel = l.phone.replace(/[^\d+]/g, '');
  const fresh = !shown.has(l.id);
  shown.add(l.id);
  return `<li class="lead${l.called ? ' done' : ''}${fresh ? ' enter' : ''}" data-id="${l.id}">
    <button class="check" aria-label="${l.called ? 'Mark not called' : 'Mark called'}" aria-pressed="${l.called}">${CHECK}</button>
    <div class="body">
      <button class="name" aria-expanded="${open}" title="Add a note">${esc(l.name)}</button>
      <div class="sub">${sub}</div>
      ${l.social ? `<a class="tag" href="${esc(l.socialUrl)}" target="_blank" rel="noopener">${esc(l.social)} only</a>` : ''}
      ${open ? `<textarea class="note" placeholder="Notes from the call">${esc(l.note)}</textarea>`
             : l.note ? `<div class="note-preview">${esc(l.note)}</div>` : ''}
    </div>
    <div class="actions">
      ${l.phone ? `<a class="call" href="tel:${tel}">${esc(l.phone)}</a>` : `<span class="no-phone">No phone listed</span>`}
      <a class="profile" href="${esc(profileUrl(l))}" target="_blank" rel="noopener" title="${esc(l.address)}">${GOOGLE}Google profile${ARROW}</a>
    </div>
  </li>`;
}

// ---------- interactions ----------
const noteTimers = new Map();
function bindStatic() {
  $('#newListBtn').addEventListener('click', openSheet);
  $('#closeSheet').addEventListener('click', () => $('#sheet').close());
  $('#sheet').addEventListener('click', e => { if (e.target === $('#sheet')) $('#sheet').close(); });
  $('#listSelect').addEventListener('change', e => { state.niche = 'all'; state.open = null; loadList(e.target.value); });

  $('#chips').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    state.niche = b.dataset.niche; render();
  });
  document.querySelector('.segmented').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.sort = b.dataset.sort; store.set('sort', state.sort); render();
  });
  $('#hideCalled').addEventListener('change', e => {
    state.hideCalled = e.target.checked; store.set('hideCalled', state.hideCalled); render();
  });

  $('#leads').addEventListener('click', e => {
    const li = e.target.closest('.lead'); if (!li) return;
    const lead = state.list.leads.find(l => l.id === li.dataset.id);
    if (e.target.closest('.check')) {
      lead.called = !lead.called;
      li.classList.toggle('done', lead.called);
      api(`/api/lists/${state.list.id}/leads/${lead.id}`, { method: 'PATCH', body: { called: lead.called } }).catch(() => {});
      // let the strike-through land before the row sinks to the bottom
      setTimeout(render, 650);
    } else if (e.target.closest('.name')) {
      state.open = state.open === lead.id ? null : lead.id;
      render();
      if (state.open) $('#leads').querySelector(`[data-id="${lead.id}"] .note`)?.focus();
    }
  });
  $('#leads').addEventListener('input', e => {
    if (!e.target.classList.contains('note')) return;
    const id = e.target.closest('.lead').dataset.id;
    const lead = state.list.leads.find(l => l.id === id);
    lead.note = e.target.value;
    clearTimeout(noteTimers.get(id));
    noteTimers.set(id, setTimeout(() =>
      api(`/api/lists/${state.list.id}/leads/${id}`, { method: 'PATCH', body: { note: lead.note } }).catch(() => {}), 500));
  });

  $('#deleteList').addEventListener('click', async () => {
    if (!state.list || !confirm(`Delete “${shortName(state.list.name)}” and its call history?`)) return;
    await api(`/api/lists/${state.list.id}`, { method: 'DELETE' });
    state.list = null;
    await refreshLists();
    if (state.lists[0]) loadList(state.lists[0].id); else { renderEmptyApp(); openSheet(); }
  });

  // new-list sheet
  const radius = $('#radius');
  const syncRadius = () => {
    $('#radiusOut').textContent = radius.value;
    radius.style.setProperty('--pct', ((radius.value - radius.min) / (radius.max - radius.min)) * 100 + '%');
    updateEstimate();
  };
  radius.addEventListener('input', syncRadius);
  syncRadius();
  $('#nicheGrid').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    syncNiches();
  });
  $('#toggleAll').addEventListener('click', () => {
    const anyOn = selectedNiches().length > 0;
    document.querySelectorAll('#nicheGrid .chip').forEach(b => b.setAttribute('aria-pressed', String(!anyOn)));
    syncNiches();
  });
  $('#newForm').addEventListener('submit', startScan);
}

function buildNicheGrid() {
  $('#nicheGrid').innerHTML = state.config.niches
    .map(n => `<button type="button" class="chip" data-id="${n.id}" aria-pressed="true">${esc(n.label)}</button>`).join('');
}
const selectedNiches = () => [...document.querySelectorAll('#nicheGrid .chip[aria-pressed="true"]')].map(b => b.dataset.id);
function syncNiches() {
  $('#toggleAll').textContent = selectedNiches().length ? 'Select none' : 'Select all';
  $('#startBtn').disabled = selectedNiches().length === 0;
  updateEstimate();
}

let estTimer = null;
function updateEstimate() {
  clearTimeout(estTimer);
  estTimer = setTimeout(async () => {
    const n = selectedNiches().length;
    if (state.config.demo) { $('#estimate').textContent = 'Demo mode uses sample data, so there are no Google charges.'; return; }
    if (!n) { $('#estimate').textContent = ''; return; }
    const e = await api(`/api/estimate?radius=${$('#radius').value}&niches=${n}`);
    $('#estimate').textContent = e.requests > e.cap
      ? `A full search is about ${fmt(e.requests)} Google searches (~$${fmt(Math.round(e.cost))}). Your limit stops it at ${fmt(e.cap)} (~$${fmt(Math.round(e.capCost))}), covering the closest areas first. Fewer niches reach farther.`
      : `About ${fmt(e.requests)} Google searches · roughly $${e.cost.toFixed(2)} at list price. Your first 1,000 each month are free.`;
  }, 150);
}

function openSheet() {
  $('#formError').hidden = true;
  $('#startBtn').disabled = selectedNiches().length === 0;
  $('#startBtn').textContent = 'Find leads';
  $('#sheet').showModal();
  updateEstimate();
}

async function startScan(e) {
  e.preventDefault();
  const btn = $('#startBtn');
  btn.disabled = true; btn.textContent = 'Locating…';
  $('#formError').hidden = true;
  try {
    const { id } = await api('/api/lists', {
      method: 'POST',
      body: { location: $('#location').value, radiusMi: Number($('#radius').value), niches: selectedNiches() },
    });
    $('#sheet').close();
    state.niche = 'all'; state.open = null;
    await loadList(id);
    await refreshLists();
    window.scrollTo({ top: 0 });
  } catch (err) {
    $('#formError').textContent = err.message;
    $('#formError').hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = 'Find leads';
  }
}

boot().catch(err => {
  document.body.innerHTML = `<p style="padding:40px;font:15px system-ui">Couldn't reach the Lead Tracker server. Run <code>npm start</code> in the LEAD TRACKER folder, then refresh.<br><br><small>${esc(err.message)}</small></p>`;
});
