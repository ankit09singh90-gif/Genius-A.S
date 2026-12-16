/* Genius A.S Inventory Pro — Fast Cloud Edition */
'use strict';

const DBKEY = 'stocksaathi_inventory_v1';
const FIXED_ID = '00000000-0000-0000-0000-000000000001';
const CFG_K = 'stocksaathi_sb_cfg';
const CACHE_K = 'stocksaathi_cache';
const PEND_K = 'stocksaathi_pending';
const DRAFT_K = 'stocksaathi_chdraft';
const THEME_K = 'stocksaathi_theme';
const SUPABASE_URL = '';
const SUPABASE_KEY = '';

let db = {
  products: [],
  challans: [],
  recs: { sales: [], audit: [], sofa: [], amazon: [], china: [] },
  movements: [],
  activity: [],
  settings: { storeName: '', currency: 'INR', defaultMin: 5, nextChallan: 101 },
  updatedAt: null
};

let pendingBulk = [];
let sb = null;
let uid = null;
let queue = Promise.resolve();
let snap = { p: new Map(), c: new Map(), r: new Map(), mr: new Map(), m: new Set(), a: new Set(), s: '' };

let chEditNo = null;
let challanReady = true;
let sizeReady = true;
let extraReady = true;
let recsReady = true;
let chQE = null;

let pend = 0;
let retryT = null;
let failed = false;
let cacheT = null;
let curTab = 'dashboard';
const ALLTABS = ['dashboard', 'products', 'movements', 'reports', 'settings', 'challans', 'bulk', 'audit', 'sofa', 'sales', 'amazon', 'china'];
const DIRTY = new Set(ALLTABS);
const LIM = { products: 100, movements: 100, reports: 100, challans: 50 };
const DF = new Intl.DateTimeFormat();
let prodSort = { col: 'sku', dir: 1 };

// O(1) lookup caches rebuilt on data mutations
let skuMap = new Map();
let itemCodeMap = new Map();
let nameMap = new Map();
let challanSizeMap = new Map();
let optsCache = null;

const $ = id => document.getElementById(id);
const money = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// Theme management
function applyTheme(theme) {
  const isDark = theme === 'dark';
  if (isDark) document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const ico = $('themeIco');
  if (ico) {
    ico.innerHTML = isDark
      ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
      : '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';
  }
}

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(THEME_K, next); } catch (e) {}
  applyTheme(next);
}

applyTheme((() => { try { return localStorage.getItem(THEME_K) || 'light'; } catch (e) { return 'light'; } })());

function setStatus(text, mode = 'ok') {
  const el = $('saveStatus');
  if (!el) return;
  el.className = 'status' + (mode === 'syncing' ? ' syncing' : mode === 'warn' ? ' warn' : '');
  el.innerHTML = '<span class="dot"></span> ' + esc(text);
}

function authMsg(t) { $('authMsg').textContent = t || ''; }

function toggleSidebar(open) {
  const sbEl = $('sidebar');
  const bdEl = $('sidebarBackdrop');
  if (!sbEl || !bdEl) return;
  const show = open === undefined ? !sbEl.classList.contains('open') : !!open;
  sbEl.classList.toggle('open', show);
  bdEl.classList.toggle('hidden', !show);
}

// Toast & in-app dialogs
function toast(msg, type = 'info') {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.style.background = type === 'error' ? '#9f1239' : type === 'warn' ? '#92400e' : '#0f172a';
  t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.style.display = 'none'; }, 4800);
}

function askConfirm(title, msg, yes = 'OK', danger = false) {
  return new Promise(res => {
    const y = $('dlgY'), n = $('dlgN'), iw = $('dlgInputWrap');
    $('dlgT').textContent = title;
    $('dlgM').textContent = msg;
    iw.classList.add('hidden');
    n.classList.remove('hidden');
    y.textContent = yes;
    y.className = danger ? 'danger' : '';
    const done = v => {
      $('dlg').classList.add('hidden');
      y.onclick = n.onclick = null;
      document.removeEventListener('keydown', kd);
      res(v);
    };
    const kd = e => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', kd);
    y.onclick = () => done(true);
    n.onclick = () => done(false);
    $('dlg').classList.remove('hidden');
    y.focus();
  });
}

function askPrompt(title, msg, defaultVal = '', label = 'Value', placeholder = '') {
  return new Promise(res => {
    const y = $('dlgY'), n = $('dlgN'), iw = $('dlgInputWrap'), inp = $('dlgInput');
    $('dlgT').textContent = title;
    $('dlgM').textContent = msg;
    $('dlgInputLabel').textContent = label;
    inp.value = defaultVal;
    inp.placeholder = placeholder;
    iw.classList.remove('hidden');
    n.classList.remove('hidden');
    y.textContent = 'Confirm';
    y.className = '';
    const done = v => {
      $('dlg').classList.add('hidden');
      iw.classList.add('hidden');
      y.onclick = n.onclick = null;
      inp.onkeydown = null;
      document.removeEventListener('keydown', kd);
      res(v);
    };
    const kd = e => { if (e.key === 'Escape') done(null); };
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); done(inp.value); } };
    document.addEventListener('keydown', kd);
    y.onclick = () => done(inp.value);
    n.onclick = () => done(null);
    $('dlg').classList.remove('hidden');
    inp.focus();
    inp.select();
  });
}

function notifyError(msg) {
  toast(msg, 'error');
}

// Lazy-load SheetJS only when Excel import/export is requested
let xlsxPromise = null;
function ensureXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (xlsxPromise) return xlsxPromise;
  xlsxPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.async = true;
    s.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('SheetJS failed to initialize.'));
    s.onerror = () => {
      xlsxPromise = null;
      reject(new Error('Excel library load nahi hui. Internet check karo, ya file CSV me save karke upload karo.'));
    };
    document.head.appendChild(s);
  });
  return xlsxPromise;
}

function rebuildIndexes() {
  skuMap = new Map();
  itemCodeMap = new Map();
  nameMap = new Map();
  for (const p of db.products) {
    const sk = String(p.sku || '').trim().toLowerCase();
    if (sk) skuMap.set(sk, p);
    const ic = String(p.item_code || '').trim().toLowerCase();
    if (ic) {
      let arr = itemCodeMap.get(ic);
      if (!arr) { arr = []; itemCodeMap.set(ic, arr); }
      arr.push(p);
    }
    const nm = String(p.name || '').trim().toLowerCase();
    if (nm && !nameMap.has(nm)) nameMap.set(nm, p);
  }
  challanSizeMap = new Map();
  const sortedCh = [...db.challans].sort((a, b) => b.no - a.no);
  for (const c of sortedCh) {
    for (const i of (c.items || [])) {
      if (i.sku && i.size && !challanSizeMap.has(i.sku)) {
        challanSizeMap.set(i.sku, i.size);
      }
    }
  }
  optsCache = null;
}

function getProduct(sku) {
  return skuMap.get(String(sku || '').trim().toLowerCase());
}

// Searchable product picker attached alongside <select>
function enhanceProdSelect(sel) {
  if (!sel || sel._pickerAttached) return;
  sel._pickerAttached = true;
  const wrap = document.createElement('div');
  wrap.className = 'prod-picker';
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.autocomplete = 'off';
  inp.placeholder = 'Type SKU or product name…';
  inp.setAttribute('aria-label', sel.getAttribute('aria-label') || 'Search and select product');
  const sug = document.createElement('div');
  sug.className = 'prod-picker-sug hidden';

  sel.style.display = 'none';
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(inp);
  wrap.appendChild(sug);
  wrap.appendChild(sel);

  let idx = -1;
  const syncInputFromSelect = () => {
    const p = getProduct(sel.value);
    inp.value = p ? `${p.sku} — ${p.name} (stock ${p.qty})` : '';
  };

  const showList = () => {
    const q = inp.value.trim().toLowerCase();
    const cleanQ = q.includes(' — ') ? q.split(' — ')[0].trim() : q;
    const sw = p => (p.name.toLowerCase().startsWith(cleanQ) || p.sku.toLowerCase().startsWith(cleanQ)) ? 1 : 0;
    const matches = db.products
      .filter(p => !cleanQ || (p.sku + ' ' + p.name + ' ' + (p.category || '') + ' ' + (p.item_code || '')).toLowerCase().includes(cleanQ))
      .sort((a, b) => sw(b) - sw(a))
      .slice(0, 12);
    idx = -1;
    sug.innerHTML = matches.length
      ? matches.map(p => `<div class="prod-picker-item" data-sku="${esc(p.sku)}"><b>${esc(p.name)}</b> <span class="muted">${esc(p.sku)}${p.size ? ' • ' + esc(p.size) : ''} • stock ${p.qty}</span></div>`).join('')
      : '<div class="muted" style="padding:8px 11px">No matching products</div>';
    sug.classList.remove('hidden');
  };

  const pickSku = sku => {
    sel.value = sku;
    syncInputFromSelect();
    sug.classList.add('hidden');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  };

  inp.addEventListener('focus', () => { inp.select(); showList(); });
  inp.addEventListener('input', () => {
    if (!inp.value.trim()) { sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    showList();
  });
  inp.addEventListener('blur', () => setTimeout(() => { sug.classList.add('hidden'); syncInputFromSelect(); }, 150));
  sug.addEventListener('mousedown', e => {
    const item = e.target.closest('.prod-picker-item');
    if (!item) return;
    e.preventDefault();
    pickSku(item.dataset.sku);
  });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (sug.classList.contains('hidden')) showList();
      const items = [...sug.querySelectorAll('.prod-picker-item')];
      if (!items.length) return;
      e.preventDefault();
      idx = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx <= 0 ? items.length - 1 : idx - 1);
      items.forEach((x, i) => x.classList.toggle('act', i === idx));
    } else if (e.key === 'Enter' && !sug.classList.contains('hidden')) {
      const items = [...sug.querySelectorAll('.prod-picker-item')];
      if (items.length) {
        e.preventDefault();
        pickSku((idx >= 0 && items[idx] ? items[idx] : items[0]).dataset.sku);
      }
    } else if (e.key === 'Escape') {
      sug.classList.add('hidden');
    }
  });

  sel._syncPicker = syncInputFromSelect;
}

const pRow = p => ({
  user_id: uid, sku: p.sku, name: p.name, category: p.category || '', variant: p.variant || '',
  ...(sizeReady ? { size: p.size || '' } : {}),
  ...(extraReady ? { item_code: p.item_code || '', unit: p.unit || '', hsn: p.hsn || '', set_size: p.set_size || '' } : {}),
  qty: Math.round(Number(p.qty)) || 0, min_qty: Math.round(Number(p.min)) || 0,
  cost: Number(p.cost) || 0, price: Number(p.price) || 0,
  supplier: p.supplier || '', location: p.location || '', status: p.status || 'Active', notes: p.notes || ''
});

const pFrom = r => ({
  sku: r.sku, name: r.name, category: r.category, variant: r.variant, size: r.size || '',
  item_code: r.item_code || '', unit: r.unit || '', hsn: r.hsn || '', set_size: r.set_size || '',
  qty: Number(r.qty), min: Number(r.min_qty), cost: Number(r.cost), price: Number(r.price),
  supplier: r.supplier, location: r.location, status: r.status, notes: r.notes
});

const mRow = m => ({
  user_id: uid, date: m.date, sku: m.sku, product: m.product || '', type: m.type,
  qty: Math.round(Number(m.qty)) || 0, delta: Math.round(Number(m.delta ?? m.qty)) || 0,
  before_qty: m.before ?? null, after_qty: m.after ?? null, reference: m.reference || '', notes: m.notes || ''
});

const mFrom = r => ({
  id: r.id, date: r.date, sku: r.sku, product: r.product, type: r.type,
  qty: r.qty, delta: r.delta, before: r.before_qty, after: r.after_qty, reference: r.reference, notes: r.notes
});

const aRow = a => ({ user_id: uid, date: a.date, action: a.action, sku: a.sku || '', details: a.details || '' });

async function fetchAll(t, col, asc) {
  const page = a => sb.from(t).select('*', { count: 'exact' }).order(col, { ascending: asc }).range(a, a + 999);
  const first = await page(0);
  if (first.error) throw first.error;
  let out = first.data || [];
  if (out.length < 1000) return out;
  if (typeof first.count === 'number' && first.count > 1000) {
    const st = [];
    for (let a = 1000; a < first.count; a += 1000) st.push(a);
    const rest = await Promise.all(st.map(page));
    for (const r of rest) {
      if (r.error) throw r.error;
      out = out.concat(r.data || []);
    }
    return out;
  }
  for (let a = 1000; ; a += 1000) {
    const r = await page(a);
    if (r.error) throw r.error;
    out = out.concat(r.data || []);
    if ((r.data || []).length < 1000) break;
  }
  return out;
}

const dataOf = r => { const { id, ...d } = r; return d; };
const mkRecs = rows => {
  const o = { sales: [], audit: [], sofa: [], amazon: [], china: [] };
  rows.forEach(r => { (o[r.kind] = o[r.kind] || []).push({ id: r.id, ...(r.data || {}) }); });
  Object.values(o).forEach(a => a.reverse());
  return o;
};

async function loadDB() {
  let ch = [], rc = [];
  challanReady = true;
  recsReady = true;
  const probes = await Promise.allSettled([
    fetchAll('challans', 'challan_no', false),
    sb.from('products').select('size').limit(1),
    sb.from('products').select('item_code,unit,hsn,set_size').limit(1),
    fetchAll('records', 'id', true)
  ]);
  if (probes[0].status === 'fulfilled') ch = probes[0].value; else challanReady = false;
  sizeReady = probes[1].status === 'fulfilled' && !probes[1].value.error;
  extraReady = probes[2].status === 'fulfilled' && !probes[2].value.error;
  if (probes[3].status === 'fulfilled') rc = probes[3].value; else recsReady = false;

  const [p, m, a, s] = await Promise.all([
    fetchAll('products', 'sku', true),
    fetchAll('movements', 'id', false),
    fetchAll('activity', 'id', false),
    sb.from('settings').select('*').maybeSingle()
  ]);
  if (s.error) throw s.error;

  db = {
    products: p.map(pFrom),
    movements: m.map(mFrom),
    activity: a.map(r => ({ id: r.id, date: r.date, action: r.action, sku: r.sku, details: r.details })),
    settings: s.data
      ? { storeName: s.data.store_name || '', currency: 'INR', defaultMin: s.data.default_min ?? 5, nextChallan: s.data.next_challan || 101 }
      : { storeName: '', currency: 'INR', defaultMin: 5, nextChallan: 101 },
    challans: ch.map(chFrom),
    recs: mkRecs(rc),
    updatedAt: null
  };
  snap = {
    r: new Map(Object.values(db.recs).flat().map(x => [x.id, JSON.stringify(dataOf(x))])),
    mr: new Map(db.movements.map(m => [m.id, m.reference || ''])),
    c: new Map(db.challans.map(x => [x.no, JSON.stringify(chRowDB(x))])),
    p: new Map(db.products.map(x => [x.sku, JSON.stringify(pRow(x))])),
    m: new Set(db.movements.map(x => x.id)),
    a: new Set(db.activity.map(x => x.id)),
    s: JSON.stringify(db.settings)
  };
  rebuildIndexes();
}

function writeCache() {
  clearTimeout(cacheT);
  cacheT = null;
  try { localStorage.setItem(CACHE_K, JSON.stringify({ t: Date.now(), uid, db })); } catch (e) {}
}

function cacheSoon() {
  clearTimeout(cacheT);
  cacheT = setTimeout(writeCache, 320);
}

window.addEventListener('pagehide', () => { if (cacheT) writeCache(); });
window.addEventListener('beforeunload', e => {
  if (cacheT) writeCache();
  if (pend > 0 || failed) { e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && cacheT) writeCache(); });

function saveDB() {
  rebuildIndexes();
  pend++;
  try { localStorage.setItem(PEND_K, '1'); } catch (e) {}
  cacheSoon();
  ALLTABS.forEach(t => { if (t !== curTab) DIRTY.add(t); });

  if (!sb || !uid) {
    pend--;
    try { localStorage.removeItem(PEND_K); } catch (e) {}
    setStatus('Local auto-save · ' + hhmm(), 'ok');
    return Promise.resolve();
  }

  setStatus('Saving…', 'syncing');
  queue = queue.then(syncNow).then(() => {
    pend--;
    failed = false;
    if (retryT) { clearTimeout(retryT); retryT = null; }
    if (!pend) {
      try { localStorage.removeItem(PEND_K); } catch (e) {}
      setStatus('Saved · ' + hhmm(), 'ok');
    }
  }, e => {
    pend--;
    setStatus('Save pending (retrying…)', 'warn');
    if (!failed) {
      failed = true;
      toast('Cloud save failed: ' + (e.message || e) + '\nAuto-retry chalu hai — tab tak page band na karein.', 'warn');
    }
    if (!retryT) retryT = setTimeout(() => { retryT = null; saveDB(); }, 5000);
  });
  return queue;
}

window.addEventListener('online', () => {
  if (uid && (failed || localStorage.getItem(PEND_K))) saveDB();
});

async function manualRefresh() {
  if (!sb) return;
  if (pend > 0) return toast('Save chal raha hai, kuch seconds baad refresh karein.', 'warn');
  setStatus('Cloud syncing…', 'syncing');
  try {
    await loadDB();
    renderAll();
    setStatus('Connected · ' + hhmm(), 'ok');
    toast('Cloud data refreshed.');
  } catch (e) {
    setStatus('Cloud offline · Local active', 'warn');
    toast('Refresh failed: ' + (e.message || e), 'error');
  }
}

async function syncRecs() {
  if (!recsReady) return;
  const all = [];
  for (const k of Object.keys(db.recs)) for (const r of db.recs[k]) all.push([k, r]);
  const fresh = all.filter(x => !x[1].id);
  for (let i = 0; i < fresh.length; i += 200) {
    const ch = fresh.slice(i, i + 200);
    const { data, error } = await sb.from('records').insert(ch.map(([k, r]) => ({ user_id: uid, kind: k, data: dataOf(r) }))).select('id');
    if (error) throw error;
    data.forEach((x, j) => {
      ch[j][1].id = x.id;
      snap.r.set(x.id, JSON.stringify(dataOf(ch[j][1])));
    });
  }
  for (const [, r] of all) {
    if (!r.id) continue;
    const j = JSON.stringify(dataOf(r));
    if (snap.r.get(r.id) !== j) {
      const { error } = await sb.from('records').update({ data: dataOf(r) }).eq('id', r.id);
      if (error) throw error;
      snap.r.set(r.id, j);
    }
  }
  const live = new Set(all.map(x => x[1].id));
  const gone = [...snap.r.keys()].filter(i => !live.has(i));
  for (let i = 0; i < gone.length; i += 100) {
    const part = gone.slice(i, i + 100);
    const { data, error } = await sb.from('records').delete().eq('user_id', uid).in('id', part).select('id');
    if (error) throw error;
    if ((data || []).length < part.length) {
      const q = await sb.from('records').select('id').eq('user_id', uid).in('id', part);
      if (q.error) throw q.error;
      if (q.data.length) throw new Error('Supabase ne record delete nahi kiya (permission/policy). supabase_setup.sql dobara run karo.');
    }
    part.forEach(x => snap.r.delete(x));
  }
}

async function syncMovRefs() {
  for (const m of db.movements) {
    if (!m.id || !snap.mr.has(m.id)) continue;
    const r = m.reference || '';
    if (snap.mr.get(m.id) === r) continue;
    const { error } = await sb.from('movements').update({ reference: r }).eq('id', m.id);
    if (error) throw error;
    snap.mr.set(m.id, r);
  }
}

async function syncLog(t, arr, mk, set, after) {
  const fresh = arr.filter(x => !x.id).reverse();
  for (let i = 0; i < fresh.length; i += 500) {
    const ch = fresh.slice(i, i + 500);
    const { data, error } = await sb.from(t).insert(ch.map(mk)).select('id');
    if (error) throw error;
    data.forEach((r, j) => {
      ch[j].id = r.id;
      set.add(r.id);
      if (after) after(ch[j]);
    });
  }
  const have = new Set(arr.map(x => x.id).filter(Boolean));
  const gone = [...set].filter(i => !have.has(i));
  for (let i = 0; i < gone.length; i += 100) {
    const part = gone.slice(i, i + 100);
    const { error } = await sb.from(t).delete().in('id', part);
    if (error) throw error;
    part.forEach(x => set.delete(x));
  }
}

async function syncNow() {
  if (!sb || !uid) return;
  if (challanReady) {
    const cu = [];
    for (const c of db.challans) {
      const r = chRowDB(c), j = JSON.stringify(r);
      if (snap.c.get(c.no) !== j) cu.push([r, j]);
    }
    if (cu.length) {
      const { error } = await sb.from('challans').upsert(cu.map(x => x[0]), { onConflict: 'user_id,challan_no' });
      if (error) throw error;
      cu.forEach(x => snap.c.set(x[0].challan_no, x[1]));
    }
    const have = new Set(db.challans.map(c => c.no));
    const cd = [...snap.c.keys()].filter(k => !have.has(k));
    if (cd.length) {
      const { data, error } = await sb.from('challans').delete().eq('user_id', uid).in('challan_no', cd).select('challan_no');
      if (error) throw error;
      if ((data || []).length < cd.length) {
        const r = await sb.from('challans').select('challan_no').eq('user_id', uid).in('challan_no', cd);
        if (r.error) throw r.error;
        if (r.data.length) throw new Error('Supabase ne challan delete nahi kiya (permission/policy).');
      }
      cd.forEach(k => snap.c.delete(k));
    }
  }
  await syncRecs();
  const up = [], cur = new Set();
  for (const p of db.products) {
    const r = pRow(p), j = JSON.stringify(r);
    cur.add(p.sku);
    if (snap.p.get(p.sku) !== j) up.push([r, j]);
  }
  for (let i = 0; i < up.length; i += 500) {
    const ch = up.slice(i, i + 500);
    const { error } = await sb.from('products').upsert(ch.map(x => x[0]), { onConflict: 'user_id,sku' });
    if (error) throw error;
    ch.forEach(x => snap.p.set(x[0].sku, x[1]));
  }
  const del = [...snap.p.keys()].filter(k => !cur.has(k));
  for (let i = 0; i < del.length; i += 100) {
    const part = del.slice(i, i + 100);
    const { error } = await sb.from('products').delete().eq('user_id', uid).in('sku', part);
    if (error) throw error;
    part.forEach(k => snap.p.delete(k));
  }
  await syncLog('movements', db.movements, mRow, snap.m, m => snap.mr.set(m.id, m.reference || ''));
  await syncMovRefs();
  await syncLog('activity', db.activity, aRow, snap.a);
  const sj = JSON.stringify(db.settings);
  if (sj !== snap.s) {
    const s = db.settings;
    const { error } = await sb.from('settings').upsert({
      user_id: uid,
      store_name: s.storeName || '',
      currency: 'INR',
      default_min: Math.round(Number(s.defaultMin)) || 0,
      ...(challanReady ? { next_challan: Number(s.nextChallan) || 101 } : {})
    });
    if (error) throw error;
    snap.s = sj;
  }
}

function showAuth(mode) {
  $('auth').classList.remove('hidden');
  $('cfgBox').classList.toggle('hidden', mode !== 'cfg');
}

function useLocalOnly() {
  $('auth').classList.add('hidden');
  sb = null;
  uid = null;
  $('syncBtn').classList.add('hidden');
  setStatus('Local auto-save · ' + hhmm(), 'ok');
}

async function boot() {
  let c = null;
  try { c = JSON.parse(localStorage.getItem(CFG_K) || 'null'); } catch (e) {}
  c = c || { url: SUPABASE_URL, key: SUPABASE_KEY };

  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(CACHE_K) || 'null'); } catch (e) {}
  if (cached && cached.db) {
    db = Object.assign({ products: [], movements: [], activity: [], challans: [], recs: { sales: [], audit: [], sofa: [], amazon: [], china: [] }, settings: { storeName: '', currency: 'INR', defaultMin: 5, nextChallan: 101 } }, cached.db);
    db.recs = Object.assign({ sales: [], audit: [], sofa: [], amazon: [], china: [] }, db.recs || {});
  }
  rebuildIndexes();
  openApp(false);

  sb = c.url && c.key && window.supabase
    ? window.supabase.createClient(c.url, c.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
    : null;

  $('syncBtn').classList.toggle('hidden', !sb);
  if (!sb) return;

  try { Object.keys(localStorage).filter(k => /^sb-.*-auth-token$/.test(k)).forEach(k => localStorage.removeItem(k)); } catch (e) {}
  await enter();
}

async function enter() {
  uid = FIXED_ID;
  setStatus('Cloud syncing…', 'syncing');
  try {
    await loadDB();
  } catch (e) {
    setStatus('Cloud offline · Local active', 'warn');
    toast('Cloud load nahi hua: ' + (e.message || e) + ' (Local mode active hai)', 'warn');
    return;
  }
  let recovered = false;
  try {
    if (localStorage.getItem(PEND_K)) {
      const c = JSON.parse(localStorage.getItem(CACHE_K) || 'null');
      if (c && c.db && Array.isArray(c.db.products) && (await askConfirm('Data recovery', 'Pichli baar kuch changes cloud me save hone se pehle page band ho gaya tha.\nLocal saved copy wapas restore karein?', 'Restore'))) {
        db = Object.assign({ products: [], movements: [], activity: [], challans: [], settings: db.settings }, c.db);
        db.challans = db.challans || [];
        db.recs = Object.assign({ sales: [], audit: [], sofa: [], amazon: [], china: [] }, db.recs || {});
        rebuildIndexes();
        recovered = true;
      } else {
        localStorage.removeItem(PEND_K);
      }
    }
  } catch (e) {}

  renderAll();
  setStatus('Connected · ' + hhmm(), 'ok');
  if (recovered) saveDB();
}

function openApp(connected = true) {
  authMsg('');
  $('auth').classList.add('hidden');
  renderAll();
  resetChForm();
  restoreDraft();
  fdRestoreAll();
  showTab('dashboard');
  restoreBasicDrafts();
  setStatus(connected ? 'Connected · ' + hhmm() : 'Local auto-save · ' + hhmm(), 'ok');
}

function saveCfg() {
  const url = $('cUrl').value.trim().replace(/\/+$/, '');
  const key = $('cKey').value.trim();
  if (!/^https:\/\/.+/.test(url) || key.length < 20) return authMsg('Sahi Project URL aur anon key daalo.');
  localStorage.setItem(CFG_K, JSON.stringify({ url, key }));
  authMsg('');
  boot();
}

function resetCfg() {
  let c = null;
  try { c = JSON.parse(localStorage.getItem(CFG_K) || 'null'); } catch (e) {}
  $('cUrl').value = c?.url || '';
  $('cKey').value = c?.key || '';
  authMsg('');
  showAuth('cfg');
}

function log(action, sku = '', details = '') {
  db.activity.unshift({ date: new Date().toISOString(), action, sku, details });
  if (db.activity.length > 5000) db.activity.length = 5000;
}

function stockStatus(p) {
  if (Number(p.qty) <= 0) return 'out';
  if (Number(p.qty) <= Number(p.min || 0)) return 'low';
  return 'ok';
}

function statusPill(p) {
  const s = stockStatus(p);
  return `<span class="pill ${s}">${s === 'out' ? 'Out of stock' : s === 'low' ? 'Low stock' : 'In stock'}</span>`;
}

function tableOrEmpty(headers, rows, emptyMsg = 'No records yet.') {
  if (!rows.length) return `<div class="empty">${emptyMsg}</div>`;
  return '<div class="table-wrap"><table><thead><tr>' + headers.map(h => typeof h === 'string' ? '<th>' + h + '</th>' : `<th class="sortable" onclick="${h.click}">${h.label}${h.ind || ''}</th>`).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}

// Global Quick Jump Search
function updateGlobalSearch() {
  const q = ($('globalSearch').value || '').trim().toLowerCase();
  const box = $('globalSug');
  if (!q) { box.classList.add('hidden'); return; }
  const pMatches = db.products
    .filter(p => (p.sku + ' ' + p.name + ' ' + (p.item_code || '') + ' ' + (p.category || '')).toLowerCase().includes(q))
    .slice(0, 5);
  const cMatches = db.challans
    .filter(c => ('#' + c.no + ' ' + c.company + ' ' + (c.notes || '')).toLowerCase().includes(q))
    .slice(0, 4);

  const items = [
    ...pMatches.map(p => `<div class="global-sug-item" data-act="prod" data-val="${esc(p.sku)}"><div><b>${esc(p.name)}</b> <span class="muted">${esc(p.sku)}</span></div><span class="pill ${stockStatus(p)}">${p.qty}</span></div>`),
    ...cMatches.map(c => `<div class="global-sug-item" data-act="ch" data-val="${c.no}"><div><b>Challan #${c.no}</b> <span class="muted">${esc(c.company)}</span></div><span class="muted">${esc(String(c.date).split('-').reverse().join('-'))}</span></div>`)
  ];
  box.innerHTML = items.length ? items.join('') : '<div class="muted" style="padding:10px 12px">No matching SKU or Challan</div>';
  box.classList.remove('hidden');
}

$('globalSearch').addEventListener('input', debounce(updateGlobalSearch, 110));
$('globalSearch').addEventListener('focus', updateGlobalSearch);
$('globalSearch').addEventListener('blur', () => setTimeout(() => $('globalSug').classList.add('hidden'), 150));
$('globalSug').addEventListener('mousedown', e => {
  const it = e.target.closest('.global-sug-item');
  if (!it) return;
  e.preventDefault();
  $('globalSug').classList.add('hidden');
  $('globalSearch').value = '';
  if (it.dataset.act === 'prod') {
    showTab('products');
    $('stockFilter').value = 'all';
    $('productSearch').value = it.dataset.val;
    LIM.products = 100;
    renderProducts();
  } else if (it.dataset.act === 'ch') {
    showTab('challans');
    $('challanSearch').value = it.dataset.val;
    LIM.challans = 50;
    renderChallans();
  }
});

// Challans
const nextChNo = () => db.challans.length ? Math.max(...db.challans.map(c => c.no)) + 1 : 101;
const chRowDB = c => ({ user_id: uid, challan_no: c.no, company: c.company, challan_date: c.date, notes: c.notes || '', items: c.items });
const chFrom = r => ({ no: r.challan_no, company: r.company, date: r.challan_date, notes: r.notes || '', items: Array.isArray(r.items) ? r.items : [] });
const chLabel = p => `${p.sku} — ${p.name}`;

function sizeOf(p) {
  if (!p) return '';
  if (p.size) return p.size;
  return challanSizeMap.get(p.sku) || '';
}

function findProd(t) {
  t = String(t || '').trim().toLowerCase();
  if (!t) return null;
  if (skuMap.has(t)) return skuMap.get(t);
  const dash = t.indexOf(' — ');
  if (dash > 0) {
    const s = t.slice(0, dash).trim();
    if (skuMap.has(s)) return skuMap.get(s);
  }
  const ic = itemCodeMap.get(t);
  if (ic && ic.length) return ic[0];
  return nameMap.get(t) || null;
}

function chHint(r) {
  const t = r.querySelector('.chName').value.trim();
  const q = Number(r.querySelector('.chQty').value) || 0;
  const h = r.querySelector('.chHint');
  const p = findProd(t);
  if (!t) { h.textContent = ''; h.style.color = ''; return; }
  if (!p) {
    h.textContent = 'Inventory me nahi mila: custom item (stock adjust nahi hoga). Suggestion list se select karo';
    h.style.color = 'var(--amber)';
    return;
  }
  if (chEditNo === null && q > Number(p.qty)) {
    h.textContent = `⚠ Stock kam hai! SKU ${p.sku} • Available: ${p.qty}, Chahiye: ${q}`;
    h.style.color = 'var(--red)';
  } else {
    h.textContent = `Inventory product • SKU ${p.sku} • stock ${p.qty}` + (sizeOf(p) ? ` • saved size ${sizeOf(p)}` : '');
    h.style.color = '';
  }
}

function relink(r) {
  const p = findProd(r.querySelector('.chName').value);
  const k = p ? p.sku : '';
  if (r.dataset.sku !== k) {
    r.dataset.sku = k;
    if (p) r.querySelector('.chSize').value = sizeOf(p);
  }
}

function addChRow(text = '', qty = 1, size = null, pcs = '') {
  const p = findProd(text);
  const d = document.createElement('div');
  d.className = 'chrow';
  d.dataset.sku = p ? p.sku : '';
  d.innerHTML = `<div style="position:relative"><input class="chName" name="chName" aria-label="Product name or item code" placeholder="Product name / item code type karo" autocomplete="off" value="${esc(text)}"><div class="chSug hidden"></div></div><input class="chSize" name="chSize" aria-label="Size" placeholder="Size" autocomplete="off" value="${esc(size !== null ? size : sizeOf(p))}"><input class="chPcs" name="chPcs" aria-label="PCS" type="number" min="0" step="1" placeholder="PCS" value="${esc(pcs)}"><input class="chQty" name="chQty" aria-label="Quantity" type="number" min="1" step="1" value="${qty}" placeholder="Qty"><button type="button" class="secondary small" title="Remove" aria-label="Remove product row" onclick="this.parentNode.remove();chTotal();saveDraft()">✕</button><div class="chHint muted" style="grid-column:1/-1;font-size:12px;margin-top:-4px"></div>`;
  $('chItems').appendChild(d);
  chTotal();
}

function chTotal() {
  let t = 0, n = 0;
  document.querySelectorAll('#chItems .chrow').forEach(r => {
    relink(r);
    chHint(r);
    if (r.querySelector('.chName').value.trim()) {
      n++;
      t += Number(r.querySelector('.chQty').value) || 0;
    }
  });
  $('chTotal').textContent = n ? `${n} product(s) • Total qty: ${t}` : '';
}

let sugIdx = -1;
function chSugShow(inp) {
  const box = inp.parentNode.querySelector('.chSug');
  const q = inp.value.trim().toLowerCase();
  const sw = p => (p.name.toLowerCase().startsWith(q) || p.sku.toLowerCase().startsWith(q)) ? 1 : 0;
  const m = db.products
    .filter(p => !q || (p.sku + ' ' + p.name + ' ' + (p.category || '') + ' ' + (p.item_code || '')).toLowerCase().includes(q))
    .sort((a, b) => sw(b) - sw(a))
    .slice(0, 8);
  sugIdx = -1;
  box.innerHTML = m.length
    ? m.map(p => `<div class="chSugItem" data-v="${esc(chLabel(p))}"><b>${esc(p.name)}</b> <span class="muted">SKU ${esc(p.sku)}${sizeOf(p) ? ' • size ' + esc(sizeOf(p)) : ''} • stock ${p.qty}</span></div>`).join('')
    : '<div class="muted" style="padding:9px 12px">Inventory me nahi mila — custom item banega</div>';
  box.classList.remove('hidden');
}

$('chItems').addEventListener('input', e => {
  chTotal();
  if (e.target.classList.contains('chName')) chSugShow(e.target);
});
$('chItems').addEventListener('change', chTotal);
$('chItems').addEventListener('focusin', e => { if (e.target.classList.contains('chName')) chSugShow(e.target); });
$('chItems').addEventListener('focusout', e => {
  if (e.target.classList.contains('chName')) {
    const b = e.target.parentNode.querySelector('.chSug');
    setTimeout(() => b && b.classList.add('hidden'), 150);
  }
});
$('chItems').addEventListener('mousedown', e => {
  const it = e.target.closest('.chSugItem');
  if (!it) return;
  e.preventDefault();
  const row = it.closest('.chrow');
  row.querySelector('.chName').value = it.dataset.v;
  it.parentNode.classList.add('hidden');
  chTotal();
  saveDraft();
  row.querySelector('.chSize').focus();
});
$('chItems').addEventListener('keydown', e => {
  if (!e.target.classList.contains('chName')) return;
  const box = e.target.parentNode.querySelector('.chSug');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (box.classList.contains('hidden')) chSugShow(e.target);
    const its = [...box.querySelectorAll('.chSugItem')];
    if (!its.length) return;
    e.preventDefault();
    sugIdx = e.key === 'ArrowDown' ? (sugIdx + 1) % its.length : (sugIdx <= 0 ? its.length - 1 : sugIdx - 1);
    its.forEach((x, i) => x.classList.toggle('act', i === sugIdx));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const its = [...box.querySelectorAll('.chSugItem')];
    if (sugIdx >= 0 && its[sugIdx] && !box.classList.contains('hidden')) {
      e.target.value = its[sugIdx].dataset.v;
      chTotal();
      saveDraft();
    }
    box.classList.add('hidden');
    sugIdx = -1;
    e.target.closest('.chrow').querySelector('.chSize').focus();
  } else if (e.key === 'Escape') {
    box.classList.add('hidden');
  }
});

const saveDraft = debounce(() => {
  if (chEditNo !== null) return;
  try {
    const rows = [...document.querySelectorAll('#chItems .chrow')].map(r => [
      r.querySelector('.chName').value, r.querySelector('.chQty').value,
      r.querySelector('.chSize').value, r.querySelector('.chPcs').value
    ]);
    const d = { company: $('chCompany').value, date: $('chDate').value, notes: $('chNotes').value, rows };
    if (!d.company && !d.notes && !rows.some(r => r[0].trim())) localStorage.removeItem(DRAFT_K);
    else localStorage.setItem(DRAFT_K, JSON.stringify(d));
  } catch (e) {}
}, 250);

function clearDraft() { try { localStorage.removeItem(DRAFT_K); } catch (e) {} }

function restoreDraft() {
  if (chEditNo !== null) return;
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_K) || 'null');
    if (!d) return;
    $('chCompany').value = d.company || '';
    $('chDate').value = d.date || today();
    $('chNotes').value = d.notes || '';
    $('chItems').innerHTML = '';
    (d.rows && d.rows.length ? d.rows : [['', 1]]).forEach(r => addChRow(r[0], r[1], r[2] === undefined ? null : r[2], r[3] || ''));
  } catch (e) {}
}

function cancelChEdit() { resetChForm(); restoreDraft(); }
$('challanForm').addEventListener('input', saveDraft);

function collectChItems() {
  const map = new Map();
  for (const r of document.querySelectorAll('#chItems .chrow')) {
    const t = r.querySelector('.chName').value.trim();
    if (!t) continue;
    const q = Number(r.querySelector('.chQty').value);
    const sz = r.querySelector('.chSize').value.trim();
    const pc = r.querySelector('.chPcs').value.trim();
    if (!Number.isInteger(q) || q < 1) { notifyError('Quantity whole number aur 1 ya usse zyada honi chahiye. (' + t + ')'); return null; }
    if (pc !== '' && (!Number.isInteger(Number(pc)) || Number(pc) < 0)) { notifyError('PCS whole number (0 ya zyada) honi chahiye. (' + t + ')'); return null; }
    const p = findProd(t);
    const k = (p ? 'S:' + p.sku : 'C:' + t.toLowerCase()) + '|' + sz.toLowerCase();
    const e = map.get(k);
    const pn = pc === '' ? '' : Number(pc);
    if (e) {
      e.qty += q;
      if (pn !== '') e.pcs = (Number(e.pcs) || 0) + pn;
    } else {
      map.set(k, { sku: p ? p.sku : '', item_code: p ? (p.item_code || '') : '', name: p ? p.name : t, size: sz, pcs: pn, qty: q });
    }
  }
  if (!map.size) { notifyError('Kam se kam ek product ka naam aur quantity daalo.'); return null; }
  return [...map.values()];
}

function resetChForm() {
  chEditNo = null;
  $('challanForm').reset();
  $('chItems').innerHTML = '';
  addChRow();
  $('chDate').value = today();
  $('chNo').value = nextChNo();
  $('chFormTitle').textContent = 'Create challan';
  $('chSaveBtn').textContent = 'Save challan';
  $('chCancel').classList.add('hidden');
}

function chMove(p, d, c, note) {
  const before = Number(p.qty), after = before - d;
  p.qty = after;
  db.movements.unshift({
    date: new Date(c.date + 'T12:00:00').toISOString(),
    sku: p.sku, product: p.name, type: d > 0 ? 'CHALLAN OUT' : 'CHALLAN RETURN',
    qty: Math.abs(d), delta: -d, before, after, reference: 'Challan #' + c.no, notes: note
  });
}

const sumBySku = (arr, o) => { arr.forEach(i => { if (i.sku) o[i.sku] = (o[i.sku] || 0) + Number(i.qty); }); return o; };

$('challanForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!challanReady) return notifyError('Challan table nahi mili. Supabase me setup SQL run karo aur page refresh karo.');
  const company = $('chCompany').value.trim(), date = $('chDate').value;
  if (!company || !date) return notifyError('Company name aur date zaroori hai.');
  const items = collectChItems();
  if (!items) return;
  const cust = items.filter(i => !i.sku);
  if (cust.length && !(await askConfirm('Custom item', 'Ye item inventory me nahi mile:\n' + cust.map(i => i.name).join(', ') + '\nInka stock adjust nahi hoga. Phir bhi save karein?', 'Save karo'))) return;

  const old = chEditNo ? db.challans.find(c => c.no === chEditNo) : null;
  const oq = sumBySku(old ? old.items : [], {}), nq = sumBySku(items, {});
  const skus = [...new Set([...Object.keys(oq), ...Object.keys(nq)])];
  for (const k of skus) {
    const d = (nq[k] || 0) - (oq[k] || 0);
    if (d > 0) {
      const p = getProduct(k);
      if (!p) return notifyError(k + ' inventory me nahi mila.');
      if (Number(p.qty) < d) return notifyError(`${k}: stock kam hai. Available ${p.qty}, chahiye ${d}.`);
    }
  }
  const c = { no: old ? old.no : nextChNo(), company, date, notes: $('chNotes').value.trim(), items };
  for (const k of skus) {
    const d = (nq[k] || 0) - (oq[k] || 0);
    if (!d) continue;
    const p = getProduct(k);
    if (p) chMove(p, d, c, company + (old ? ' (challan edited)' : ''));
  }
  for (const i of items) {
    if (i.sku && i.size) {
      const p = getProduct(i.sku);
      if (p && p.size !== i.size) p.size = i.size;
    }
  }
  if (old) Object.assign(old, c);
  else { db.challans.unshift(c); db.settings.nextChallan = c.no + 1; }
  chQE = null;
  log(old ? 'Challan edited' : 'Challan created', '', `#${c.no} ${company}`);
  saveDB();
  renderAll();
  if (!old) clearDraft();
  resetChForm();
  restoreDraft();
  toast(`Challan #${c.no} ${old ? 'update' : 'save'} ho gaya.`);
});

function editChallan(no) {
  const c = db.challans.find(x => x.no === no);
  if (!c) return;
  showTab('challans');
  chQE = null;
  chEditNo = no;
  $('chNo').value = no;
  $('chCompany').value = c.company;
  $('chDate').value = c.date;
  $('chNotes').value = c.notes || '';
  $('chItems').innerHTML = '';
  c.items.forEach(i => {
    const p = i.sku && getProduct(i.sku);
    addChRow(p ? chLabel(p) : i.name, i.qty, i.size || '', i.pcs === undefined ? '' : i.pcs);
  });
  $('chFormTitle').textContent = 'Edit challan #' + no;
  $('chSaveBtn').textContent = 'Update challan';
  $('chCancel').classList.remove('hidden');
  window.scrollTo(0, 0);
}

function duplicateChallan(no) {
  const c = db.challans.find(x => x.no === no);
  if (!c) return;
  showTab('challans');
  resetChForm();
  $('chCompany').value = c.company;
  $('chDate').value = today();
  $('chNotes').value = c.notes || '';
  $('chItems').innerHTML = '';
  c.items.forEach(i => {
    const p = i.sku && getProduct(i.sku);
    addChRow(p ? chLabel(p) : i.name, i.qty, i.size || '', i.pcs === undefined ? '' : i.pcs);
  });
  saveDraft();
  window.scrollTo(0, 0);
  toast(`Challan #${no} copied into new form.`);
}

function printChallan(no) {
  const c = db.challans.find(x => x.no === no);
  if (!c) return;
  const store = db.settings.storeName || 'Genius A.S Inventory';
  const totQty = (c.items || []).reduce((a, i) => a + Number(i.qty || 0), 0);
  const totPcs = (c.items || []).reduce((a, i) => a + Number(i.pcs || 0), 0);
  const rows = (c.items || []).map((i, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td>${esc(i.sku || i.item_code || '—')}</td>
      <td><b>${esc(i.name)}</b></td>
      <td>${esc(i.size || '—')}</td>
      <td style="text-align:right">${i.pcs !== '' && i.pcs !== undefined ? esc(i.pcs) : '—'}</td>
      <td style="text-align:right"><b>${esc(i.qty)}</b></td>
    </tr>`).join('');
  const w = window.open('', '_blank', 'width=860,height=900');
  if (!w) return toast('Pop-up blocked — browser me pop-ups allow karein.', 'warn');
  w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Challan #${c.no}</title>
  <style>
    body{font-family:Segoe UI,Arial,sans-serif;padding:28px;color:#0f172a;max-width:800px;margin:auto}
    .head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:14px;margin-bottom:18px}
    h1{margin:0;font-size:22px} .meta{font-size:13px;color:#475569;margin-top:4px}
    .box{display:grid;grid-template-columns:1fr 1fr;gap:12px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;margin-bottom:18px;font-size:13.5px}
    table{width:100%;border-collapse:collapse;font-size:13px}
    th,td{border:1px solid #cbd5e1;padding:8px 10px;text-align:left}
    th{background:#f1f5f9;font-size:11px;text-transform:uppercase}
    .tot{font-weight:700;background:#f8fafc}
    .btns{margin-top:20px;display:flex;gap:8px}
    button{padding:8px 14px;border:0;border-radius:6px;background:#4f46e5;color:#fff;font-weight:600;cursor:pointer}
    @media print{.btns{display:none}}
  </style></head><body>
    <div class="head">
      <div><h1>${esc(store)}</h1><div class="meta">Delivery / Dispatch Challan</div></div>
      <div style="text-align:right"><div style="font-size:18px;font-weight:800">Challan #${c.no}</div><div class="meta">Date: ${esc(String(c.date).split('-').reverse().join('-'))}</div></div>
    </div>
    <div class="box">
      <div><b>Company / Party:</b><br>${esc(c.company)}</div>
      <div><b>Notes:</b><br>${esc(c.notes || '—')}</div>
    </div>
    <table>
      <thead><tr><th>#</th><th>SKU / Code</th><th>Product</th><th>Size</th><th style="text-align:right">PCS</th><th style="text-align:right">Qty</th></tr></thead>
      <tbody>${rows}
        <tr class="tot"><td colspan="4" style="text-align:right">Total</td><td style="text-align:right">${totPcs || '—'}</td><td style="text-align:right">${totQty}</td></tr>
      </tbody>
    </table>
    <div class="btns"><button onclick="window.print()">Print / Save PDF</button></div>
  </body></html>`);
  w.document.close();
}

function startQtyEdit(no, idx) {
  chQE = { no, idx };
  renderChallans();
  const el = $('qe_' + no + '_' + idx);
  if (el) { el.focus(); el.select(); }
}
function cancelQtyEdit() { chQE = null; renderChallans(); }

function saveQtyEdit(no, idx) {
  const c = db.challans.find(x => x.no === no);
  const it = c && c.items[idx];
  if (!it) return;
  if (chEditNo === no) return notifyError('Ye challan upar form me edit ho raha hai. Pehle use Update ya Cancel karo.');
  const q = Number($('qe_' + no + '_' + idx).value);
  const sz = $('se_' + no + '_' + idx).value.trim();
  if (!Number.isInteger(q) || q < 1) return notifyError('Quantity whole number aur 1 ya usse zyada honi chahiye.');
  const d = q - Number(it.qty), szChanged = sz !== (it.size || '');
  if (!d && !szChanged) { chQE = null; return renderChallans(); }
  if (d && it.sku) {
    const p = getProduct(it.sku);
    if (d > 0) {
      if (!p) return notifyError(it.sku + ' inventory me nahi mila.');
      if (Number(p.qty) < d) return notifyError(`${it.sku}: stock kam hai. Available ${p.qty}, chahiye ${d}.`);
    }
    if (p) chMove(p, d, c, c.company + ' (challan qty edited)');
  }
  if (it.sku && sz) {
    const p = getProduct(it.sku);
    if (p && p.size !== sz) p.size = sz;
  }
  const was = it.qty;
  it.qty = q;
  it.size = sz;
  chQE = null;
  log('Challan item edited', '', `#${no} ${it.sku || it.name}: qty ${was} → ${q}, size ${sz || '-'}`);
  saveDB();
  renderAll();
  toast(`Challan #${no}: ${it.sku || it.name} → qty ${q}${sz ? ', size ' + sz : ''}.`);
}

function renumberChallans(delNo) {
  db.movements.forEach(m => { if (m.reference === 'Challan #' + delNo) m.reference += ' (deleted)'; });
  const sorted = [...db.challans].sort((a, b) => a.no - b.no), map = new Map();
  sorted.forEach((c, i) => { if (c.no !== 101 + i) map.set(c.no, 101 + i); });
  if (map.size) {
    db.movements.forEach(m => {
      const r = /^Challan #(\d+)$/.exec(m.reference || '');
      if (r && map.has(+r[1])) m.reference = 'Challan #' + map.get(+r[1]);
    });
    sorted.forEach((c, i) => { c.no = 101 + i; });
  }
  db.challans = sorted.reverse();
  return map;
}

async function delChallan(no) {
  const c0 = db.challans.find(x => x.no === no);
  if (!c0) return;
  if (!(await askConfirm('Challan #' + no + ' delete karein?', `Company: ${c0.company}\nIs challan ka poora stock inventory me wapas add ho jayega aur baaki challan numbers sequence me adjust ho jayenge.`, 'Delete', true))) return;
  const c = db.challans.find(x => x.no === no);
  if (!c) return;
  const miss = [];
  for (const i of c.items) {
    if (!i.sku) continue;
    const p = getProduct(i.sku);
    if (!p) { miss.push(i.sku); continue; }
    chMove(p, -i.qty, c, c.company + ' (challan deleted)');
  }
  db.challans = db.challans.filter(x => x.no !== no);
  chQE = null;
  const map = renumberChallans(no);
  if (chEditNo !== null) {
    if (chEditNo === no) resetChForm();
    else if (map.has(chEditNo)) {
      chEditNo = map.get(chEditNo);
      $('chNo').value = chEditNo;
      $('chFormTitle').textContent = 'Edit challan #' + chEditNo;
    }
  }
  const mt = map.size ? [...map].map(([a, b]) => a + '→' + b).join(', ') : '';
  log('Challan deleted', '', `#${no} ${c.company}` + (mt ? ` • renumbered ${mt}` : ''));
  saveDB();
  renderAll();
  toast(`Challan #${no} delete ho gaya, stock wapas add ho gaya.` + (mt ? `\nChallan numbers adjust hue: ${mt}` : '') + (miss.length ? `\nDhyan: ${miss.join(', ')} ab inventory me nahi hai.` : ''));
}

function renderChallans() {
  renderChBulk();
  $('chWarn').textContent = !challanReady ? '(Challan table nahi mili: supabase_setup.sql run karo.)' : !sizeReady ? '(Size column missing in DB.)' : '';
  if (chEditNo === null) $('chNo').value = nextChNo();
  document.querySelectorAll('#chItems .chrow').forEach(chHint);
  const q = ($('challanSearch')?.value || '').toLowerCase();
  const list = [...db.challans]
    .sort((a, b) => b.no - a.no)
    .filter(c => c.items.length && (!q || [c.no, c.company, c.notes, ...c.items.map(i => i.sku + ' ' + i.name + ' ' + (i.size || '') + ' ' + (i.item_code || ''))].join(' ').toLowerCase().includes(q)));
  const rows = list.slice(0, LIM.challans).map(c => {
    const n = c.items.length, rs = n > 1 ? ` rowspan="${n}"` : '', tot = c.items.reduce((a, i) => a + Number(i.qty), 0);
    return c.items.map((i, x) => {
      const ed = chQE && chQE.no === c.no && chQE.idx === x;
      const key = `onkeydown="if(event.key==='Enter')saveQtyEdit(${c.no},${x});if(event.key==='Escape')cancelQtyEdit()"`;
      const nm = i.sku ? `${esc(i.sku)} <span class="muted">${esc(i.name || '')}${i.item_code ? ' • ' + esc(i.item_code) : ''}</span>` : `${esc(i.name)} <span class="muted">(custom)</span>`;
      const sz = ed ? `<input id="se_${c.no}_${x}" aria-label="Edit size" value="${esc(i.size || '')}" placeholder="Size" style="width:80px;padding:4px 6px" ${key}>` : (i.size ? esc(i.size) : '<span class="muted">—</span>');
      const qc = ed
        ? `<input id="qe_${c.no}_${x}" aria-label="Edit quantity" type="number" min="1" step="1" value="${i.qty}" style="width:70px;padding:4px 6px" ${key}> <button type="button" class="small" onclick="saveQtyEdit(${c.no},${x})">Save</button> <button type="button" class="secondary small" onclick="cancelQtyEdit()">✕</button>`
        : `<b class="num">${i.qty}</b> <button type="button" class="secondary small" title="Size / Quantity edit karo" onclick="startQtyEdit(${c.no},${x})">Edit</button>`;
      const head = x === 0 ? `<td${rs}><b>#${c.no}</b></td><td${rs}>${esc(String(c.date).split('-').reverse().join('-'))}</td><td${rs}>${esc(c.company)}${c.notes ? `<br><span class="muted">${esc(c.notes)}</span>` : ''}</td>` : '';
      const tail = x === 0 ? `<td${rs} class="num"><b>${tot}</b></td><td${rs} style="white-space:nowrap"><button type="button" class="secondary small" onclick="printChallan(${c.no})">Print</button> <button type="button" class="secondary small" onclick="duplicateChallan(${c.no})">Copy</button> <button type="button" class="secondary small" onclick="editChallan(${c.no})">Edit</button> <button type="button" class="danger small" onclick="delChallan(${c.no})">Delete</button></td>` : '';
      return `<tr>${head}<td>${nm}</td><td>${sz}</td><td class="num">${i.pcs !== undefined && i.pcs !== '' ? esc(i.pcs) : '<span class="muted">—</span>'}</td><td>${qc}</td>${tail}</tr>`;
    }).join('');
  });
  $('challansTable').innerHTML = tableOrEmpty(['Challan No', 'Date', 'Company', 'Product', 'Size', 'PCS', 'Qty', 'Total Qty', 'Actions'], rows) + moreBtn('challans', list.length, 'renderChallans()');
}

// Dynamic Modules (lazy-mounted)
const MODS = {
  audit: {
    t: 'Inventory Audit', n: 'audit entry', ty: 'AUDIT', sys: 1,
    hint: 'Physical count karke counted qty daalo. Save karte hi inventory stock counted qty ke barabar adjust ho jata hai.',
    f: [{ k: 'date', l: 'Audit date', t: 'date', r: 1 }, { k: 'sku', l: 'Product', t: 'prod', r: 1 }, { k: 'system', l: 'System stock (auto)', t: 'int', ro: 1 }, { k: 'counted', l: 'Counted (physical) qty', t: 'int', r: 1 }, { k: 'note', l: 'Note', t: 'text' }],
    cols: [['date', 'Date', 'd'], ['@prod', 'Product'], ['system', 'System'], ['counted', 'Counted'], ['@var', 'Variance'], ['note', 'Note']],
    eff: r => ({ sku: r.sku, d: r.counted - r.system })
  },
  sofa: {
    t: 'Sofa Inventory', n: 'sofa item',
    hint: 'Sofa models ka alag stock register: model, fabric, color, seater, qty, price aur location.',
    f: [{ k: 'model', l: 'Sofa model / name', t: 'text', r: 1 }, { k: 'fabric', l: 'Fabric', t: 'text' }, { k: 'color', l: 'Color', t: 'text' }, { k: 'seater', l: 'Type', t: 'sel', o: ['1 Seater', '2 Seater', '3 Seater', 'L-Shape', 'Sofa Set'] }, { k: 'qty', l: 'Quantity', t: 'int', r: 1 }, { k: 'price', l: 'Price', t: 'num' }, { k: 'location', l: 'Location', t: 'text' }, { k: 'notes', l: 'Notes', t: 'text' }],
    cols: [['model', 'Model'], ['fabric', 'Fabric'], ['color', 'Color'], ['seater', 'Type'], ['qty', 'Qty'], ['price', 'Price', 'm'], ['location', 'Location']]
  },
  sales: {
    t: 'Sales', n: 'sale', ty: 'SALE', autoPrice: 1,
    hint: 'Sale save karte hi product ka stock minus hota hai. Edit karne par difference adjust hota hai, Delete karne par stock wapas add hota hai.',
    f: [{ k: 'date', l: 'Sale date', t: 'date', r: 1 }, { k: 'customer', l: 'Customer', t: 'text' }, { k: 'sku', l: 'Product', t: 'prod', r: 1 }, { k: 'qty', l: 'Quantity', t: 'int', r: 1, min: 1 }, { k: 'price', l: 'Price / unit', t: 'num' }, { k: 'channel', l: 'Channel', t: 'sel', o: ['Offline', 'Meesho', 'Amazon', 'Flipkart', 'Other'] }, { k: 'notes', l: 'Notes', t: 'text' }],
    cols: [['date', 'Date', 'd'], ['customer', 'Customer'], ['@prod', 'Product'], ['qty', 'Qty'], ['price', 'Price', 'm'], ['@amt', 'Amount'], ['channel', 'Channel']],
    eff: r => ({ sku: r.sku, d: -r.qty })
  },
  amazon: {
    t: 'Amazon', n: 'Amazon listing',
    hint: 'Amazon listings (ASIN) ko inventory product se jodo. Inventory ka live stock saath me dikhta hai.',
    f: [{ k: 'asin', l: 'ASIN', t: 'text', r: 1 }, { k: 'sku', l: 'Inventory product', t: 'prod' }, { k: 'title', l: 'Listing title', t: 'text' }, { k: 'price', l: 'Price', t: 'num' }, { k: 'fulfilment', l: 'Fulfilment', t: 'sel', o: ['FBM', 'FBA'] }, { k: 'status', l: 'Status', t: 'sel', o: ['Active', 'Inactive', 'Suppressed'] }, { k: 'notes', l: 'Notes', t: 'text' }],
    cols: [['asin', 'ASIN'], ['@prod', 'Product'], ['title', 'Title'], ['price', 'Price', 'm'], ['fulfilment', 'Fulfilment'], ['status', 'Status'], ['@stock', 'Inventory stock']]
  },
  china: {
    t: 'China Planner', n: 'China order', ty: 'CHINA RECEIVE',
    hint: 'China se mangwane ka plan. Status "Received" karte hi quantity inventory me add ho jati hai.',
    f: [{ k: 'date', l: 'Order date', t: 'date', r: 1 }, { k: 'supplier', l: 'Supplier', t: 'text', r: 1 }, { k: 'sku', l: 'Inventory product', t: 'prod', r: 1 }, { k: 'qty', l: 'Quantity', t: 'int', r: 1, min: 1 }, { k: 'cny', l: 'Unit cost (¥)', t: 'num' }, { k: 'freight', l: 'Freight (¥)', t: 'num' }, { k: 'eta', l: 'ETA', t: 'date' }, { k: 'status', l: 'Status', t: 'sel', o: ['Planned', 'Ordered', 'Shipped', 'Received'] }, { k: 'notes', l: 'Notes', t: 'text' }],
    cols: [['date', 'Date', 'd'], ['supplier', 'Supplier'], ['@prod', 'Product'], ['qty', 'Qty'], ['cny', 'Unit ¥'], ['@tot', 'Total ¥'], ['eta', 'ETA', 'd'], ['status', 'Status']],
    eff: r => r.status === 'Received' ? { sku: r.sku, d: r.qty } : null
  }
};

const ME = {};
const mountedMods = new Set();
const fv = (key, k) => $('mi_' + key + '_' + k);
const prodOpts = () => optsCache || (optsCache = '<option value="">Select product</option>' + db.products.map(p => `<option value="${esc(p.sku)}">${esc(p.sku)} — ${esc(p.name)}${p.size ? ' [' + esc(p.size) + ']' : ''} (stock ${p.qty})</option>`).join(''));

function ensureModMounted(key) {
  if (mountedMods.has(key) || !MODS[key]) return;
  mountedMods.add(key);
  const m = MODS[key];
  const sec = document.createElement('section');
  sec.className = 'section';
  sec.id = 'tab-' + key;
  const fh = f => `<div class="field"><label for="mi_${key}_${f.k}">${f.l}${f.r ? ' *' : ''}</label>` + (
    f.t === 'sel'
      ? `<select id="mi_${key}_${f.k}" name="mi_${key}_${f.k}">${f.o.map(o => `<option>${o}</option>`).join('')}</select>`
      : f.t === 'prod'
        ? `<select id="mi_${key}_${f.k}" name="mi_${key}_${f.k}"></select>`
        : `<input id="mi_${key}_${f.k}" name="mi_${key}_${f.k}" type="${f.t === 'date' ? 'date' : f.t === 'int' || f.t === 'num' ? 'number' : 'text'}"${f.t === 'int' ? ' step="1" min="0"' : f.t === 'num' ? ' step="any" min="0"' : ''}${f.ro ? ' readonly' : ''}>`
  ) + '</div>';
  sec.innerHTML = `<div class="panel"><div class="panel-head"><h2 id="mt_${key}"></h2></div><div class="notice" id="mn_${key}"></div><form id="mf_${key}"><div class="form-grid">${m.f.map(fh).join('')}</div><div class="actions"><button type="submit" id="ms_${key}">Save</button><button type="button" class="secondary hidden" id="mc_${key}">Cancel edit</button></div></form></div><div class="panel"><div class="panel-head"><h2>${m.t} records</h2><div class="toolbar"><label for="mq_${key}" class="sr-only">Search ${m.t}</label><input id="mq_${key}" name="mq_${key}" placeholder="Search..." autocomplete="off"></div></div><div id="mtab_${key}"></div></div>`;
  $('modContainer').appendChild(sec);
  $('mf_' + key).addEventListener('submit', e => { e.preventDefault(); modSave(key); });
  $('mc_' + key).addEventListener('click', () => { modReset(key); fdClear('mf_' + key); });
  $('mq_' + key).addEventListener('input', debounce(() => { LIM['m_' + key] = 50; renderMod(key); }, 130));
  $('mf_' + key).addEventListener('input', () => fdSave('mf_' + key));
  $('mf_' + key).addEventListener('change', () => fdSave('mf_' + key));
  const sk = fv(key, 'sku');
  if (sk) {
    enhanceProdSelect(sk);
    sk.addEventListener('change', () => {
      const p = getProduct(sk.value);
      if (m.sys) fv(key, 'system').value = p ? p.qty : '';
      if (m.autoPrice && p && !fv(key, 'price').value) fv(key, 'price').value = p.price || '';
    });
  }
  modReset(key);
}

function modReset(key) {
  if (!mountedMods.has(key)) return;
  const m = MODS[key];
  ME[key] = null;
  $('mf_' + key).reset();
  m.f.forEach(f => {
    if (f.t === 'date' && f.r) fv(key, f.k).value = today();
    if (f.t === 'prod' && fv(key, f.k)._syncPicker) fv(key, f.k)._syncPicker();
  });
  $('mt_' + key).textContent = 'Add ' + m.n;
  $('ms_' + key).textContent = 'Save';
  $('mc_' + key).classList.add('hidden');
}

function modEdit(key, k) {
  ensureModMounted(key);
  const r = db.recs[key].find(x => x.k === k);
  if (!r) return;
  ME[key] = r;
  MODS[key].f.forEach(f => {
    const el = fv(key, f.k);
    el.value = r[f.k] ?? '';
    if (el._syncPicker) el._syncPicker();
  });
  $('mt_' + key).textContent = 'Edit ' + MODS[key].n;
  $('ms_' + key).textContent = 'Update';
  $('mc_' + key).classList.remove('hidden');
  window.scrollTo(0, 0);
}

const netOf = (m, o, n) => {
  const d = {}, add = (r, sg) => { const e = r && m.eff ? m.eff(r) : null; if (e && e.sku) d[e.sku] = (d[e.sku] || 0) + sg * e.d; };
  add(o, -1);
  add(n, 1);
  return d;
};

function checkNet(net, lenient) {
  for (const [sku, d] of Object.entries(net)) {
    if (!d) continue;
    const p = getProduct(sku);
    if (!p) { if (lenient) continue; return sku + ' inventory me nahi mila.'; }
    if (d < 0 && Number(p.qty) + d < 0) return `${sku}: stock kam hai. Available ${p.qty}, chahiye ${-d}.`;
  }
  return '';
}

function applyNet(m, net, ref, note) {
  for (const [sku, d] of Object.entries(net)) {
    if (!d) continue;
    const p = getProduct(sku);
    if (!p) continue;
    const before = Number(p.qty), after = before + d;
    p.qty = after;
    db.movements.unshift({ date: new Date().toISOString(), sku: p.sku, product: p.name, type: m.ty, qty: Math.abs(d), delta: d, before, after, reference: ref, notes: note });
  }
}

function modCommit(key, old, rec) {
  const m = MODS[key];
  if (!recsReady) { notifyError('Supabase me "records" table nahi mili. supabase_setup.sql dobara run karo.'); return false; }
  const net = netOf(m, old, rec), err = checkNet(net);
  if (err) { notifyError(err); return false; }
  applyNet(m, net, m.t + (rec.customer ? ' - ' + rec.customer : rec.supplier ? ' - ' + rec.supplier : ''), m.t + (old ? ' updated' : ' added'));
  if (old) Object.assign(old, rec);
  else db.recs[key].unshift(rec);
  log(m.t + (old ? ' updated' : ' added'), rec.sku || '', rec.customer || rec.supplier || rec.model || rec.asin || '');
  saveDB();
  renderAll();
  return true;
}

function modSave(key) {
  const m = MODS[key], rec = {};
  for (const f of m.f) {
    let v = fv(key, f.k).value;
    if (f.t === 'int' || f.t === 'num') {
      if (v === '') {
        if (f.r) return notifyError(f.l + ' zaroori hai.');
        v = 0;
      } else {
        v = Number(v);
        if (!Number.isFinite(v) || v < (f.min ?? 0) || (f.t === 'int' && !Number.isInteger(v))) {
          return notifyError(f.l + ': sahi ' + (f.t === 'int' ? 'whole ' : '') + 'number daalo' + ((f.min ?? 0) > 0 ? ' (minimum ' + f.min + ')' : '') + '.');
        }
      }
    } else {
      v = String(v).trim();
      if (f.r && !v) return notifyError(f.l + ' zaroori hai.');
    }
    rec[f.k] = v;
  }
  if (m.sys && fv(key, 'system').value === '') return notifyError('Pehle product select karo.');
  const old = ME[key];
  rec.k = old ? old.k : Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  if (modCommit(key, old, rec)) {
    modReset(key);
    fdClear('mf_' + key);
    toast(m.t + (old ? ' record update ho gaya.' : ' record save ho gaya.') + (m.eff ? ' Stock adjust ho gaya.' : ''));
  }
}

async function modDel(key, k) {
  const m = MODS[key], r = db.recs[key].find(x => x.k === k);
  if (!r) return;
  if (!(await askConfirm(m.t + ' record delete karein?', m.eff ? 'Is record ka stock effect inventory me wapas ho jayega.' : 'Ye record delete ho jayega.', 'Delete', true))) return;
  const cur = db.recs[key].find(x => x.k === k);
  if (!cur) return;
  const net = netOf(m, cur, null), err = checkNet(net, true);
  if (err) return notifyError(err);
  applyNet(m, net, m.t + ' deleted', m.t + ' record deleted');
  db.recs[key] = db.recs[key].filter(x => x.k !== k);
  if (ME[key] && ME[key].k === k) modReset(key);
  log(m.t + ' deleted', cur.sku || '', cur.customer || cur.supplier || cur.model || cur.asin || '');
  saveDB();
  renderAll();
  toast(m.t + ' record delete ho gaya.' + (m.eff ? ' Stock adjust ho gaya.' : ''));
}

function modRecv(key, k) {
  const r = db.recs[key].find(x => x.k === k);
  if (!r || r.status === 'Received') return;
  if (modCommit(key, r, { ...r, status: 'Received' })) toast('Received: ' + r.qty + ' qty inventory me add ho gayi.');
}

function mcell(m, r, c) {
  const v = c[0];
  if (v === '@prod') { const p = getProduct(r.sku); return r.sku ? esc(p ? p.name : r.sku) + ` <span class="muted">${esc(r.sku)}</span>` : '—'; }
  if (v === '@var') { const x = r.counted - r.system; return `<b class="num" style="color:${x < 0 ? 'var(--red)' : x > 0 ? 'var(--green)' : 'inherit'}">${x > 0 ? '+' : ''}${x}</b>`; }
  if (v === '@amt') return `<span class="num">${money((r.qty || 0) * (r.price || 0))}</span>`;
  if (v === '@tot') return `<span class="num">¥${((r.qty || 0) * (r.cny || 0) + Number(r.freight || 0)).toFixed(2)}</span>`;
  if (v === '@stock') { const p = getProduct(r.sku); return p ? `<span class="num">${p.qty}</span>` : '—'; }
  const x = r[v];
  if (c[2] === 'm') return `<span class="num">${money(x || 0)}</span>`;
  if (c[2] === 'd') return x ? esc(String(x).split('-').reverse().join('-')) : '—';
  return esc(x ?? '');
}

function renderMod(key) {
  ensureModMounted(key);
  const m = MODS[key];
  $('mn_' + key).textContent = m.hint + (recsReady ? '' : ' ⚠ Supabase me supabase_setup.sql dobara run karo.');
  m.f.filter(f => f.t === 'prod').forEach(f => {
    const el = fv(key, f.k), v = el.value, o = prodOpts();
    if (el._o !== o) { el.innerHTML = o; el._o = o; }
    el.value = v;
    if (el._syncPicker) el._syncPicker();
  });
  const q = ($('mq_' + key).value || '').toLowerCase();
  const list = (db.recs[key] || []).filter(r => !q || Object.values(r).join(' ').toLowerCase().includes(q) || (r.sku && ((getProduct(r.sku) || {}).name || '').toLowerCase().includes(q)));
  $('mtab_' + key).innerHTML = tableOrEmpty([...m.cols.map(c => c[1]), 'Actions'], list.slice(0, LIM['m_' + key] || (LIM['m_' + key] = 50)).map(r => `<tr>${m.cols.map(c => `<td>${mcell(m, r, c)}</td>`).join('')}<td style="white-space:nowrap">${key === 'china' && r.status !== 'Received' ? `<button type="button" class="small" onclick="modRecv('china','${r.k}')">Received</button> ` : ''}<button type="button" class="secondary small" onclick="modEdit('${key}','${r.k}')">Edit</button> <button type="button" class="danger small" onclick="modDel('${key}','${r.k}')">Delete</button></td></tr>`)) + moreBtn('m_' + key, list.length, `renderMod('${key}')`);
}

// Challan Bulk Upload & SheetJS lazy loader
let chBulk = { rows: [], sig: '', busy: false };
const usedSigs = new Set();

async function saveSheet(data, name, sheet) {
  try {
    const XLSX = await ensureXLSX();
    const ws = XLSX.utils.aoa_to_sheet(data), wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheet);
    XLSX.writeFile(wb, name + '.xlsx');
  } catch (e) {
    downloadBlob('\ufeff' + data.map(r => r.map(csvEscape).join(',')).join('\r\n'), 'text/csv;charset=utf-8', name + '.csv');
  }
}

function downloadChTemplate() {
  saveSheet([['item_code', 'product_name', 'size', 'pcs', 'qty'], ['ITM-001', 'Claw Clip Black', 'M', 12, 5]], 'challan-bulk-upload-template', 'Challan');
}

async function readRowsFromFile(file) {
  let rows;
  if (file.name.toLowerCase().endsWith('.csv')) {
    rows = parseCSV(await file.text());
  } else {
    const XLSX = await ensureXLSX();
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  }
  if (!rows.length) throw new Error('File me data rows nahi mili.');
  return rows;
}

function chbRow(r, i) {
  const n = {};
  Object.keys(r).forEach(k => n[normKey(k)] = r[k]);
  const g = (...ks) => { for (const k of ks) if (n[k] !== undefined) return String(n[k] ?? '').trim(); return ''; };
  const o = { rowNo: i + 2, ic: g('item code', 'itemcode'), fname: g('product name', 'name'), fsize: g('size'), pcs: g('pcs'), qty: g('qty', 'quantity'), errors: [], warn: [] };
  if (!o.ic) o.errors.push('item_code missing');
  else {
    const m = itemCodeMap.get(o.ic.toLowerCase()) || [];
    if (m.length > 1) o.errors.push('Ye item_code Inventory ke ' + m.length + ' products me hai');
    else if (m.length === 1) o.p = m[0];
    else {
      const b = getProduct(o.ic);
      if (b) { o.p = b; o.warn.push('SKU se match hua'); }
      else o.errors.push('Item code Inventory me nahi mila');
    }
  }
  const q = Number(o.qty);
  if (o.qty === '' || !Number.isInteger(q) || q < 1) o.errors.push('qty whole number aur 1 ya zyada honi chahiye');
  else o.q = q;
  if (o.pcs !== '') {
    const pc = Number(o.pcs);
    if (!Number.isInteger(pc) || pc < 0) o.errors.push('pcs whole number (0 ya zyada) honi chahiye');
    else o.pc = pc;
  }
  if (o.p) {
    o.size = o.fsize || sizeOf(o.p);
    if (o.fname && o.fname.toLowerCase() !== o.p.name.toLowerCase()) o.warn.push('file ka naam alag hai, Inventory ka naam use hoga');
    if (o.fsize && sizeOf(o.p) && o.fsize !== sizeOf(o.p)) o.warn.push(`Inventory size ${sizeOf(o.p)} -> ${o.fsize} update hoga`);
  }
  return o;
}

function chbCheck() {
  const tot = {};
  chBulk.rows.forEach(o => { if (o.p && o.q) tot[o.p.sku] = (tot[o.p.sku] || 0) + o.q; });
  chBulk.rows.forEach(o => {
    o.errors = o.errors.filter(e => !/^Stock kam/.test(e));
    if (o.p && o.q && tot[o.p.sku] > Number(o.p.qty)) o.errors.push(`Stock kam: available ${o.p.qty}, file me total ${tot[o.p.sku]}`);
  });
}

function renderChBulk() {
  if (!$('cbPreview')) return;
  $('cbNo').value = nextChNo();
  if (!$('cbDate').value) $('cbDate').value = today();
  const R = chBulk.rows;
  if (!R.length) { $('cbSummary').innerHTML = ''; $('cbPreview').innerHTML = ''; $('cbActions').classList.add('hidden'); return; }
  chbCheck();
  const good = R.filter(o => !o.errors.length), bad = R.length - good.length, tq = good.reduce((a, o) => a + o.q, 0);
  $('cbSummary').innerHTML = `<div class="mini-stats"><span>Rows read: <b>${R.length}</b></span><span>Valid rows: <b>${good.length}</b></span><span class="${bad ? 'danger-text' : ''}">Rows with errors: <b>${bad}</b></span><span>Total qty (valid): <b>${tq}</b></span></div>` + (chBulk.sig && usedSigs.has(chBulk.sig) ? '<div class="notice warning" style="margin-top:10px">Ye file is session me pehle upload ho chuki hai.</div>' : '');
  $('cbPreview').innerHTML = tableOrEmpty(['Row', 'Item code', 'Product (Inventory)', 'Size', 'PCS', 'Qty', 'Stock', 'Status'], R.slice(0, 300).map(o => `<tr><td>${o.rowNo}</td><td>${esc(o.ic)}</td><td>${o.p ? esc(o.p.name) + ` <span class="muted">${esc(o.p.sku)}</span>` : '<span class="muted">—</span>'}</td><td>${esc(o.size || '')}</td><td>${esc(o.pcs)}</td><td>${esc(o.qty)}</td><td>${o.p ? o.p.qty : '—'}</td><td>${o.errors.length ? '<span class="pill out">' + esc(o.errors.join('; ')) + '</span>' : '<span class="pill ok">Ready</span>'}${o.warn.length ? `<br><span class="muted">${esc(o.warn.join('; '))}</span>` : ''}</td></tr>`));
  $('cbActions').classList.toggle('hidden', !good.length);
  $('cbCreate').textContent = `Create challan (${good.length} products${bad ? ', ' + bad + ' error rows skip' : ''})`;
}

function clearChBulk() {
  chBulk = { rows: [], sig: '', busy: false };
  $('cbFile').value = '';
  $('cbCompany').value = '';
  $('cbNotes').value = '';
  renderChBulk();
}

$('cbFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const rows = await readRowsFromFile(file), hk = Object.keys(rows[0]).map(normKey);
    if (!hk.includes('item code') && !hk.includes('itemcode')) throw new Error('Column "item_code" file me nahi mila.');
    if (!hk.includes('qty') && !hk.includes('quantity')) throw new Error('Column "qty" file me nahi mila.');
    chBulk = { rows: rows.map(chbRow), sig: file.name + '|' + file.size + '|' + file.lastModified, busy: false };
    renderChBulk();
  } catch (err) {
    notifyError('Upload error: ' + err.message);
  }
});

async function chbCreate() {
  if (chBulk.busy) return;
  if (!challanReady) return notifyError('Challan table nahi mili. supabase_setup.sql run karo.');
  const company = $('cbCompany').value.trim(), date = $('cbDate').value;
  if (!company || !date) return notifyError('Company name aur date zaroori hai.');
  chbCheck();
  let good = chBulk.rows.filter(o => !o.errors.length);
  const bad = chBulk.rows.length - good.length;
  if (!good.length) return notifyError('Koi valid row nahi hai.');
  const sig = chBulk.sig, st = chBulk;
  st.busy = true;
  try {
    if (!(await askConfirm('Challan banayein?', `${good.length} products ek hi challan me jayenge (Total qty ${good.reduce((a, o) => a + o.q, 0)}). Inventory stock automatically minus hoga.` + (bad ? `\n${bad} error rows skip hongi.` : ''), 'Create challan'))) return;
    if (chBulk !== st) return notifyError('Upload ki hui file badal gayi. Dobara try karo.');
    chbCheck();
    good = chBulk.rows.filter(o => !o.errors.length);
    if (!good.length) return notifyError('Ab koi valid row nahi bachi.');
    const map = new Map();
    good.forEach(o => {
      const k = o.p.sku + '|' + (o.size || '').toLowerCase(), e = map.get(k);
      if (e) { e.qty += o.q; if (o.pc !== undefined) e.pcs = (Number(e.pcs) || 0) + o.pc; }
      else map.set(k, { sku: o.p.sku, item_code: o.p.item_code || o.ic, name: o.p.name, size: o.size || '', pcs: o.pc === undefined ? '' : o.pc, qty: o.q });
    });
    const items = [...map.values()], q = sumBySku(items, {});
    for (const k of Object.keys(q)) {
      const p = getProduct(k);
      if (!p || Number(p.qty) < q[k]) return notifyError(`${k}: stock kam hai.`);
    }
    const c = { no: nextChNo(), company, date, notes: $('cbNotes').value.trim(), items };
    for (const k of Object.keys(q)) chMove(getProduct(k), q[k], c, company + ' (bulk upload)');
    for (const i of items) {
      if (i.size) { const p = getProduct(i.sku); if (p && p.size !== i.size) p.size = i.size; }
    }
    db.challans.unshift(c);
    db.settings.nextChallan = c.no + 1;
    if (sig) usedSigs.add(sig);
    log('Challan created (bulk)', '', `#${c.no} ${company} • ${items.length} products`);
    saveDB();
    chBulk = { rows: [], sig: '', busy: false };
    $('cbFile').value = '';
    $('cbCompany').value = '';
    $('cbNotes').value = '';
    renderAll();
    toast(`Challan #${c.no} ban gaya (${items.length} products). Inventory stock minus ho gaya.`);
  } finally {
    st.busy = false;
  }
}
$('cbCreate').addEventListener('click', chbCreate);

// Form drafts (debounced)
const fdTimers = {};
function fdSave(id) {
  clearTimeout(fdTimers[id]);
  fdTimers[id] = setTimeout(() => {
    const f = $(id);
    if (!f) return;
    if (id === 'productForm' && $('editOriginalSku').value) return;
    if (id.startsWith('mf_') && ME[id.slice(3)]) return;
    const o = {};
    f.querySelectorAll('input,select,textarea').forEach(el => {
      if (el.id && !['file', 'hidden', 'button', 'submit'].includes(el.type) && !el.readOnly) o[el.id] = el.value;
    });
    try { localStorage.setItem('stocksaathi_fd_' + id, JSON.stringify(o)); } catch (e) {}
  }, 250);
}
function fdClear(id) { clearTimeout(fdTimers[id]); try { localStorage.removeItem('stocksaathi_fd_' + id); } catch (e) {} }

function fdRestoreAll() {
  for (const id of ['productForm', ...Object.keys(MODS).map(k => 'mf_' + k)]) {
    let o = null;
    try { o = JSON.parse(localStorage.getItem('stocksaathi_fd_' + id) || 'null'); } catch (e) {}
    if (!o) continue;
    if (id !== 'productForm') {
      const k = id.slice(3);
      ensureModMounted(k);
      renderMod(k);
    }
    for (const [eid, v] of Object.entries(o)) {
      const el = $(eid);
      if (el && !el.readOnly) { el.value = v; if (el._syncPicker) el._syncPicker(); }
    }
    if (id === 'productForm') {
      $('productFormPanel').classList.remove('hidden');
      $('productFormTitle').textContent = 'Add product';
    } else {
      const sk = fv(id.slice(3), 'sku');
      if (sk) sk.dispatchEvent(new Event('change'));
    }
  }
}

$('productForm').addEventListener('input', () => fdSave('productForm'));
const BASIC_DRAFTS = ['movementForm', 'settingsForm'];
function restoreBasicDrafts() {
  for (const id of BASIC_DRAFTS) {
    let o = null;
    try { o = JSON.parse(localStorage.getItem('stocksaathi_fd_' + id) || 'null'); } catch (e) {}
    if (o) for (const [eid, v] of Object.entries(o)) {
      const el = $(eid);
      if (el && !el.readOnly) { el.value = v; if (el._syncPicker) el._syncPicker(); }
    }
  }
}
BASIC_DRAFTS.forEach(id => {
  const f = $(id);
  if (f) {
    f.addEventListener('input', () => fdSave(id));
    f.addEventListener('change', () => fdSave(id));
    f.addEventListener('submit', () => fdClear(id));
  }
});

// Tabs & rendering
const moreBtn = (k, total, call) => total > (LIM[k] || 0) ? `<div style="text-align:center;margin:12px"><button type="button" class="secondary" onclick="LIM['${k}']+=200;${call}">Show more (${LIM[k]} of ${total})</button></div>` : '';

function renderTab(name) {
  if (name === 'dashboard') renderDashboard();
  else if (name === 'products') renderProducts();
  else if (name === 'movements') { fillSkuSelect(); renderMovements(); }
  else if (name === 'reports') renderReports();
  else if (name === 'settings') fillSettings();
  else if (name === 'challans') renderChallans();
  else if (MODS[name]) renderMod(name);
}

const TITLES = {
  dashboard: 'Dashboard', products: 'Inventory', movements: 'Stock In / Out', bulk: 'Bulk Upload',
  reports: 'Reports & Backup', settings: 'Settings', challans: 'Challans',
  audit: 'Inventory Audit', sofa: 'Sofa Inventory', sales: 'Sales', amazon: 'Amazon', china: 'China Planner'
};

function showTab(name) {
  if (MODS[name]) ensureModMounted(name);
  document.querySelectorAll('.section').forEach(x => x.classList.remove('active'));
  const sec = $('tab-' + name);
  if (sec) sec.classList.add('active');
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $('pageTitle').textContent = TITLES[name] || 'Dashboard';
  curTab = name;
  toggleSidebar(false);
  if (DIRTY.has(name)) {
    requestAnimationFrame(() => {
      if (curTab === name && DIRTY.delete(name)) renderTab(name);
    });
  }
  window.scrollTo(0, 0);
}

document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

function updateChromeBadges() {
  $('storeBadge').textContent = db.settings.storeName ? db.settings.storeName : 'Inventory Pro';
  let alertCount = 0;
  for (const p of db.products) if (stockStatus(p) !== 'ok') alertCount++;
  const badge = $('navAlertBadge');
  if (badge) {
    badge.textContent = alertCount;
    badge.classList.toggle('hidden', alertCount === 0);
    badge.classList.toggle('warn', alertCount > 0);
  }
}

function renderAll() {
  ALLTABS.forEach(t => DIRTY.add(t));
  DIRTY.delete(curTab);
  optsCache = null;
  updateChromeBadges();
  renderTab(curTab);
}

function renderDashboard() {
  const ps = db.products;
  let units = 0, value = 0, salesVal = 0, okCount = 0;
  const low = [], out = [];
  for (const p of ps) {
    const q = Number(p.qty || 0);
    units += q;
    value += q * Number(p.cost || 0);
    salesVal += q * Number(p.price || 0);
    const st = stockStatus(p);
    if (st === 'out') out.push(p);
    else if (st === 'low') low.push(p);
    else okCount++;
  }
  $('mProducts').textContent = ps.length;
  $('mUnits').textContent = units.toLocaleString('en-IN');
  $('mLow').textContent = low.length;
  $('mOut').textContent = out.length;
  $('mValue').textContent = money(value);
  $('mPotentialDash').textContent = 'Potential sales: ' + money(salesVal);
  $('mMoves').textContent = db.movements.length;
  $('mChallans').textContent = db.challans.length;

  // Health bar
  const total = ps.length;
  const hb = $('healthBar'), hl = $('healthLegend');
  if (total === 0) {
    hb.innerHTML = '<div class="health-seg ok" style="width:100%;opacity:.25"></div>';
  } else {
    hb.innerHTML = [
      okCount ? `<div class="health-seg ok" style="width:${(okCount / total * 100).toFixed(1)}%" title="In Stock: ${okCount}"></div>` : '',
      low.length ? `<div class="health-seg low" style="width:${(low.length / total * 100).toFixed(1)}%" title="Low Stock: ${low.length}"></div>` : '',
      out.length ? `<div class="health-seg out" style="width:${(out.length / total * 100).toFixed(1)}%" title="Out of Stock: ${out.length}"></div>` : ''
    ].join('');
  }
  hl.innerHTML = `<span>In Stock: <b>${okCount}</b></span><span>Low Stock: <b>${low.length}</b></span><span>Out of Stock: <b>${out.length}</b></span>`;

  const alerts = [...out, ...low].slice(0, 10);
  $('alertTable').innerHTML = tableOrEmpty(['SKU / Product', 'Qty', 'Min.', 'Status'], alerts.map(p => `<tr><td><b>${esc(p.sku)}</b><br><span class="muted">${esc(p.name)}</span></td><td class="num">${p.qty}</td><td class="num">${p.min}</td><td>${statusPill(p)}</td></tr>`), 'All stocked up — no low-stock alerts.');
  $('recentActivity').innerHTML = tableOrEmpty(['Date', 'Action', 'SKU', 'Details'], db.activity.slice(0, 8).map(a => `<tr><td>${esc(new Date(a.date).toLocaleString())}</td><td>${esc(a.action)}</td><td>${esc(a.sku)}</td><td>${esc(a.details)}</td></tr>`));
}

function sortInv(col) {
  if (prodSort.col === col) prodSort.dir *= -1;
  else { prodSort.col = col; prodSort.dir = 1; }
  renderProducts();
}

function quickStep(encoded, delta) {
  const sku = decodeURIComponent(encoded);
  const p = getProduct(sku);
  if (!p) return;
  const before = Number(p.qty || 0);
  const after = before + delta;
  if (after < 0) return toast(`${p.sku}: stock 0 se kam nahi ho sakta.`, 'warn');
  p.qty = after;
  db.movements.unshift({
    date: new Date().toISOString(),
    sku: p.sku,
    product: p.name,
    type: delta > 0 ? 'IN' : 'SALE',
    qty: Math.abs(delta),
    delta,
    before,
    after,
    reference: 'Quick adjust',
    notes: '1-click inventory adjust'
  });
  log('Quick stock ' + (delta > 0 ? '+1' : '-1'), p.sku, `${before} → ${after}`);
  saveDB();
  renderAll();
  toast(`${p.sku}: ${before} → ${after}`);
}

function renderProducts() {
  const q = ($('productSearch')?.value || '').toLowerCase();
  const f = $('stockFilter')?.value || 'all';
  let ps = db.products.filter(p => {
    if (f !== 'all' && stockStatus(p) !== f) return false;
    if (!q) return true;
    return [p.sku, p.name, p.category, p.variant, p.supplier, p.location, p.item_code, p.size].join(' ').toLowerCase().includes(q);
  });

  const c = prodSort.col, d = prodSort.dir;
  ps = [...ps].sort((a, b) => {
    if (c === 'qty' || c === 'cost' || c === 'price') return (Number(a[c] || 0) - Number(b[c] || 0)) * d;
    return String(a[c] || '').localeCompare(String(b[c] || '')) * d;
  });

  $('prodCountLabel').textContent = `(${ps.length})`;
  const ind = col => prodSort.col === col ? (prodSort.dir === 1 ? ' ↑' : ' ↓') : '';
  const headers = [
    { label: 'SKU', click: "sortInv('sku')", ind: ind('sku') },
    { label: 'Product', click: "sortInv('name')", ind: ind('name') },
    'Category / Variant',
    { label: 'Qty', click: "sortInv('qty')", ind: ind('qty') },
    'Min.',
    { label: 'Cost', click: "sortInv('cost')", ind: ind('cost') },
    { label: 'Selling', click: "sortInv('price')", ind: ind('price') },
    'Margin',
    'Status',
    'Actions'
  ];

  $('productsTable').innerHTML = tableOrEmpty(
    headers,
    ps.slice(0, LIM.products).map(p => {
      const encSku = encodeURIComponent(p.sku);
      const cost = Number(p.cost || 0), price = Number(p.price || 0);
      const margin = (cost > 0 && price > 0) ? `${money(price - cost)} <span class="muted">(${Math.round((price - cost) / cost * 100)}%)</span>` : '<span class="muted">—</span>';
      return `<tr>
        <td><b>${esc(p.sku)}</b>${p.item_code ? `<br><span class="muted">${esc(p.item_code)}</span>` : ''}</td>
        <td>${esc(p.name)}${p.supplier ? `<br><span class="muted">${esc(p.supplier)}</span>` : ''}</td>
        <td>${esc(p.category || '—')}${(p.variant || p.size) ? `<br><span class="muted">${esc([p.variant, p.size].filter(Boolean).join(' • '))}</span>` : ''}</td>
        <td class="num"><div class="qty-cell"><button type="button" class="step-btn" title="Decrease by 1" onclick="quickStep('${encSku}',-1)">-</button><b>${Number(p.qty)}</b><button type="button" class="step-btn" title="Increase by 1" onclick="quickStep('${encSku}',1)">+</button></div></td>
        <td class="num">${Number(p.min || 0)}</td>
        <td class="num">${money(cost)}</td>
        <td class="num">${money(price)}</td>
        <td class="num">${margin}</td>
        <td>${statusPill(p)}</td>
        <td style="white-space:nowrap"><button type="button" class="secondary small" onclick="editProduct('${encSku}')">Edit</button> <button type="button" class="danger small" onclick="deleteProduct('${encSku}')">Delete</button></td>
      </tr>`;
    }),
    'No products yet. Click "+ Add product" or use Bulk Upload.'
  ) + moreBtn('products', ps.length, 'renderProducts()');
}

$('productSearch').addEventListener('input', debounce(() => { LIM.products = 100; renderProducts(); }, 130));
$('stockFilter').addEventListener('change', () => { LIM.products = 100; renderProducts(); });
$('movementSearch').addEventListener('input', debounce(() => { LIM.movements = 100; renderMovements(); }, 130));
$('challanSearch').addEventListener('input', debounce(() => { LIM.challans = 50; renderChallans(); }, 130));

function openProductForm(p = null) {
  showTab('products');
  $('productFormPanel').classList.remove('hidden');
  $('productFormTitle').textContent = p ? 'Edit product' : 'Add product';
  $('productForm').reset();
  $('editOriginalSku').value = p ? p.sku : '';
  $('pSku').value = p?.sku || '';
  $('pSku').readOnly = !!p;
  $('pName').value = p?.name || '';
  $('pCategory').value = p?.category || '';
  $('pVariant').value = p?.variant || '';
  $('pSize').value = p?.size || '';
  $('pItemCode').value = p?.item_code || '';
  $('pUnit').value = p?.unit || '';
  $('pHsn').value = p?.hsn || '';
  $('pSetSize').value = p?.set_size || '';
  $('pQty').value = p?.qty ?? 0;
  $('pMin').value = p?.min ?? db.settings.defaultMin ?? 5;
  $('pCost').value = p?.cost ?? 0;
  $('pPrice').value = p?.price ?? 0;
  $('pSupplier').value = p?.supplier || '';
  $('pLocation').value = p?.location || '';
  $('pStatus').value = p?.status || 'Active';
  $('pNotes').value = p?.notes || '';
  $('productFormPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeProductForm() {
  $('productFormPanel').classList.add('hidden');
  $('pSku').readOnly = false;
  fdClear('productForm');
}

function editProduct(encoded) {
  const sku = decodeURIComponent(encoded), p = getProduct(sku);
  if (p) openProductForm(p);
}

$('productForm').addEventListener('submit', e => {
  e.preventDefault();
  const original = $('editOriginalSku').value, sku = $('pSku').value.trim();
  if (!sku) return notifyError('SKU is required.');
  const existing = getProduct(sku);
  if (existing && sku.toLowerCase() !== original.toLowerCase()) return notifyError('This SKU already exists. Use a unique SKU.');
  const p = {
    sku, name: $('pName').value.trim(), category: $('pCategory').value.trim(),
    variant: $('pVariant').value.trim(), size: $('pSize').value.trim(),
    item_code: $('pItemCode').value.trim(), unit: $('pUnit').value.trim(),
    hsn: $('pHsn').value.trim(), set_size: $('pSetSize').value.trim(),
    qty: Math.max(0, Math.round(Number($('pQty').value) || 0)),
    min: Math.max(0, Math.round(Number($('pMin').value || 0))),
    cost: Number($('pCost').value || 0), price: Number($('pPrice').value || 0),
    supplier: $('pSupplier').value.trim(), location: $('pLocation').value.trim(),
    status: $('pStatus').value, notes: $('pNotes').value.trim()
  };
  if (original) {
    const old = getProduct(original);
    if (old && Number(old.qty) !== p.qty) {
      db.movements.unshift({ date: new Date().toISOString(), sku, product: p.name, type: 'ADJUST', qty: Math.abs(p.qty - Number(old.qty)), delta: p.qty - Number(old.qty), before: Number(old.qty), after: p.qty, reference: 'Product edit', notes: 'Quantity changed through product edit' });
    }
    const i = db.products.findIndex(x => x.sku.toLowerCase() === original.toLowerCase());
    if (i >= 0) db.products[i] = p;
    log('Product updated', sku, p.name);
  } else {
    db.products.push(p);
    log('Product added', sku, p.name);
  }
  saveDB();
  closeProductForm();
  renderAll();
  toast(original ? 'Product updated.' : 'Product added.');
});

async function deleteProduct(encoded) {
  const sku = decodeURIComponent(encoded), p = getProduct(sku);
  if (!p) return;
  if (!(await askConfirm('Delete product?', `Delete ${p.name} (${p.sku}) from product list? Existing movement history will remain.`, 'Delete', true))) return;
  db.products = db.products.filter(x => x.sku.toLowerCase() !== sku.toLowerCase());
  log('Product deleted', sku, p.name);
  saveDB();
  renderAll();
  toast(`Deleted ${p.sku}.`);
}

function fillSkuSelect() {
  const s = $('mvSku'), old = s.value, o = prodOpts();
  enhanceProdSelect(s);
  if (s._o !== o) { s.innerHTML = o; s._o = o; }
  if (getProduct(old)) s.value = old;
  if (s._syncPicker) s._syncPicker();
}

$('mvDate').value = today();
$('movementForm').addEventListener('submit', async e => {
  e.preventDefault();
  const sku = $('mvSku').value, p = getProduct(sku), type = $('mvType').value, qty = Number($('mvQty').value);
  if (!p) return notifyError('Choose a product first.');
  if (!Number.isInteger(qty) || qty < 1) return notifyError('Quantity must be a whole number greater than zero.');
  let delta = qty;
  if (type === 'SALE' || type === 'DAMAGE') delta = -qty;
  if (type === 'ADJUST') {
    const raw = await askPrompt('Manual adjustment', 'Enter quantity change. Positive to add, negative to remove (e.g. -3).', '', 'Delta quantity', '-3');
    if (raw === null) return;
    delta = Number(raw);
    if (!Number.isInteger(delta) || delta === 0) return notifyError('Enter a non-zero whole number.');
  }
  const before = Number(p.qty), after = before + delta;
  if (after < 0) return notifyError(`Not enough stock. Available: ${before}.`);
  p.qty = after;
  const movement = {
    date: new Date($('mvDate').value + 'T12:00:00').toISOString(),
    sku, product: p.name, type, qty: Math.abs(delta), delta, before, after,
    reference: $('mvReference').value.trim(), notes: $('mvNotes').value.trim()
  };
  db.movements.unshift(movement);
  log('Stock ' + type, sku, `${before} → ${after}; ${movement.notes || movement.reference || ''}`);
  saveDB();
  $('movementForm').reset();
  if ($('mvSku')._syncPicker) $('mvSku')._syncPicker();
  $('mvDate').value = today();
  $('mvQty').value = 1;
  renderAll();
  toast(`Stock updated. ${sku}: ${after}`);
});

function renderMovements() {
  const q = ($('movementSearch')?.value || '').toLowerCase();
  const ms = q ? db.movements.filter(m => [m.sku, m.product, m.type, m.reference, m.notes].join(' ').toLowerCase().includes(q)) : db.movements;
  $('movementsTable').innerHTML = tableOrEmpty(
    ['Date', 'SKU / Product', 'Type', 'Change', 'Before → After', 'Reference', 'Notes'],
    ms.slice(0, LIM.movements).map(m => `<tr><td>${esc(DF.format(new Date(m.date)))}</td><td><b>${esc(m.sku)}</b><br><span class="muted">${esc(m.product || '')}</span></td><td>${esc(m.type)}</td><td class="num ${Number(m.delta) < 0 ? 'danger-text' : 'ok-text'}">${Number(m.delta) > 0 ? '+' : ''}${Number(m.delta ?? m.qty)}</td><td class="num">${m.before ?? '—'} → ${m.after ?? '—'}</td><td>${esc(m.reference || '—')}</td><td>${esc(m.notes || '—')}</td></tr>`)
  ) + moreBtn('movements', ms.length, 'renderMovements()');
}

function renderReports() {
  const ps = db.products;
  let cost = 0, sales = 0, lowCount = 0;
  for (const p of ps) {
    const q = Number(p.qty || 0);
    cost += q * Number(p.cost || 0);
    sales += q * Number(p.price || 0);
    if (stockStatus(p) !== 'ok') lowCount++;
  }
  $('rCost').textContent = money(cost);
  $('rSales').textContent = money(sales);
  $('rLow').textContent = lowCount;
  $('rLog').textContent = db.activity.length;
  $('reportTable').innerHTML = tableOrEmpty(
    ['SKU', 'Product', 'Qty', 'Purchase cost', 'Stock cost value', 'Selling price', 'Potential sales value'],
    ps.slice(0, LIM.reports).map(p => `<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td class="num">${p.qty}</td><td class="num">${money(p.cost)}</td><td class="num">${money(Number(p.qty) * Number(p.cost))}</td><td class="num">${money(p.price)}</td><td class="num">${money(Number(p.qty) * Number(p.price))}</td></tr>`)
  ) + moreBtn('reports', ps.length, 'renderReports()');
}

function fillSettings() {
  $('storeName').value = db.settings.storeName || '';
  $('defaultMin').value = db.settings.defaultMin ?? 5;
  $('currency').value = db.settings.currency || 'INR';
  let d = null;
  try { d = JSON.parse(localStorage.getItem('stocksaathi_fd_settingsForm') || 'null'); } catch (e) {}
  if (d) for (const [id, v] of Object.entries(d)) { const el = $(id); if (el && !el.readOnly) el.value = v; }
}

$('settingsForm').addEventListener('submit', e => {
  e.preventDefault();
  db.settings = { nextChallan: db.settings.nextChallan, storeName: $('storeName').value.trim(), defaultMin: Number($('defaultMin').value || 0), currency: 'INR' };
  log('Settings updated', '', db.settings.storeName);
  saveDB();
  updateChromeBadges();
  toast('Settings saved.');
});

// CSV & Backup exports
function csvEscape(v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }
function downloadBlob(content, type, filename) {
  const blob = new Blob([content], { type }), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadBackup() { downloadBlob(JSON.stringify(db, null, 2), 'application/json', `genius-as-inventory-backup-${today()}.json`); }
function exportProductsCSV() {
  const cols = ['SKU', 'Product Name', 'Category', 'Variant', 'Quantity', 'Minimum Stock', 'Purchase Price', 'Selling Price', 'Supplier', 'Location', 'Status', 'Notes'];
  const rows = db.products.map(p => [p.sku, p.name, p.category, p.variant, p.qty, p.min, p.cost, p.price, p.supplier, p.location, p.status, p.notes]);
  downloadBlob('\ufeff' + [cols, ...rows].map(r => r.map(csvEscape).join(',')).join('\r\n'), 'text/csv;charset=utf-8', `inventory-products-${today()}.csv`);
}
function exportReorderCSV() {
  const lowItems = db.products.filter(p => stockStatus(p) !== 'ok');
  if (!lowItems.length) return toast('Koi low-stock ya out-of-stock item nahi hai.');
  const cols = ['SKU', 'Item Code', 'Product Name', 'Current Qty', 'Min Stock', 'Status', 'Suggested Reorder Qty', 'Supplier', 'Purchase Cost'];
  const rows = lowItems.map(p => {
    const target = Math.max(Number(p.min || 5) * 2, Number(p.min || 5) + 5);
    const sug = Math.max(1, target - Number(p.qty || 0));
    return [p.sku, p.item_code || '', p.name, p.qty, p.min, stockStatus(p) === 'out' ? 'Out of stock' : 'Low stock', sug, p.supplier || '', p.cost || 0];
  });
  downloadBlob('\ufeff' + [cols, ...rows].map(r => r.map(csvEscape).join(',')).join('\r\n'), 'text/csv;charset=utf-8', `reorder-list-${today()}.csv`);
}
function exportMovementsCSV() {
  const cols = ['Date', 'SKU', 'Product', 'Type', 'Quantity Change', 'Before', 'After', 'Reference', 'Notes'];
  const rows = db.movements.map(m => [m.date, m.sku, m.product, m.type, m.delta ?? m.qty, m.before, m.after, m.reference, m.notes]);
  downloadBlob('\ufeff' + [cols, ...rows].map(r => r.map(csvEscape).join(',')).join('\r\n'), 'text/csv;charset=utf-8', `stock-movements-${today()}.csv`);
}
function exportActivityCSV() {
  const cols = ['Date', 'Action', 'SKU', 'Details'];
  const rows = db.activity.map(a => [a.date, a.action, a.sku, a.details]);
  downloadBlob('\ufeff' + [cols, ...rows].map(r => r.map(csvEscape).join(',')).join('\r\n'), 'text/csv;charset=utf-8', `inventory-activity-${today()}.csv`);
}
function downloadTemplate() {
  saveSheet([['action', 'item_code', 'sku', 'name', 'category', 'color', 'qty', 'unit', 'price', 'hsn', 'location', 'set_size'], ['add', 'ITM-001', 'CLIP-BLK-01', 'Claw Clip Black', 'Accessories', 'Black', 25, 'pcs', 99, '7117', 'Rack A', '12']], 'inventory-bulk-upload-template', 'Products');
}

// Product Bulk Upload
const aliases = { action: ['action'], item_code: ['item code', 'itemcode'], sku: ['sku'], name: ['name', 'product name'], category: ['category'], color: ['color', 'colour'], qty: ['qty', 'quantity'], unit: ['unit'], price: ['price'], hsn: ['hsn', 'hsn code'], location: ['location'], set_size: ['set size', 'setsize'] };
function normKey(k) { return String(k ?? '').toLowerCase().trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '); }

function rowToProduct(row) {
  const n = {};
  Object.keys(row).forEach(k => n[normKey(k)] = row[k]);
  const o = {};
  for (const [f, opts] of Object.entries(aliases)) {
    const key = Object.keys(n).find(k => opts.includes(k));
    o[f] = key !== undefined ? String(n[key] ?? '').trim() : '';
  }
  o.action = o.action.toLowerCase();
  o.sku = o.sku || o.item_code;
  o.errors = [];
  if (!['', 'add', 'update'].includes(o.action)) o.errors.push('action sirf add / update (ya khaali) ho sakta hai');
  if (!o.sku) o.errors.push('sku / item_code missing');
  o.hasQty = o.qty !== '';
  o.qtyN = o.hasQty ? Number(o.qty) : null;
  if (o.hasQty && (!Number.isFinite(o.qtyN) || o.qtyN < 0 || !Number.isInteger(o.qtyN))) o.errors.push('qty whole number ≥ 0 honi chahiye');
  o.hasPrice = o.price !== '';
  o.priceN = o.hasPrice ? Number(o.price) : null;
  if (o.hasPrice && (!Number.isFinite(o.priceN) || o.priceN < 0)) o.errors.push('price galat hai');
  const old = o.sku ? getProduct(o.sku) : null;
  if (o.action === 'add' && old) o.errors.push('sku already exists (action=add)');
  if (o.action === 'update' && o.sku && !old) o.errors.push('sku inventory me nahi hai (action=update)');
  if (!old && !o.name) o.errors.push('naye product ke liye name zaroori hai');
  return o;
}

$('bulkFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const rows = await readRowsFromFile(file);
    const hk = Object.keys(rows[0]).map(normKey);
    if (!hk.includes('sku') && !hk.includes('item code')) throw new Error('Column "sku" (ya "item_code") file me nahi mila.');
    pendingBulk = rows.map((r, i) => ({ ...rowToProduct(r), rowNo: i + 2 }));
    const seen = new Set();
    pendingBulk.forEach(p => {
      const k = p.sku.toLowerCase();
      if (k && seen.has(k)) p.errors.push('Duplicate SKU in uploaded file');
      if (k) seen.add(k);
    });
    renderBulkPreview();
  } catch (err) {
    notifyError('Upload error: ' + err.message);
  }
});

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else {
      if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field.replace(/\r$/, '')); if (row.some(x => x !== '')) rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  row.push(field.replace(/\r$/, ''));
  if (row.some(x => x !== '')) rows.push(row);
  if (!rows.length) return [];
  const headers = rows.shift().map(h => String(h).replace(/^\ufeff/, ''));
  return rows.map(r => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}

function renderBulkPreview() {
  const valid = pendingBulk.filter(p => !p.errors.length), invalid = pendingBulk.length - valid.length;
  $('bulkSummary').innerHTML = `<div class="mini-stats"><span>Rows read: <b>${pendingBulk.length}</b></span><span>Valid rows: <b>${valid.length}</b></span><span class="${invalid ? 'danger-text' : ''}">Rows with errors: <b>${invalid}</b></span></div>`;
  $('bulkPreview').innerHTML = tableOrEmpty(['Row', 'Action', 'SKU', 'Name', 'Qty', 'Result', 'Validation'], pendingBulk.slice(0, 300).map(p => `<tr><td>${p.rowNo}</td><td>${esc(p.action || 'auto')}</td><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td>${esc(p.qty)}</td><td>${getProduct(p.sku) ? 'Update existing' : 'Add new'}</td><td>${p.errors.length ? '<span class="pill out">' + esc(p.errors.join('; ')) + '</span>' : '<span class="pill ok">Ready</span>'}</td></tr>`));
  $('bulkActions').classList.toggle('hidden', !pendingBulk.length);
  $('importValidBtn').textContent = `Import ${valid.length} valid rows`;
  $('importValidBtn').disabled = !valid.length;
  if (pendingBulk.length > 300) $('bulkSummary').innerHTML += `<p class="hint">Showing first 300 rows in preview; all ${pendingBulk.length} rows will be validated.</p>`;
}

async function importBulk() {
  const valid = pendingBulk.filter(p => !p.errors.length);
  if (!valid.length) return notifyError('No valid rows to import.');
  const upd = valid.filter(p => getProduct(p.sku)).length;
  if (!(await askConfirm('Bulk import', `${valid.length} valid rows import karein?\n${valid.length - upd} naye products add honge, ${upd} existing products update honge.`, 'Import'))) return;
  valid.forEach(p => {
    const fl = {};
    if (p.item_code) fl.item_code = p.item_code;
    if (p.name) fl.name = p.name;
    if (p.category) fl.category = p.category;
    if (p.color) fl.variant = p.color;
    if (p.unit) fl.unit = p.unit;
    if (p.hsn) fl.hsn = p.hsn;
    if (p.location) fl.location = p.location;
    if (p.set_size) fl.set_size = p.set_size;
    if (p.hasPrice) fl.price = p.priceN;
    const old = getProduct(p.sku);
    if (old) {
      if (p.hasQty && Number(old.qty) !== p.qtyN) {
        db.movements.unshift({ date: new Date().toISOString(), sku: old.sku, product: old.name, type: 'BULK_UPDATE', qty: Math.abs(p.qtyN - old.qty), delta: p.qtyN - old.qty, before: Number(old.qty), after: p.qtyN, reference: 'Bulk upload', notes: 'Quantity set from imported file' });
        fl.qty = p.qtyN;
      }
      Object.assign(old, fl);
      log('Bulk product updated', p.sku, old.name);
    } else {
      const np = { sku: p.sku, name: p.name, category: '', variant: '', size: '', item_code: '', unit: '', hsn: '', set_size: '', qty: p.hasQty ? p.qtyN : 0, min: Number(db.settings.defaultMin || 5), cost: 0, price: 0, supplier: '', location: '', status: 'Active', notes: '', ...fl };
      db.products.push(np);
      skuMap.set(np.sku.toLowerCase(), np);
      log('Bulk product added', p.sku, p.name);
    }
  });
  saveDB();
  pendingBulk = [];
  $('bulkFile').value = '';
  $('bulkPreview').innerHTML = '';
  $('bulkSummary').innerHTML = '<div class="notice">Import complete. Products aur stock save ho gaye.</div>';
  $('bulkActions').classList.add('hidden');
  renderAll();
  toast(`${valid.length} rows imported.`);
}

function clearBulk() {
  pendingBulk = [];
  $('bulkFile').value = '';
  $('bulkPreview').innerHTML = '';
  $('bulkSummary').innerHTML = '';
  $('bulkActions').classList.add('hidden');
}

$('restoreFile').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const x = JSON.parse(await f.text());
    if (!x || !Array.isArray(x.products) || !Array.isArray(x.movements) || !Array.isArray(x.activity)) {
      throw new Error('This does not look like a valid Genius A.S Inventory full backup.');
    }
    if (!(await askConfirm('Restore backup?', `Restore backup containing ${x.products.length} products? This will replace the current data.`, 'Restore', true))) return;
    db = {
      products: x.products,
      challans: Array.isArray(x.challans) ? x.challans : [],
      recs: (() => {
        const o = { sales: [], audit: [], sofa: [], amazon: [], china: [] };
        Object.entries(x.recs || {}).forEach(([k, a]) => { o[k] = (a || []).map(({ id, ...r }) => r); });
        return o;
      })(),
      movements: x.movements.map(({ id, ...m }) => m),
      activity: x.activity.map(({ id, ...a }) => a),
      settings: x.settings || { storeName: '', currency: 'INR', defaultMin: 5 },
      updatedAt: x.updatedAt || null
    };
    saveDB();
    renderAll();
    toast('Backup restored successfully.');
  } catch (err) {
    notifyError('Restore failed: ' + err.message);
  } finally {
    e.target.value = '';
  }
});

async function resetAll() {
  if (!(await askConfirm('Delete all data?', 'Delete ALL products, movements, activity and settings? This cannot be undone without a backup.', 'Continue', true))) return;
  if (!(await askConfirm('Final confirmation', 'Permanently delete all inventory data?', 'Delete Everything', true))) return;
  db = { products: [], challans: [], recs: { sales: [], audit: [], sofa: [], amazon: [], china: [] }, movements: [], activity: [], settings: { storeName: '', currency: 'INR', defaultMin: 5, nextChallan: 101 }, updatedAt: null };
  saveDB();
  renderAll();
  showTab('dashboard');
  toast('All data cleared.');
}

// Keyboard shortcuts: Ctrl+K for Global Search, '/' for Tab Search
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('globalSearch').focus();
    $('globalSearch').select();
    return;
  }
  if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    const searchMap = { products: 'productSearch', movements: 'movementSearch', challans: 'challanSearch' };
    const id = searchMap[curTab] || (MODS[curTab] ? 'mq_' + curTab : null);
    if (id && $(id)) { e.preventDefault(); $(id).focus(); }
  }
});

$('todayLabel').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
boot();
