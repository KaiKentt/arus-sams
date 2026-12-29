// Who may create, edit or delete staff accounts. Shared by the three staff functions, which use the admin key
// and so skip the database rules. Same limits as the "Superadmins and headmasters ..." rules on public.staff.
// Test: node --experimental-strip-types --test supabase/functions/_shared/staffAccess.test.ts

export type StaffRow = { id?: string; role: string | null; school_id: string | null }

const SCHOOL_ROLES = ['headmaster', 'asset_teacher', 'standard_teacher']

/** The reason the request is refused, or null when it is allowed. `existing` is the account being edited. */
export function staffChangeError(caller: StaffRow | null, next: StaffRow, existing?: StaffRow | null): string | null {
  if (caller?.role !== 'superadmin' && caller?.role !== 'headmaster') {
    return 'Only the Ministry or a Headmaster can manage staff accounts.'
  }
  if (existing === null) return 'Staff account not found.'

  if (caller.role === 'superadmin') {
    if (next.role !== 'superadmin' && !SCHOOL_ROLES.includes(next.role ?? '')) return 'Choose a valid role.'
    return null
  }

  if (!SCHOOL_ROLES.includes(next.role ?? '')) return 'A Headmaster can only give school roles.'
  if (!caller.school_id || next.school_id !== caller.school_id) return 'A Headmaster can only manage staff of their own school.'
  if (existing && (existing.school_id !== caller.school_id || existing.role === 'superadmin')) {
    return 'A Headmaster can only manage staff of their own school.'
  }
  return null
}

/** The reason the delete is refused, or null when it is allowed. */
export function staffDeleteError(caller: StaffRow | null, target: StaffRow | null): string | null {
  if (caller?.role !== 'superadmin' && caller?.role !== 'headmaster') {
    return 'Only the Ministry or a Headmaster can manage staff accounts.'
  }
  if (!target) return 'Staff account not found.'
  if (target.id === caller.id) return 'You cannot delete your own account.'
  if (caller.role === 'superadmin') return null
  if (!caller.school_id || target.school_id !== caller.school_id || !SCHOOL_ROLES.includes(target.role ?? '')) {
    return 'A Headmaster can only manage staff of their own school.'
  }
  return null
}

/**
 * Deletes the login first, then the staff profile, so a failure never leaves a login without a profile.
 * Assets and move requests keep the ID of who requested or approved them, and the database refuses to delete such a
 * login. Then it is soft deleted: it can never sign in again, and the email can be used for a new account.
 */
export async function deleteStaffAccount(supabaseAdmin: any, userId: string): Promise<void> {
  const { error } = await supabaseAdmin.auth.admin.deleteUser(userId)
  // 404: the login is already gone, so only the profile is left.
  if (error && error.status !== 404) {
    const { error: softError } = await supabaseAdmin.auth.admin.deleteUser(userId, true)
    if (softError) throw softError
  }
  const { error: staffError } = await supabaseAdmin.from('staff').delete().eq('id', userId)
  if (staffError) throw staffError
}

/** The staff row of the signed-in user, or null. The public anon key alone is not a user. */
export async function getCaller(req: Request, supabaseAdmin: any): Promise<StaffRow | null> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data?.user) return null
  const { data: staff, error: staffError } = await supabaseAdmin
    .from('staff')
    .select('id, role, school_id')
    .eq('id', data.user.id)
    .maybeSingle()
  if (staffError) throw staffError
  return staff
}
