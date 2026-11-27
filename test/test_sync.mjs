// End-to-end sync test: two "devices" merge through the REAL function handler
// (netlify/functions/sync.mjs) backed by an in-memory store stand-in.
// Run: MOTIF_KEY=test node test/test_sync.mjs
import assert from 'node:assert';
import { mergeDocs, sameDoc, portableLine } from '../shared/sync.js';

process.env.MOTIF_KEY = process.env.MOTIF_KEY || 'test-pass';
const KEY = process.env.MOTIF_KEY;

// ---- in-memory Netlify Blobs stand-in ----
const blob = new Map();
globalThis.__MOTIF_STORE__ = {
  async get(k, opts) {
    const v = blob.get(k);
    if (v == null) return null;
    return opts && opts.type === 'json' ? JSON.parse(v) : v;
  },
  async setJSON(k, doc) { blob.set(k, JSON.stringify(doc)); },
};

const { default: handler } = await import('../netlify/functions/sync.mjs');

const req = (method, body, key = KEY) =>
  handler(new Request('https://x/api/sync', {
    method,
    headers: { 'content-type': 'application/json', 'x-motif-key': key },
    body: body ? JSON.stringify(body) : undefined,
  }));

// ---- a minimal "device": local line list + meta, syncs via the handler ----
function device(name) {
  return {
    name,
    lines: [],
    tombs: {},
    meta: { updated: 0, sortBy: 'custom', lineOrder: [], onboarded: false,
            streak: { lastDate: null, count: 0, best: 0 },
            stats: { totalSessions: 0, totalMoves: 0, totalCards: 0 } },
    version: 0,
    toDoc() { return { items: this.lines.map(portableLine), tombs: this.tombs, meta: this.meta }; },
    addLine(l) { l.updated = Date.now(); this.lines.push(l); this.touchMeta(); },
    editLine(id, fn) { const l = this.lines.find(x => x.id === id); fn(l); l.updated = Date.now(); },
    delLine(id) { this.lines = this.lines.filter(x => x.id !== id); this.tombs[id] = Date.now(); this.touchMeta(); },
    touchMeta() { this.meta.lineOrder = this.lines.map(l => l.id); this.meta.updated = Date.now(); },
    async sync() {
      let r = await req('GET');
      assert.equal(r.status, 200, `${this.name} GET`);
      let server = await r.json();
      for (let attempt = 0; attempt < 3; attempt++) {
        const merged = mergeDocs(server, this.toDoc());
        if (!sameDoc(merged, server)) {
          r = await req('PUT', { baseVersion: server.version, items: merged.items, tombs: merged.tombs, meta: merged.meta });
          if (r.status === 409) { server = await r.json(); continue; }
          assert.equal(r.status, 200, `${this.name} PUT`);
          server = await r.json();
        }
        // apply
        this.lines = server.items.map(x => ({ ...x }));
        this.tombs = server.tombs; this.meta = server.meta; this.version = server.version;
        return;
      }
      throw new Error('too many conflicts');
    },
  };
}

const ids = (d) => d.lines.map(l => l.id).sort();
let pass = 0;
const ok = (m) => { console.log('  ✓ ' + m); pass++; };

// a tiny clock so `updated` values are strictly ordered across rapid ops
let _t = 1_000_000;
const realNow = Date.now;
Date.now = () => (_t += 1000);

// ===== 1. add on A propagates to B =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 'naj', name: 'Najdorf', color: 'w', moves: ['e4', 'c5'], variations: [], varGroups: [], cards: [] });
  await A.sync();
  await B.sync();
  assert.deepEqual(ids(B), ['naj']);
  assert.equal(B.lines[0].name, 'Najdorf');
  ok('add on A appears on B');
}

// ===== 2. edit on B propagates back to A (newest wins) =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 'ital', name: 'Italian', color: 'w', moves: ['e4', 'e5'], variations: [], varGroups: [], cards: [] });
  await A.sync(); await B.sync();
  B.editLine('ital', l => { l.name = 'Italian Game'; l.varGroups = [{ id: 'g1', label: 'Giuoco' }]; });
  await B.sync(); await A.sync();
  assert.equal(A.lines.find(l => l.id === 'ital').name, 'Italian Game');
  assert.deepEqual(A.lines.find(l => l.id === 'ital').varGroups, [{ id: 'g1', label: 'Giuoco' }]);
  ok('edit on B (incl. varGroups) propagates to A');
}

// ===== 3. delete on A removes from B (tombstone) =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 'x', name: 'Scrap', color: 'w', moves: [], variations: [], varGroups: [], cards: [] });
  await A.sync(); await B.sync();
  assert.deepEqual(ids(B), ['x']);
  A.delLine('x');
  await A.sync(); await B.sync();
  assert.deepEqual(ids(B), []);
  ok('delete on A removes line from B via tombstone');
}

// ===== 4. concurrent edits to DIFFERENT lines both survive =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 'l1', name: 'One', color: 'w', moves: [], variations: [], varGroups: [], cards: [] });
  A.addLine({ id: 'l2', name: 'Two', color: 'b', moves: [], variations: [], varGroups: [], cards: [] });
  await A.sync(); await B.sync();
  A.editLine('l1', l => l.name = 'One-A');
  B.editLine('l2', l => l.name = 'Two-B');
  await A.sync(); await B.sync(); await A.sync();
  const an = Object.fromEntries(A.lines.map(l => [l.id, l.name]));
  const bn = Object.fromEntries(B.lines.map(l => [l.id, l.name]));
  assert.equal(an.l1, 'One-A'); assert.equal(an.l2, 'Two-B');
  assert.deepEqual(an, bn);
  ok('concurrent edits to different lines both survive');
}

// ===== 5. concurrent edits to the SAME line: newest wins (documented) =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 's', name: 'Same', color: 'w', moves: [], variations: [], varGroups: [], cards: [] });
  await A.sync(); await B.sync();
  A.editLine('s', l => l.name = 'From-A');   // earlier
  B.editLine('s', l => l.name = 'From-B');   // later (clock advanced)
  await A.sync();   // A writes first
  await B.sync();   // B writes second, newer updated wins
  await A.sync();   // A pulls the winner
  assert.equal(A.lines[0].name, 'From-B');
  assert.equal(B.lines[0].name, 'From-B');
  ok('same-line concurrent edit resolves to newest (last-write-wins)');
}

// ===== 6. stats take max per field; onboarded sticks =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.meta.stats = { totalSessions: 10, totalMoves: 500, totalCards: 30 }; A.meta.onboarded = true; A.touchMeta();
  await A.sync();
  B.meta.stats = { totalSessions: 3, totalMoves: 900, totalCards: 5 }; B.touchMeta();
  await B.sync(); await A.sync();
  assert.deepEqual(A.meta.stats, { totalSessions: 10, totalMoves: 900, totalCards: 30 });
  assert.equal(A.meta.onboarded, true);
  ok('stats merge to max per field; onboarded stays true');
}

// ===== 7. wrong passphrase rejected =====
{
  const r = await req('GET', null, 'nope');
  assert.equal(r.status, 401);
  ok('wrong passphrase rejected with 401');
}

// ===== 8. 409 on stale baseVersion then recovers =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 'r', name: 'Root', color: 'w', moves: [], variations: [], varGroups: [], cards: [] });
  await A.sync();
  // B reads, A writes again, B's baseVersion is now stale -> 409 -> retry
  let server = await (await req('GET')).json();
  A.editLine('r', l => l.name = 'Root2'); await A.sync();
  const merged = mergeDocs(server, B.toDoc());
  let r = await req('PUT', { baseVersion: server.version, items: merged.items, tombs: merged.tombs, meta: merged.meta });
  assert.equal(r.status, 409, 'stale write returns 409');
  // recover via normal sync
  await B.sync();
  assert.equal(B.lines.find(l => l.id === 'r').name, 'Root2');
  ok('stale write gets 409, client recovers via re-merge');
}

// ===== 9. collections + per-line collectionId sync across devices =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.meta.collections = [{ id: 'cSic', label: 'Sicilian' }];
  A.addLine({ id: 'naj', name: 'Najdorf', color: 'w', moves: ['e4', 'c5'], variations: [], varGroups: [], cards: [], collectionId: 'cSic' });
  A.addLine({ id: 'loose', name: 'Loose', color: 'b', moves: ['e5'], variations: [], varGroups: [], cards: [], collectionId: null });
  await A.sync();
  await B.sync();
  assert.deepEqual(B.meta.collections, [{ id: 'cSic', label: 'Sicilian' }], 'collection list synced');
  assert.equal(B.lines.find(l => l.id === 'naj').collectionId, 'cSic', 'line assignment synced');
  assert.equal(B.lines.find(l => l.id === 'loose').collectionId, null, 'uncategorized stays null');
  // B reassigns the loose line into the collection; A should pick it up
  B.editLine('loose', l => l.collectionId = 'cSic');
  await B.sync(); await A.sync();
  assert.equal(A.lines.find(l => l.id === 'loose').collectionId, 'cSic', 'reassignment propagates back');
  ok('collections + per-line collectionId sync both ways');
}

// ===== 10. daily-review journal merges by date across devices =====
{
  blob.clear();
  const A = device('A'), B = device('B');
  A.addLine({ id: 'x', name: 'X', color: 'w', moves: [], variations: [], varGroups: [], cards: [] });
  A.meta.journal = [{ date: '2026-11-04', success: 'held Najdorf', updated: 1000 }];
  A.meta.dailyLog = { '2026-11-04': { sessions: 2, asked: 10, correct: 9, cardsGot: 3, lines: ['x'] } };
  await A.sync();
  // B writes a DIFFERENT day; both must survive the merge
  B.meta.journal = [{ date: '2026-11-05', effort: 'pushed through KID', updated: 2000 }];
  B.meta.dailyLog = { '2026-11-05': { sessions: 1, asked: 6, correct: 6, cardsGot: 1, lines: ['x'] } };
  await B.sync(); await A.sync();
  const dates = A.meta.journal.map(e => e.date).sort();
  assert.deepEqual(dates, ['2026-11-04', '2026-11-05'], 'both review days survive');
  assert.equal(A.meta.journal.find(e => e.date === '2026-11-04').success, 'held Najdorf');
  assert.equal(A.meta.journal.find(e => e.date === '2026-11-05').effort, 'pushed through KID');
  assert.ok(A.meta.dailyLog['2026-11-04'] && A.meta.dailyLog['2026-11-05'], 'both activity days survive');
  // same-day edit: newer updated wins
  A.meta.journal = [{ date: '2026-11-05', effort: 'edited later', updated: 5000 }];
  await A.sync(); await B.sync();
  assert.equal(B.meta.journal.find(e => e.date === '2026-11-05').effort, 'edited later', 'newest same-day entry wins');
  ok('daily-review journal + activity log merge by date across devices');
}

Date.now = realNow;
console.log(`\n${pass}/10 sync tests passed.`);
