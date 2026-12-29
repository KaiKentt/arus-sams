// The secret key for the admin client. Supabase gives functions the new keys as JSON, for example {"default":"..."}.
// Falls back to the old service_role key, so the function works before and after the old keys are turned off.
// Test: node --experimental-strip-types --test supabase/functions/_shared/adminKey.test.ts

export function adminKey(env: (name: string) => string | undefined): string {
  try {
    const keys = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}')
    const key = keys?.default ?? Object.values(keys ?? {})[0]
    if (typeof key === 'string' && key) return key
  } catch {
    // Not valid JSON: use the old key below.
  }
  return env('SUPABASE_SERVICE_ROLE_KEY') ?? ''
}
