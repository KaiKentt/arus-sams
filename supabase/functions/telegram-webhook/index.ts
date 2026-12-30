import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const WEBHOOK_SECRET = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

async function sendTelegramMessage(chatId: string, text: string) {
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "Markdown",
    }),
  });
}

function generateOtp(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const secretHeader = req.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!WEBHOOK_SECRET || secretHeader !== WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  const update = await req.json();
  const message = update?.message;
  const text: string | undefined = message?.text;
  const chatId = message?.chat?.id ? String(message.chat.id) : null;

  if (!chatId || !text) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }

  if (text.startsWith("/start")) {
    const parts = text.trim().split(/\s+/);
    const token = parts[1];

    if (!token) {
      await sendTelegramMessage(
        chatId,
        "Welcome to *Arus-SAMS Alert Bot*. Please scan the QR code on your Arus-SAMS activation screen to link your account."
      );
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    const { data: staffRow, error } = await supabase
      .from("staff")
      .select("id, full_name, must_change_password")
      .eq("telegram_link_token", token)
      .maybeSingle();

    if (error || !staffRow) {
      await sendTelegramMessage(
        chatId,
        "This activation link is invalid or already used. Please refresh your QR code on the Arus-SAMS activation page."
      );
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    const otpCode = generateOtp();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

    const { error: updateErr } = await supabase
      .from("staff")
      .update({
        telegram_chat_id: chatId,
        otp_code: otpCode,
        otp_expires_at: expiresAt,
        otp_sent_at: now.toISOString(),
      })
      .eq("id", staffRow.id);

    if (updateErr) {
      await sendTelegramMessage(
        chatId,
        "Could not complete linking right now. Please try again in a moment."
      );
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    await sendTelegramMessage(
      chatId,
      `*Arus-SAMS Account Verification*\n\nYour 6-digit verification code is:\n\`${otpCode}\`\n\nIt expires in *15 minutes*. Enter this code and set your new password on the activation page.`
    );
  }

  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});