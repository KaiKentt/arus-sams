import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { adminKey } from "../_shared/adminKey.ts"
import { deleteStaffAccount, getCaller, staffDeleteError } from "../_shared/staffAccess.ts"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const reply = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status })

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const supabaseAdmin = createClient(Deno.env.get('SUPABASE_URL') ?? '', adminKey((name) => Deno.env.get(name)), {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const { userId } = await req.json()
    if (!userId) return reply({ error: 'User ID is required' }, 400)

    // Only the Ministry, or a Headmaster for their own school
    const caller = await getCaller(req, supabaseAdmin)
    const { data: target, error: targetError } = await supabaseAdmin
      .from('staff')
      .select('id, role, school_id')
      .eq('id', userId)
      .maybeSingle()
    if (targetError) throw targetError
    const denied = staffDeleteError(caller, target)
    if (denied) return reply({ error: denied }, 403)

    await deleteStaffAccount(supabaseAdmin, userId)
    return reply({ message: 'User deleted successfully!' }, 200)
  } catch (error: any) {
    return reply({ error: error.message }, 500)
  }
})
