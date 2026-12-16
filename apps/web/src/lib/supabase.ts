import { createClient } from '@supabase/supabase-js';
import { config } from './config';

/** Browser Supabase client. Used only for authentication; data goes through the CloudPulse API. */
export const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
  auth: {
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
