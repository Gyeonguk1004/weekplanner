// 위크플래너 — Firebase(로그인 + Firestore) 버전
// 데이터 위치
//   첫 플래너(id "main"):   weekplanner/{uid}/days/{YYYY-MM-DD}
//   추가한 플래너:          weekplanner/{uid}/planners/{플래너 id}/days/{YYYY-MM-DD}
//   플래너 목록(이름·순서): weekplanner/{uid}/meta/planners  →  { list: [{id, name}] }
//   하루 문서: { date, items: [{id, text, done, sub?, group?, src?}] }
//   기간 일정:  (플래너 위치)/spans/{id}  →  { text, start, end, color }   (첫 플래너는 weekplanner/{uid}/spans)
import { firebaseConfig } from './firebase-config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';

const $ = (s, r = document) => r.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const DOW = ['월', '화', '수', '목', '금', '토', '일'];
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const TOUCH = matchMedia('(hover: none)').matches;
const WIDE = matchMedia('(min-width: 880px)');
const PLUS = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const XICON = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const SUBICON = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 3v5.5A1.5 1.5 0 0 0 5.5 10H12M9.5 7.5 12 10l-2.5 2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const COPYICON = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.25" y="5.25" width="8.25" height="8.25" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M10.6 3.2A1.6 1.6 0 0 0 9.1 2.1H4.1A1.6 1.6 0 0 0 2.5 3.7v5c0 .75.5 1.38 1.2 1.55" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const MOREICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/></svg>';

/* ---------- dates (local time) ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const mondayOf = d => addDays(d, -((d.getDay() + 6) % 7));
const firstOfMonth = d => new Date(d.getFullYear(), d.getMonth(), 1);
const dayName = d => DOW[(d.getDay() + 6) % 7];
const todayStr = () => ymd(new Date());
const short = ds => { const d = parse(ds); return `${d.getMonth() + 1}.${d.getDate()}`; };
const weekLabel = mon => { const thu = addDays(mon, 3); return `${thu.getMonth() + 1}월 ${Math.ceil(thu.getDate() / 7)}주차`; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- screens ---------- */
const screens = { boot: $('#boot'), setup: $('#setup'), login: $('#login'), app: $('#app') };
function show(name) { for (const k in screens) screens[k].hidden = k !== name; }

/* ---------- state ---------- */
const state = { view: 'week', anchor: mondayOf(new Date()), mode: 'loading', readonly: false, error: false, errorText: '', subEdit: null };
{
  let v = location.hash === '#month' ? 'month' : location.hash === '#week' ? 'week' : null;
  if (!v) { try { v = localStorage.getItem('wp.view'); } catch (e) {} }
  if (v === 'month') { state.view = 'month'; state.anchor = firstOfMonth(new Date()); }
}

const store = new Map();            // 'YYYY-MM-DD' -> items (stored order)
const dirty = new Set();            // changed locally, not yet sent to Firestore
const settling = new Set();         // just checked: stays in place a moment so the strike-through shows, then sinks
const justCopied = new Map();       // new copy id -> time, so its arrow draws in once
let pending = 0;                    // writes sent but not yet confirmed by the server
let focusG = null;                  // copy chain under the pointer
let F = null, auth = null, db = null, col = null, currentUid = null;

// planners
const MAX_PLANNERS = 5, NAME_MAX = 20;
const DEFAULT_PLANNERS = () => [{ id: 'main', name: '내 플래너' }];
const RULES_MSG = '플래너를 여러 개 쓰려면 Firestore 규칙을 한 번 바꿔야 해요. README의 "규칙 바꾸기"를 확인해 주세요.';
let planners = DEFAULT_PLANNERS(), activePid = null, metaUnsub = null, metaBlocked = false;
let unsub = null, sub = null, loadedRange = null, loadFallback = 0, flushTimer = 0;

// period events (기간 일정) of the planner on screen: id -> { id, text, start, end, color }
const spans = new Map();
const SPAN_COLORS = 5, SPAN_MAX = 100, PITCH = 25;   // PITCH: one bar row (22px bar + 3px gap)
const SPAN_RULES_MSG = '기간 일정을 쓰려면 Firestore 규칙을 한 번 바꿔야 해요. README의 "규칙 바꾸기"를 확인해 주세요.';
let spanCol = null, spanUnsub = null, spansBlocked = false;
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && ymd(parse(s)) === s;
function cleanSpan(id, d) {
  if (!d || typeof d.text !== 'string' || !isDate(d.start) || !isDate(d.end)) return null;
  const text = d.text.trim().slice(0, SPAN_MAX);
  if (!text) return null;
  const [start, end] = d.start <= d.end ? [d.start, d.end] : [d.end, d.start];
  const color = Number.isInteger(d.color) && d.color >= 0 && d.color < SPAN_COLORS ? d.color : 0;
  return { id, text, start, end, color };
}
const rangeLabel = s => s.start === s.end ? short(s.start) : `${short(s.start)}–${short(s.end)}`;

// src: id of the add-link a task came from, so tapping the same link twice doesn't add it twice
const pack = it => { const o = { id: it.id, text: it.text, done: !!it.done }; if (it.sub) o.sub = true; if (it.group) o.group = it.group; if (it.src) o.src = it.src; return o; };
const clean = items => Array.isArray(items)
  ? items.filter(it => it && typeof it.id === 'string' && typeof it.text === 'string')
      .map(it => pack({ id: it.id.slice(0, 40), text: it.text.slice(0, 300), done: it.done, sub: !!it.sub, group: typeof it.group === 'string' ? it.group.slice(0, 40) : '', src: typeof it.src === 'string' ? it.src.slice(0, 24) : '' }))
  : [];
const blockEnd = (items, i) => { let j = i + 1; if (!items[i].sub) while (j < items.length && items[j].sub) j++; return j; };

// Display order: open tasks first, then completed ones. A task moves with its sub-tasks;
// a sub-task being done never moves anything.
function displayOrder(items) {
  const open = [], closed = [];
  for (let i = 0; i < items.length;) {
    const end = blockEnd(items, i), head = items[i];
    const done = !head.sub && head.done && !settling.has(head.id);
    (done ? closed : open).push(...items.slice(i, end));
    i = end;
  }
  return { list: open.concat(closed), doneFrom: open.length };
}

// The inbox (할 일 상자): undated tasks of the planner, kept in store under this key and saved
// as one more document of the days collection (days/inbox, date "inbox"), so the rules stay as they are.
const INBOX = 'inbox';
let inboxLoaded = false, inboxUnsub = null;
const isLoaded = ds => ds === INBOX
  ? state.mode === 'db' && inboxLoaded
  : state.mode === 'db' && !!loadedRange && ds >= loadedRange.a && ds <= loadedRange.b;
const canEdit = ds => isLoaded(ds) && !state.readonly;

/* ---------- Firestore sync ---------- */
function span() {
  if (state.view === 'week') return [ymd(addDays(state.anchor, -7)), ymd(addDays(state.anchor, 13))];
  const a = state.anchor;
  const lastNext = new Date(a.getFullYear(), a.getMonth() + 2, 0);
  return [ymd(mondayOf(addMonths(a, -1))), ymd(addDays(mondayOf(lastNext), 6))];
}

function stopSub() {
  if (unsub) { try { unsub(); } catch (e) {} }
  if (spanUnsub) { try { spanUnsub(); } catch (e) {} }
  unsub = null; spanUnsub = null; sub = null; loadedRange = null;
  clearTimeout(loadFallback);
}

// The inbox document of the planner on screen, followed live.
function watchInbox() {
  if (inboxUnsub) { try { inboxUnsub(); } catch (e) {} }
  inboxUnsub = null; inboxLoaded = false;
  if (!col) return;
  const myCol = col;
  const fallback = setTimeout(() => { if (col === myCol && !inboxLoaded) { inboxLoaded = true; render(); } }, 5000);
  try {
    inboxUnsub = F.onSnapshot(F.doc(col, INBOX), { includeMetadataChanges: true }, snap => {
      if (col !== myCol) return;
      if (!dirty.has(INBOX)) store.set(INBOX, clean(snap.exists() ? (snap.data() || {}).items : []));
      if (!snap.metadata.fromCache && !inboxLoaded) { inboxLoaded = true; clearTimeout(fallback); }
      render();
    }, err => {
      if (col !== myCol) return;
      inboxUnsub = null;
      if (!(err && err.code === 'permission-denied')) setTimeout(() => { if (col === myCol && !inboxUnsub) watchInbox(); }, 3000);
    });
  } catch (e) { /* inbox stays empty */ }
}
function stopInbox() {
  if (inboxUnsub) { try { inboxUnsub(); } catch (e) {} }
  inboxUnsub = null; inboxLoaded = false;
}

// Period events that reach into the loaded weeks (end on or after the first loaded day).
function watchSpans(A, B, mine) {
  if (!spanCol) return;
  try {
    spanUnsub = F.onSnapshot(F.query(spanCol, F.where('end', '>=', A)), snap => {
      if (sub !== mine) return;
      spans.clear();
      snap.docs.forEach(d => { const s = cleanSpan(d.id, d.data()); if (s && s.start <= B) spans.set(s.id, s); });
      spansBlocked = false;
      render();
    }, err => {
      if (sub !== mine) return;
      spanUnsub = null;
      // old rules: the rest of the planner keeps working, period events stay off
      if (err && err.code === 'permission-denied') { spansBlocked = true; spans.clear(); render(); return; }
      setTimeout(() => { if (sub === mine && !spanUnsub) watchSpans(A, B, mine); }, 3000);
    });
  } catch (e) { /* query not possible: period events stay off */ }
}

function ensureSub() {
  if (state.mode !== 'db' || !col) return;
  const [a, b] = span();
  if (sub && a >= sub.a && b <= sub.b) return;
  const A = ymd(addDays(parse(a), -42)), B = ymd(addDays(parse(b), 42));
  stopSub();
  const mine = { a: A, b: B };
  sub = mine;
  // Offline with only a local cache: allow editing after a short wait.
  loadFallback = setTimeout(() => { if (sub === mine && !loadedRange) { loadedRange = mine; render(); } }, 5000);
  const q = F.query(col, F.where('date', '>=', A), F.where('date', '<=', B));
  unsub = F.onSnapshot(q, { includeMetadataChanges: true }, snap => {
    if (sub !== mine) return;
    const seen = new Set();
    snap.docs.forEach(d => {
      const data = d.data() || {};
      const ds = typeof data.date === 'string' ? data.date : d.id;
      seen.add(ds);
      if (dirty.has(ds)) return;
      store.set(ds, clean(data.items));
    });
    for (const k of [...store.keys()]) {
      if (k >= A && k <= B && !seen.has(k) && !dirty.has(k)) store.delete(k);
    }
    if (!snap.metadata.fromCache && !loadedRange) loadedRange = mine;
    if (state.readonly && state.errorText.startsWith('권한')) { state.readonly = false; state.error = false; }
    render();
  }, err => {
    if (sub !== mine) return;
    sub = null; unsub = null;
    if (err && err.code === 'permission-denied') {
      state.readonly = true; state.error = true; state.errorText = '권한이 없어요 · 보안 규칙을 확인해 주세요';
      toast('Firestore 보안 규칙 때문에 할 일을 불러오지 못했어요. README의 규칙 단계를 확인해 주세요.');
      render();
      return;
    }
    setTimeout(ensureSub, 3000);
  });
  watchSpans(A, B, mine);
}

function touch(ds) {
  dirty.add(ds);
  clearTimeout(flushTimer); flushTimer = setTimeout(flush, 250);
  render();
}

function flush() {
  clearTimeout(flushTimer);
  if (!col) return;
  const list = [...dirty]; dirty.clear();
  for (const ds of list) {
    pending++;
    writeDay(ds)
      .then(() => { if (state.error && !state.readonly) { state.error = false; state.errorText = ''; } }, e => onWriteError(e, ds))
      .finally(() => { pending--; setSync(); });
  }
  setSync();
}

function writeDay(ds) {
  const items = store.get(ds) || [];
  const ref = F.doc(col, ds);
  return items.length ? F.setDoc(ref, { date: ds, items: items.map(pack) }) : F.deleteDoc(ref);
}

function onWriteError(e, ds) {
  const code = e && e.code;
  state.error = true;
  if (code === 'permission-denied') {
    state.readonly = true;
    state.errorText = '권한이 없어요 · 보안 규칙을 확인해 주세요';
    toast('저장할 권한이 없어요. README의 Firestore 규칙 단계를 확인해 주세요.');
  } else if (code === 'resource-exhausted') {
    state.errorText = '오늘 저장 한도를 넘었어요';
    toast('Firebase 무료 사용량을 넘어서 저장하지 못했어요. 내일 다시 저장돼요.');
  } else {
    state.errorText = '저장하지 못했어요 · 다시 시도할게요';
    dirty.add(ds);
    setTimeout(() => { if (dirty.size && !state.readonly) flush(); }, 6000);
  }
  render();
}

function setSync() {
  const el = $('#sync');
  let s = 'synced', t = '모든 기기에 저장됨';
  if (state.mode !== 'db') { s = 'loading'; t = '불러오는 중'; }
  else if (state.error) { s = 'error'; t = state.errorText || '저장하지 못했어요'; }
  else if (!navigator.onLine) { s = 'offline'; t = (dirty.size || pending) ? '오프라인 · 연결되면 저장돼요' : '오프라인'; }
  else if (dirty.size || pending) { s = 'saving'; t = '저장 중'; }
  else if (!loadedRange) { s = 'loading'; t = '불러오는 중'; }
  el.dataset.state = s; el.lastElementChild.textContent = t;
}
window.addEventListener('online', setSync);
window.addEventListener('offline', setSync);

/* ---------- edits ---------- */
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function addItem(ds, raw) {
  const asSub = /^\s/.test(raw);
  const text = raw.trim().slice(0, 300);
  if (!text || !canEdit(ds)) return false;
  const items = store.get(ds) || [];
  if (asSub) {
    // "바로 위 할 일" = the last task shown above the input
    const { list } = displayOrder(items);
    for (let k = list.length - 1; k >= 0; k--) if (!list[k].sub) return addSub(ds, list[k].id, text);
  }
  store.set(ds, [...items, { id: newId(), text, done: false }]);
  touch(ds); return true;
}
function addSub(ds, parentId, raw) {
  const text = raw.trim().slice(0, 300);
  if (!text || !canEdit(ds)) return false;
  const items = [...(store.get(ds) || [])];
  const i = items.findIndex(x => x.id === parentId);
  if (i < 0) return false;
  items.splice(blockEnd(items, i), 0, { id: newId(), text, done: false, sub: true });
  store.set(ds, items); touch(ds); return true;
}
function toggleItem(ds, id, done) {
  if (!canEdit(ds)) return;
  const items = (store.get(ds) || []).map(x => ({ ...x }));
  const i = items.findIndex(x => x.id === id);
  if (i < 0) return;
  items[i].done = done;
  if (!items[i].sub) {
    for (let j = i + 1; j < items.length && items[j].sub; j++) items[j].done = done;
    if (done) {
      settling.add(id);
      setTimeout(() => { if (settling.delete(id)) render(); }, 450);
    } else settling.delete(id);
  }
  store.set(ds, items); touch(ds);
}
function removeItem(ds, id) {
  if (!canEdit(ds)) return;
  const items = store.get(ds) || [];
  const i = items.findIndex(x => x.id === id);
  if (i < 0) return;
  const end = blockEnd(items, i), gone = items.slice(i, end);
  if (state.subEdit && state.subEdit.parent === id) state.subEdit = null;
  store.set(ds, [...items.slice(0, i), ...items.slice(end)]);
  touch(ds);
  toast(gone.length > 1 ? `할 일과 세부 업무 ${gone.length - 1}개를 지웠어요` : '할 일을 지웠어요', '되돌리기', () => {
    const cur = [...(store.get(ds) || [])];
    if (cur.some(x => x.id === id)) return;
    let at = Math.min(i, cur.length);
    if (!gone[0].sub) while (at < cur.length && cur[at].sub) at++;
    cur.splice(at, 0, ...gone);
    store.set(ds, cur); touch(ds);
  });
}
// index: stored position to insert before, or -1 for "after the open tasks" (which is the end)
function copyItem(src, id, dst, index, force) {
  if (!canEdit(src) || (!force && !canEdit(dst))) return;
  const sItems = (store.get(src) || []).map(x => ({ ...x }));
  const i = sItems.findIndex(x => x.id === id);
  if (i < 0) return;
  const block = sItems.slice(i, blockEnd(sItems, i));
  const hadGroup = !!sItems[i].group;
  const group = sItems[i].group || newId();
  sItems[i].group = group;
  const copies = block.map((x, k) => k === 0 ? { id: newId(), text: x.text, done: false, group } : { id: newId(), text: x.text, done: false, sub: true });
  const dItems = src === dst ? sItems : (store.get(dst) || []).map(x => ({ ...x }));
  let at = index < 0 ? dItems.length : Math.min(index, dItems.length);
  while (at < dItems.length && dItems[at].sub) at++;
  dItems.splice(at, 0, ...copies);
  store.set(src, sItems);
  if (src !== dst) store.set(dst, dItems);
  const cid = copies[0].id;
  justCopied.set(cid, performance.now());
  setTimeout(() => justCopied.delete(cid), 1500);
  if (src !== dst && !hadGroup) touch(src);
  touch(dst);
  const d = parse(dst);
  toast(`${d.getMonth() + 1}월 ${d.getDate()}일(${dayName(d)})로 복사했어요`, '되돌리기', () => {
    const ids = new Set(copies.map(c => c.id));
    store.set(dst, (store.get(dst) || []).filter(x => !ids.has(x.id)));
    if (!hadGroup) store.set(src, (store.get(src) || []).map(x => { if (x.id !== id) return x; const y = { ...x }; delete y.group; return y; }));
    if (src !== dst && !hadGroup) touch(src);
    touch(dst);
  });
}
// Copy to any date. A date outside the loaded weeks is read first so nothing there is overwritten.
// "할 일 상자로" / "12월 11일(금)으로"
const ro = word => {
  const c = word.charCodeAt(word.length - 1);
  if (c < 0xAC00 || c > 0xD7A3) return '로';
  const jong = (c - 0xAC00) % 28;
  return jong === 0 || jong === 8 ? '로' : '으로';
};
const placeLabel = ds => {
  if (ds === INBOX) return '할 일 상자로';
  const d = parse(ds), dn = dayName(d);
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${dn})${ro(dn)}`;
};
const placeName = ds => ds === INBOX ? '할 일 상자' : (() => { const d = parse(ds); return `${d.getMonth() + 1}월 ${d.getDate()}일(${dayName(d)})`; })();

// Move or copy a task (with its sub-tasks) between the inbox and the days.
// Unlike copying between days, this keeps no copy chain, so no arrows are drawn.
function transfer(src, id, dst, index, mode, force) {
  if (src === dst || !canEdit(src) || (!force && !canEdit(dst))) return false;
  const sItems = [...(store.get(src) || [])];
  const i = sItems.findIndex(x => x.id === id);
  if (i < 0) return false;
  const end = blockEnd(sItems, i), block = sItems.slice(i, end);
  const moved = block.map((x, k) => {
    const y = { id: mode === 'move' ? x.id : newId(), text: x.text, done: mode === 'move' ? !!x.done : false };
    if (k > 0 && x.sub) y.sub = true;
    return y;
  });
  const dItems = [...(store.get(dst) || [])];
  let at = index < 0 ? dItems.length : Math.min(index, dItems.length);
  while (at < dItems.length && dItems[at].sub) at++;
  dItems.splice(at, 0, ...moved);
  if (mode === 'move') {
    sItems.splice(i, end - i);
    store.set(src, sItems);
    if (state.subEdit && block.some(x => x.id === state.subEdit.parent)) state.subEdit = null;
    touch(src);
  }
  store.set(dst, dItems);
  touch(dst);
  const ids = new Set(moved.map(x => x.id));
  toast(mode === 'move' ? `${placeLabel(dst)} 옮겼어요` : `${placeName(dst)}에 복사했어요`, '되돌리기', () => {
    store.set(dst, (store.get(dst) || []).filter(x => !ids.has(x.id)));
    touch(dst);
    if (mode === 'move') {
      const cur = [...(store.get(src) || [])];
      let at2 = Math.min(i, cur.length);
      if (!block[0].sub) while (at2 < cur.length && cur[at2].sub) at2++;
      cur.splice(at2, 0, ...block);
      store.set(src, cur);
      touch(src);
    }
  });
  return true;
}
// The same, to any date: a date outside the loaded weeks is read first so nothing there is lost.
async function sendTo(src, id, dst, mode) {
  if (!canEdit(src)) return;
  if (!canEdit(dst)) {
    if (state.readonly) return;
    try {
      const snap = await F.getDoc(F.doc(col, dst));
      if (!dirty.has(dst)) store.set(dst, clean(snap.exists() ? (snap.data() || {}).items : []));
    } catch (e) {
      toast('그 날짜의 할 일을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
      return;
    }
  }
  transfer(src, id, dst, -1, mode, true);
}

async function copyTo(src, id, dst) {
  if (!canEdit(src)) return;
  if (!canEdit(dst)) {
    if (state.readonly) return;
    try {
      const snap = await F.getDoc(F.doc(col, dst));
      if (!dirty.has(dst)) store.set(dst, clean(snap.exists() ? (snap.data() || {}).items : []));
    } catch (e) {
      toast('그 날짜의 할 일을 불러오지 못해서 복사하지 못했어요. 인터넷 연결을 확인해 주세요.');
      return;
    }
  }
  copyItem(src, id, dst, -1, true);
}

/* ---------- chains: a task and its copies, ordered earlier → later ---------- */
let chainPairs = [], chainNbr = new Map();
function computeChains() {
  const groups = new Map();
  for (const [ds, items] of store) items.forEach((it, idx) => {
    if (!it.group || ds === INBOX) return;
    let g = groups.get(it.group); if (!g) groups.set(it.group, g = []);
    g.push({ ds, idx, id: it.id });
  });
  chainPairs = []; chainNbr = new Map();
  const nb = id => { let o = chainNbr.get(id); if (!o) chainNbr.set(id, o = {}); return o; };
  groups.forEach((list, g) => {
    if (list.length < 2) return;
    list.sort((a, b) => a.ds < b.ds ? -1 : a.ds > b.ds ? 1 : a.idx - b.idx);
    for (let k = 0; k < list.length - 1; k++) {
      const a = list[k], b = list[k + 1];
      chainPairs.push([a.id, b.id, g]);
      nb(a.id).next = b.ds; nb(b.id).prev = a.ds;
    }
  });
}
const hasNext = id => { const n = chainNbr.get(id); return !!(n && n.next); };

/* ---------- rendering ---------- */
const vp = $('#viewport'), track = $('#track'), panes = [...track.children];
panes[0].inert = true; panes[2].inert = true;
const paneAnchor = k => state.view === 'week' ? addDays(state.anchor, 7 * k) : addMonths(state.anchor, k);

function buildWeek(p, interactive) {
  const wrap = document.createElement('div');
  wrap.className = 'week';
  for (let i = 0; i < 7; i++) {
    const sec = document.createElement('section');
    sec.className = 'day';
    sec.innerHTML = `<header class="dh"><span class="mo"></span><span class="dow"></span><span class="tdy">Today</span><span class="num"></span><span class="cnt"></span></header><div class="spans"></div><ul class="items"></ul><form class="add" autocomplete="off"><input type="text" maxlength="300" aria-label="할 일 추가" placeholder="할 일 추가"><button type="submit" aria-label="추가">${PLUS}</button></form>`;
    if (interactive) { const inp = sec.querySelector('input'); inp.id = 'add-' + i; inp.name = 'add-' + i; }
    wrap.appendChild(sec);
  }
  p.appendChild(wrap);
}

function makeItem(it, interactive) {
  const li = document.createElement('li');
  li.className = 'item'; li.dataset.id = it.id;
  const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'cb';
  const lab = document.createElement('label'); lab.className = 'text';
  lab.innerHTML = '<span class="t"></span><button type="button" class="lk lk-p"></button><button type="button" class="lk lk-n"></button>';
  if (interactive) { cb.id = 'cb-' + it.id; lab.htmlFor = cb.id; }
  const acts = document.createElement('span'); acts.className = 'acts';
  acts.innerHTML = `<button type="button" class="copyto" aria-label="다른 날로 복사" title="다른 날로 복사" aria-haspopup="menu">${COPYICON}</button>`
    + `<button type="button" class="subadd" aria-label="세부 업무 추가" title="세부 업무 추가">${SUBICON}</button>`
    + `<button type="button" class="del" title="지우기">${XICON}</button>`
    + `<button type="button" class="more" aria-label="더 보기" aria-haspopup="menu">${MOREICON}</button>`;
  li.append(cb, lab, acts);
  return li;
}

function makeSubForm() {
  const li = document.createElement('li');
  li.className = 'item sub subform'; li.dataset.id = '__sub';
  li.innerHTML = '<span class="cb-ph" aria-hidden="true"></span><form class="subform-f" autocomplete="off"><input type="text" id="sub-input" name="sub-input" maxlength="300" placeholder="세부 업무 적고 Enter" aria-label="세부 업무 추가"></form>';
  return li;
}

const setText = (el, s) => { if (el.textContent !== s) el.textContent = s; };

function setLink(btn, ds, arrow) {
  if (!ds) { setText(btn, ''); return; }
  setText(btn, arrow === 'next' ? `→ ${short(ds)}` : `← ${short(ds)}`);
  btn.dataset.date = ds;
  const d = parse(ds);
  btn.title = `${d.getMonth() + 1}월 ${d.getDate()}일(${dayName(d)})로 가기`;
}

function reconcile(ul, rows, interactive, ds, ws, we) {
  // FLIP: remember where each row was, so moved rows glide to their new place
  const flip = interactive && !REDUCED && ul.children.length > 0 && typeof Element.prototype.animate === 'function';
  const before = flip ? new Map() : null;
  if (flip) for (const li of ul.children) before.set(li.dataset.id, li.getBoundingClientRect().top);

  const old = new Map();
  for (const li of ul.children) old.set(li.dataset.id, li);
  let ref = ul.firstChild;
  const editable = interactive && canEdit(ds);
  for (const it of rows) {
    let li = old.get(it.id);
    if (li) old.delete(it.id); else li = it.form ? makeSubForm() : makeItem(it, interactive);
    li.classList.toggle('sunk', !!it.sunk);
    if (!it.form) {
      const t = li.querySelector('.t');
      if (t.textContent !== it.text) { t.textContent = it.text; li.querySelector('.del').setAttribute('aria-label', `‘${it.text}’ 지우기`); }
      const cb = li.querySelector('.cb');
      if (cb.checked !== it.done) cb.checked = it.done;
      cb.disabled = !editable;
      li.classList.toggle('sub', !!it.sub);
      li.classList.toggle('done', !!it.done);
      li.classList.toggle('moved', !!it.moved);
      li.dataset.g = it.group || '';
      const nb = chainNbr.get(it.id) || {};
      setLink(li.querySelector('.lk-p'), nb.prev && nb.prev < ws ? nb.prev : '', 'prev');
      setLink(li.querySelector('.lk-n'), nb.next && nb.next > we ? nb.next : '', 'next');
      li.querySelector('.acts').hidden = !editable;
      li.querySelector('.subadd').hidden = !!it.sub;
      const ct = li.querySelector('.copyto'), want = ds === INBOX ? '날짜로 옮기기' : '다른 날로 복사';
      if (ct.title !== want) { ct.title = want; ct.setAttribute('aria-label', want); }
    }
    if (li !== ref) ul.insertBefore(li, ref); else ref = ref.nextSibling;
  }
  old.forEach(li => li.remove());

  if (flip) {
    const anims = [];
    for (const li of ul.children) {
      const b = before.get(li.dataset.id);
      if (b == null) continue;
      const dy = b - li.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      anims.push(li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.75,.25,1)' }));
    }
    if (anims.length) Promise.all(anims.map(a => a.finished.catch(() => {}))).then(scheduleLinks);
  }
}

// Period events touching the week starting `mon`, each on a row ("lane") so overlapping events stack.
function weekSegs(mon) {
  const ws = ymd(mon), we = ymd(addDays(mon, 6));
  const idx = ds => Math.round((parse(ds) - mon) / 864e5);
  const list = [...spans.values()].filter(s => s.start <= we && s.end >= ws)
    .sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.end > b.end ? -1 : a.end < b.end ? 1 : a.text.localeCompare(b.text));
  const laneEnd = [], out = [];
  for (const s of list) {
    const i0 = Math.max(0, idx(s.start)), i1 = Math.min(6, idx(s.end));
    let lane = laneEnd.findIndex(e => e < i0);
    if (lane < 0) { lane = laneEnd.length; laneEnd.push(i1); } else laneEnd[lane] = i1;
    out.push({ s, i0, i1, lane, startsHere: s.start >= ws, endsHere: s.end <= we });
  }
  return out;
}

// The strip of period events at the top of a day: on a computer an empty band as tall as the
// rows used that day (the bars are drawn across days by drawSpans); on a phone, one chip per event.
function fillSpans(el, segs, i, wide) {
  const here = segs.filter(g => g.i0 <= i && i <= g.i1).sort((a, b) => a.lane - b.lane);
  if (wide) {
    const rows = here.length ? Math.max(...here.map(g => g.lane)) + 1 : 0;
    const h = rows ? `${rows * PITCH - 3}px` : '0px';
    if (el.firstChild) el.textContent = '';
    if (el.style.height !== h) el.style.height = h;
    el.classList.toggle('has', rows > 0);
    return;
  }
  el.style.height = '';
  el.classList.remove('has');
  const html = here.map(g => `<button type="button" class="schip c${g.s.color}${g.i0 < i || !g.startsHere ? ' open-l' : ''}" data-sid="${esc(g.s.id)}" aria-label="기간 일정 ${esc(g.s.text)}, ${rangeLabel(g.s)}"><b>${esc(g.s.text)}</b><em>${rangeLabel(g.s)}</em></button>`).join('');
  if (el.innerHTML !== html) el.innerHTML = html;
}

function fillWeek(p, mon, interactive) {
  const t = todayStr();
  const ws = ymd(mon), we = ymd(addDays(mon, 6));
  const spansMonths = mon.getMonth() !== addDays(mon, 6).getMonth();
  const segs = weekSegs(mon), wide = WIDE.matches;
  p.querySelectorAll('.day').forEach((sec, i) => {
    fillSpans($('.spans', sec), segs, i, wide);
    const d = addDays(mon, i), ds = ymd(d);
    sec.dataset.date = ds;
    sec.classList.toggle('today', ds === t);
    sec.classList.toggle('past', ds < t);
    sec.classList.toggle('sat', i === 5);
    sec.classList.toggle('sun', i === 6);
    sec.setAttribute('aria-label', `${d.getMonth() + 1}월 ${d.getDate()}일 ${DOW[i]}요일`);
    setText($('.mo', sec), spansMonths && (i === 0 || d.getDate() === 1) ? `${d.getMonth() + 1}월` : '');
    setText($('.dow', sec), DOW[i]);
    setText($('.num', sec), String(d.getDate()));
    const items = store.get(ds) || [];
    const done = items.filter(x => x.done).length;
    setText($('.cnt', sec), items.length ? `${done}/${items.length}` : '');
    const { list, doneFrom } = displayOrder(items);
    let parentMoved = false;
    const rows = list.map((it, k) => {
      const mv = hasNext(it.id);
      if (!it.sub) parentMoved = mv;
      return { ...it, moved: it.sub ? parentMoved || mv : mv, sunk: k >= doneFrom };
    });
    if (interactive && state.subEdit && state.subEdit.date === ds) {
      const pi = rows.findIndex(x => x.id === state.subEdit.parent);
      if (pi >= 0 && !rows[pi].sub && canEdit(ds)) rows.splice(blockEnd(rows, pi), 0, { id: '__sub', form: true, sunk: rows[pi].sunk });
      else state.subEdit = null;
    }
    reconcile($('.items', sec), rows, interactive, ds, ws, we);
    const ok = interactive && canEdit(ds);
    const inp = $('.add input', sec), btn = $('.add button', sec);
    inp.disabled = !ok; btn.disabled = !ok;
    inp.placeholder = state.readonly ? '읽기 전용' : (isLoaded(ds) ? '할 일 추가' : '불러오는 중…');
  });
}

function fillMonth(p, first, interactive) {
  const t = todayStr();
  const start = mondayOf(first);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const end = addDays(mondayOf(last), 6);
  const days = Math.round((end - start) / 864e5) + 1;
  let html = '<div class="mgrid">';
  let rowSegs = [], rowLanes = -1;
  for (let i = 0; i < days; i++) {
    const d = addDays(start, i), ds = ymd(d), w = i % 7;
    if (w === 0) {
      rowSegs = weekSegs(d);
      rowLanes = rowSegs.length ? Math.min(2, Math.max(...rowSegs.map(g => g.lane))) : -1;
    }
    // period events as strips across the week row; the name shows where the strip starts in the row
    let strips = '';
    for (let L = 0; L <= rowLanes; L++) {
      const g = rowSegs.find(x => x.lane === L && x.i0 <= w && w <= x.i1);
      if (!g) { strips += '<span class="mspan none"></span>'; continue; }
      const openL = w > g.i0 || !g.startsHere, openR = w < g.i1 || !g.endsHere;
      strips += `<span class="mspan c${g.s.color}${openL ? ' open-l' : ''}${openR ? ' open-r' : ''}">${w === g.i0 ? esc(g.s.text) : '&nbsp;'}</span>`;
    }
    const items = store.get(ds) || [];
    const tops = displayOrder(items).list.filter(x => !x.sub);
    const done = items.filter(x => x.done).length;
    const cls = ['mcell'];
    if (d.getMonth() !== first.getMonth()) cls.push('out');
    if (ds === t) cls.push('today');
    if (w === 5) cls.push('sat');
    if (w === 6) cls.push('sun');
    const lines = tops.slice(0, 3).map(it => `<span class="ml${it.done ? ' done' : ''}${hasNext(it.id) ? ' moved' : ''}">${esc(it.text)}</span>`).join('')
      + (tops.length > 3 ? `<span class="more-n">+${tops.length - 3}개</span>` : '');
    const dots = tops.slice(0, 6).map(it => {
      const c = [it.done ? 'on' : '', hasNext(it.id) ? 'mv' : ''].filter(Boolean).join(' ');
      return `<i${c ? ` class="${c}"` : ''}></i>`;
    }).join('');
    const label = `${d.getMonth() + 1}월 ${d.getDate()}일 ${DOW[w]}요일` + (items.length ? `, 할 일 ${items.length}개 중 ${done}개 완료` : '') + ', 주간 보기로 열기';
    html += `<button type="button" class="${cls.join(' ')}" data-date="${ds}" aria-label="${label}"${interactive ? '' : ' tabindex="-1"'}><span class="mnum">${d.getDate()}</span><span class="mspans">${strips}</span><span class="mlist">${lines}</span><span class="mdots">${dots}</span></button>`;
  }
  p.innerHTML = html + '</div>';
}

function renderPane(p, anchor, interactive) {
  if (p.dataset.kind !== state.view) {
    p.textContent = '';
    p.dataset.kind = state.view;
    if (state.view === 'week') buildWeek(p, interactive);
  }
  if (state.view === 'week') fillWeek(p, anchor, interactive);
  else fillMonth(p, anchor, interactive);
}

/* ---------- arrows ---------- */
// Orthogonal path with rounded corners through the given points.
function roundPath(pts, r) {
  const P = [];
  for (const p of pts) { const q = P[P.length - 1]; if (!q || Math.abs(q[0] - p[0]) > 0.3 || Math.abs(q[1] - p[1]) > 0.3) P.push(p); }
  for (let i = P.length - 2; i > 0; i--) {
    const [x0, y0] = P[i - 1], [x1, y1] = P[i], [x2, y2] = P[i + 1];
    const cross = (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1);
    const dot = (x1 - x0) * (x2 - x1) + (y1 - y0) * (y2 - y1);
    if (Math.abs(cross) < 0.5 && dot > 0) P.splice(i, 1);
  }
  if (P.length < 2) return '';
  const f = n => n.toFixed(1);
  let d = `M${f(P[0][0])} ${f(P[0][1])}`;
  for (let i = 1; i < P.length - 1; i++) {
    const [x0, y0] = P[i - 1], [x1, y1] = P[i], [x2, y2] = P[i + 1];
    const l1 = Math.hypot(x1 - x0, y1 - y0), l2 = Math.hypot(x2 - x1, y2 - y1);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const ax = x1 - (x1 - x0) / l1 * rr, ay = y1 - (y1 - y0) / l1 * rr;
    const bx = x1 + (x2 - x1) / l2 * rr, by = y1 + (y2 - y1) / l2 * rr;
    d += ` L${f(ax)} ${f(ay)} Q${f(x1)} ${f(y1)} ${f(bx)} ${f(by)}`;
  }
  const z = P[P.length - 1];
  return d + ` L${f(z[0])} ${f(z[1])}`;
}

// Arrows leave the earlier task, run through the gaps between days (or along the line under
// the day headings when they skip days), and arrive at the later task's checkbox.
function drawLinks(p, pi) {
  const wk = p.querySelector('.week');
  if (!wk) return;
  let svg = wk.querySelector(':scope > svg.links');
  if (!svg) { svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', 'links'); svg.setAttribute('aria-hidden', 'true'); wk.appendChild(svg); }
  if (!chainPairs.length) { if (svg.firstChild) svg.textContent = ''; svg.classList.remove('focus'); return; }
  const lis = new Map();
  wk.querySelectorAll('.item[data-id]').forEach(li => { if (!li.classList.contains('subform')) lis.set(li.dataset.id, li); });
  const base = wk.getBoundingClientRect();
  const ox = base.left + wk.clientLeft, oy = base.top + wk.clientTop;
  const wide = WIDE.matches, gap = 8;
  const cache = new Map();
  const geo = li => {
    let G = cache.get(li);
    if (G) return G;
    const day = li.closest('.day'), ul = li.parentElement;
    const cr = day.getBoundingClientRect(), ur = ul.getBoundingClientRect();
    const cb = li.querySelector('.cb').getBoundingClientRect(), dh = day.querySelector('.dh').getBoundingClientRect();
    const raw = cb.top + cb.height / 2, lo = ur.top + 6, hi = ur.bottom - 6;
    G = { day, L: cr.left - ox, R: cr.right - ox, cbx: cb.left - ox, y: Math.min(hi, Math.max(lo, raw)) - oy, off: raw < lo || raw > hi, rail: dh.bottom - oy };
    cache.set(li, G);
    return G;
  };
  const lanes = new Map();
  const lane = key => { const n = lanes.get(key) || 0; lanes.set(key, n + 1); return n; };
  const spread = n => [0, -2.5, 2.5][n % 3];
  const now = performance.now(), f = n => n.toFixed(1);
  let out = '', anyHl = false;
  for (const [a, b, g] of chainPairs) {
    const la = lis.get(a), lb = lis.get(b);
    if (!la || !lb) continue;
    const A = geo(la), B = geo(lb);
    const tip = B.cbx - 2, end = tip - 5;
    let pts, sx;
    if (wide && B.L > A.R - 1) {
      // later day is in a column to the right
      sx = A.R - 6;
      const g1 = A.R + gap / 2 + spread(lane('g' + Math.round(A.R)));
      const g2 = B.L - gap / 2 + spread(lane('g' + Math.round(B.L - gap)));
      if (B.L - A.R < gap * 2) pts = [[sx, A.y], [g1, A.y], [g1, B.y], [end, B.y]];
      else {
        const ry = A.rail + 4 + Math.min(lane('rail'), 2) * 3;
        pts = [[sx, A.y], [g1, A.y], [g1, ry], [g2, ry], [g2, B.y], [end, B.y]];
      }
    } else {
      // same column (phone, Sat → Sun, or the same day): a bracket on the left
      const k = Math.min(lane(wide ? 'c' + Math.round(A.L) : 'col'), 2);
      const bx = wide ? A.L - gap / 2 + spread(k) : Math.min(A.cbx, B.cbx) - 12 - k * 3;
      sx = A.cbx - 4;
      pts = [[sx, A.y], [bx, A.y], [bx, B.y], [end, B.y]];
    }
    const d = roundPath(pts, wide ? 6 : 5);
    if (!d) continue;
    const head = `M${f(tip - 6.5)} ${f(B.y - 4)} L${f(tip)} ${f(B.y)} L${f(tip - 6.5)} ${f(B.y + 4)} Z`;
    const t0 = justCopied.get(b);
    const isNew = !REDUCED && t0 != null && now - t0 < 900;
    const hl = !!focusG && g === focusG;
    if (hl) anyHl = true;
    out += `<g class="lnk${A.off || B.off ? ' off' : ''}${isNew ? ' new' : ''}${hl ? ' hl' : ''}" data-g="${esc(g)}"${isNew ? ` style="--d:${-Math.round(now - t0)}ms"` : ''}>`
      + `<path class="ln"${isNew ? ' pathLength="1"' : ''} d="${d}"/>`
      + `<circle class="dot" cx="${f(sx)}" cy="${f(A.y)}" r="2.5"/>`
      + `<path class="hd" d="${head}"/></g>`;
  }
  svg.innerHTML = out;
  svg.classList.toggle('focus', anyHl);
}
// Computer: each period event is one bar laid over the week, from its first day's card to its
// last, across the gaps between cards. Sunday sits under Saturday, so a bar reaching Sunday
// continues there as a second piece.
function drawSpans(p) {
  const wk = p.querySelector('.week');
  if (!wk) return;
  let layer = wk.querySelector(':scope > .spanlayer');
  if (!layer) { layer = document.createElement('div'); layer.className = 'spanlayer'; wk.appendChild(layer); }
  const days = [...wk.querySelectorAll(':scope > .day')];
  if (!WIDE.matches || !spans.size || days.length !== 7 || !days[0].dataset.date) { if (layer.firstChild) layer.textContent = ''; return; }
  const segs = weekSegs(parse(days[0].dataset.date));
  if (!segs.length) { if (layer.firstChild) layer.textContent = ''; return; }
  const base = wk.getBoundingClientRect();
  const ox = base.left + wk.clientLeft, oy = base.top + wk.clientTop;
  const R = days.map(d => ({ c: d.getBoundingClientRect(), s: d.querySelector('.spans').getBoundingClientRect() }));
  const f = n => n.toFixed(1);
  let html = '';
  for (const g of segs) {
    const runs = [];
    let run = [g.i0];
    for (let i = g.i0 + 1; i <= g.i1; i++) {
      if (Math.abs(R[i].s.top - R[i - 1].s.top) < 1 && R[i].c.left > R[i - 1].c.left) run.push(i);
      else { runs.push(run); run = [i]; }
    }
    runs.push(run);
    for (const r of runs) {
      const a = r[0], b = r[r.length - 1];
      const openL = a !== g.i0 || !g.startsHere, openR = b !== g.i1 || !g.endsHere;
      const left = R[a].c.left - ox + (openL ? -1 : 7);
      const right = R[b].c.right - ox + (openR ? 1 : -7);
      const top = R[a].s.top - oy + g.lane * PITCH;
      const w = right - left;
      html += `<button type="button" class="sbar c${g.s.color}${openL ? ' open-l' : ''}${openR ? ' open-r' : ''}" data-sid="${esc(g.s.id)}"`
        + ` style="left:${f(left)}px;top:${f(top)}px;width:${f(w)}px" title="${esc(g.s.text)} · ${rangeLabel(g.s)}" aria-label="기간 일정 ${esc(g.s.text)}, ${rangeLabel(g.s)}">`
        + `<b>${esc(g.s.text)}</b>${w > 150 ? `<em>${rangeLabel(g.s)}</em>` : ''}</button>`;
    }
  }
  if (layer.innerHTML !== html) layer.innerHTML = html;
}

let linksRaf = 0;
function scheduleLinks() {
  cancelAnimationFrame(linksRaf);
  linksRaf = requestAnimationFrame(() => panes.forEach((p, i) => { drawLinks(p, i); drawSpans(p); }));
}
function setFocus(g) {
  if (g === focusG) return;
  focusG = g;
  panes.forEach(p => {
    const svg = p.querySelector('svg.links');
    if (!svg) return;
    let any = false;
    svg.querySelectorAll('.lnk').forEach(el => { const on = !!g && el.dataset.g === g; el.classList.toggle('hl', on); if (on) any = true; });
    svg.classList.toggle('focus', any);
  });
}

function countRange(a, n) {
  let done = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const items = store.get(ymd(addDays(a, i))) || [];
    total += items.length; done += items.filter(x => x.done).length;
  }
  return [done, total];
}

const HINT_KEY = 'wp.hint5';
let hintClosed = false;
try { hintClosed = localStorage.getItem(HINT_KEY) === '1'; } catch (e) {}
if (TOUCH) {
  $('#tip-menu').textContent = '할 일 옆 ⋯ 버튼을 누르면 다음 날이나 다음 주로 넘길 수 있어요. 복사한 할 일끼리는 화살표로 이어져요.';
  $('#tip-copy').textContent = '할 일을 길게 누른 채 다른 요일로 끌어도 복사돼요. 화면 양쪽 끝으로 끌고 가면 지난주·다음 주로 넘어가요.';
  $('#tip-inbox').textContent = '날짜를 아직 정하지 않은 일은 위쪽 ‘할 일 상자’에 적어 두세요. 길게 누른 채 요일로 끌어다 놓으면 그날로 옮겨지고, ⋯ 버튼으로 오늘·내일로 보낼 수도 있어요.';
  $('#inbox-hint').textContent = '길게 누른 채 요일로 끌면 옮겨져요';
}

function renderHeader() {
  const now = new Date();
  let label, done, total, isNow;
  if (state.view === 'week') {
    const mon = state.anchor, sun = addDays(mon, 6);
    isNow = ymd(mon) === ymd(mondayOf(now));
    $('#title').textContent = weekLabel(mon);
    $('#eyebrow').textContent = `${mon.getFullYear()} · ${mon.getMonth() + 1}.${mon.getDate()} – ${sun.getMonth() + 1}.${sun.getDate()}`;
    $('#today').textContent = '이번 주';
    $('#prev').setAttribute('aria-label', '지난주');
    $('#next').setAttribute('aria-label', '다음 주');
    [done, total] = countRange(mon, 7);
    label = isNow ? '이번 주' : '이 주';
  } else {
    const f = state.anchor;
    const last = new Date(f.getFullYear(), f.getMonth() + 1, 0);
    isNow = f.getFullYear() === now.getFullYear() && f.getMonth() === now.getMonth();
    $('#title').textContent = `${f.getFullYear()}년 ${f.getMonth() + 1}월`;
    $('#eyebrow').textContent = `${f.getFullYear()} · ${f.getMonth() + 1}.1 – ${f.getMonth() + 1}.${last.getDate()}`;
    $('#today').textContent = '이번 달';
    $('#prev').setAttribute('aria-label', '지난달');
    $('#next').setAttribute('aria-label', '다음 달');
    [done, total] = countRange(f, last.getDate());
    label = isNow ? '이번 달' : '이 달';
  }
  $('#today').disabled = isNow;
  $('#ptext').textContent = total ? `${label} ${done} / ${total} 완료` : `${label} 할 일이 아직 없어요`;
  $('#pbar').style.width = total ? `${Math.round(done / total * 100)}%` : '0%';
  $('#v-week').setAttribute('aria-selected', String(state.view === 'week'));
  $('#v-month').setAttribute('aria-selected', String(state.view === 'month'));
  $('#dowRow').hidden = state.view !== 'month';
  $('#hint').hidden = hintClosed || state.view !== 'week' || state.readonly;
}

function fitHeight() { vp.style.height = panes[1].offsetHeight + 'px'; }

// On a computer the week fills exactly the space left under the header (and the tips box,
// when it is open), so every day stays inside the window at any window height.
function sizeWeek() {
  const root = document.documentElement;
  if (screens.app.hidden || !WIDE.matches || state.view !== 'week') { root.style.removeProperty('--week-h'); return; }
  const top = vp.getBoundingClientRect().top + scrollY;
  const h = Math.round(Math.min(980, Math.max(360, innerHeight - top - 2 - 16)));
  if (root.style.getPropertyValue('--week-h') !== `${h}px`) root.style.setProperty('--week-h', `${h}px`);
}

// The inbox above the week: the same rows as a day, without dates.
const inboxEl = $('#inbox');
let inboxOpen = true;
try { inboxOpen = localStorage.getItem('wp.inbox') !== '0'; } catch (e) {}
function fillInbox() {
  const items = store.get(INBOX) || [];
  const { list, doneFrom } = displayOrder(items);
  const rows = list.map((it, k) => ({ ...it, sunk: k >= doneFrom }));
  if (state.subEdit && state.subEdit.date === INBOX) {
    const pi = rows.findIndex(x => x.id === state.subEdit.parent);
    if (pi >= 0 && !rows[pi].sub && canEdit(INBOX)) rows.splice(blockEnd(rows, pi), 0, { id: '__sub', form: true, sunk: rows[pi].sunk });
    else state.subEdit = null;
  }
  fillInboxList(rows);
  const open = items.filter(x => !x.sub && !x.done).length;
  setText($('#inbox-cnt'), items.length ? String(open) : '');
  const ok = canEdit(INBOX);
  $('#add-inbox').disabled = !ok; $('#inbox-add-btn').disabled = !ok;
  $('#add-inbox').placeholder = state.readonly ? '읽기 전용' : ok ? '날짜 없이 할 일 적기' : '불러오는 중…';
  $('#inbox-empty').hidden = items.length > 0 || !ok;
  inboxEl.classList.toggle('closed', !inboxOpen);
  $('#inbox-toggle').setAttribute('aria-expanded', String(inboxOpen));
  $('#inbox-body').hidden = !inboxOpen;
}
// Each task and its sub-tasks sit in their own small list, so a column break never separates them.
function fillInboxList(rows) {
  const wrap = $('#inbox-list');
  const blocks = [];
  for (const r of rows) {
    if ((r.sub || r.form) && blocks.length) blocks[blocks.length - 1].rows.push(r);
    else blocks.push({ key: r.id, rows: [r] });
  }
  const old = new Map();
  for (const ul of wrap.children) old.set(ul.dataset.key, ul);
  let ref = wrap.firstChild;
  for (const bl of blocks) {
    let ul = old.get(bl.key);
    if (ul) old.delete(bl.key);
    else { ul = document.createElement('ul'); ul.className = 'blk'; ul.dataset.key = bl.key; }
    reconcile(ul, bl.rows, true, INBOX, '', '');
    ul.classList.toggle('sunk', !!bl.rows[0].sunk);
    if (ul !== ref) wrap.insertBefore(ul, ref); else ref = ref.nextSibling;
  }
  old.forEach(ul => ul.remove());
}
$('#inbox-toggle').addEventListener('click', () => {
  inboxOpen = !inboxOpen;
  try { localStorage.setItem('wp.inbox', inboxOpen ? '1' : '0'); } catch (e) {}
  if (!inboxOpen && state.subEdit && state.subEdit.date === INBOX) state.subEdit = null;
  render();
});

function render() {
  if (screens.app.hidden) return;
  computeChains();
  renderHeader();
  fillInbox();
  sizeWeek();
  panes.forEach((p, i) => renderPane(p, paneAnchor(i - 1), i === 1));
  fitHeight();
  scheduleLinks();
  setSync();
  if (menuFor && !menuFor.btn.isConnected) closeMenu(false);
}

if ('ResizeObserver' in window) new ResizeObserver(() => { fitHeight(); scheduleLinks(); }).observe(panes[1]);
window.addEventListener('resize', () => { sizeWeek(); scheduleLinks(); closeMenu(false); });
WIDE.addEventListener ? WIDE.addEventListener('change', () => render()) : WIDE.addListener(() => render());
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { sizeWeek(); fitHeight(); scheduleLinks(); });
// the header can change height (planner tabs, status line wrapping, tips box): keep the week fitted
if ('ResizeObserver' in window) {
  const ro = new ResizeObserver(() => sizeWeek());
  ['#planners', '.top', '.status', '#inbox'].forEach(s => ro.observe($(s)));
}
// a day's list scrolled: arrows follow, an open menu stays with its button
track.addEventListener('scroll', () => { scheduleLinks(); placeMenu(); }, true);
$('#inbox').addEventListener('scroll', () => placeMenu(), true);
window.addEventListener('scroll', () => placeMenu(), { passive: true });

/* ---------- navigation ---------- */
let animating = false;

function slide(dir, target, after) {
  if (animating) return;
  closeMenu(false);
  const next = target || paneAnchor(dir);
  if (target) renderPane(panes[dir > 0 ? 2 : 0], target, false);
  const finish = () => {
    state.anchor = next;
    if (state.subEdit) state.subEdit = null;
    track.style.transition = 'none';
    track.style.transform = 'translateX(-100%)';
    ensureSub();
    render();
    void track.offsetWidth;
    animating = false;
    if (cdrag && cdrag.active) placeEdges();
    if (after) after();
  };
  if (REDUCED) { finish(); return; }
  animating = true;
  track.style.transition = 'transform 320ms cubic-bezier(.22,.8,.24,1)';
  track.style.transform = `translateX(${dir > 0 ? '-200%' : '0%'})`;
  let fired = false;
  const fin = e => {
    if (e && e.target !== track) return;
    if (fired) return; fired = true;
    track.removeEventListener('transitionend', fin);
    finish();
  };
  track.addEventListener('transitionend', fin);
  setTimeout(() => fin(), 420);
}

function goToday() {
  const now = new Date();
  const target = state.view === 'week' ? mondayOf(now) : firstOfMonth(now);
  if (ymd(target) === ymd(state.anchor)) return;
  const dir = target > state.anchor ? 1 : -1;
  if (ymd(paneAnchor(dir)) === ymd(target)) slide(dir); else slide(dir, target);
}

function setView(v, anchor) {
  if (animating) return;
  closeMenu(false);
  const prevView = state.view;
  state.view = v;
  state.subEdit = null;
  if (anchor) state.anchor = anchor;
  else if (v !== prevView) {
    if (v === 'week') {
      const now = new Date(), f = state.anchor;
      state.anchor = (now.getFullYear() === f.getFullYear() && now.getMonth() === f.getMonth()) ? mondayOf(now) : mondayOf(f);
    } else {
      state.anchor = firstOfMonth(addDays(state.anchor, 3));
    }
  }
  try { localStorage.setItem('wp.view', v); } catch (e) {}
  try { history.replaceState(null, '', '#' + v); } catch (e) {}
  ensureSub();
  render();
}

function flashDay(ds) {
  requestAnimationFrame(() => {
    const sec = panes[1].querySelector(`.day[data-date="${ds}"]`);
    if (!sec) return;
    sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash');
    if (!WIDE.matches) sec.scrollIntoView({ block: 'center', behavior: REDUCED ? 'auto' : 'smooth' });
  });
}
function openDay(ds) { setView('week', mondayOf(parse(ds))); flashDay(ds); }
// Jump to a date's week; slide when it is the week next door.
function goToDate(ds) {
  const mon = mondayOf(parse(ds));
  const diff = Math.round((mon - state.anchor) / (7 * 864e5));
  if (state.view === 'week' && diff === 0) { flashDay(ds); return; }
  if (state.view === 'week' && Math.abs(diff) === 1) slide(diff, null, () => flashDay(ds));
  else openDay(ds);
}

$('#prev').addEventListener('click', () => slide(-1));
$('#next').addEventListener('click', () => slide(1));
$('#today').addEventListener('click', goToday);
$('#v-week').addEventListener('click', () => { if (state.view !== 'week') setView('week'); });
$('#v-month').addEventListener('click', () => { if (state.view !== 'month') setView('month'); });
$('#hint-close').addEventListener('click', () => {
  hintClosed = true; $('#hint').hidden = true;
  try { localStorage.setItem(HINT_KEY, '1'); } catch (e) {}
  sizeWeek();
});
window.addEventListener('hashchange', () => {
  if (takeAddFromHash()) { if (activePid) showPendingAdd(); return; }
  const v = location.hash === '#month' ? 'month' : location.hash === '#week' ? 'week' : null;
  if (v && v !== state.view) setView(v);
});

/* ---------- add tasks from a link ----------
   https://…/weekplanner/#add?date=2026-11-08&planner=직장&task=보고서 제출&sub=표 정리&task=메일 회신&id=abc123
   task starts a task, sub goes under the task before it, date defaults to today,
   planner is matched by name (otherwise the planner on screen), id stops a second tap from adding twice. */
let pendingAdd = null;
function parseAddLink(hash) {
  const m = /^#add(?:\?|&|$)(.*)$/.exec(hash || '');
  if (!m) return null;
  const q = new URLSearchParams(m[1]);
  const tasks = [], spanList = [];
  for (const [k, v] of q) {
    const text = String(v).trim().slice(0, 300);
    if (!text) continue;
    if (k === 'task' || k === 't') tasks.push({ text, subs: [] });
    else if ((k === 'sub' || k === 's') && tasks.length && tasks[tasks.length - 1].subs.length < 30) tasks[tasks.length - 1].subs.push(text);
    else if (k === 'span') spanList.push({ text: text.slice(0, SPAN_MAX) });
  }
  if (!tasks.length && !spanList.length) return null;
  const now = new Date();
  let date = (q.get('date') || q.get('d') || '').trim();
  if (date === 'tomorrow') date = ymd(addDays(now, 1));
  else if (!isDate(date)) date = ymd(now);
  // span=… runs from date to end
  let end = (q.get('end') || q.get('to') || '').trim();
  if (!isDate(end) || end < date) end = date;
  return {
    tasks: tasks.slice(0, 30), spans: spanList.slice(0, 10), end, date,
    planner: (q.get('planner') || q.get('p') || '').trim().slice(0, NAME_MAX),
    id: (q.get('id') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24),
  };
}
function takeAddFromHash() {
  const p = parseAddLink(location.hash);
  if (!p) return false;
  pendingAdd = p;
  try { sessionStorage.setItem('wp.pendingAdd', JSON.stringify(p)); } catch (e) {}
  // drop the link from the address bar so a reload doesn't bring the dialog back
  try { history.replaceState(null, '', location.pathname + location.search + '#' + state.view); } catch (e) {}
  return true;
}
function clearPendingAdd() {
  pendingAdd = null;
  try { sessionStorage.removeItem('wp.pendingAdd'); } catch (e) {}
}
if (!takeAddFromHash()) { try { const s = sessionStorage.getItem('wp.pendingAdd'); if (s) pendingAdd = JSON.parse(s); } catch (e) {} }

const adlg = $('#adlg');
let addForce = false;
function matchPlanner(name) {
  if (!name) return null;
  const n = name.toLowerCase().replace(/\s+/g, '');
  const norm = p => p.name.toLowerCase().replace(/\s+/g, '');
  return planners.find(p => p.name === name) || planners.find(p => norm(p) === n)
    || planners.find(p => norm(p).includes(n) || n.includes(norm(p))) || null;
}
function showPendingAdd() {
  const p = pendingAdd;
  if (!p || !activePid || adlg.open) return;
  closeMenu(false);
  if (dlg.open) dlg.close();
  const sel = $('#adlg-planner');
  sel.textContent = '';
  for (const pl of planners) { const o = document.createElement('option'); o.value = pl.id; o.textContent = pl.name; sel.appendChild(o); }
  const hit = matchPlanner(p.planner);
  sel.value = hit ? hit.id : activePid;
  $('#adlg-date').value = p.date;
  const list = $('#adlg-list');
  list.textContent = '';
  for (const sp of p.spans || []) {
    const li = document.createElement('li'); li.className = 'span';
    li.innerHTML = '<b class="c0"></b><em></em>';
    li.firstChild.textContent = sp.text;
    li.lastChild.textContent = `기간 일정 · ${rangeLabel({ start: p.date, end: p.end || p.date })}`;
    list.appendChild(li);
  }
  for (const t of p.tasks) {
    const li = document.createElement('li'); li.textContent = t.text; list.appendChild(li);
    for (const s of t.subs) { const sl = document.createElement('li'); sl.className = 'sub'; sl.textContent = s; list.appendChild(sl); }
  }
  $('#adlg-date-field').hidden = !p.tasks.length;   // events carry their own dates
  const warn = $('#adlg-warn');
  warn.hidden = !(p.planner && !hit);
  warn.textContent = p.planner && !hit ? `‘${p.planner}’ 플래너가 없어서 지금 보던 플래너를 골라 뒀어요. 바꿔도 돼요.` : '';
  addForce = false;
  const ok = $('#adlg-ok');
  ok.disabled = false; ok.textContent = '추가';
  if (typeof adlg.showModal === 'function') adlg.showModal(); else adlg.setAttribute('open', '');
  ok.focus();
}
async function applyAdd(pid, ds, p, force) {
  openPlanner(pid);
  const pspans = p.spans || [];
  const mon = mondayOf(parse(p.tasks.length ? ds : p.date));
  if (state.view !== 'week' || ymd(state.anchor) !== ymd(mon)) setView('week', mon);
  const added = [], spanIds = [];
  if (p.tasks.length) {
    let items;
    if (isLoaded(ds)) items = store.get(ds) || [];
    else {
      const snap = await F.getDoc(F.doc(col, ds));
      items = isLoaded(ds) ? (store.get(ds) || []) : clean(snap.exists() ? (snap.data() || {}).items : []);
    }
    if (!force && p.id && items.some(x => x.src === p.id)) return { dup: true };
    if (state.readonly) return { readonly: true };
    const next = [...items];
    for (const t of p.tasks) {
      const top = { id: newId(), text: t.text, done: false };
      if (p.id) top.src = p.id;
      next.push(top); added.push(top.id);
      for (const s of t.subs) { const it = { id: newId(), text: s, done: false, sub: true }; if (p.id) it.src = p.id; next.push(it); added.push(it.id); }
    }
    store.set(ds, next);
    touch(ds);
  }
  if (pspans.length && spansBlocked) return { added, spanBlocked: true };
  // a link's events get fixed ids, so opening the link again just rewrites the same events
  pspans.forEach((sp, k) => {
    const id = p.id ? `L${p.id}_${k}` : 's' + newId();
    const old = spans.get(id);
    const data = { text: sp.text, start: p.date, end: p.end || p.date, color: old ? old.color : pickColor() };
    spans.set(id, { id, ...data });
    saveSpan(id, data);
    spanIds.push(id);
  });
  if (spanIds.length) render();
  return { added, spanIds };
}
$('#adlg-form').addEventListener('submit', async e => {
  e.preventDefault();
  const p = pendingAdd;
  if (!p) { adlg.close(); return; }
  const ds = $('#adlg-date').value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) { $('#adlg-date').focus(); return; }
  const pid = $('#adlg-planner').value || activePid;
  const ok = $('#adlg-ok'), warn = $('#adlg-warn');
  ok.disabled = true; ok.textContent = '추가하는 중…';
  let r;
  try { r = await applyAdd(pid, ds, p, addForce); }
  catch (err) { r = { error: true }; }
  ok.disabled = false;
  if (r.spanBlocked && !p.tasks.length) {
    ok.textContent = '다시 시도';
    warn.textContent = SPAN_RULES_MSG; warn.hidden = false;
    return;
  }
  if (r.dup) {
    addForce = true; ok.textContent = '그래도 추가';
    warn.textContent = '이 링크의 할 일은 이미 그날에 들어가 있어요. 한 번 더 넣으려면 "그래도 추가"를 누르세요.'; warn.hidden = false;
    return;
  }
  if (r.readonly || r.error) {
    ok.textContent = '다시 시도';
    warn.textContent = r.readonly ? '지금은 저장할 수 없어요. Firestore 규칙을 확인해 주세요.' : '그 날짜의 할 일을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.';
    warn.hidden = false;
    return;
  }
  clearPendingAdd();
  adlg.close();
  const pl = planners.find(x => x.id === pid);
  const where = p.tasks.length
    ? (() => { const d = parse(ds); return `${d.getMonth() + 1}월 ${d.getDate()}일(${dayName(d)})`; })()
    : rangeLabel({ start: p.date, end: p.end || p.date });
  flashDay(p.tasks.length ? ds : p.date);
  const parts = [];
  if (p.tasks.length) parts.push(`할 일 ${p.tasks.length}개`);
  if (r.spanIds && r.spanIds.length) parts.push(`기간 일정 ${r.spanIds.length}개`);
  const extra = r.spanBlocked ? ' 기간 일정은 Firestore 규칙을 바꾼 뒤에 넣을 수 있어요.' : '';
  toast(`${where}${pl ? ` ‘${pl.name}’` : ''}에 ${parts.join(', ')}를 추가했어요.${extra}`, '되돌리기', () => {
    if (activePid !== pid) return;
    if (r.added && r.added.length) {
      const ids = new Set(r.added);
      store.set(ds, (store.get(ds) || []).filter(x => !ids.has(x.id)));
      touch(ds);
    }
    for (const id of r.spanIds || []) removeSpan(id);
  });
});
$('#adlg-cancel').addEventListener('click', () => { clearPendingAdd(); adlg.close(); });
adlg.addEventListener('cancel', () => clearPendingAdd());   // Esc

/* ---------- period events (기간 일정): add, change, remove ---------- */
const sdlg = $('#sdlg');
let spanEditing = null;   // id of the event open in the dialog, null for a new one

// the colour used least by the events around, so neighbours look different
function pickColor() {
  const used = new Array(SPAN_COLORS).fill(0);
  spans.forEach(s => { used[s.color]++; });
  return used.indexOf(Math.min(...used));
}
function saveSpan(id, data) {
  if (!spanCol) return;
  F.setDoc(F.doc(spanCol, id), data).catch(err => {
    if (err && err.code === 'permission-denied') { spansBlocked = true; spans.delete(id); render(); toast(SPAN_RULES_MSG); }
    else toast('기간 일정을 저장하지 못했어요. 인터넷 연결을 확인해 주세요.');
  });
}
function removeSpan(id) {
  if (!spanCol) return;
  spans.delete(id);
  render();
  F.deleteDoc(F.doc(spanCol, id)).catch(() => toast('기간 일정을 지우지 못했어요. 인터넷 연결을 확인해 주세요.'));
}
function visibleRange() {
  if (state.view === 'week') return [ymd(state.anchor), ymd(addDays(state.anchor, 6))];
  const a = state.anchor;
  return [ymd(a), ymd(new Date(a.getFullYear(), a.getMonth() + 1, 0))];
}
function openSpanDialog(sid) {
  if (!col || state.mode !== 'db') return;
  if (spansBlocked) { toast(SPAN_RULES_MSG); return; }
  if (state.readonly) return;
  const s = sid ? spans.get(sid) : null;
  if (sid && !s) return;
  closeMenu(false);
  spanEditing = s ? s.id : null;
  const [vs, ve] = visibleRange(), t = todayStr();
  const def = t >= vs && t <= ve ? t : vs;
  $('#sdlg-title').textContent = s ? '기간 일정 고치기' : '기간 일정 추가';
  $('#sdlg-text').value = s ? s.text : '';
  $('#sdlg-start').value = s ? s.start : def;
  $('#sdlg-end').value = s ? s.end : def;
  const color = s ? s.color : pickColor();
  sdlg.querySelectorAll('input[name="sdlg-color"]').forEach(r => { r.checked = +r.value === color; });
  const del = $('#sdlg-del');
  del.hidden = !s; del.classList.remove('sure'); del.textContent = '지우기';
  $('#sdlg-warn').hidden = true;
  if (typeof sdlg.showModal === 'function') sdlg.showModal(); else sdlg.setAttribute('open', '');
  const ti = $('#sdlg-text');
  ti.focus(); ti.select();
}
function spanWarn(msg, focusEl) {
  const w = $('#sdlg-warn');
  w.textContent = msg; w.hidden = false;
  if (focusEl) focusEl.focus();
}
$('#sdlg-form').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('#sdlg-text').value.trim().slice(0, SPAN_MAX);
  const start = $('#sdlg-start').value;
  let end = $('#sdlg-end').value;
  if (!text) { spanWarn('이름을 적어 주세요.', $('#sdlg-text')); return; }
  if (!isDate(start)) { spanWarn('시작하는 날을 골라 주세요.', $('#sdlg-start')); return; }
  if (!isDate(end)) end = start;
  if (end < start) { spanWarn('끝나는 날이 시작하는 날보다 빨라요.', $('#sdlg-end')); return; }
  const checked = sdlg.querySelector('input[name="sdlg-color"]:checked');
  const color = checked ? +checked.value : 0;
  const editing = spanEditing;
  const id = editing || 's' + newId();
  const data = { text, start, end, color };
  spans.set(id, { id, ...data });
  saveSpan(id, data);
  sdlg.close();
  const [vs, ve] = visibleRange();
  if (start > ve || end < vs) goToDate(start);
  else render();
  toast(editing ? `‘${text}’ 기간 일정을 고쳤어요` : `${rangeLabel(data)} ‘${text}’ 기간 일정을 넣었어요`);
});
$('#sdlg-del').addEventListener('click', () => {
  const b = $('#sdlg-del');
  if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = '정말 지우기'; return; }
  const s = spans.get(spanEditing);
  sdlg.close();
  if (!s) return;
  removeSpan(s.id);
  toast(`‘${s.text}’ 기간 일정을 지웠어요`, '되돌리기', () => {
    const data = { text: s.text, start: s.start, end: s.end, color: s.color };
    spans.set(s.id, { id: s.id, ...data });
    saveSpan(s.id, data);
    render();
  });
});
$('#sdlg-cancel').addEventListener('click', () => sdlg.close());
sdlg.addEventListener('click', e => { if (e.target === sdlg) sdlg.close(); });   // backdrop
sdlg.addEventListener('close', () => { spanEditing = null; });
$('#add-span').addEventListener('click', () => openSpanDialog(null));

/* ---------- copy menu ---------- */
const menu = $('#menu');
let menuFor = null;   // { btn, li, ds, id }

function closeMenu(refocus) {
  if (!menuFor) return;
  const { btn, li } = menuFor;
  menuFor = null;
  menu.hidden = true; menu.textContent = '';
  btn.classList.remove('open'); btn.setAttribute('aria-expanded', 'false');
  li.classList.remove('menuing');
  if (refocus && btn.isConnected) btn.focus();
}
function placeMenu() {
  if (!menuFor) return;
  const r = menuFor.btn.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || (!r.width && !r.height)) { closeMenu(false); return; }
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  const left = Math.min(innerWidth - mw - 8, Math.max(8, r.right - mw));
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menu.style.left = `${left}px`; menu.style.top = `${top}px`;
}
function openMenu(btn, ds, id, full) {
  closeMenu(false);
  const items = store.get(ds) || [];
  const it = items.find(x => x.id === id);
  if (!it) return;
  const li = btn.closest('.item');
  if (ds === INBOX) { openInboxMenu(btn, li, it, full); return; }
  const d = parse(ds);
  const lab = dd => `${dd.getMonth() + 1}.${dd.getDate()} ${dayName(dd)}`;
  const nextDay = addDays(d, 1), nextWeek = addDays(d, 7), nextMon = addDays(mondayOf(d), 7);
  menu.textContent = '';
  const item = (html, fn, cls) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mi' + (cls ? ' ' + cls : ''); b.setAttribute('role', 'menuitem');
    b.innerHTML = html; b.addEventListener('click', fn);
    menu.appendChild(b);
  };
  const heading = t => { const h = document.createElement('div'); h.className = 'mh'; h.textContent = t; menu.appendChild(h); };
  const rule = () => { const s = document.createElement('div'); s.className = 'msep'; menu.appendChild(s); };
  const go = dd => { closeMenu(false); copyTo(ds, id, ymd(dd)); };

  if (full && !it.sub) { item('<span>세부 업무 추가</span>', () => { closeMenu(false); openSub(ds, id); }); rule(); }
  heading('복사해서 넘기기');
  item(`<span>다음 날</span><em>${lab(nextDay)}</em>`, () => go(nextDay));
  item(`<span>다음 주 같은 요일</span><em>${lab(nextWeek)}</em>`, () => go(nextWeek));
  if (ymd(nextMon) !== ymd(nextWeek)) item(`<span>다음 주 월요일</span><em>${lab(nextMon)}</em>`, () => go(nextMon));
  const row = document.createElement('div');
  row.className = 'mdate';
  row.innerHTML = '<span>날짜 고르기</span><input type="date" id="copy-date" name="copy-date" aria-label="복사할 날짜"><button type="button">복사</button>';
  const inp = row.querySelector('input');
  inp.value = ymd(addDays(d, 1));
  row.querySelector('button').addEventListener('click', () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.value)) { inp.focus(); return; }
    go(parse(inp.value));
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); row.querySelector('button').click(); } });
  menu.appendChild(row);
  rule();
  item('<span>할 일 상자로 옮기기</span>', () => { closeMenu(false); sendTo(ds, id, INBOX, 'move'); });
  if (full) item('<span>지우기</span>', () => { closeMenu(false); removeItem(ds, id); }, 'danger');
  showMenu(btn, li, ds, id);
}
function showMenu(btn, li, ds, id) {
  menuFor = { btn, li, ds, id };
  btn.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
  li.classList.add('menuing');
  menu.hidden = false;
  placeMenu();
  const first = menu.querySelector('.mi');
  if (first) first.focus({ preventScroll: true });
}
// An inbox task's menu: send it to a date (moved, or copied when "상자에도 남겨 두기" is ticked).
function openInboxMenu(btn, li, it, full) {
  const id = it.id, today = parse(todayStr());
  const lab = dd => `${dd.getMonth() + 1}.${dd.getDate()} ${dayName(dd)}`;
  menu.textContent = '';
  const item = (html, fn, cls) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mi' + (cls ? ' ' + cls : ''); b.setAttribute('role', 'menuitem');
    b.innerHTML = html; b.addEventListener('click', fn);
    menu.appendChild(b);
  };
  const rule = () => { const s = document.createElement('div'); s.className = 'msep'; menu.appendChild(s); };
  let keep = false;
  const go = dd => { closeMenu(false); sendTo(INBOX, id, ymd(dd), keep ? 'copy' : 'move'); };
  if (full && !it.sub) { item('<span>세부 업무 추가</span>', () => { closeMenu(false); openSub(INBOX, id); }); rule(); }
  const h = document.createElement('div'); h.className = 'mh'; h.textContent = '날짜로 옮기기'; menu.appendChild(h);
  const tomorrow = addDays(today, 1), nextMon = addDays(mondayOf(today), 7);
  item(`<span>오늘</span><em>${lab(today)}</em>`, () => go(today));
  item(`<span>내일</span><em>${lab(tomorrow)}</em>`, () => go(tomorrow));
  item(`<span>다음 주 월요일</span><em>${lab(nextMon)}</em>`, () => go(nextMon));
  const row = document.createElement('div');
  row.className = 'mdate';
  row.innerHTML = '<span>날짜 고르기</span><input type="date" id="send-date" name="send-date" aria-label="옮길 날짜"><button type="button">옮기기</button>';
  const inp = row.querySelector('input'), rb = row.querySelector('button');
  inp.value = ymd(today);
  rb.addEventListener('click', () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.value)) { inp.focus(); return; }
    go(parse(inp.value));
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); rb.click(); } });
  menu.appendChild(row);
  const kr = document.createElement('label');
  kr.className = 'mkeep';
  kr.innerHTML = '<input type="checkbox" id="send-keep" name="send-keep"><span>상자에도 남겨 두기 (복사)</span>';
  kr.querySelector('input').addEventListener('change', e => {
    keep = e.target.checked;
    h.textContent = keep ? '날짜에 복사하기' : '날짜로 옮기기';
    rb.textContent = keep ? '복사' : '옮기기';
  });
  menu.appendChild(kr);
  if (full) { rule(); item('<span>지우기</span>', () => { closeMenu(false); removeItem(INBOX, id); }, 'danger'); }
  showMenu(btn, li, INBOX, id);
}
menu.addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); return; }
  if (e.target.tagName === 'INPUT') return;
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const list = [...menu.querySelectorAll('button.mi, .mdate input, .mdate button, .mkeep input')];
  const i = list.indexOf(document.activeElement);
  const n = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
  list[n].focus();
});
document.addEventListener('pointerdown', e => {
  if (menuFor && !menu.contains(e.target) && !menuFor.btn.contains(e.target)) closeMenu(false);
}, true);

function openSub(ds, id) {
  const same = state.subEdit && state.subEdit.parent === id;
  state.subEdit = same ? null : { date: ds, parent: id };
  render();
  const si = $('#sub-input');
  if (si && !same) { si.value = ''; si.focus(); }
}

/* ---------- pointer: swipe weeks, Ctrl-drag (or long-press) to copy ---------- */
let drag = null, cdrag = null, ghost = null, suppressClick = false, autoRaf = 0;
const dropLine = $('#dropline'), edgeL = $('#edge-l'), edgeR = $('#edge-r');
const EDGE = 40;

function clearDrop() {
  panes[1].querySelectorAll('.day.drop, .mcell.drop').forEach(el => el.classList.remove('drop'));
  inboxEl.classList.remove('drop');
  dropLine.hidden = true;
}
// Dragging from the inbox moves; with Ctrl (⌘ on a Mac) held it copies.
function setCopy(on) {
  if (!cdrag) return;
  cdrag.copy = on;
  if (ghost) { ghost.firstChild.textContent = on ? '+' : '→'; ghost.classList.toggle('move', !on); }
  document.documentElement.classList.toggle('copying', on);
  document.documentElement.classList.toggle('moving', !on);
}
function placeEdges() {
  const r = vp.getBoundingClientRect();
  const top = Math.max(r.top, 8), bottom = Math.min(r.bottom, innerHeight - 8);
  const h = Math.max(80, bottom - top);
  edgeL.style.left = `${r.left + 4}px`; edgeR.style.left = `${r.right - EDGE - 4}px`;
  for (const el of [edgeL, edgeR]) { el.style.top = `${top}px`; el.style.height = `${h}px`; }
}

function cdStart(x, y) {
  const li = cdrag.li, host = li.closest('.day, .inbox');
  if (!host) { cdEnd(true); return; }
  cdrag.src = host.dataset.date; cdrag.id = li.dataset.id;
  cdrag.fromInbox = cdrag.src === INBOX;
  const items = store.get(cdrag.src) || [];
  const i = items.findIndex(x2 => x2.id === cdrag.id);
  if (i < 0) { cdEnd(true); return; }
  const n = blockEnd(items, i) - i - 1;
  cdrag.active = true;
  closeMenu(false);
  ghost = document.createElement('div');
  ghost.className = 'ghost';
  ghost.innerHTML = '<b aria-hidden="true">+</b><span></span>';
  ghost.lastChild.textContent = items[i].text + (n ? ` · 세부 ${n}` : '');
  document.body.appendChild(ghost);
  li.classList.add('src');
  try { vp.setPointerCapture(cdrag.pid); } catch (e) {}
  setCopy(cdrag.fromInbox ? !!cdrag.copy : true);
  placeEdges();
  cdMove(x, y);
  if (!autoRaf) autoRaf = requestAnimationFrame(autoScroll);
}

// While dragging near the top or bottom of the screen, scroll the page (long weeks on a phone).
function autoScroll() {
  if (!cdrag || !cdrag.active) { autoRaf = 0; return; }
  const y = cdrag.y, zone = 70;
  let v = 0;
  if (y < zone) v = -Math.ceil((zone - y) / 5);
  else if (y > innerHeight - zone) v = Math.ceil((y - (innerHeight - zone)) / 5);
  if (v) { const before = scrollY; scrollBy(0, v); if (scrollY !== before) { placeEdges(); cdMove(cdrag.x, cdrag.y); } }
  autoRaf = requestAnimationFrame(autoScroll);
}

function cdMove(x, y) {
  cdrag.x = x; cdrag.y = y;
  ghost.style.transform = `translate(${x + 14}px, ${y + 10}px)`;
  const r = vp.getBoundingClientRect();
  const inWeek = y >= r.top && y <= r.bottom;
  const edge = !inWeek ? 0 : x < r.left + EDGE + 4 ? -1 : x > r.right - EDGE - 4 ? 1 : 0;
  edgeL.classList.toggle('on', edge < 0);
  edgeR.classList.toggle('on', edge > 0);
  if (edge !== cdrag.edge) {
    cdrag.edge = edge;
    clearTimeout(cdrag.edgeT);
    if (edge) {
      const step = () => {
        if (!cdrag || cdrag.edge !== edge) return;
        slide(edge);
        cdrag.edgeT = setTimeout(step, 950);
      };
      cdrag.edgeT = setTimeout(step, 600);
    }
  }
  clearDrop();
  cdrag.target = null;
  const el = document.elementFromPoint(x, y);
  // a day's task dropped on the inbox goes there (Ctrl-drag copies it)
  const box = el && el.closest ? el.closest('.inbox') : null;
  if (box) {
    if (!cdrag.fromInbox && canEdit(INBOX)) { box.classList.add('drop'); cdrag.target = INBOX; cdrag.index = -1; }
    return;
  }
  if (animating) return;
  // month view: an inbox task can be dropped on a date cell
  const cell = cdrag.fromInbox && el && el.closest ? el.closest('.mcell') : null;
  if (cell && panes[1].contains(cell) && canEdit(cell.dataset.date)) {
    cell.classList.add('drop'); cdrag.target = cell.dataset.date; cdrag.index = -1;
    return;
  }
  const day = el && el.closest ? el.closest('.day') : null;
  if (!day || !panes[1].contains(day) || !canEdit(day.dataset.date)) return;
  const ds = day.dataset.date, items = store.get(ds) || [];
  const ul = day.querySelector('.items');
  const ur = ul.getBoundingClientRect();
  let index = -1, lineY = null;
  // open tasks only: a new copy is never dropped among completed ones
  for (const li of ul.children) {
    if (!li.dataset.id || li.classList.contains('sub')) continue;
    const rr = li.getBoundingClientRect();
    if (li.classList.contains('sunk')) { lineY = rr.top; break; }
    if (y < rr.top + rr.height / 2) { index = items.findIndex(x2 => x2.id === li.dataset.id); lineY = rr.top; break; }
  }
  if (lineY === null) { const lastLi = ul.lastElementChild; lineY = lastLi ? lastLi.getBoundingClientRect().bottom : ur.top + 4; }
  lineY = Math.min(Math.max(lineY, ur.top + 1), ur.bottom - 1);
  day.classList.add('drop');
  dropLine.hidden = false;
  dropLine.style.width = `${Math.max(40, ur.width - 8)}px`;
  dropLine.style.transform = `translate(${ur.left + 4}px, ${lineY - 1}px)`;
  cdrag.target = ds; cdrag.index = index;
}

function cdEnd(cancel) {
  const c = cdrag; cdrag = null;
  if (!c) return;
  clearTimeout(c.edgeT);
  edgeL.classList.remove('on'); edgeR.classList.remove('on');
  document.documentElement.classList.remove('copying', 'moving');
  if (ghost) { ghost.remove(); ghost = null; }
  clearDrop();
  document.querySelectorAll('.item.src').forEach(li => li.classList.remove('src'));
  if (!c.active) return;
  suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
  if (cancel || !c.target || (animating && c.target !== INBOX)) return;
  // to or from the inbox: move (copy with Ctrl), no arrows; between days: copy with an arrow, as before
  if (c.fromInbox || c.target === INBOX) transfer(c.src, c.id, c.target, c.index, c.fromInbox && !c.copy ? 'move' : 'copy');
  else copyItem(c.src, c.id, c.target, c.index);
}

// Inbox tasks: drag with the mouse right away (Ctrl to copy), or long-press on a phone.
let press = null;
inboxEl.addEventListener('pointerdown', e => {
  if (animating || drag || cdrag) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (e.target.closest('.add, .acts, .subform, .cb, .ih, .lk')) return;
  const li = e.target.closest('.item');
  if (!li || !li.dataset.id || li.classList.contains('subform') || !canEdit(INBOX)) return;
  if (e.pointerType === 'touch') {
    const p = { pid: e.pointerId, li, x0: e.clientX, y0: e.clientY, cx: e.clientX, cy: e.clientY };
    p.timer = setTimeout(() => {
      if (press !== p) return;
      press = null;
      cdrag = { pid: p.pid, li: p.li, x0: p.x0, y0: p.y0, active: false, edge: 0, copy: false };
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) {} }
      cdStart(p.cx, p.cy);
    }, 450);
    press = p;
    return;
  }
  cdrag = { pid: e.pointerId, li, x0: e.clientX, y0: e.clientY, active: false, edge: 0, copy: e.ctrlKey || e.metaKey };
  e.preventDefault();
});
inboxEl.addEventListener('contextmenu', e => { if (cdrag || press) e.preventDefault(); });
inboxEl.addEventListener('click', e => { if (suppressClick) { e.preventDefault(); e.stopPropagation(); suppressClick = false; } }, true);
// copy drags from anywhere follow the pointer here, wherever it started
window.addEventListener('pointermove', e => {
  if (press && e.pointerId === press.pid) {
    press.cx = e.clientX; press.cy = e.clientY;
    if (Math.hypot(e.clientX - press.x0, e.clientY - press.y0) > 8) { clearTimeout(press.timer); press = null; }
  }
  if (!cdrag || e.pointerId !== cdrag.pid) return;
  if (!cdrag.active) {
    if (Math.hypot(e.clientX - cdrag.x0, e.clientY - cdrag.y0) > 4) cdStart(e.clientX, e.clientY);
    else return;
  }
  if (!cdrag) return;
  if (cdrag.fromInbox && e.pointerType !== 'touch' && !!(e.ctrlKey || e.metaKey) !== cdrag.copy) setCopy(!!(e.ctrlKey || e.metaKey));
  cdMove(e.clientX, e.clientY);
  e.preventDefault();
}, { passive: false });
document.addEventListener('touchmove', e => { if (cdrag && cdrag.active) e.preventDefault(); }, { passive: false });

vp.addEventListener('pointerdown', e => {
  if (animating || drag || cdrag) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (e.target.closest('.add, .acts, .subform, .lk')) return;
  // grabbing a list's scrollbar scrolls the list, not the week
  const sc = e.target.closest('.items');
  if (sc && e.target === sc && e.offsetX >= sc.clientWidth) return;
  const li = state.view === 'week' ? e.target.closest('.item') : null;
  const day = li && li.closest('.day');
  const copyable = !!(li && day && panes[1].contains(li) && canEdit(day.dataset.date));
  if (copyable && e.pointerType !== 'touch' && (e.ctrlKey || e.metaKey)) {
    cdrag = { pid: e.pointerId, li, x0: e.clientX, y0: e.clientY, active: false, edge: 0 };
    e.preventDefault();
    return;
  }
  drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, cx: e.clientX, cy: e.clientY, dx: 0, v: 0, lastX: e.clientX, lastT: e.timeStamp, active: false, lp: 0 };
  if (copyable && e.pointerType === 'touch') {
    drag.lp = setTimeout(() => {
      if (!drag || drag.active) return;
      const d = drag; drag = null;
      cdrag = { pid: d.id, li, x0: d.x0, y0: d.y0, active: false, edge: 0 };
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) {} }
      cdStart(d.cx, d.cy);
    }, 450);
  }
  if (e.pointerType === 'mouse') e.preventDefault();
});

vp.addEventListener('pointermove', e => {
  if (cdrag) return;   // copy/move drags are followed by the window listener
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  drag.cx = e.clientX; drag.cy = e.clientY;
  if (!drag.active) {
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(drag.lp);
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      drag.active = true;
      closeMenu(false);
      try { vp.setPointerCapture(e.pointerId); } catch (err) {}
      document.documentElement.classList.add('dragging');
      track.style.transition = 'none';
    } else if (Math.abs(dy) > 12) { drag = null; return; }
    else return;
  }
  const dt = e.timeStamp - drag.lastT;
  if (dt > 0) { drag.v = (e.clientX - drag.lastX) / dt; drag.lastX = e.clientX; drag.lastT = e.timeStamp; }
  drag.dx = dx;
  track.style.transform = `translateX(calc(-100% + ${dx}px))`;
  e.preventDefault();
});

vp.addEventListener('contextmenu', e => { if (cdrag || (drag && drag.lp)) e.preventDefault(); });

function endDrag(e, cancelled) {
  if (press && e.pointerId === press.pid) { clearTimeout(press.timer); press = null; }
  if (cdrag && e.pointerId === cdrag.pid) {
    if (cdrag.fromInbox && e.pointerType !== 'touch' && !cancelled) cdrag.copy = !!(e.ctrlKey || e.metaKey);
    cdEnd(cancelled);
    return;
  }
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  clearTimeout(d.lp);
  if (!d.active) return;
  document.documentElement.classList.remove('dragging');
  suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
  const th = Math.min(110, vp.clientWidth * 0.2);
  let dir = 0;
  if (!cancelled) {
    if (d.dx < -th || (d.v < -0.45 && d.dx < -30)) dir = 1;
    else if (d.dx > th || (d.v > 0.45 && d.dx > 30)) dir = -1;
  }
  if (dir) { slide(dir); return; }
  animating = true;
  track.style.transition = 'transform 240ms ease';
  track.style.transform = 'translateX(-100%)';
  setTimeout(() => { track.style.transition = 'none'; animating = false; }, 260);
}
window.addEventListener('pointerup', e => endDrag(e, false), true);
window.addEventListener('pointercancel', e => endDrag(e, true), true);
vp.addEventListener('click', e => { if (suppressClick) { e.preventDefault(); e.stopPropagation(); suppressClick = false; } }, true);

/* ---------- keys ---------- */
document.addEventListener('keyup', e => {
  if ((e.key === 'Control' || e.key === 'Meta') && cdrag && cdrag.active && cdrag.fromInbox) setCopy(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && cdrag) { cdEnd(true); return; }
  if ((e.key === 'Control' || e.key === 'Meta') && cdrag && cdrag.active && cdrag.fromInbox) { setCopy(true); return; }
  if (screens.app.hidden || menuFor || dlg.open || sdlg.open || adlg.open) return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const tg = e.target;
  if (tg && tg.tagName === 'INPUT' && tg.type !== 'checkbox') return;
  if (tg && tg.tagName === 'TEXTAREA') return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); slide(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); slide(1); }
});

/* ---------- item events (days and the inbox) ---------- */
const hostOf = el => el.closest('.day, .inbox');
function onItemChange(e) {
  const cb = e.target.closest('.cb'); if (!cb) return;
  const li = cb.closest('.item'), day = hostOf(cb);
  if (li && day) toggleItem(day.dataset.date, li.dataset.id, cb.checked);
}
function onItemClick(e) {
  const sb = e.target.closest('.sbar, .schip');
  if (sb) { openSpanDialog(sb.dataset.sid); return; }
  const lk = e.target.closest('.lk');
  if (lk) { e.preventDefault(); if (lk.dataset.date) goToDate(lk.dataset.date); return; }
  const btn = e.target.closest('.acts button');
  if (btn) {
    const li = btn.closest('.item'), day = hostOf(btn);
    if (!li || !day) return;
    const ds = day.dataset.date, id = li.dataset.id;
    if (btn.classList.contains('del')) removeItem(ds, id);
    else if (btn.classList.contains('subadd')) openSub(ds, id);
    else if (menuFor && menuFor.btn === btn) closeMenu(true);
    else openMenu(btn, ds, id, btn.classList.contains('more'));
    return;
  }
  const cell = e.target.closest('.mcell');
  if (cell) { openDay(cell.dataset.date); return; }
  // a click on the empty part of a day (or the inbox) goes to its "할 일 추가" box
  const day = hostOf(e.target);
  if (day && (day === inboxEl || panes[1].contains(day)) && (e.target === day || e.target.classList.contains('items'))) {
    const inp = day.querySelector('.add input');
    if (inp && !inp.disabled) inp.focus();
  }
}
function onItemSubmit(e) {
  e.preventDefault();
  const f = e.target, day = hostOf(f);
  if (!day) return;
  const inp = f.querySelector('input');
  if (f.classList.contains('subform-f')) {
    if (state.subEdit && addSub(day.dataset.date, state.subEdit.parent, inp.value)) inp.value = '';
    inp.focus();
    return;
  }
  if (addItem(day.dataset.date, inp.value)) {
    inp.value = '';
    const ul = day.querySelector('.items');
    if (ul && ul.scrollHeight > ul.clientHeight) {
      // keep the new task in view: it sits just above the completed ones
      requestAnimationFrame(() => {
        const items = store.get(day.dataset.date) || [];
        const last = items[items.length - 1];
        const li = last && ul.querySelector(`.item[data-id="${last.id}"]`);
        if (li) li.scrollIntoView({ block: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' });
      });
    }
  }
  inp.focus();
}
function onItemKeydown(e) {
  if (e.key === 'Escape' && e.target.id === 'sub-input') { state.subEdit = null; render(); }
}
function onItemFocusout(e) {
  if (e.target.id !== 'sub-input') return;
  setTimeout(() => {
    const si = $('#sub-input');
    if (!state.subEdit || !si || document.activeElement === si) return;
    if (!si.value.trim()) { state.subEdit = null; render(); }
  }, 150);
}
for (const root of [track, inboxEl]) {
  root.addEventListener('change', onItemChange);
  root.addEventListener('click', onItemClick);
  root.addEventListener('submit', onItemSubmit);
  root.addEventListener('keydown', onItemKeydown);
  root.addEventListener('focusout', onItemFocusout);
}
// hovering a task lights up its copy chain
track.addEventListener('pointerover', e => {
  if (cdrag || drag) return;
  const li = e.target.closest && e.target.closest('.item');
  setFocus(li && li.dataset.g ? li.dataset.g : null);
});
track.addEventListener('pointerleave', () => setFocus(null));

/* ---------- toast ---------- */
let toastTimer = 0, toastAction = null;
function toast(msg, actionLabel, action) {
  const el = $('#toast'), b = $('#toast-btn');
  $('#toast-msg').textContent = msg;
  b.hidden = !actionLabel; b.textContent = actionLabel || '';
  toastAction = action || null;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; toastAction = null; }, actionLabel ? 5000 : 7000);
}
function hideToast() { clearTimeout(toastTimer); toastAction = null; $('#toast').hidden = true; }
$('#toast-btn').addEventListener('click', () => {
  const a = toastAction; toastAction = null; $('#toast').hidden = true; clearTimeout(toastTimer);
  if (a) a();
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

/* ---------- login ---------- */
let signupMode = false;
const AUTH_MSG = {
  'auth/invalid-email': '이메일 주소 형식을 확인해 주세요.',
  'auth/missing-email': '이메일을 입력해 주세요.',
  'auth/missing-password': '비밀번호를 입력해 주세요.',
  'auth/invalid-credential': '이메일 또는 비밀번호가 맞지 않아요.',
  'auth/invalid-login-credentials': '이메일 또는 비밀번호가 맞지 않아요.',
  'auth/wrong-password': '이메일 또는 비밀번호가 맞지 않아요.',
  'auth/user-not-found': '이메일 또는 비밀번호가 맞지 않아요.',
  'auth/email-already-in-use': '이미 가입된 이메일이에요. 로그인해 주세요.',
  'auth/weak-password': '비밀번호는 6자 이상으로 정해 주세요.',
  'auth/too-many-requests': '시도가 너무 많았어요. 잠시 후 다시 해 주세요.',
  'auth/network-request-failed': '인터넷 연결을 확인해 주세요.',
  'auth/unauthorized-domain': '이 주소가 Firebase 승인된 도메인에 없어요. README의 "승인된 도메인" 단계를 확인해 주세요.',
  'auth/operation-not-allowed': 'Firebase에서 이 로그인 방식이 꺼져 있어요. Authentication → 로그인 방법에서 켜 주세요.',
  'auth/popup-blocked': '팝업이 막혔어요. 브라우저에서 팝업을 허용해 주세요.',
  'auth/user-disabled': '사용이 중지된 계정이에요.',
};
function showErr(e) {
  const code = (e && e.code) || '';
  const el = $('#login-err');
  el.textContent = AUTH_MSG[code] || `로그인하지 못했어요. 잠시 후 다시 해 주세요.${code ? ` (${code})` : ''}`;
  el.hidden = false; $('#login-ok').hidden = true;
}
function showOk(msg) { const el = $('#login-ok'); el.textContent = msg; el.hidden = false; $('#login-err').hidden = true; }
function clearMsgs() { $('#login-err').hidden = true; $('#login-ok').hidden = true; }
function setBusy(on) { ['#google-btn', '#email-submit', '#mode-toggle', '#reset-btn'].forEach(s => { $(s).disabled = on; }); }
function setMode(signup) {
  signupMode = signup;
  $('#email-submit').textContent = signup ? '계정 만들기' : '로그인';
  $('#mode-toggle').textContent = signup ? '이미 계정이 있어요 · 로그인' : '처음이세요? 계정 만들기';
  $('#login-pw').autocomplete = signup ? 'new-password' : 'current-password';
  $('#reset-btn').hidden = signup;
  clearMsgs();
}

$('#mode-toggle').addEventListener('click', () => setMode(!signupMode));
$('#google-btn').addEventListener('click', async () => {
  if (!F) return;
  clearMsgs(); setBusy(true);
  const provider = new F.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await F.signInWithPopup(auth, provider);
  } catch (e) {
    const code = e && e.code;
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/web-storage-unsupported') {
      try { await F.signInWithRedirect(auth, provider); return; } catch (e2) { showErr(e2); }
    } else if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
      showErr(e);
    }
  } finally { setBusy(false); }
});
$('#email-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!F) return;
  clearMsgs();
  const email = $('#login-email').value.trim(), pw = $('#login-pw').value;
  if (!email) { showErr({ code: 'auth/missing-email' }); return; }
  if (!pw) { showErr({ code: 'auth/missing-password' }); return; }
  setBusy(true);
  try {
    if (signupMode) await F.createUserWithEmailAndPassword(auth, email, pw);
    else await F.signInWithEmailAndPassword(auth, email, pw);
  } catch (err) { showErr(err); }
  finally { setBusy(false); }
});
$('#reset-btn').addEventListener('click', async () => {
  if (!F) return;
  const email = $('#login-email').value.trim();
  if (!email) { showErr({ code: 'auth/missing-email' }); $('#login-email').focus(); return; }
  setBusy(true);
  try { await F.sendPasswordResetEmail(auth, email); showOk(`${email}로 비밀번호 재설정 메일을 보냈어요. 메일함(스팸함 포함)을 확인해 주세요.`); }
  catch (err) { showErr(err); }
  finally { setBusy(false); }
});
$('#logout').addEventListener('click', async () => {
  if (!F) return;
  flush();
  try { await F.signOut(auth); } catch (e) { toast('로그아웃하지 못했어요. 다시 눌러 주세요.'); }
});

/* ---------- planners ---------- */
const ptabs = $('#ptabs'), dlg = $('#pdlg'), plist = $('#plist');
const colFor = pid => pid === 'main'
  ? F.collection(db, 'weekplanner', currentUid, 'days')
  : F.collection(db, 'weekplanner', currentUid, 'planners', pid, 'days');
const spanColFor = pid => pid === 'main'
  ? F.collection(db, 'weekplanner', currentUid, 'spans')
  : F.collection(db, 'weekplanner', currentUid, 'planners', pid, 'spans');
const metaRef = () => F.doc(db, 'weekplanner', currentUid, 'meta', 'planners');
const activeKey = () => `wp.planner.${currentUid}`;

function cleanPlanners(list) {
  if (!Array.isArray(list)) return DEFAULT_PLANNERS();
  const seen = new Set(), out = [];
  for (const p of list) {
    if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(p.id) || seen.has(p.id)) continue;
    const name = p.name.trim().slice(0, NAME_MAX);
    if (!name) continue;
    seen.add(p.id); out.push({ id: p.id, name });
    if (out.length >= MAX_PLANNERS) break;
  }
  return out.length ? out : DEFAULT_PLANNERS();
}

// The planner list lives in one document and follows changes from other devices live.
function watchMeta() {
  if (metaUnsub) { try { metaUnsub(); } catch (e) {} }
  const uid = currentUid;
  let first = true;
  const settle = () => { if (!first) return; first = false; clearTimeout(fallback); pickPlanner(); };
  const fallback = setTimeout(settle, 4000);
  metaUnsub = F.onSnapshot(metaRef(), snap => {
    if (uid !== currentUid) return;
    planners = cleanPlanners(snap.exists() ? (snap.data() || {}).list : null);
    metaBlocked = false;
    if (first) { settle(); return; }
    if (!planners.some(p => p.id === activePid)) openPlanner(planners[0].id);
    else renderPlanners();
  }, err => {
    if (uid !== currentUid) return;
    // old rules: only the first planner is reachable
    if (err && err.code === 'permission-denied') metaBlocked = true;
    metaUnsub = null;
    settle();
  });
}
function pickPlanner() {
  let pid = null;
  try { pid = localStorage.getItem(activeKey()); } catch (e) {}
  openPlanner(planners.some(p => p.id === pid) ? pid : planners[0].id);
  if (pendingAdd) showPendingAdd();
}

function openPlanner(pid) {
  if (!currentUid) return;
  if (pid === activePid && col) { renderPlanners(); return; }
  const switching = !!col;
  flush();                       // finish writes to the planner being left
  stopSub(); store.clear(); dirty.clear(); settling.clear(); justCopied.clear();
  closeMenu(false); hideToast();
  activePid = pid;
  col = colFor(pid);
  spanCol = spanColFor(pid); spans.clear(); spansBlocked = false;
  if (sdlg.open) sdlg.close();
  Object.assign(state, { mode: 'db', readonly: false, error: false, errorText: '', subEdit: null });
  try { localStorage.setItem(activeKey(), pid); } catch (e) {}
  renderPlanners();
  ensureSub();
  watchInbox();
  render();
  if (switching && !REDUCED && vp.animate) vp.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
}

function renderPlanners() {
  if (!ptabs.querySelector('input')) {   // never rebuild under an open name field
    ptabs.textContent = '';
    for (const p of planners) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ptab'; b.setAttribute('role', 'tab'); b.dataset.id = p.id;
      b.setAttribute('aria-selected', String(p.id === activePid));
      b.textContent = p.name;
      b.title = '두 번 누르면 이름을 바꿀 수 있어요';
      ptabs.appendChild(b);
    }
    revealTab(ptabs.querySelector('[aria-selected="true"]'));
  }
  const full = planners.length >= MAX_PLANNERS;
  $('#padd').disabled = full;
  $('#padd').title = full ? `플래너는 ${MAX_PLANNERS}개까지 만들 수 있어요` : '플래너 추가';
  const active = planners.find(p => p.id === activePid);
  document.title = active ? `${active.name} · 위크플래너` : '위크플래너';
  if (dlg.open) renderDialog();
}

async function saveMeta(next) {
  const prev = planners;
  planners = next;
  renderPlanners();
  try {
    await F.setDoc(metaRef(), { list: next.map(p => ({ id: p.id, name: p.name })) });
    return true;
  } catch (e) {
    planners = prev;
    if (e && e.code === 'permission-denied') { metaBlocked = true; toast(RULES_MSG); }
    else toast('플래너 목록을 저장하지 못했어요. 인터넷 연결을 확인해 주세요.');
    if (!planners.some(p => p.id === activePid)) openPlanner(planners[0].id); else renderPlanners();
    return false;
  }
}
function canChangePlanners() {
  if (metaBlocked) { toast(RULES_MSG); return false; }
  return true;
}
function addPlanner(name, open) {
  if (!canChangePlanners()) return null;
  if (planners.length >= MAX_PLANNERS) { toast(`플래너는 ${MAX_PLANNERS}개까지 만들 수 있어요.`); return null; }
  const p = { id: 'p' + newId(), name: name.trim().slice(0, NAME_MAX) };
  saveMeta([...planners, p]);
  if (open) openPlanner(p.id);
  return p;
}
function renamePlanner(pid, name) {
  name = name.trim().slice(0, NAME_MAX);
  const p = planners.find(x => x.id === pid);
  if (!p || !name || name === p.name || !canChangePlanners()) { renderPlanners(); return; }
  saveMeta(planners.map(x => x.id === pid ? { ...x, name } : x));
}
function movePlanner(pid, dir) {
  const i = planners.findIndex(x => x.id === pid), j = i + dir;
  if (i < 0 || j < 0 || j >= planners.length || !canChangePlanners()) return;
  const next = [...planners];
  [next[i], next[j]] = [next[j], next[i]];
  saveMeta(next);
}
// Removes the planner and every day in it.
async function deletePlanner(pid) {
  if (planners.length <= 1 || !canChangePlanners()) return false;
  const p = planners.find(x => x.id === pid);
  if (!p) return false;
  try {
    const snap = await F.getDocs(colFor(pid));
    let batch = F.writeBatch(db), n = 0;
    for (const d of snap.docs) {
      batch.delete(d.ref);
      if (++n % 400 === 0) { await batch.commit(); batch = F.writeBatch(db); }
    }
    if (n % 400) await batch.commit();
  } catch (e) {
    toast(e && e.code === 'permission-denied' ? RULES_MSG : '플래너를 지우지 못했어요. 인터넷 연결을 확인해 주세요.');
    return false;
  }
  try {   // its period events too (nothing to do under the old rules)
    const ss = await F.getDocs(spanColFor(pid));
    let batch = F.writeBatch(db), n = 0;
    for (const d of ss.docs) {
      batch.delete(d.ref);
      if (++n % 400 === 0) { await batch.commit(); batch = F.writeBatch(db); }
    }
    if (n % 400) await batch.commit();
  } catch (e) { /* ignore */ }
  const next = planners.filter(x => x.id !== pid);
  if (activePid === pid) { planners = next; openPlanner(next[0].id); }
  await saveMeta(next);
  toast(`‘${p.name}’ 플래너를 지웠어요`);
  return true;
}

// scroll the tab row sideways (never the page) so a tab is in view
function revealTab(el) {
  if (!el) return;
  const pr = ptabs.getBoundingClientRect(), r = el.getBoundingClientRect();
  if (r.left < pr.left) ptabs.scrollLeft -= pr.left - r.left + 8;
  else if (r.right > pr.right) ptabs.scrollLeft += r.right - pr.right + 8;
}

// inline name field in the tab row (new planner, or rename on double-click)
let fieldClosedAt = 0;
function nameField(value, label, onDone, replace) {
  const inp = document.createElement('input');
  inp.className = 'pinput'; inp.maxLength = NAME_MAX; inp.value = value;
  inp.placeholder = '플래너 이름'; inp.setAttribute('aria-label', label);
  inp.id = 'planner-name'; inp.name = 'planner-name'; inp.autocomplete = 'off';
  if (replace) replace.replaceWith(inp); else ptabs.appendChild(inp);
  inp.focus({ preventScroll: true }); inp.select();
  revealTab(inp);
  let done = false;
  const finish = (save, viaBlur) => {
    if (done) return;
    done = true;
    if (viaBlur) fieldClosedAt = performance.now();
    const v = inp.value.trim();
    inp.remove();
    renderPlanners();
    if (save && v) onDone(v);
  };
  inp.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true, true));
}

ptabs.addEventListener('click', e => {
  const t = e.target.closest('.ptab');
  if (t && t.dataset.id !== activePid) openPlanner(t.dataset.id);
});
ptabs.addEventListener('dblclick', e => {
  const t = e.target.closest('.ptab');
  if (!t || !canChangePlanners()) return;
  const p = planners.find(x => x.id === t.dataset.id);
  if (p) nameField(p.name, '플래너 이름 바꾸기', v => renamePlanner(p.id, v), t);
});
$('#padd').addEventListener('click', () => {
  if (performance.now() - fieldClosedAt < 350) return;   // this click just confirmed the open name field
  if (!canChangePlanners()) return;
  if (planners.length >= MAX_PLANNERS) { toast(`플래너는 ${MAX_PLANNERS}개까지 만들 수 있어요.`); return; }
  const open = ptabs.querySelector('input');
  if (open) { open.focus(); return; }
  nameField('', '새 플래너 이름', v => addPlanner(v, true));
});

// edit dialog: rename, reorder, delete
const UP = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 10l4-4 4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DOWN = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TRASH = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2c.05.7.6 1.3 1.3 1.3h3.2c.7 0 1.25-.6 1.3-1.3l.6-8.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let confirming = null;

function renderDialog() {
  const a = document.activeElement;
  if (a && plist.contains(a) && a.classList.contains('pname')) return;   // don't rebuild under typing
  plist.textContent = '';
  planners.forEach((p, i) => {
    const li = document.createElement('li');
    li.className = 'prow' + (p.id === activePid ? ' cur' : ''); li.dataset.id = p.id;
    li.innerHTML = `<input class="pname" maxlength="${NAME_MAX}" aria-label="플래너 이름" autocomplete="off">`
      + `<button type="button" class="pbtn pup" aria-label="위로" title="위로">${UP}</button>`
      + `<button type="button" class="pbtn pdown" aria-label="아래로" title="아래로">${DOWN}</button>`
      + `<button type="button" class="pbtn pdel" aria-label="지우기" title="지우기">${TRASH}</button>`;
    const inp = li.querySelector('.pname');
    inp.value = p.name; inp.id = `pname-${p.id}`; inp.name = inp.id;
    li.querySelector('.pup').disabled = i === 0;
    li.querySelector('.pdown').disabled = i === planners.length - 1;
    const del = li.querySelector('.pdel');
    del.disabled = planners.length <= 1;
    if (del.disabled) del.title = '플래너가 하나는 있어야 해요';
    if (confirming === p.id) {
      const c = document.createElement('div');
      c.className = 'pconfirm';
      c.innerHTML = '<span></span><button type="button" class="pdel-yes">지우기</button><button type="button" class="pdel-no">취소</button>';
      c.firstChild.textContent = `‘${p.name}’ 플래너와 그 안의 할 일이 모두 지워져요. 되돌릴 수 없어요.`;
      li.appendChild(c);
    }
    plist.appendChild(li);
  });
  $('#pdlg-add').disabled = planners.length >= MAX_PLANNERS;
}
$('#pedit').addEventListener('click', () => {
  confirming = null;
  renderDialog();
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
});
$('#pdlg-close').addEventListener('click', () => { const a = document.activeElement; if (a && a.blur) a.blur(); dlg.close(); });
dlg.addEventListener('close', () => { confirming = null; });
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });   // click on the backdrop
plist.addEventListener('change', e => {
  const inp = e.target.closest('.pname');
  if (!inp) return;
  const id = inp.closest('.prow').dataset.id;
  if (!inp.value.trim()) { const p = planners.find(x => x.id === id); if (p) inp.value = p.name; return; }
  renamePlanner(id, inp.value);
});
plist.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing && e.target.classList.contains('pname')) { e.preventDefault(); e.target.blur(); }
});
plist.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const id = b.closest('.prow').dataset.id;
  if (b.classList.contains('pup')) movePlanner(id, -1);
  else if (b.classList.contains('pdown')) movePlanner(id, 1);
  else if (b.classList.contains('pdel')) { confirming = id; renderDialog(); const y = plist.querySelector('.pdel-yes'); if (y) y.focus(); }
  else if (b.classList.contains('pdel-no')) { confirming = null; renderDialog(); }
  else if (b.classList.contains('pdel-yes')) {
    b.disabled = true; b.textContent = '지우는 중…';
    await deletePlanner(id);
    confirming = null;
    renderDialog();
  }
});
$('#pdlg-add').addEventListener('click', () => {
  let n = planners.length + 1, name = `새 플래너 ${n}`;
  while (planners.some(p => p.name === name)) name = `새 플래너 ${++n}`;
  const p = addPlanner(name, false);
  if (!p) return;
  renderDialog();
  const inp = $(`#pname-${p.id}`);
  if (inp) { inp.focus(); inp.select(); }
});

/* ---------- session ---------- */
function startSession(user) {
  if (currentUid === user.uid) return;
  stopSub(); store.clear(); dirty.clear(); settling.clear();
  currentUid = user.uid;
  col = null; activePid = null; planners = DEFAULT_PLANNERS(); metaBlocked = false;
  Object.assign(state, { mode: 'loading', readonly: false, error: false, errorText: '', subEdit: null });
  $('#acct-email').textContent = user.email || user.displayName || '로그인됨';
  $('#acct-email').title = user.email || '';
  show('app');
  renderPlanners();
  render();
  watchMeta();
}
function endSession() {
  closeMenu(false); hideToast();
  if (dlg.open) dlg.close();
  if (metaUnsub) { try { metaUnsub(); } catch (e) {} metaUnsub = null; }
  stopSub(); store.clear(); dirty.clear(); settling.clear();
  if (sdlg.open) sdlg.close();
  if (adlg.open) adlg.close();
  stopInbox();
  $('#inbox-list').textContent = '';
  currentUid = null; col = null; spanCol = null; spans.clear(); activePid = null; planners = DEFAULT_PLANNERS(); state.mode = 'loading';
  ptabs.textContent = '';
  document.title = '위크플래너';
  panes.forEach(p => { p.textContent = ''; delete p.dataset.kind; });
  $('#login-pw').value = '';
  setMode(false);
  show('login');
}

/* ---------- start ---------- */
const configured = !!(firebaseConfig && typeof firebaseConfig.apiKey === 'string' && firebaseConfig.apiKey
  && !/여기에|YOUR_|붙여/i.test(firebaseConfig.apiKey) && firebaseConfig.projectId && !/프로젝트/.test(firebaseConfig.projectId));

async function boot() {
  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js'), import(FB + 'firebase-firestore.js'),
    ]);
    F = { ...authMod, ...fsMod };
    const app = appMod.initializeApp(firebaseConfig);
    auth = F.getAuth(app);
    try {
      db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    } catch (e) {
      db = F.getFirestore(app);
    }
  } catch (e) {
    $('#boot-msg').textContent = 'Firebase를 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.';
    return;
  }
  F.getRedirectResult(auth).catch(e => { show('login'); showErr(e); });
  F.onAuthStateChanged(auth, user => { if (user) startSession(user); else endSession(); });
}

if (configured) boot(); else show('setup');
