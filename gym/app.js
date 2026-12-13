/* Gym: personal workout tracker. Static page, Supabase (PostgREST) for storage.
   Local-first: every change lands in localStorage and an outbox, then syncs. */
(() => {
  'use strict';

  const SB_URL = 'https://dpsikmvqgxmdkkiyowgs.supabase.co/rest/v1';
  const SB_KEY = 'sb_publishable__U0my4qHguVP-ZkYEWuwKQ_yK-QzoKz'; // publishable by design
  const HEADERS = { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json' };

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const REST_STEPS = [30, 45, 60, 75, 90, 120, 150, 180, 240];
  const REST_DAY_NOTE = '8k steps';
  const STALE_MS = 4 * 3600e3;   // an unfinished session this quiet is over
  const NET_TIMEOUT = 12000;
  const LS = { db: 'gym.db.v1', outbox: 'gym.outbox.v1', timer: 'gym.timer.v1', drafts: 'gym.drafts.v1' };

  const $app = document.getElementById('app');
  const $timer = document.getElementById('timer');
  const $tTime = $timer.querySelector('.t-time');
  const $tLabel = $timer.querySelector('.t-label');
  const $tFill = $timer.querySelector('.t-fill');
  const $status = document.getElementById('status');

  /* ---------- storage ---------- */

  const store = {
    get(k, d) {
      try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; }
    },
    set(k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode or full */ }
    },
  };

  const emptyDb = () => ({ workouts: [], exercises: [], sessions: [], session_sets: [], syncedAt: 0 });
  let db = Object.assign(emptyDb(), store.get(LS.db, {}));
  let outbox = store.get(LS.outbox, []);
  let drafts = store.get(LS.drafts, null);
  let timer = store.get(LS.timer, null);

  const saveDb = () => store.set(LS.db, db);
  const saveOutbox = () => store.set(LS.outbox, outbox);
  const saveDrafts = () => store.set(LS.drafts, drafts);
  const saveTimer = () => store.set(LS.timer, timer);

  /* ---------- helpers ---------- */

  const uid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nowIso = () => new Date().toISOString();
  const ts = (iso) => Date.parse(iso) || 0;
  const norm = (s) => String(s || '').trim().toLowerCase();
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  const isToday = (iso) => dayKey(new Date(ts(iso))) === dayKey();
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const clock = (sec) => {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  };

  const fmtW = (w) => (w == null || w === '' || isNaN(Number(w)) ? '' : String(+Number(w).toFixed(2)));
  const fmtSet = (s) => (fmtW(s.weight) ? `${fmtW(s.weight)} × ${s.reps}` : `${s.reps} reps`);
  const fmtReps = (ex) => (!ex.rep_min ? '' : ex.rep_max && ex.rep_max !== ex.rep_min ? `${ex.rep_min}–${ex.rep_max}` : String(ex.rep_min));

  // Rep range from two fields. `edited` says which one the user just changed,
  // so a crossed range follows the field they touched instead of swapping.
  const repRange = (a, b, edited) => {
    let lo = parseCount(a), hi = parseCount(b);
    if (Number.isNaN(lo) && Number.isNaN(hi)) return { rep_min: null, rep_max: null };
    if (Number.isNaN(lo)) lo = hi;
    if (Number.isNaN(hi)) hi = lo;
    if (lo > hi) { if (edited === 'min') hi = lo; else if (edited === 'max') lo = hi; else [lo, hi] = [hi, lo]; }
    return { rep_min: lo, rep_max: hi };
  };

  const parseWeight = (str) => {
    const t = String(str).trim().replace(',', '.');
    if (t === '') return null;
    const v = Number(t);
    return isFinite(v) && v >= 0 && v < 100000 ? Math.round(v * 100) / 100 : NaN;
  };

  const parseCount = (str) => {
    const t = String(str).trim();
    return /^\d{1,4}$/.test(t) && Number(t) > 0 ? Number(t) : NaN;
  };

  const defaultRest = (repMin) => (!repMin ? 120 : repMin <= 6 ? 150 : repMin <= 8 ? 90 : 75);

  const relDay = (iso) => {
    const d = new Date(ts(iso)), today = new Date();
    const a = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const b = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const diff = Math.round((b - a) / 864e5);
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return `${diff}d ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };

  const longDate = (iso) => new Date(ts(iso)).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  const ICON = {
    check: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 10.5l3.6 3.6 7.4-8"/></svg>',
    chev: '<svg class="card-chev" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.5l5.5 5.5-5.5 5.5"/></svg>',
    back: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5"/></svg>',
  };

  /* ---------- selectors ---------- */

  const byId = (table, id) => db[table].find((r) => r.id === id) || null;
  const workouts = () => db.workouts.slice().sort((a, b) => a.position - b.position || ts(a.created_at) - ts(b.created_at));
  const exercisesOf = (wid) => db.exercises.filter((e) => e.workout_id === wid).sort((a, b) => a.position - b.position || ts(a.created_at) - ts(b.created_at));
  const setsOf = (sid) => db.session_sets.filter((s) => s.session_id === sid);
  const lastActivity = (s) => setsOf(s.id).reduce((m, x) => Math.max(m, ts(x.completed_at)), ts(s.started_at));

  // The session this workout view writes to: today's, or one still going past midnight.
  const currentSession = (wid) => {
    const now = Date.now();
    return db.sessions
      .filter((s) => s.workout_id === wid)
      .sort((a, b) => ts(b.started_at) - ts(a.started_at))
      .find((s) => isToday(s.started_at) || now - lastActivity(s) < STALE_MS) || null;
  };

  // Rows to draw for an exercise: the routine's count, or more if extra sets are logged. Clamped.
  const rowCount = (ex, mine) => Math.min(30, Math.max(1, ex.sets | 0, ...mine.map((s) => s.set_number | 0)));

  const lastSession = (wid) => db.sessions
    .filter((s) => s.workout_id === wid && setsOf(s.id).length)
    .sort((a, b) => ts(b.started_at) - ts(a.started_at))[0] || null;

  // Most recent earlier session's sets for this movement, keyed by set number.
  const prevFor = (ex, curId) => {
    const name = norm(ex.name);
    const pool = db.session_sets.filter((s) => s.session_id !== curId && (s.exercise_id === ex.id || norm(s.exercise_name) === name));
    const when = {};
    for (const s of pool) when[s.session_id] = Math.max(when[s.session_id] || 0, ts(s.completed_at));
    // newest session first; an older one only fills set numbers the newer ones lack
    // (the same movement can have fewer sets in another workout)
    pool.sort((a, b) => when[b.session_id] - when[a.session_id]);
    const map = {};
    for (const s of pool) if (!map[s.set_number]) map[s.set_number] = s;
    return map;
  };

  /* ---------- writes (optimistic, queued) ---------- */

  let mutations = 0;
  let flushP = null;
  let sending = false;
  let retryT = null;
  let backoff = 2000;
  let offline = false;

  const enqueue = (op) => {
    mutations++;
    const guard = sending ? 1 : 0; // never touch the op that is on the wire
    if (op.op === 'upsert') {
      for (let i = outbox.length - 1; i >= guard; i--) {
        const o = outbox[i];
        if (o.table === op.table && o.id === op.id) {
          if (o.op === 'upsert') { outbox[i] = op; saveOutbox(); kick(); return; }
          break;
        }
      }
    } else {
      outbox = outbox.filter((o, i) => i < guard || !(o.op === 'upsert' && o.table === op.table && o.id === op.id));
    }
    outbox.push(op);
    saveOutbox();
    kick();
  };

  const dropQueued = (table, ids) => {
    if (!ids.length) return;
    const guard = sending ? 1 : 0;
    outbox = outbox.filter((o, i) => i < guard || !(o.table === table && ids.includes(o.id)));
  };

  const put = (table, row) => {
    const i = db[table].findIndex((r) => r.id === row.id);
    if (i >= 0) db[table][i] = row; else db[table].push(row);
    saveDb();
    enqueue({ op: 'upsert', table, id: row.id, row });
  };

  const remove = (table, id) => {
    db[table] = db[table].filter((r) => r.id !== id);
    if (table === 'workouts') {
      const exIds = db.exercises.filter((e) => e.workout_id === id).map((e) => e.id);
      db.exercises = db.exercises.filter((e) => e.workout_id !== id);
      db.sessions.forEach((s) => { if (s.workout_id === id) s.workout_id = null; });
      db.session_sets.forEach((s) => { if (exIds.includes(s.exercise_id)) s.exercise_id = null; });
      dropQueued('exercises', exIds);
      // queued rows are separate objects after a reload: clear the same links there
      outbox.forEach((o) => {
        if (!o.row) return;
        if (o.table === 'sessions' && o.row.workout_id === id) o.row.workout_id = null;
        if (o.table === 'session_sets' && exIds.includes(o.row.exercise_id)) o.row.exercise_id = null;
      });
    } else if (table === 'exercises') {
      db.session_sets.forEach((s) => { if (s.exercise_id === id) s.exercise_id = null; });
      outbox.forEach((o) => { if (o.row && o.table === 'session_sets' && o.row.exercise_id === id) o.row.exercise_id = null; });
    } else if (table === 'sessions') {
      const setIds = db.session_sets.filter((s) => s.session_id === id).map((s) => s.id);
      db.session_sets = db.session_sets.filter((s) => s.session_id !== id);
      dropQueued('session_sets', setIds);
    }
    saveDb();
    enqueue({ op: 'delete', table, id });
  };

  const request = (path, init) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), NET_TIMEOUT);
    return fetch(`${SB_URL}/${path}`, Object.assign({ signal: ctl.signal, cache: 'no-store' }, init)).finally(() => clearTimeout(t));
  };

  const send = (op) => (op.op === 'upsert'
    ? request(`${op.table}?on_conflict=id`, { method: 'POST', headers: Object.assign({ Prefer: 'resolution=merge-duplicates,return=minimal' }, HEADERS), body: JSON.stringify(op.row) })
    : request(`${op.table}?id=eq.${encodeURIComponent(op.id)}`, { method: 'DELETE', headers: Object.assign({ Prefer: 'return=minimal' }, HEADERS) }));

  const scheduleRetry = () => {
    offline = true;
    showStatus();
    clearTimeout(retryT);
    retryT = setTimeout(kick, backoff);
    backoff = Math.min(backoff * 2, 30000);
  };

  // Sends the outbox in order. Resolves true when it is empty.
  const flush = () => {
    if (flushP) return flushP;
    flushP = (async () => {
      while (outbox.length) {
        const op = outbox[0];
        let res;
        sending = true;
        try { res = await send(op); } catch (e) { res = null; } finally { sending = false; }
        const retryable = !res || res.status >= 500 || [401, 403, 408, 429].includes(res.status);
        if (retryable) { scheduleRetry(); return false; }
        if (!res.ok) {
          // The routine item a logged row points at may be gone (deleted elsewhere).
          // The name is stored on the row, so keep the log and drop only the link.
          const link = op.op === 'upsert' && !op.unlinked && { sessions: 'workout_id', session_sets: 'exercise_id' }[op.table];
          if (link && op.row[link] != null) {
            op.row[link] = null;
            op.unlinked = true;
            saveOutbox();
            continue;
          }
          console.warn('[gym] dropped a change the server refused', res.status, op);
          flash('One change could not be saved');
        }
        if (outbox[0] === op) outbox.shift();
        saveOutbox();
        backoff = 2000;
      }
      if (offline) { offline = false; showStatus(); }
      return true;
    })().finally(() => { flushP = null; });
    return flushP;
  };

  const kick = () => { clearTimeout(retryT); flush(); };

  /* ---------- sync down ---------- */

  let pulling = false;
  let renderQueued = false;

  const getRows = async (path) => {
    const res = await request(path, { headers: HEADERS });
    if (!res.ok) throw new Error(`${res.status}`);
    return res.json();
  };

  const pull = async () => {
    if (pulling) return;
    pulling = true;
    try {
      if (!(await flush())) return;
      const m = mutations;
      const [w, e, s, ss] = await Promise.all([
        getRows('workouts?select=*&order=position'),
        getRows('exercises?select=*&order=position'),
        getRows('sessions?select=*&order=started_at.desc&limit=40'),
        getRows('session_sets?select=*&order=completed_at.desc&limit=1000'),
      ]);
      if (m !== mutations || outbox.length) { setTimeout(pull, 1500); return; } // changed here meanwhile: go again
      db = { workouts: w, exercises: e, sessions: s, session_sets: ss, syncedAt: Date.now() };
      saveDb();
      loadError = false;
      tidy();
      softRender();
    } catch (err) {
      if (!db.syncedAt) { loadError = true; softRender(); }
    } finally {
      pulling = false;
    }
  };

  // Close out sessions left open. Empty ones are only stamped, never deleted here:
  // their sets may still be waiting to sync from another device.
  const tidy = () => {
    const now = Date.now();
    for (const s of db.sessions.slice()) {
      if (s.finished_at) continue;
      const last = lastActivity(s);
      if (now - last < STALE_MS) continue;
      put('sessions', Object.assign({}, s, { finished_at: new Date(last).toISOString() }));
    }
  };

  /* ---------- status pill ---------- */

  let flashT = null;

  const showStatus = () => {
    if (flashT) return;
    if (offline && outbox.length) {
      $status.textContent = `Offline · ${plural(outbox.length, 'change')} saved on this phone`;
      $status.hidden = false;
    } else {
      $status.hidden = true;
    }
  };

  const flash = (msg) => {
    clearTimeout(flashT);
    $status.textContent = msg;
    $status.hidden = false;
    flashT = setTimeout(() => { flashT = null; showStatus(); }, 1800);
  };

  /* ---------- rest timer ---------- */

  let actx = null;
  let beeps = [];
  let armedFor = 0;
  let wake = null;

  // Call from a tap. Creates or wakes the audio context; the beep is (re)armed
  // whenever the context is actually running, since iOS freezes it in the background.
  const audio = () => {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!actx && AC) {
        actx = new AC();
        actx.onstatechange = () => { if (actx.state === 'running') armBeep(); };
      }
      if (!actx) return;
      if (actx.state !== 'running') { const p = actx.resume(); if (p && p.catch) p.catch(() => {}); }
      else if (timer && armedFor !== timer.endsAt) armBeep();
    } catch (e) { /* no audio, the bar still shows */ }
  };

  const cancelBeep = () => {
    beeps.forEach((o) => { try { o.onended = null; o.stop(); o.disconnect(); } catch (e) { /* already stopped */ } });
    beeps = [];
    armedFor = 0;
  };

  const armBeep = () => {
    cancelBeep();
    if (!timer || !actx || actx.state !== 'running') return;
    const delay = (timer.endsAt - Date.now()) / 1000;
    if (delay <= 0.05) return;
    armedFor = timer.endsAt;
    try {
      [0, 0.24, 0.48].forEach((off) => {
        const o = actx.createOscillator(), g = actx.createGain();
        const t0 = actx.currentTime + delay + off;
        o.type = 'sine';
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.17);
        o.connect(g); g.connect(actx.destination);
        o.start(t0); o.stop(t0 + 0.2);
        beeps.push(o);
      });
    } catch (e) { /* ignore */ }
  };

  const holdWake = async (on) => {
    try {
      if (on && !wake && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        const w = await navigator.wakeLock.request('screen');
        wake = w;
        w.addEventListener('release', () => { if (wake === w) wake = null; });
      } else if (!on && wake) {
        const w = wake; wake = null; await w.release();
      }
    } catch (e) { /* not allowed right now */ }
  };

  const startTimer = (sec, label) => {
    const now = Date.now();
    timer = { startedAt: now, endsAt: now + sec * 1000, total: sec, label, buzzed: false };
    saveTimer();
    armBeep();
    holdWake(true);
    tick();
  };

  const stopTimer = () => {
    timer = null;
    saveTimer();
    cancelBeep();
    holdWake(false);
    tick();
  };

  const nudgeTimer = (delta) => {
    if (!timer) return;
    const now = Date.now();
    const left = Math.max(0, timer.endsAt - now);
    const next = Math.max(0, left + delta * 1000);
    timer.endsAt = now + next;
    timer.total = Math.max(1, Math.round((timer.endsAt - timer.startedAt) / 1000));
    timer.buzzed = next === 0 ? timer.buzzed : false;
    saveTimer();
    armBeep();
    if (next > 0) holdWake(true);
    tick();
  };

  // The bar is one continuous animation to the end time, not redrawn per tick.
  // It restarts only when the timer changes or the page returns to the foreground.
  let fillAnim = null;
  let fillKey = '';

  const glide = (resync) => {
    const key = timer ? `${timer.startedAt}:${timer.endsAt}` : '';
    if (key === fillKey && !resync) return;
    fillKey = key;
    const m = /^matrix\(([^,]+)/.exec(getComputedStyle($tFill).transform);
    const from = m ? Number(m[1]) : 0;
    if (fillAnim) { fillAnim.cancel(); fillAnim = null; }
    if (!timer) return;
    const now = Date.now();
    const left = timer.endsAt - now;
    if (left <= 0) return; // the bar is hidden once rest is over
    const span = Math.max(1, timer.endsAt - timer.startedAt);
    const ease = Math.min(300, left / 2); // slide to the new position after −15 / +15
    const at = Math.min(1, Math.max(0, (now + ease - timer.startedAt) / span));
    fillAnim = $tFill.animate([
      { transform: `scaleX(${from})`, offset: 0, easing: 'ease-out' },
      { transform: `scaleX(${at})`, offset: ease / left, easing: 'linear' },
      { transform: 'scaleX(1)', offset: 1 },
    ], { duration: left, fill: 'forwards' });
    fillAnim.startTime = document.timeline.currentTime; // start now, not on a later frame
  };

  const tick = () => {
    if (!timer) {
      glide();
      if (!$timer.hidden) { $timer.hidden = true; document.body.classList.remove('has-timer'); }
      return;
    }
    const now = Date.now();
    const leftMs = timer.endsAt - now;
    if (leftMs < -10 * 60e3) { stopTimer(); return; }
    const over = leftMs <= 0;
    if ($timer.hidden) { $timer.hidden = false; document.body.classList.add('has-timer'); }
    $timer.classList.toggle('over', over);
    $tTime.textContent = over ? 'Go' : clock(Math.ceil(leftMs / 1000));
    $tLabel.textContent = over ? `Rested ${clock((now - timer.startedAt) / 1000)}` : `Rest · ${timer.label}`;
    glide();
    if (over && !timer.buzzed) {
      timer.buzzed = true;
      saveTimer();
      try { if (navigator.vibrate) navigator.vibrate([180, 90, 180]); } catch (e) { /* unsupported */ }
      if (now - timer.endsAt < 5000) {
        document.body.classList.remove('rest-over');
        void document.body.offsetWidth;
        document.body.classList.add('rest-over');
        setTimeout(() => document.body.classList.remove('rest-over'), 2600);
      }
    }
    if (leftMs < -20000) holdWake(false);
  };

  $timer.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    audio();
    if (b.dataset.t === 'skip') stopTimer(); else nudgeTimer(Number(b.dataset.t));
  });

  /* ---------- drafts (typed but not yet checked) ---------- */

  if (!drafts || drafts.day !== dayKey()) drafts = { day: dayKey(), rows: {} };
  const draftKey = (exId, n) => `${exId}:${n}`;

  /* ---------- views ---------- */

  let editing = false;
  let pendingEdit = false;
  let loadError = false;
  let route = { name: 'home' };

  const readRoute = () => {
    const parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
    if (parts[0] === 'w' && parts[1]) return { name: 'workout', id: parts[1] };
    if (parts[0] === 's' && parts[1]) return { name: 'session', id: parts[1] };
    if (parts[0] === 'history') return { name: 'history' };
    return { name: 'home' };
  };

  const viewHome = () => {
    const list = workouts();
    const today = DAYS[new Date().getDay()];
    const todays = list.filter((w) => w.day === today);
    const dateLine = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    let line = dateLine;
    if (todays.length) line += ` · <b>${esc(todays.map((w) => w.name).join(' + '))}</b>`;
    else if (list.some((w) => w.day)) line += ` · Rest day · ${REST_DAY_NOTE}`;

    let body;
    if (!list.length && !db.syncedAt) {
      body = `<p class="empty">${loadError ? 'Can’t reach the database.<br><button class="quiet" data-act="retry">Try again</button>' : 'Loading…'}</p>`;
    } else if (!list.length) {
      body = '<p class="empty">No workouts yet.</p>';
    } else {
      body = `<div class="cards">${list.map((w) => {
        const exs = exercisesOf(w.id);
        const total = exs.reduce((a, e) => a + e.sets, 0);
        const cur = currentSession(w.id);
        const done = cur ? setsOf(cur.id).length : 0;
        const last = lastSession(w.id);
        let state = '', cls = '';
        if (cur && done) {
          if (cur.finished_at) { state = 'Done'; cls = 'is-done'; }
          else { state = `${done}/${Math.max(total, done)}`; cls = 'is-today'; }
        } else if (w.day === today) { state = 'Today'; cls = 'is-today'; }
        else if (last) state = relDay(last.started_at);
        const meta = [plural(exs.length, 'exercise'), plural(total, 'set'), w.note].filter(Boolean).join(' · ');
        return `<a class="card${w.day === today ? ' today' : ''}" href="#/w/${esc(w.id)}">
          <div class="card-main">
            <div class="card-name">${esc(w.name)}${w.day ? `<span class="card-day">${esc(w.day)}</span>` : ''}</div>
            <div class="card-meta">${esc(meta)}</div>
          </div>
          <span class="card-state ${cls}">${esc(state)}</span>${ICON.chev}
        </a>`;
      }).join('')}</div>`;
    }

    return `<header class="home-head"><h1>Gym</h1><p class="sub">${line}</p></header>
      ${body}
      <div class="home-foot">
        <button class="quiet" data-act="new-workout">+ New workout</button>
        <a class="quiet" href="#/history">History</a>
      </div>`;
  };

  const viewWorkout = (w) => {
    const exs = exercisesOf(w.id);
    const cur = currentSession(w.id);
    const curSets = cur ? setsOf(cur.id) : [];
    const total = exs.reduce((a, e) => a + e.sets, 0);
    const meta = [w.day, w.note, plural(total, 'set')].filter(Boolean).map(esc);
    if (cur && curSets.length) {
      meta.push(cur.finished_at
        ? `<b>Done · ${Math.max(1, Math.round((ts(cur.finished_at) - ts(cur.started_at)) / 60000))} min</b>`
        : `<b id="elapsed" data-from="${ts(cur.started_at)}">${clock((Date.now() - ts(cur.started_at)) / 1000)}</b>`);
    }

    const blocks = exs.map((ex) => {
      const prev = prevFor(ex, cur && cur.id);
      const mine = curSets.filter((s) => s.exercise_id === ex.id);
      const rows = rowCount(ex, mine);
      const hitTop = ex.rep_max && ex.sets > 0 && Array.from({ length: Math.min(ex.sets | 0, 30) }, (_, i) => prev[i + 1]).every((p) => p && p.reps >= ex.rep_max);
      let html = '';
      for (let n = 1; n <= rows; n++) {
        const done = mine.find((s) => s.set_number === n);
        const p = prev[n];
        const d = drafts.rows[draftKey(ex.id, n)] || {};
        let wPh = '', rPh = '';
        if (!done) {
          if (p) { wPh = fmtW(p.weight); rPh = p.reps == null ? '' : String(p.reps); }
          const above = mine.find((s) => s.set_number === n - 1);
          const pAbove = prev[n - 1];
          // No history, or a different load than last time: carry the set above down.
          const carry = above && (!p
            || (above.weight == null ? p.weight != null
              : pAbove && Number(pAbove.weight) === Number(p.weight) && Number(above.weight) !== Number(pAbove.weight)));
          if (carry) { wPh = fmtW(above.weight); rPh = above.reps == null ? '' : String(above.reps); }
        }
        const wVal = done ? fmtW(done.weight) : (d.w || '');
        const rVal = done ? String(done.reps) : (d.r || '');
        html += `<div class="grid row${done ? ' done' : ''}" data-n="${n}">
          <span class="num">${n}</span>
          <span class="prev">${p ? esc(fmtSet(p)) : '—'}</span>
          <input class="w" type="text" inputmode="decimal" autocomplete="off" autocorrect="off" enterkeyhint="done" maxlength="7" aria-label="Weight, set ${n}" value="${esc(wVal)}" placeholder="${esc(wPh)}">
          <input class="r" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" enterkeyhint="done" maxlength="4" aria-label="Reps, set ${n}" value="${esc(rVal)}" placeholder="${esc(rPh)}">
          <button type="button" class="check" data-act="check" aria-pressed="${done ? 'true' : 'false'}" aria-label="${done ? 'Undo' : 'Complete'} set ${n}">${ICON.check}</button>
        </div>`;
      }
      const target = [ex.rep_min ? `${ex.sets} × ${fmtReps(ex)}` : plural(ex.sets, 'set'), `rest ${clock(ex.rest_seconds)}`].join(' · ');
      return `<section class="ex" data-ex="${esc(ex.id)}">
        <div class="ex-head"><h2>${esc(ex.name)}</h2>${hitTop ? '<span class="chip">Add weight</span>' : ''}</div>
        <p class="target">${esc(target)}</p>
        <div class="grid head" aria-hidden="true"><span>Set</span><span>Previous</span><span>lbs</span><span>Reps</span><span></span></div>
        ${html}
        <div class="ex-actions">
          <button type="button" data-act="add-set">+ Add set</button>
          <button type="button" data-act="rm-set"${rows <= 1 ? ' disabled' : ''}>− Remove set</button>
        </div>
      </section>`;
    }).join('');

    const active = cur && !cur.finished_at && curSets.length;
    return `<header class="bar">
        <a href="#/" aria-label="Back to workouts">${ICON.back}Workouts</a>
        <button type="button" data-act="edit">Edit</button>
      </header>
      <div class="w-head"><h1>${esc(w.name)}</h1><p class="sub">${meta.join(' · ')}</p></div>
      ${blocks || '<p class="empty">No exercises yet. Tap Edit to add some.</p>'}
      ${active ? '<button type="button" class="primary" data-act="finish">Finish workout</button>' : ''}`;
  };

  const restOptions = (sec) => {
    const steps = REST_STEPS.includes(sec) ? REST_STEPS : REST_STEPS.concat(sec).sort((a, b) => a - b);
    return steps.map((s) => `<option value="${s}"${s === sec ? ' selected' : ''}>${clock(s)}</option>`).join('');
  };

  const viewEdit = (w) => {
    const exs = exercisesOf(w.id);
    return `<header class="bar">
        <a href="#/" aria-label="Back to workouts">${ICON.back}Workouts</a>
        <button type="button" class="strong" data-act="done">Done</button>
      </header>
      <input class="field" data-f="w-name" value="${w.name === 'New workout' ? '' : esc(w.name)}" placeholder="Workout name" aria-label="Workout name" autocomplete="off" maxlength="40">
      <div class="field-row">
        <select data-f="w-day" aria-label="Day">
          <option value="">Any day</option>
          ${WEEK.map((d) => `<option value="${d}"${w.day === d ? ' selected' : ''}>${d}</option>`).join('')}
        </select>
        <input data-f="w-note" value="${esc(w.note || '')}" placeholder="Note (optional)" aria-label="Note" autocomplete="off" maxlength="60">
      </div>
      <div class="edit-list">${exs.map((ex, i) => `<section class="edit-ex" data-ex="${esc(ex.id)}">
        <input data-f="name" value="${esc(ex.name)}" placeholder="Exercise name" aria-label="Exercise name" autocomplete="off" maxlength="60">
        <div class="edit-row">
          <label>Sets<input data-f="sets" type="text" inputmode="numeric" pattern="[0-9]*" value="${ex.sets}" maxlength="2" autocomplete="off"></label>
          <label>Reps<span class="pair">
            <input data-f="rmin" type="text" inputmode="numeric" pattern="[0-9]*" value="${ex.rep_min || ''}" maxlength="3" autocomplete="off" aria-label="Fewest reps"><i>–</i>
            <input data-f="rmax" type="text" inputmode="numeric" pattern="[0-9]*" value="${ex.rep_max || ''}" maxlength="3" autocomplete="off" aria-label="Most reps">
          </span></label>
          <label>Rest<select data-f="rest">${restOptions(ex.rest_seconds)}</select></label>
        </div>
        <div class="edit-tools">
          <span>
            <button type="button" data-act="up" aria-label="Move up"${i === 0 ? ' disabled' : ''}>↑</button>
            <button type="button" data-act="down" aria-label="Move down"${i === exs.length - 1 ? ' disabled' : ''}>↓</button>
          </span>
          <button type="button" class="rm" data-act="del-ex">Remove</button>
        </div>
      </section>`).join('')}</div>
      <form class="add-ex" data-form="add-ex" autocomplete="off">
        <h3>Add exercise</h3>
        <input name="name" placeholder="Name" aria-label="New exercise name" maxlength="60" required>
        <div class="add-row">
          <label>Sets<input name="sets" type="text" inputmode="numeric" pattern="[0-9]*" value="3" maxlength="2"></label>
          <label>Reps<span class="pair">
            <input name="rmin" type="text" inputmode="numeric" pattern="[0-9]*" value="10" maxlength="3" aria-label="Fewest reps"><i>–</i>
            <input name="rmax" type="text" inputmode="numeric" pattern="[0-9]*" value="15" maxlength="3" aria-label="Most reps">
          </span></label>
          <button type="submit" class="primary">Add</button>
        </div>
      </form>
      <button type="button" class="danger" data-act="del-workout">Delete workout</button>`;
  };

  const viewHistory = () => {
    const rows = db.sessions
      .map((s) => ({ s, n: setsOf(s.id).length }))
      .filter((x) => x.n)
      .sort((a, b) => ts(b.s.started_at) - ts(a.s.started_at));
    return `<header class="bar"><a href="#/" aria-label="Back to workouts">${ICON.back}Workouts</a></header>
      <div class="w-head"><h1>History</h1></div>
      ${rows.length ? `<div class="list">${rows.map(({ s, n }) => {
        const mins = s.finished_at ? `${Math.max(1, Math.round((ts(s.finished_at) - ts(s.started_at)) / 60000))} min` : 'in progress';
        return `<a href="#/s/${esc(s.id)}">
          <div class="l-main"><div class="l-name">${esc(s.workout_name)}</div><div class="l-meta">${esc(longDate(s.started_at))} · ${plural(n, 'set')} · ${mins}</div></div>${ICON.chev}
        </a>`;
      }).join('')}</div>` : '<p class="empty">Nothing logged yet.</p>'}`;
  };

  const viewSession = (s) => {
    const sets = setsOf(s.id).sort((a, b) => ts(a.completed_at) - ts(b.completed_at));
    const groups = [];
    for (const x of sets) {
      let g = groups.find((y) => y.key === (x.exercise_id || norm(x.exercise_name)));
      if (!g) { g = { key: x.exercise_id || norm(x.exercise_name), name: x.exercise_name, sets: [] }; groups.push(g); }
      g.sets.push(x);
    }
    const mins = s.finished_at ? ` · ${Math.max(1, Math.round((ts(s.finished_at) - ts(s.started_at)) / 60000))} min` : '';
    return `<header class="bar"><a href="#/history" aria-label="Back to history">${ICON.back}History</a></header>
      <div class="w-head"><h1>${esc(s.workout_name)}</h1><p class="sub">${esc(longDate(s.started_at))} · ${plural(sets.length, 'set')}${mins}</p></div>
      ${groups.map((g) => `<section class="log"><h2>${esc(g.name)}</h2>
        ${g.sets.sort((a, b) => a.set_number - b.set_number).map((x) => `<p><span>${x.set_number}</span><b>${esc(fmtSet(x))}</b></p>`).join('')}
      </section>`).join('')}
      <button type="button" class="danger" data-act="del-session" data-id="${esc(s.id)}">Delete session</button>`;
  };

  const render = () => {
    renderQueued = false;
    let html;
    if (route.name === 'workout') {
      const w = byId('workouts', route.id);
      html = w ? (editing ? viewEdit(w) : viewWorkout(w)) : null;
    } else if (route.name === 'session') {
      const s = byId('sessions', route.id);
      html = s ? viewSession(s) : null;
    } else if (route.name === 'history') {
      html = viewHistory();
    }
    if (html == null) {
      if (route.name !== 'home' && db.syncedAt) { location.replace('#/'); return; }
      html = viewHome();
    }
    $app.innerHTML = html;
  };

  // Re-render after a background sync, but never under the user's fingers.
  const softRender = () => {
    const a = document.activeElement;
    if (a && $app.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) { renderQueued = true; return; }
    render();
  };

  const go = () => {
    const next = readRoute();
    const changed = next.name !== route.name || next.id !== route.id;
    route = next;
    editing = route.name === 'workout' && pendingEdit;
    pendingEdit = false;
    render();
    if (changed) window.scrollTo(0, 0);
    if (editing) {
      const f = $app.querySelector('[data-f="w-name"]');
      if (f) f.focus();
    }
  };

  /* ---------- actions ---------- */

  const shake = (row, input) => {
    row.classList.remove('shake');
    void row.offsetWidth;
    row.classList.add('shake');
    if (input) input.focus();
  };

  // Destructive buttons ask for a second tap rather than a native confirm dialog,
  // which some browsers and embedded views suppress (answering "Cancel").
  let armed = null;
  let armedT = null;

  const disarm = () => {
    clearTimeout(armedT);
    if (armed && armed.isConnected) { armed.textContent = armed.dataset.label; armed.classList.remove('armed'); }
    armed = null;
  };

  const confirmTap = (b, label) => {
    if (armed === b) { clearTimeout(armedT); armed = null; return true; }
    disarm();
    armed = b;
    b.dataset.label = b.textContent;
    b.textContent = label;
    b.classList.add('armed');
    armedT = setTimeout(disarm, 4000);
    return false;
  };

  const startSession = (w) => {
    // one live session at a time: close any other that is still open
    for (const s of db.sessions.slice()) {
      if (s.finished_at || s.workout_id === w.id) continue;
      put('sessions', Object.assign({}, s, { finished_at: new Date(lastActivity(s)).toISOString() }));
    }
    const s = { id: uid(), workout_id: w.id, workout_name: w.name, started_at: nowIso(), finished_at: null };
    put('sessions', s);
    return s;
  };

  const actions = {
    retry() { loadError = false; render(); pull(); },

    'new-workout'() {
      const pos = db.workouts.reduce((m, w) => Math.max(m, w.position), -1) + 1;
      const w = { id: uid(), name: 'New workout', day: null, note: null, position: pos };
      put('workouts', w);
      pendingEdit = true;
      location.hash = `#/w/${w.id}`;
    },

    edit() { editing = true; render(); window.scrollTo(0, 0); },
    done() { editing = false; render(); window.scrollTo(0, 0); },

    check({ ex, row }) {
      if (!ex || !row) return;
      audio();
      const w = byId('workouts', ex.workout_id);
      const n = Number(row.dataset.n);
      const key = draftKey(ex.id, n);
      let cur = currentSession(w.id);
      const existing = cur && db.session_sets.find((s) => s.session_id === cur.id && s.exercise_id === ex.id && s.set_number === n);

      if (existing) {
        drafts.rows[key] = { w: fmtW(existing.weight), r: String(existing.reps) };
        saveDrafts();
        remove('session_sets', existing.id);
        if (!setsOf(cur.id).length) remove('sessions', cur.id);
        render();
        return;
      }

      const wIn = row.querySelector('.w'), rIn = row.querySelector('.r');
      let weight = parseWeight(wIn.value.trim() || wIn.placeholder);
      const reps = parseCount(rIn.value.trim() || rIn.placeholder);
      if (weight === 0) weight = null; // typing 0 logs a bodyweight set
      if (Number.isNaN(weight)) return shake(row, wIn);
      if (Number.isNaN(reps)) return shake(row, rIn);

      if (!cur) cur = startSession(w);
      else if (cur.finished_at) put('sessions', Object.assign({}, cur, { finished_at: null }));
      put('session_sets', { id: uid(), session_id: cur.id, exercise_id: ex.id, exercise_name: ex.name, set_number: n, weight, reps, completed_at: nowIso() });
      delete drafts.rows[key];
      saveDrafts();
      startTimer(ex.rest_seconds, ex.name);
      render();
    },

    'add-set'({ ex }) {
      if (!ex || ex.sets >= 20) return;
      put('exercises', Object.assign({}, ex, { sets: ex.sets + 1 }));
      render();
    },

    'rm-set'({ ex }) {
      if (!ex) return;
      const cur = currentSession(ex.workout_id);
      const mine = cur ? setsOf(cur.id).filter((s) => s.exercise_id === ex.id) : [];
      const rows = rowCount(ex, mine);
      if (rows <= 1) return;
      const done = mine.find((s) => s.set_number === rows);
      if (done) {
        remove('session_sets', done.id);
        if (!setsOf(cur.id).length) remove('sessions', cur.id);
      }
      delete drafts.rows[draftKey(ex.id, rows)];
      saveDrafts();
      if (ex.sets >= rows) put('exercises', Object.assign({}, ex, { sets: rows - 1 }));
      render();
    },

    finish() {
      const cur = route.name === 'workout' && currentSession(route.id);
      if (cur && !cur.finished_at) {
        const n = setsOf(cur.id).length;
        put('sessions', Object.assign({}, cur, { finished_at: nowIso() }));
        flash(`Saved · ${plural(n, 'set')}`);
      }
      stopTimer();
      location.hash = '#/';
    },

    up({ ex }) { move(ex, -1); },
    down({ ex }) { move(ex, 1); },

    'del-ex'({ ex, b }) {
      if (!ex) return;
      if (!confirmTap(b, 'Tap again to remove')) return;
      remove('exercises', ex.id);
      render();
    },

    'del-workout'({ b }) {
      const w = byId('workouts', route.id);
      if (!w) return;
      if (!confirmTap(b, 'Tap again to delete')) return;
      remove('workouts', w.id);
      location.hash = '#/';
    },

    'del-session'({ b }) {
      const s = byId('sessions', b.dataset.id);
      if (!s) return;
      if (!confirmTap(b, 'Tap again to delete')) return;
      remove('sessions', s.id);
      location.hash = '#/history';
    },
  };

  const move = (ex, dir) => {
    if (!ex) return;
    const list = exercisesOf(ex.workout_id);
    const i = list.findIndex((e) => e.id === ex.id), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((e, k) => { if (e.position !== k) put('exercises', Object.assign({}, e, { position: k })); });
    render();
  };

  $app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (armed && armed !== b) disarm();
    if (!b || b.disabled) return;
    const exEl = b.closest('[data-ex]');
    const fn = actions[b.dataset.act];
    if (fn) fn({ b, row: b.closest('.row'), ex: exEl && byId('exercises', exEl.dataset.ex) });
  });

  // Typing in a set row: keep drafts for open rows.
  $app.addEventListener('input', (e) => {
    const el = e.target;
    const row = el.closest && el.closest('.row');
    if (!row || row.classList.contains('done')) return;
    const exEl = row.closest('[data-ex]');
    drafts.rows[draftKey(exEl.dataset.ex, row.dataset.n)] = { w: row.querySelector('.w').value, r: row.querySelector('.r').value };
    saveDrafts();
  });

  $app.addEventListener('change', (e) => {
    const el = e.target;
    const row = el.closest('.row');
    const exEl = el.closest('[data-ex]');
    const ex = exEl && byId('exercises', exEl.dataset.ex);

    // Correcting a set that is already checked off.
    if (row && row.classList.contains('done') && ex) {
      const cur = currentSession(ex.workout_id);
      const set = cur && db.session_sets.find((s) => s.session_id === cur.id && s.exercise_id === ex.id && s.set_number === Number(row.dataset.n));
      if (!set) return;
      const wIn = row.querySelector('.w'), rIn = row.querySelector('.r');
      let weight = parseWeight(wIn.value);
      const reps = parseCount(rIn.value);
      if (weight === 0) { weight = null; wIn.value = ''; }
      if (Number.isNaN(weight) || Number.isNaN(reps)) {
        wIn.value = fmtW(set.weight); rIn.value = String(set.reps);
        return shake(row);
      }
      put('session_sets', Object.assign({}, set, { weight, reps }));
      return;
    }

    const f = el.dataset.f;
    if (!f) return;

    if (f.startsWith('w-')) {
      const w = byId('workouts', route.id);
      if (!w) return;
      if (f === 'w-name') {
        const name = el.value.trim();
        if (!name) { el.value = w.name === 'New workout' ? '' : w.name; return; }
        put('workouts', Object.assign({}, w, { name }));
      } else if (f === 'w-day') {
        put('workouts', Object.assign({}, w, { day: el.value || null }));
      } else if (f === 'w-note') {
        put('workouts', Object.assign({}, w, { note: el.value.trim() || null }));
      }
      return;
    }

    if (!ex) return;
    if (f === 'name') {
      const name = el.value.trim();
      if (!name) { el.value = ex.name; return; }
      put('exercises', Object.assign({}, ex, { name }));
    } else if (f === 'sets') {
      const n = parseCount(el.value);
      if (Number.isNaN(n) || n > 20) { el.value = ex.sets; return; }
      put('exercises', Object.assign({}, ex, { sets: n }));
    } else if (f === 'rmin' || f === 'rmax') {
      const minEl = exEl.querySelector('[data-f="rmin"]'), maxEl = exEl.querySelector('[data-f="rmax"]');
      const r = el.value.trim() === '' ? { rep_min: null, rep_max: null } : repRange(minEl.value, maxEl.value, f === 'rmin' ? 'min' : 'max');
      minEl.value = r.rep_min || '';
      maxEl.value = r.rep_max || '';
      put('exercises', Object.assign({}, ex, r));
    } else if (f === 'rest') {
      put('exercises', Object.assign({}, ex, { rest_seconds: Number(el.value) || ex.rest_seconds }));
    }
  });

  $app.addEventListener('submit', (e) => {
    const form = e.target;
    if (form.dataset.form !== 'add-ex') return;
    e.preventDefault();
    const w = byId('workouts', route.id);
    const name = form.elements.name.value.trim();
    if (!w || !name) { form.elements.name.focus(); return; }
    const sets = parseCount(form.elements.sets.value);
    const reps = repRange(form.elements.rmin.value, form.elements.rmax.value);
    const pos = exercisesOf(w.id).reduce((m, x) => Math.max(m, x.position), -1) + 1;
    put('exercises', Object.assign({
      id: uid(), workout_id: w.id, name,
      sets: Number.isNaN(sets) ? 3 : Math.min(sets, 20),
      rest_seconds: defaultRest(reps.rep_min), position: pos,
    }, reps));
    render();
    const f = $app.querySelector('.add-ex input[name="name"]');
    if (f) f.focus();
  });

  // Tap a number to replace it; Enter closes the keyboard.
  $app.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el.tagName === 'INPUT' && el.closest('.row, .edit-row, .add-row')) {
      setTimeout(() => { try { el.select(); } catch (err) { /* ignore */ } }, 0);
    }
  });

  $app.addEventListener('focusout', () => {
    if (renderQueued) setTimeout(() => { if (renderQueued) softRender(); }, 50);
  });

  $app.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.closest('form')) e.target.blur();
  });

  /* ---------- lifecycle ---------- */

  setInterval(() => {
    tick();
    const el = document.getElementById('elapsed');
    if (el) el.textContent = clock((Date.now() - Number(el.dataset.from)) / 1000);
  }, 250);

  window.addEventListener('hashchange', go);
  window.addEventListener('online', kick);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (drafts.day !== dayKey()) { drafts = { day: dayKey(), rows: {} }; saveDrafts(); }
    if (actx && actx.state !== 'running') { try { const p = actx.resume(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* needs a tap */ } }
    glide(true);
    if (timer) { armBeep(); if (timer.endsAt > Date.now()) holdWake(true); }
    tick();
    if (outbox.length) kick();
    if (Date.now() - db.syncedAt > 60000) pull(); else softRender();
  });

  window.addEventListener('pageshow', (e) => { if (e.persisted) { tick(); softRender(); } });

  // Any tap can wake the audio context, e.g. after a reload with a timer running.
  document.addEventListener('click', () => { if (timer) audio(); }, true);

  // Another tab of this page changed something: adopt its saved state.
  window.addEventListener('storage', (e) => {
    if (e.key === LS.db) { db = Object.assign(emptyDb(), store.get(LS.db, {})); softRender(); }
    else if (e.key === LS.outbox && !sending) outbox = store.get(LS.outbox, []);
    else if (e.key === LS.timer) { timer = store.get(LS.timer, null); cancelBeep(); tick(); }
    else if (e.key === LS.drafts) { const d = store.get(LS.drafts, null); if (d && d.day === dayKey()) drafts = d; }
  });

  tidy();
  go();
  tick();
  if (timer && timer.endsAt > Date.now()) holdWake(true);
  pull();

  const swOk = location.protocol === 'https:' || /[?&]sw=1/.test(location.search);
  if ('serviceWorker' in navigator && swOk) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('/gym/sw.js', { scope: '/gym/' }).catch(() => {}); });
  }
})();
