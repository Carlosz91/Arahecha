// Copies the shared pure modules into supabase/functions/_shared so edge functions can be
// deployed without importing outside supabase/functions. tests/shared-sync.test.js fails
// when the copies drift. Usage: node scripts/sync-shared.mjs
import { copyFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SYNC_FILES = Object.freeze([
  { from: 'src/alerts.js', to: 'supabase/functions/_shared/alerts.js' },
  { from: 'src/cities.js', to: 'supabase/functions/_shared/cities.js' },
]);

const root = new URL('../', import.meta.url);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const { from, to } of SYNC_FILES) {
    copyFileSync(fileURLToPath(new URL(from, root)), fileURLToPath(new URL(to, root)));
    console.log(`synced ${from} -> ${to}`);
  }
}
