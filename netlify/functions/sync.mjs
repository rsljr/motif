// GET /api/sync            -> { version, items, tombs, meta, updatedAt }
// PUT /api/sync  { baseVersion, items, tombs, meta }
//   -> 200 with the stored doc, or 409 with the current doc if someone else wrote first.
// Both need the header  x-motif-key: <MOTIF_KEY>
import { store } from '../lib/store.mjs';
import { mergeDocs } from '../../shared/sync.js';

const KEY = 'user/state';
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

function authorized(req) {
  const secret = process.env.MOTIF_KEY;
  const given = req.headers.get('x-motif-key') || '';
  if (!secret || given.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

const empty = () => ({ version: 0, items: [], tombs: {}, meta: {}, updatedAt: null });

export default async (req) => {
  if (!process.env.MOTIF_KEY) return json({ error: 'not-configured' }, 503);
  if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
  const st = store();
  const current = (await st.get(KEY, { type: 'json' })) || empty();

  if (req.method === 'GET') return json(current);
  if (req.method !== 'PUT') return json({ error: 'method' }, 405);

  const text = await req.text();
  if (text.length > 8_000_000) return json({ error: 'too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'bad json' }, 400);
  }
  if (!Array.isArray(body.items)) return json({ error: 'items must be an array' }, 400);
  if (body.baseVersion !== current.version) return json(current, 409);

  // Merge rather than overwrite, so nothing is lost even if a client sends a stale list.
  const merged = mergeDocs(current, {
    items: body.items,
    tombs: body.tombs || {},
    meta: body.meta || {},
  });
  const doc = {
    version: current.version + 1,
    items: merged.items,
    tombs: merged.tombs,
    meta: merged.meta,
    updatedAt: new Date().toISOString(),
  };
  await st.setJSON(KEY, doc);
  return json(doc);
};

export const config = { path: '/api/sync' };
