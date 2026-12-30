// Shared Telegram inline-keyboard, webhook-secret, and broadcast/dismiss execution helpers
// for dispatch-flood-alert and telegram-webhook.
// Test: node --experimental-strip-types --test supabase/functions/_shared/floodAlertActions.test.ts

import { floodAlertDispatchError } from "./staffAccess.ts";
import {
  formatMalaysiaTimestamp,
  loadNotificationTemplate,
  renderNotificationTemplate,
} from "./notificationTemplate.ts";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_CALLBACK_DATA_BYTES = 64;

const UTF8_ENCODER = new TextEncoder();

export type TelegramInlineKeyboardMarkup = {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
};

export type FloodAlertRow = {
  id: string;
  school_id: string;
  status: string;
  tier: string;
  station_id?: string | null;
  station_name: string;
  water_level_m: number | string;
  threshold_m: number | string;
  message: string | null;
  created_at?: string | null;
};

export type FloodAlertCaller = {
  id: string;
  role: string | null;
  school_id: string | null;
  full_name?: string | null;
};

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = UTF8_ENCODER.encode(a);
  const bb = UTF8_ENCODER.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

/** Constant-time validation of Telegram's X-Telegram-Bot-Api-Secret-Token header. */
export function isValidWebhookSecret(
  headerValue: string | null | undefined,
  expectedSecret: string | null | undefined
): boolean {
  if (!headerValue || !expectedSecret) return false;
  return constantTimeEqual(headerValue, expectedSecret);
}

/** Builds inline Confirm & Broadcast / Dismiss buttons for headmaster verification pings. */
export function buildHeadmasterVerificationKeyboard(
  alertId: string
): TelegramInlineKeyboardMarkup {
  const broadcastData = `fa:b:${alertId}`;
  const dismissData = `fa:d:${alertId}`;

  if (
    UTF8_ENCODER.encode(broadcastData).length > MAX_CALLBACK_DATA_BYTES ||
    UTF8_ENCODER.encode(dismissData).length > MAX_CALLBACK_DATA_BYTES
  ) {
    throw new Error("Telegram callback_data exceeds 64 bytes.");
  }

  return {
    inline_keyboard: [
      [
        { text: "✅ Confirm & Broadcast", callback_data: broadcastData },
        { text: "❌ Dismiss", callback_data: dismissData },
      ],
    ],
  };
}

/** Parses fa:b:<uuid> or fa:d:<uuid> callback_data, rejecting invalid or oversized payloads. */
export function parseFloodAlertCallbackData(
  data: unknown
): { action: "broadcast" | "dismiss"; alertId: string } | null {
  if (typeof data !== "string") return null;
  if (UTF8_ENCODER.encode(data).length > MAX_CALLBACK_DATA_BYTES) return null;

  let action: "broadcast" | "dismiss" | null = null;
  let alertId = "";

  if (data.startsWith("fa:b:")) {
    action = "broadcast";
    alertId = data.slice(5);
  } else if (data.startsWith("fa:d:")) {
    action = "dismiss";
    alertId = data.slice(5);
  } else {
    return null;
  }

  if (!UUID_REGEX.test(alertId)) return null;
  return { action, alertId };
}

export type CallbackGuardResult =
  | { ok: true }
  | { ok: false; reason: "not_found"; toast: string }
  | { ok: false; reason: "unauthorized"; toast: string }
  | { ok: false; reason: "already_handled"; toast: string; status: string };

/** Guards callback_query actions against missing alerts, unauthorized callers, and stale statuses. */
export function evaluateCallbackGuard(
  caller: FloodAlertCaller | null,
  alert: { school_id: string; status: string } | null
): CallbackGuardResult {
  if (!alert) {
    return { ok: false, reason: "not_found", toast: "Alert not found." };
  }

  if (!caller || floodAlertDispatchError(caller, alert.school_id)) {
    return {
      ok: false,
      reason: "unauthorized",
      toast: "Unauthorized to verify this alert.",
    };
  }

  if (alert.status !== "pending_verification") {
    return {
      ok: false,
      reason: "already_handled",
      toast: "Already handled",
      status: alert.status,
    };
  }

  return { ok: true };
}

/** Sends a Markdown-formatted Telegram message with optional inline keyboard markup. */
export async function sendTelegramMarkdown(
  botToken: string,
  chatId: string,
  text: string,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<{ status: "sent" | "failed"; errorMessage: string | null }> {
  try {
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text,
      parse_mode: "Markdown",
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    const tgRes = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );

    if (!tgRes.ok) {
      const tgBody = await tgRes.text().catch(() => "");
      return {
        status: "failed",
        errorMessage: tgBody || `Telegram HTTP ${tgRes.status}`,
      };
    }

    return { status: "sent", errorMessage: null };
  } catch (sendErr: any) {
    return {
      status: "failed",
      errorMessage: sendErr?.message || "Telegram request failed",
    };
  }
}

/** Answers a Telegram callback_query so the loading spinner clears immediately. */
export async function answerTelegramCallbackQuery(
  botToken: string,
  callbackQueryId: string,
  text?: string,
  showAlert = false
): Promise<void> {
  if (!botToken || !callbackQueryId) return;
  try {
    const payload: Record<string, unknown> = {
      callback_query_id: callbackQueryId,
      show_alert: showAlert,
    };
    if (text) payload.text = text;

    await fetch(
      `https://api.telegram.org/bot${botToken}/answerCallbackQuery`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
  } catch {
    // Best-effort spinner dismissal
  }
}

/** Edits a Telegram message text and removes inline keyboard (falling back to editMessageReplyMarkup). */
export async function editTelegramMessage(
  botToken: string,
  chatId: string,
  messageId: number,
  text?: string,
  replyMarkup: TelegramInlineKeyboardMarkup = { inline_keyboard: [] }
): Promise<void> {
  if (!botToken || !chatId || !messageId) return;

  if (text) {
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${botToken}/editMessageText`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            message_id: messageId,
            text,
            reply_markup: replyMarkup,
          }),
        }
      );
      if (res.ok) return;
    } catch {
      // Fall through to editMessageReplyMarkup below
    }
  }

  try {
    await fetch(
      `https://api.telegram.org/bot${botToken}/editMessageReplyMarkup`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          reply_markup: replyMarkup,
        }),
      }
    );
  } catch {
    // Best-effort button cleanup
  }
}

/** Pings school headmasters on Telegram with Confirm & Broadcast / Dismiss inline buttons. */
export async function notifyHeadmastersForPendingAlert(
  supabaseAdmin: any,
  botToken: string,
  alert: FloodAlertRow
): Promise<{ notifiedCount: number; failedCount: number }> {
  const [{ data: schoolRow }, { data: headmasters, error: hmError }, template] =
    await Promise.all([
      supabaseAdmin
        .from("schools")
        .select("school_name")
        .eq("school_id", alert.school_id)
        .maybeSingle(),
      supabaseAdmin
        .from("staff")
        .select("id, full_name, telegram_chat_id")
        .eq("school_id", alert.school_id)
        .eq("role", "headmaster")
        .not("telegram_chat_id", "is", null),
      loadNotificationTemplate(supabaseAdmin, ["flood_pending_headmaster"]),
    ]);

  if (hmError) throw hmError;

  const text = renderNotificationTemplate(template.message_body, {
    tier: String(alert.tier ?? "alert"),
    schoolName: schoolRow?.school_name ?? "",
    stationName: alert.station_name,
    waterLevel: alert.water_level_m,
    threshold: alert.threshold_m,
    message: alert.message,
    note: "",
    createdAt: formatMalaysiaTimestamp(alert.created_at),
  });

  const keyboard = buildHeadmasterVerificationKeyboard(alert.id);

  let notifiedCount = 0;
  let failedCount = 0;

  for (const hm of headmasters ?? []) {
    const result = await sendTelegramMarkdown(
      botToken,
      hm.telegram_chat_id,
      text,
      keyboard
    );
    if (result.status === "sent") {
      notifiedCount += 1;
    } else {
      failedCount += 1;
    }
  }

  return { notifiedCount, failedCount };
}

export type ExecuteFloodAlertResult =
  | { ok: true; status: "dismissed" }
  | { ok: true; status: "broadcast"; sent_count: number; failed_count: number }
  | { ok: false; status: 409 | 500; alreadyHandled?: boolean; error: string };

/**
 * Executes a verified broadcast or dismiss action atomically against pending_verification.
 * Broadcast messages never include inline verification buttons.
 */
export async function executeFloodAlertAction(params: {
  supabaseAdmin: any;
  botToken: string;
  alert: FloodAlertRow;
  caller: FloodAlertCaller;
  action: "broadcast" | "dismiss";
  note?: string;
  onClaimed?: () => Promise<void> | void;
}): Promise<ExecuteFloodAlertResult> {
  const { supabaseAdmin, botToken, alert, caller, action, note, onClaimed } =
    params;
  const nowIso = new Date().toISOString();

  if (action === "dismiss") {
    const { data: updatedRows, error: dismissError } = await supabaseAdmin
      .from("flood_alerts")
      .update({
        status: "dismissed",
        verified_by: caller.id,
        verified_at: nowIso,
      })
      .eq("id", alert.id)
      .eq("status", "pending_verification")
      .select("id");

    if (dismissError) {
      return { ok: false, status: 500, error: dismissError.message };
    }
    if (!updatedRows || updatedRows.length === 0) {
      return {
        ok: false,
        status: 409,
        alreadyHandled: true,
        error: "Flood alert was already processed.",
      };
    }

    await onClaimed?.();
    return { ok: true, status: "dismissed" };
  }

  if (!botToken) {
    return {
      ok: false,
      status: 500,
      error: "TELEGRAM_BOT_TOKEN is not configured.",
    };
  }

  const normalizedTier = String(alert.tier ?? "alert").toLowerCase().trim();

  const [{ data: schoolRow }, { data: recipients, error: recipientsError }, template] =
    await Promise.all([
      supabaseAdmin
        .from("schools")
        .select("school_name")
        .eq("school_id", alert.school_id)
        .maybeSingle(),
      supabaseAdmin
        .from("staff")
        .select("id, full_name, telegram_chat_id")
        .eq("school_id", alert.school_id)
        .eq("alert_opt_in", true)
        .not("telegram_chat_id", "is", null),
      loadNotificationTemplate(supabaseAdmin, [
        `flood_${normalizedTier}`,
        normalizedTier,
      ]),
    ]);

  if (recipientsError) {
    return { ok: false, status: 500, error: recipientsError.message };
  }

  // Atomically claim the pending alert before sending to prevent duplicate broadcasts
  const { data: claimedRows, error: claimError } = await supabaseAdmin
    .from("flood_alerts")
    .update({
      status: "broadcast",
      verified_by: caller.id,
      verified_at: nowIso,
    })
    .eq("id", alert.id)
    .eq("status", "pending_verification")
    .select("id");

  if (claimError) {
    return { ok: false, status: 500, error: claimError.message };
  }
  if (!claimedRows || claimedRows.length === 0) {
    return {
      ok: false,
      status: 409,
      alreadyHandled: true,
      error: "Flood alert was already processed.",
    };
  }

  await onClaimed?.();

  const text = renderNotificationTemplate(template.message_body, {
    tier: normalizedTier,
    schoolName: schoolRow?.school_name ?? "",
    stationName: alert.station_name,
    waterLevel: alert.water_level_m,
    threshold: alert.threshold_m,
    message: alert.message,
    note: typeof note === "string" ? note.trim() : "",
    createdAt: formatMalaysiaTimestamp(alert.created_at),
  });

  let sentCount = 0;
  let failedCount = 0;

  for (const recipient of recipients ?? []) {
    // Teacher broadcast messages deliberately omit inline verification buttons.
    const { status: deliveryStatus, errorMessage } = await sendTelegramMarkdown(
      botToken,
      recipient.telegram_chat_id,
      text
    );

    if (deliveryStatus === "sent") {
      sentCount += 1;
    } else {
      failedCount += 1;
    }

    try {
      const { error: insertErr } = await supabaseAdmin
        .from("alert_deliveries")
        .insert({
          alert_id: alert.id,
          staff_id: recipient.id,
          telegram_chat_id: recipient.telegram_chat_id,
          status: deliveryStatus,
          error_message: errorMessage,
        });

      if (
        insertErr &&
        (insertErr.code === "42703" || insertErr.code === "PGRST204")
      ) {
        await supabaseAdmin.from("alert_deliveries").insert({
          alert_id: alert.id,
          staff_id: recipient.id,
          status: deliveryStatus,
          error_message: errorMessage,
        });
      }
    } catch {
      // Never abort the broadcast loop on delivery-log write failure
    }
  }

  return {
    ok: true,
    status: "broadcast",
    sent_count: sentCount,
    failed_count: failedCount,
  };
}
