#!/usr/bin/env python3
"""
Motif 2.0 build.
  python3 build_motif.py          -> writes deploy/
  python3 build_motif.py --zip    -> also writes ../motif2-project.zip

The heavy assets (fonts, chess.js, parser, pieces, icons) are already inlined
in src/motif.template.html. This build's job is to:
  1. inject shared/sync.js (export-stripped) at the /*__SYNCJS__*/ token so the
     browser runs the SAME merge code as the Netlify function,
  2. regenerate sw.js with a fresh cache version that bypasses /api/,
  3. optionally zip the whole project for deployment.
"""
import re, sys, time, pathlib, zipfile

ROOT   = pathlib.Path(__file__).parent
SRC    = ROOT / 'src' / 'motif.template.html'
SYNC   = ROOT / 'shared' / 'sync.js'
DEPLOY = ROOT / 'deploy'
DEPLOY.mkdir(exist_ok=True)

VERSION = f"motif-{int(time.time())}"
print(f"Build: {VERSION}")

# ---- 1. inject export-stripped shared/sync.js ------------------------------
sync_src = re.sub(r"^export\s+", "", SYNC.read_text(), flags=re.M)
html = SRC.read_text()
assert '/*__SYNCJS__*/' in html, "template missing /*__SYNCJS__*/ token"
html = html.replace('/*__SYNCJS__*/', sync_src)
assert '/*__SYNCJS__*/' not in html
# sanity: the three merge symbols must now be present in the page
for sym in ['function mergeDocs', 'function portableLine', 'function sameDoc']:
    assert sym in html, f"sync.js injection missing {sym}"
(DEPLOY / 'index.html').write_text(html)
print(f"  index.html  {len(html)//1024}KB  (sync.js inlined)")

# ---- 2. service worker (fresh version, /api/ bypassed) ---------------------
sw = f"""/* Motif service worker — auto-generated at build time. Version: {VERSION} */
const VERSION  = '{VERSION}';
const CACHE    = VERSION + '-core';
const PRECACHE = ['./', './index.html', './manifest.json',
                  './icon-192.png', './icon-512.png', './apple-touch-icon.png',
                  './favicon.ico', './favicon-32.png'];

self.addEventListener('install', e => {{
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE).catch(() => {{}})));
}});
self.addEventListener('activate', e => {{
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
}});
self.addEventListener('fetch', e => {{
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never cache or intercept the sync API — it must always hit the network.
  if (url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {{
    e.respondWith(fetch(req).catch(() => caches.match('./index.html')));
    return;
  }}
  e.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(resp => {{
      if (resp.ok) {{ const c = resp.clone(); caches.open(CACHE).then(ch => ch.put(req, c)); }}
      return resp;
    }}))
  );
}});
"""
(DEPLOY / 'sw.js').write_text(sw)
print(f"  sw.js  {VERSION}  (/api/ bypassed)")

# ---- 3. optional project zip ----------------------------------------------
if '--zip' in sys.argv:
    out = ROOT.parent / 'motif2-project.zip'
    skip = {'node_modules', '.git', '__pycache__'}
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for p in sorted(ROOT.rglob('*')):
            if any(part in skip for part in p.relative_to(ROOT).parts): continue
            if p.is_file():
                z.write(p, pathlib.Path('motif') / p.relative_to(ROOT))
    print(f"\n  {out}  {out.stat().st_size//1024}KB")

print("Done.")
