// Everything the couple changes lives in one object, saved to this browser's localStorage.
// Export / import moves it between devices (or to Daina) as a JSON file.

import { DEFAULT_CONFIG } from "./defaults.js";

const KEY = "venue-hunt-cc:v1";

const DEFAULT_UI = {
  tab: "overview",
  filters: { q: "", regions: [], show: { top: true, fit: true, wild: true, over: true, out: false }, quick: [], star: false, keys: [], sort: "rank" },
  venueView: "table",
  layers: { lines: true, names: true, cities: true, airports: false, vnames: false },
  panel: "shown",
  theme: "auto",
  costN: "plan",
  budget: { venue: null, compare: [] },
  vendorFilters: { cat: "all", region: "auto", q: "", sort: "fit", star: false },
  norte: { q: "", sort: "rank", out: false, view: "table" },
};

function clone(x) { return JSON.parse(JSON.stringify(x)); }

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== "object" || base === null) return over === undefined ? base : over;
  const out = Object.assign({}, base);
  if (over && typeof over === "object" && !Array.isArray(over)) {
    for (const k of Object.keys(over)) out[k] = k in base ? merge(base[k], over[k]) : over[k];
  }
  return out;
}

// The brief used to hold exactly two Saturdays in `dates`; now there's one wedding date
// plus `altDates`.
function migrateDates(cfg, saved) {
  if (saved && Array.isArray(saved.dates) && !Array.isArray(saved.altDates)) cfg.altDates = saved.dates.filter((x) => x !== cfg.date);
  delete cfg.dates;
}

// earlier briefs also weighed taqueros and party end time; the couple now scores four things only
function dropTaqWeight(cfg) {
  if (!cfg || !cfg.weights) return;
  if ("end" in cfg.weights || "taq" in cfg.weights) cfg.weights = clone(DEFAULT_CONFIG.weights);
}

// the first brief planned for 91 invited (57 expected, 60-70, plan 65); on Oct 25, 2026 the list
// grew to 125. Briefs still on those old numbers move to the new ones; edited ones are left alone.
function bumpGuests(cfg) {
  const g = cfg && cfg.guests;
  if (g && g.invited === 91 && g.expected === 57 && g.low === 60 && g.high === 70 && g.plan === 65) cfg.guests = { ...clone(DEFAULT_CONFIG.guests), teens: g.teens };
}

// Kyle, Nov 30, 2026: 56 guests in total everywhere, no rooms and no flights paid by the couple.
// Every saved brief moves to this once; later edits stick.
function fiftySix(cfg, saved) {
  if (saved && saved.rules === 56) return;
  cfg.guests = { ...cfg.guests, expected: 56, low: 56, high: 56, plan: 56 };
  cfg.norte.guests = { low: 56, plan: 56, high: 56 };
  cfg.weekend.rooms.on = false;
  cfg.weekend.flights.on = false;
  cfg.rules = 56;
}

// Kyle, Dec 13, 2026: far more of the guest list can come to Saltillo, so that tab plans for 85.
function norte85(cfg, saved) {
  if (saved && saved.norte85) return;
  cfg.norte.guests = { ...DEFAULT_CONFIG.norte.guests };
  cfg.norte85 = 1;
}

// Kyle, Dec 11, 2026: tacos are the main course with a few street-food sides, not a buffet with a
// taco station; his Saltillo taqueros cost about US$2,000 flat. Untouched cards follow once.
function tacosMain(cfg, saved) {
  if (saved && saved.tacosMain) return;
  const v = Array.isArray(cfg.vision) ? cfg.vision : [];
  const pick = (id) => DEFAULT_CONFIG.vision.find((x) => x.id === id);
  for (const [id, old] of [["v-buffet", 750], ["v-taco", 150]]) {
    const c = v.find((x) => x.id === id), d = pick(id);
    if (c && d && +c.rate === old && c.unit === "guest") Object.assign(c, { title: d.title, text: d.text, rate: d.rate });
    if (c && d && d.stationRate && c.stationRate == null) c.stationRate = d.stationRate;
  }
  if (cfg.norte && !(+cfg.norte.tacoFlatUsd > 0)) cfg.norte.tacoFlatUsd = DEFAULT_CONFIG.norte.tacoFlatUsd;
  cfg.tacosMain = 1;
}

// the first Saltillo weights (60 / 30 / 10) moved to 70 / 30 / 0 on Oct 27; untouched briefs follow
function bumpNorteWeights(cfg) {
  const w = cfg && cfg.norte && cfg.norte.weights;
  if (w && w.setting === 60 && w.cost === 30 && w.near === 10) cfg.norte.weights = clone(DEFAULT_CONFIG.norte.weights);
}

// the full open bar (MXN 350 a guest) became a partial one on Oct 27; an untouched card follows
function partialBar(cfg) {
  const c = cfg && Array.isArray(cfg.vision) && cfg.vision.find((x) => x.id === "v-bar");
  const d = DEFAULT_CONFIG.vision.find((x) => x.id === "v-bar");
  if (c && d && c.title === "Open bar" && +c.rate === 350) Object.assign(c, { title: d.title, text: d.text, rate: d.rate });
}

function fresh() {
  return { cfg: clone(DEFAULT_CONFIG), venues: {}, vendors: {}, customVendors: [], customVenues: [], ui: clone(DEFAULT_UI), saved: null };
}

function load() {
  const s = fresh();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return s;
    const d = JSON.parse(raw);
    s.cfg = merge(s.cfg, d.cfg || {});
    migrateDates(s.cfg, d.cfg);
    dropTaqWeight(s.cfg);
    bumpGuests(s.cfg);
    bumpNorteWeights(s.cfg);
    partialBar(s.cfg);
    fiftySix(s.cfg, d.cfg);
    norte85(s.cfg, d.cfg);
    tacosMain(s.cfg, d.cfg);
    if (!Array.isArray(s.cfg.vision) || !s.cfg.vision.length) s.cfg.vision = clone(DEFAULT_CONFIG.vision);
    s.venues = d.venues || {};
    s.vendors = d.vendors || {};
    s.customVendors = d.customVendors || [];
    s.customVenues = d.customVenues || [];
    s.ui = merge(s.ui, d.ui || {});
    s.saved = d.saved || null;
  } catch (e) { /* storage unavailable or corrupt: start fresh */ }
  return s;
}

export const S = load();
const subs = new Set();

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      S.saved = new Date().toISOString();
      localStorage.setItem(KEY, JSON.stringify({ cfg: S.cfg, venues: S.venues, vendors: S.vendors, customVendors: S.customVendors, customVenues: S.customVenues, ui: S.ui, saved: S.saved }));
    } catch (e) { /* private mode or quota: keep working in memory */ }
  }, 250);
}

// reason: "cfg" reprices everything; "venue", "vendor" and "ui" only redraw
export function commit(reason = "cfg") {
  save();
  subs.forEach((fn) => fn(reason));
}
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }

export function venueState(key) {
  if (!S.venues[key]) S.venues[key] = { star: false, stage: "none", notes: "", quote: 0 };
  return S.venues[key];
}
export function vendorState(id) {
  if (!S.vendors[id]) S.vendors[id] = { star: false, stage: "none", notes: "" };
  return S.vendors[id];
}

export function resetConfig(part) {
  if (part === "vision") S.cfg.vision = clone(DEFAULT_CONFIG.vision);
  else if (part === "weights") S.cfg.weights = clone(DEFAULT_CONFIG.weights);
  else S.cfg = clone(DEFAULT_CONFIG);
  commit("cfg");
}

export function exportState() {
  const payload = { app: "venue-hunt-command-center", version: 1, exported: new Date().toISOString(), cfg: S.cfg, venues: S.venues, vendors: S.vendors, customVendors: S.customVendors, customVenues: S.customVenues };
  const blob = new Blob([JSON.stringify(payload, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `venue-hunt-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

export function importState(text) {
  const d = JSON.parse(text);
  if (d.app !== "venue-hunt-command-center") throw new Error("That file isn't a Command Center export.");
  S.cfg = merge(clone(DEFAULT_CONFIG), d.cfg || {});
  migrateDates(S.cfg, d.cfg);
  dropTaqWeight(S.cfg);
  fiftySix(S.cfg, d.cfg);
  norte85(S.cfg, d.cfg);
  tacosMain(S.cfg, d.cfg);
  if (!Array.isArray(S.cfg.vision) || !S.cfg.vision.length) S.cfg.vision = clone(DEFAULT_CONFIG.vision);
  S.venues = d.venues || {};
  S.vendors = d.vendors || {};
  S.customVendors = d.customVendors || [];
  S.customVenues = d.customVenues || [];
  commit("cfg");
}

export function wipeAll() {
  try { localStorage.removeItem(KEY); } catch (e) { /* nothing saved */ }
  location.reload();
}
