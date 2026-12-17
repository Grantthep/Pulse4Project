import { createClient } from '@supabase/supabase-js';
import './auth-link'; // must run first: createClient removes link parameters from the address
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
