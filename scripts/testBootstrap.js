// Force disposable local values so tests never inherit production credentials.
process.env.SUPABASE_OPASTOR_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_OPASTOR_SERVICE_ROLE_KEY = 'test-only-placeholder';
process.env.SUPABASE_TRAILS_URL = 'http://127.0.0.1:54322';
process.env.SUPABASE_TRAILS_KEY = 'test-only-placeholder';