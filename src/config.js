// Web Push configuration. All values are PLACEHOLDERS: fill them in after following
// supabase/README.md. None of these is a secret (the VAPID *public* key and the Supabase
// *anon* key are designed to be shipped to browsers). NEVER put the VAPID private key or
// the service role key here.
export const PUSH_CONFIG = Object.freeze({
  vapidPublicKey: '', // output of `npx web-push generate-vapid-keys` (Public Key)
  supabaseUrl: '', // e.g. https://<project-ref>.supabase.co
  supabaseAnonKey: '', // Supabase project settings -> API -> anon public key
});

// "Reportes" tab (supabase/migrations/0002_reports.sql). By default it reuses the project above, so you only
// fill supabaseUrl / supabaseAnonKey once. Leave both empty to run in local demonstration mode.
// The anon key is public by design and is safe ONLY because of the RLS policies in the migration.
export const REPORTS_CONFIG = Object.freeze({
  supabaseUrl: PUSH_CONFIG.supabaseUrl,
  supabaseAnonKey: PUSH_CONFIG.supabaseAnonKey,
});
