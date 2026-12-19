/**
 * StockFlow — Supabase Client Configuration
 *
 * Replace the placeholder values below with your Supabase Project URL
 * and Publishable / Anon key (found in Supabase Dashboard -> Project Settings -> API).
 *
 * IMPORTANT: Never place your service_role / secret key in frontend code.
 */

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

export const SUPABASE_URL = 'https://qbealeiyxpeyhwhidrhr.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_gqYPL-ZP3xbDmROC8TA5SQ_qykdb7sQ';

export function isSupabaseConfigured() {
  const urlValid =
    typeof SUPABASE_URL === 'string' &&
    SUPABASE_URL.startsWith('https://') &&
    !SUPABASE_URL.includes('YOUR_SUPABASE_URL');

  const keyValid =
    typeof SUPABASE_ANON_KEY === 'string' &&
    SUPABASE_ANON_KEY.length > 20 &&
    !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY');

  return urlValid && keyValid;
}

export const supabase = isSupabaseConfigured()
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;
