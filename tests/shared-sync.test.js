import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SYNC_FILES } from '../scripts/sync-shared.mjs';

// supabase/functions/_shared/{alerts,cities}.js are copies of src/*.js so edge functions can
// be deployed without importing outside supabase/functions. Run `node scripts/sync-shared.mjs`
// after editing the originals.
for (const { from, to } of SYNC_FILES) {
  test(`${to} is identical to ${from} (run: node scripts/sync-shared.mjs)`, () => {
    const a = readFileSync(new URL(`../${from}`, import.meta.url), 'utf8');
    const b = readFileSync(new URL(`../${to}`, import.meta.url), 'utf8');
    assert.equal(b, a);
  });
}
