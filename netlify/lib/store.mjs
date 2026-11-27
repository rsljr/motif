// Netlify Blobs in production; tests inject a stand-in through globalThis.
import { getStore } from '@netlify/blobs';

export function store() {
  if (globalThis.__MOTIF_STORE__) return globalThis.__MOTIF_STORE__;
  return getStore({ name: 'motif', consistency: 'strong' });
}
