// Merge two copies of Motif state (server + this device).
// Shared by the sync function and the browser app (the build inlines this file
// into index.html with the `export ` keywords stripped, so both sides run
// byte-identical merge code — change it here only).
//
// A Motif sync document is:
//   { version, items, tombs, meta, updatedAt }
//     items : [ line, ... ]          each line carries `updated` (ms)
//     tombs : { lineId: deletedAtMs } a deleted line; newest change per id wins
//     meta  : { updated, sortBy, lineOrder, onboarded, streak, stats }
//
// The sync unit is the whole line: for each line id the newest `updated` wins,
// whether that is an edit or a delete. `meta` is one last-write-wins block by
// meta.updated, except the monotonic stats counters and streak.best, which take
// the max of both sides so they never regress.

const TOMB_TTL = 365 * 24 * 3600 * 1000;

// Keep the whole line object (it is all persistent data). We deliberately do NOT
// whitelist fields: a whitelist silently drops anything added later (e.g.
// varGroups), which is exactly the class of bug we want to avoid. We only drop
// values that cannot survive JSON and guarantee an id + updated.
export function portableLine(l) {
  const o = {};
  for (const k of Object.keys(l)) {
    if (l[k] === undefined || typeof l[k] === 'function') continue;
    o[k] = l[k];
  }
  if (typeof o.updated !== 'number') o.updated = 0;
  return o;
}

function mergeMeta(a, b) {
  const ma = a || {}, mb = b || {};
  // newest block wins for the ordinary fields
  const newer = (mb.updated || 0) >= (ma.updated || 0) ? mb : ma;
  const older = newer === mb ? ma : mb;
  const sa = ma.stats || {}, sb = mb.stats || {};
  const stats = {};
  for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
    stats[k] = Math.max(sa[k] || 0, sb[k] || 0); // monotonic counters never regress
  }
  const strA = ma.streak || {}, strB = mb.streak || {};
  const streakNewer = newer.streak || {};
  const streak = {
    lastDate: streakNewer.lastDate != null ? streakNewer.lastDate : (older.streak || {}).lastDate || null,
    count: streakNewer.count || 0,
    best: Math.max(strA.best || 0, strB.best || 0), // best is monotonic
  };
  return {
    updated: Math.max(ma.updated || 0, mb.updated || 0),
    sortBy: newer.sortBy || older.sortBy || 'custom',
    lineOrder: Array.isArray(newer.lineOrder) ? newer.lineOrder : (older.lineOrder || []),
    collections: Array.isArray(newer.collections) ? newer.collections
                : (Array.isArray(older.collections) ? older.collections : []),
    settings: (newer.settings && typeof newer.settings === 'object') ? newer.settings
            : (older.settings || {}),
    journal: mergeJournal(ma.journal, mb.journal),
    dailyLog: mergeDailyLog(ma.dailyLog, mb.dailyLog),
    onboarded: !!(ma.onboarded || mb.onboarded), // once onboarded, stays onboarded
    streak,
    stats,
  };
}

// End-of-day reviews: keep every date, newest entry per date wins.
function mergeJournal(a, b) {
  const m = new Map();
  for (const src of [a || [], b || []])
    for (const e of src) {
      if (!e || !e.date) continue;
      const have = m.get(e.date);
      if (!have || (e.updated || 0) > (have.updated || 0)) m.set(e.date, e);
    }
  return [...m.values()].sort((x, y) => (x.date < y.date ? -1 : 1));
}
// Per-day activity counters: max per field (safe under converge-then-increment).
function mergeDailyLog(a, b) {
  const out = {};
  for (const src of [a || {}, b || {}])
    for (const [d, v] of Object.entries(src)) {
      const c = out[d] || (out[d] = { sessions: 0, asked: 0, correct: 0, cardsGot: 0, paths: [] });
      c.sessions = Math.max(c.sessions, v.sessions || 0);
      c.asked    = Math.max(c.asked, v.asked || 0);
      c.correct  = Math.max(c.correct, v.correct || 0);
      c.cardsGot = Math.max(c.cardsGot, v.cardsGot || 0);
      for (const id of (v.paths || v.lines || [])) if (c.paths.indexOf(id) < 0) c.paths.push(id);
    }
  return out;
}

export function mergeDocs(a, b) {
  // tombstones: newest delete time per id
  const tombs = {};
  for (const src of [a.tombs || {}, b.tombs || {}])
    for (const [id, t] of Object.entries(src)) if (!tombs[id] || t > tombs[id]) tombs[id] = t;

  // lines: newest `updated` wins per id
  const byId = new Map();
  for (const src of [a.items || [], b.items || []])
    for (const l of src) {
      if (!l || typeof l.id !== 'string') continue;
      const have = byId.get(l.id);
      if (!have || (l.updated || 0) > (have.updated || 0)) byId.set(l.id, portableLine(l));
    }

  const items = [];
  for (const l of byId.values()) {
    const t = tombs[l.id];
    if (t && t >= (l.updated || 0)) continue;   // deleted at/after its last edit
    if (t) delete tombs[l.id];                  // re-created or edited after the delete
    items.push(l);
  }

  // drop expired tombstones
  const cutoff = Date.now() - TOMB_TTL;
  for (const [id, t] of Object.entries(tombs)) if (t < cutoff) delete tombs[id];

  const meta = mergeMeta(a.meta, b.meta);

  // order items by meta.lineOrder when available, else leave as-is
  const order = meta.lineOrder || [];
  const rank = new Map(order.map((id, i) => [id, i]));
  items.sort((x, y) => {
    const rx = rank.has(x.id) ? rank.get(x.id) : 1e9;
    const ry = rank.has(y.id) ? rank.get(y.id) : 1e9;
    return rx - ry;
  });

  return { items, tombs, meta };
}

function stable(o) {
  const out = {};
  for (const k of Object.keys(o || {}).sort()) out[k] = o[k];
  return JSON.stringify(out);
}

export function sameDoc(a, b) {
  return (
    JSON.stringify(a.items) === JSON.stringify(b.items) &&
    stable(a.tombs) === stable(b.tombs) &&
    stable(a.meta) === stable(b.meta)
  );
}
