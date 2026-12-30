import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adminKey, isAuthorizedServiceRequest } from "../_shared/adminKey.ts";
import { floodAlertDispatchError } from "../_shared/staffAccess.ts";
import {
  formatMalaysiaTimestamp,
  loadNotificationTemplate,
  renderNotificationTemplate,
} from "../_shared/notificationTemplate.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-internal-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(body: Record<string, unknown>, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sendTelegramMarkdown(
  botToken: string,
  chatId: string,
  text: string
): Promise<{ status: "sent" | "failed"; errorMessage: string | null }> {
  try {
    const tgRes = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "Markdown",
        }),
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

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders, status: 200 });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    const getEnv = (name: string) => Deno.env.get(name);
    const supabaseUrl = getEnv("SUPABASE_URL") ?? "";
    const supabaseAnonKey = getEnv("SUPABASE_ANON_KEY") ?? "";
    const supabaseServiceKey = adminKey(getEnv);
    const botToken = getEnv("TELEGRAM_BOT_TOKEN") ?? "";

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    // Parse JSON body once
    let body: {
      mode?: unknown;
      alert_id?: unknown;
      action?: unknown;
      note?: unknown;
    };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body." }, 400);
    }

    // -------------------------------------------------------------------------
    // Branch A: Service-authenticated Headmaster Verification Ping
    // -------------------------------------------------------------------------
    if (body?.mode === "notify_headmaster") {
      if (!isAuthorizedServiceRequest(req, getEnv)) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      const alertId =
        typeof body?.alert_id === "string" ? body.alert_id.trim() : "";
      if (!UUID_REGEX.test(alertId)) {
        return jsonResponse(
          { error: "A valid alert_id (UUID) is required." },
          400
        );
      }

      const { data: alert, error: alertError } = await supabaseAdmin
        .from("flood_alerts")
        .select(
          "id, school_id, status, tier, station_id, station_name, water_level_m, threshold_m, message, created_at"
        )
        .eq("id", alertId)
        .maybeSingle();

      if (alertError) throw alertError;
      if (!alert) {
        return jsonResponse({ error: "Flood alert not found." }, 404);
      }
      if (alert.status !== "pending_verification") {
        return jsonResponse(
          { error: `Flood alert is already ${alert.status}.` },
          409
        );
      }

      if (!botToken) {
        return jsonResponse(
          { error: "TELEGRAM_BOT_TOKEN is not configured." },
          500
        );
      }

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

      let notifiedCount = 0;
      let failedCount = 0;

      for (const hm of headmasters ?? []) {
        const result = await sendTelegramMarkdown(
          botToken,
          hm.telegram_chat_id,
          text
        );
        if (result.status === "sent") {
          notifiedCount += 1;
        } else {
          failedCount += 1;
        }
      }

      // Do not write alert_deliveries rows or change flood_alerts.status for verification pings.
      return jsonResponse(
        {
          ok: true,
          mode: "notify_headmaster",
          notified_count: notifiedCount,
          failed_count: failedCount,
        },
        200
      );
    }

    // -------------------------------------------------------------------------
    // Branch B: User-authenticated Headmaster / Superadmin Broadcast or Dismiss
    // -------------------------------------------------------------------------
    const authHeader = req.headers.get("Authorization") ?? "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const { data: userData, error: authError } = supabaseAnonKey
      ? await createClient(supabaseUrl, supabaseAnonKey, {
          global: { headers: { Authorization: authHeader } },
          auth: { autoRefreshToken: false, persistSession: false },
        }).auth.getUser()
      : await supabaseAdmin.auth.getUser(token);

    if (authError || !userData?.user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const callerId = userData.user.id;

    const alertId =
      typeof body?.alert_id === "string" ? body.alert_id.trim() : "";
    const action = typeof body?.action === "string" ? body.action.trim() : "";

    if (!UUID_REGEX.test(alertId)) {
      return jsonResponse({ error: "A valid alert_id (UUID) is required." }, 400);
    }

    if (action !== "broadcast" && action !== "dismiss") {
      return jsonResponse(
        { error: 'action must be "broadcast" or "dismiss".' },
        400
      );
    }

    if (
      body.note !== undefined &&
      body.note !== null &&
      typeof body.note !== "string"
    ) {
      return jsonResponse({ error: "note must be a string." }, 400);
    }
    const trimmedNote = typeof body.note === "string" ? body.note.trim() : "";

    // Verify caller role (public.staff.id === auth.users.id)
    const { data: caller, error: callerError } = await supabaseAdmin
      .from("staff")
      .select("id, role, school_id, full_name")
      .eq("id", callerId)
      .maybeSingle();

    if (callerError) throw callerError;

    if (
      !caller ||
      (caller.role !== "headmaster" && caller.role !== "superadmin")
    ) {
      return jsonResponse(
        {
          error:
            "Only a Headmaster or Ministry admin can verify or dispatch flood alerts.",
        },
        403
      );
    }

    // Fetch flood alert and enforce tenant isolation + pending status
    const { data: alert, error: alertError } = await supabaseAdmin
      .from("flood_alerts")
      .select(
        "id, school_id, status, tier, station_id, station_name, water_level_m, threshold_m, message, created_at"
      )
      .eq("id", alertId)
      .maybeSingle();

    if (alertError) throw alertError;

    if (!alert) {
      return jsonResponse({ error: "Flood alert not found." }, 404);
    }

    const denied = floodAlertDispatchError(caller, alert.school_id);
    if (denied) {
      return jsonResponse({ error: denied.error }, denied.status);
    }

    if (alert.status !== "pending_verification") {
      return jsonResponse(
        { error: `Flood alert is already ${alert.status}.` },
        409
      );
    }

    const nowIso = new Date().toISOString();

    // Dismiss flow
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

      if (dismissError) throw dismissError;
      if (!updatedRows || updatedRows.length === 0) {
        return jsonResponse(
          { error: "Flood alert was already processed." },
          409
        );
      }

      return jsonResponse({ ok: true, status: "dismissed" }, 200);
    }

    // Broadcast flow
    if (!botToken) {
      return jsonResponse(
        { error: "TELEGRAM_BOT_TOKEN is not configured." },
        500
      );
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

    if (recipientsError) throw recipientsError;

    const text = renderNotificationTemplate(template.message_body, {
      tier: normalizedTier,
      schoolName: schoolRow?.school_name ?? "",
      stationName: alert.station_name,
      waterLevel: alert.water_level_m,
      threshold: alert.threshold_m,
      message: alert.message,
      note: trimmedNote,
      createdAt: formatMalaysiaTimestamp(alert.created_at),
    });

    let sentCount = 0;
    let failedCount = 0;

    for (const recipient of recipients ?? []) {
      const { status: deliveryStatus, errorMessage } =
        await sendTelegramMarkdown(botToken, recipient.telegram_chat_id, text);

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

    const { error: updateAlertError } = await supabaseAdmin
      .from("flood_alerts")
      .update({
        status: "broadcast",
        verified_by: caller.id,
        verified_at: nowIso,
      })
      .eq("id", alert.id);

    if (updateAlertError) throw updateAlertError;

    return jsonResponse(
      {
        ok: true,
        status: "broadcast",
        sent_count: sentCount,
        failed_count: failedCount,
      },
      200
    );
  } catch (error: any) {
    return jsonResponse(
      { error: error?.message || "Unexpected server error." },
      500
    );
  }
});
