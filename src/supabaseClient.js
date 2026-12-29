import { createClient } from '@supabase/supabase-js';

// The publishable key is public. Never put the secret key (sb_secret_...) here.
const supabaseUrl = 'https://bjstxamhuhepjtxywkmc.supabase.co';
const supabasePublishableKey = 'sb_publishable_zzdXy30Hz8lxYIIAWEiC3Q_rggltCRT';

export const supabase = createClient(supabaseUrl, supabasePublishableKey);

