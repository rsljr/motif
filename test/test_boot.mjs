// Boot the real built page in jsdom and exercise the sync client wiring
// without a network. Catches undefined refs / boot exceptions and verifies
// the change-tracking + toDoc/applyDoc round-trip behave.
import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../deploy/index.html', import.meta.url), 'utf8');
let pass = 0; const ok = (m) => { console.log('  ✓ ' + m); pass++; };

const errors = [];
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  url: 'https://motif.test/',
  beforeParse(w) {
    w.fetch = async () => { throw new Error('no network in boot test'); };
    w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    w.scrollTo = () => {};
    w.onerror = (msg) => errors.push(String(msg));
  },
});
const w = dom.window;
// let microtasks / the boot script settle
await new Promise(r => setTimeout(r, 200));

if (errors.length) { console.error('Boot errors:', errors); process.exit(1); }
ok('page boots with no uncaught errors');

// `let`-bound internals (state, syncInfo) aren't window properties in classic
// scripts, so bridge them out via a script that shares the page's global scope.
const bridge = w.document.createElement('script');
bridge.textContent =
  'window.__M={get state(){return state},get syncInfo(){return syncInfo},' +
  'get openVG(){return _openVarGroup},get openC(){return _openColl},get view(){return view},' +
  'mergeDocs,portableLine,sameDoc,toDoc,applyDoc,stampChanges,lineById,go,openSyncSheet,' +
  'toggleQuickEdit,quickSetColor,openColl,closeColl,setRetention,' +
  'goHome,openVarGroup,mergeVarGroups,mergeLines,linePaths,cardsForPath,pathFsrs,MAIN_PATH};';
w.document.body.appendChild(bridge);
const M = w.__M;
if (!M) throw new Error('bridge failed');

for (const fn of ['toDoc', 'applyDoc', 'stampChanges', 'mergeDocs', 'portableLine', 'sameDoc', 'openSyncSheet'])
  if (typeof M[fn] !== 'function' && typeof w[fn] !== 'function') throw new Error('missing ' + fn);
ok('all sync client functions are defined');

// default state: not synced, seed line present
if (M.syncInfo.key !== '') throw new Error('should start unsynced');
if (!Array.isArray(M.state.lines) || M.state.lines.length < 1) throw new Error('no seed line');
ok('starts unsynced with seed repertoire');

// toDoc produces a valid doc with updated-stamped lines
M.stampChanges();
const doc = M.toDoc();
if (!Array.isArray(doc.items) || !doc.meta || typeof doc.meta.updated !== 'number')
  throw new Error('toDoc shape wrong');
ok('toDoc() yields a well-formed sync document');

// simulate an incoming server doc that adds a line + newer meta, then applyDoc
const incoming = M.mergeDocs(
  { items: doc.items, tombs: {}, meta: doc.meta },
  { items: [{ id: 'remote1', name: 'Remote Line', color: 'b', moves: ['d4', 'Nf6'],
              variations: [], varGroups: [], cards: [], updated: doc.meta.updated + 5000 }],
    tombs: {},
    meta: { ...doc.meta, updated: doc.meta.updated + 5000,
            lineOrder: [...doc.meta.lineOrder, 'remote1'] } }
);
M.applyDoc({ version: 7, items: incoming.items, tombs: incoming.tombs, meta: incoming.meta, updatedAt: new Date().toISOString() });
if (!M.state.lines.some(l => l.id === 'remote1')) throw new Error('applyDoc did not add remote line');
if (!M.lineById('remote1') || M.lineById('remote1').name !== 'Remote Line') throw new Error('remote line not normalized');
ok('applyDoc() merges a remote line into local state');

// applyDoc must NOT leave everything re-stamped (baseline refreshed)
const before = M.state.lines.map(l => l.updated).join(',');
M.stampChanges();
const after = M.state.lines.map(l => l.updated).join(',');
if (before !== after) throw new Error('applyDoc left state dirty (would cause sync loop)');
ok('post-sync state is not spuriously re-stamped (no sync loop)');

// Backup tab renders the sync panel
M.go({ name: 'backup' });
const bodyHtml = w.document.getElementById('app').innerHTML;
if (!/Cross-device sync/.test(bodyHtml)) throw new Error('sync panel missing from Backup tab');
if (!/Set up sync/.test(bodyHtml)) throw new Error('set-up-sync button missing');
ok('Backup tab shows the sync panel + set-up button');

// opening the passphrase sheet works
M.openSyncSheet();
if (!w.document.getElementById('sync-key-input')) throw new Error('sync sheet did not open');
ok('passphrase sheet opens with an input');

// collections render as a FOLDER OVERVIEW on the Lines page
M.state.collections = [{ id: 'cA', label: 'Sicilian Defense' }];
M.state.lines[0].collectionId = 'cA';
M.closeColl();                       // ensure we're at the overview
M.go({ name: 'lines' });
let linesHtml = w.document.getElementById('app').innerHTML;
if (!/coll-card/.test(linesHtml)) throw new Error('collection folder cards not rendered');
if (!/Sicilian Defense/.test(linesHtml)) throw new Error('collection name not shown in overview');
if (!/Uncategorized/.test(linesHtml)) throw new Error('uncategorized folder missing');
if (!/\+ Collection/.test(linesHtml)) throw new Error('add-collection button missing');
if (/linecard/.test(linesHtml)) throw new Error('overview should NOT show line cards');
ok('Lines page shows a folder overview (collection cards, no lines)');

// clicking a collection opens it to reveal its lines
M.openColl('cA');
linesHtml = w.document.getElementById('app').innerHTML;
if (!/coll-back/.test(linesHtml)) throw new Error('back button missing in detail view');
if (!/linecard/.test(linesHtml)) throw new Error('collection detail did not show line cards');
if (!/Quick edit/.test(linesHtml)) throw new Error('quick-edit button missing in detail');
ok('Opening a collection reveals its lines with a back button');

// quick-edit inside the collection: color toggle + collection dropdown, and it stamps the line
M.toggleQuickEdit(M.state.lines[0].id);
linesHtml = w.document.getElementById('app').innerHTML;
if (!/quick-edit/.test(linesHtml)) throw new Error('quick-edit panel did not open');
if (!/coll-select/.test(linesHtml)) throw new Error('collection selector missing in quick-edit');
if (!/qe-seg/.test(linesHtml)) throw new Error('color toggle missing in quick-edit');
const beforeUpd = M.state.lines[0].updated;
M.quickSetColor(M.state.lines[0].id, M.state.lines[0].color === 'w' ? 'b' : 'w');
if (M.state.lines[0].updated === beforeUpd) throw new Error('quick color change did not stamp line.updated');
ok('quick-edit in a collection: color + collection controls, edits stamp the line');

// Dashboard tab renders the sharpness-centered metrics
M.go({ name: 'dash' });
const dashHtml = w.document.getElementById('app').innerHTML;
for (const needle of ['Readiness', 'Sharpness target', 'Review forecast', 'sharp-ring', 'variations trained', 'card accuracy', 'Accuracy']) {
  if (!dashHtml.includes(needle)) throw new Error('dashboard missing: ' + needle);
}
ok('Dashboard renders sharpness ring, forecast, target selector, accuracy');

// variation groups render as clickable cards on the line landing, with a detail view
w.confirm = () => true;
{
  const l = M.state.lines[0];
  l.varGroups = [{ id: 'gA', label: 'Group A' }, { id: 'gB', label: 'Group B' }];
  l.variations = [
    { id: 'gv1', label: 'A-one', moves: ['e4', 'e5'], groupId: 'gA' },
    { id: 'gv2', label: 'A-two', moves: ['e4', 'c5'], groupId: 'gA' },
    { id: 'gv3', label: 'B-one', moves: ['d4', 'd5'], groupId: 'gB' },
  ];
  M.go({ name: 'line', id: l.id });
  let h = w.document.getElementById('app').innerHTML;
  if (!/coll-card grp/.test(h)) throw new Error('variation group cards not rendered');
  if (!/Group A/.test(h) || !/Group B/.test(h)) throw new Error('group labels missing from cards');
  ok('line landing renders variation groups as clickable cards');

  M.openVarGroup('gA');
  h = w.document.getElementById('app').innerHTML;
  if (!/All groups/.test(h)) throw new Error('group detail missing back button');
  if (!/A-one/.test(h) || !/A-two/.test(h) || /B-one/.test(h)) throw new Error('group detail should show only its own variations');
  ok('opening a variation group shows only its variations with a back control');

  // goHome resets both collection and variation-group navigation
  M.openColl('gX'); M.openVarGroup('gA'); M.goHome();
  if (M.openC !== null || M.openVG !== null || M.view.name !== 'lines')
    throw new Error('goHome did not reset navigation to the collections overview');
  ok('Home button returns to the collections overview and clears nav state');
}

// merging one line into another folds it in as a group, carrying cards + schedule
{
  const dst = M.state.lines[0];
  M.state.lines.push({ id: 'mSrc', name: 'Caro-Kann', color: 'b', moves: ['e4', 'c6'],
    variations: [{ id: 'sv1', label: 'Advance', moves: ['e4', 'c6', 'd4'], groupId: null }],
    varGroups: [], cards: [{ id: 'sc1', pathId: 'sv1', ply: 2, q: 'plan?', a: 'c5', srs: {} }],
    pathFsrs: { sv1: { stability: 8, difficulty: 7, lastReview: Date.now(), reps: 1, lastScore: 0.7, misses: [] } },
    pathTargets: { sv1: 0.85 }, updated: Date.now() });
  M.mergeLines('mSrc', dst.id);
  if (M.state.lines.some(x => x.id === 'mSrc')) throw new Error('merged source line was not removed');
  const grp = dst.varGroups.find(g => g.label === 'Caro-Kann');
  if (!grp) throw new Error('merge did not create a group named after the source line');
  const members = dst.variations.filter(v => v.groupId === grp.id);
  if (members.length !== 2) throw new Error('merge should fold main line + 1 variation = 2 variations');
  if (!members.some(m => dst.pathFsrs[m.id] && dst.pathFsrs[m.id].stability === 8)) throw new Error('per-path FSRS not carried through merge');
  if (!members.some(m => dst.pathTargets[m.id] === 0.85)) throw new Error('per-path priority not carried through merge');
  if (!dst.cards.some(c => members.some(m => m.id === c.pathId) && c.q === 'plan?')) throw new Error('cards not carried through merge');
  ok('merging a line folds it in as a group, carrying cards, FSRS schedule, and priority');
}

// retention setting round-trips and syncs via meta
M.setRetention(0.95);
if (!(M.state.settings && Math.abs(M.state.settings.retention - 0.95) < 1e-6))
  throw new Error('setRetention did not persist');
const d2 = M.toDoc();
if (!d2.meta.settings || Math.abs(d2.meta.settings.retention - 0.95) > 1e-6)
  throw new Error('retention not in sync meta');
M.setRetention(0.90);
ok('retention target persists and is carried in the sync document');

console.log(`\n${pass}/17 boot/integration checks passed.`);
