import { supabase } from "../supabaseClient";

/** The message a staff function sent back. supabase-js only gives a general one. */
export async function functionErrorMessage(error) {
  try {
    const { error: detail } = await error.context.json();
    return detail?.message || (typeof detail === "string" && detail) || error.message;
  } catch {
    return error.message;
  }
}

/** Deletes the login and the staff profile. Returns an error message, or null when it worked. */
export async function deleteStaffAccount(userId) {
  const { error } = await supabase.functions.invoke("delete-staff-user", { body: { userId } });
  return error ? functionErrorMessage(error) : null;
}
