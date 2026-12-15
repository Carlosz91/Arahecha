# Vendored: @supabase/supabase-js

- Package: `@supabase/supabase-js` **2.119.1** (published 2026-11-18, license MIT)
- File: `supabase.js` = `dist/umd/supabase.js`, downloaded from
  `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.1/dist/umd/supabase.js` (exposes `window.supabase`)
- SHA-384 (computed locally from the downloaded file, base64):
  `sha384-2DeuFKyqIlpZfFmj+jl/+IbM3DwDM4vGKsvK0fI32E0ZDt24W33hB6pka4RAdbz2`
- `src/reports-store.js` loads it lazily (only when `REPORTS_CONFIG` is filled in) with that hash as the
  Subresource Integrity value. If you update the file, recompute with
  `openssl dgst -sha384 -binary supabase.js | openssl base64 -A` and update `SUPABASE_SRI` there.
