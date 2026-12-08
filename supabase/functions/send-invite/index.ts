import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import nodemailer from "npm:nodemailer@6.9.16";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { email, inviteLink, messName, role, invitedBy } = await req.json();
    const user = Deno.env.get("GMAIL_USER");
    const pass = Deno.env.get("GMAIL_APP_PASSWORD");
    const from = Deno.env.get("INVITE_FROM") || `House Ledger <${user || ""}>`;

    if (!user || !pass) {
      return new Response(JSON.stringify({ ok: false, skipped: true, reason: "GMAIL_USER/GMAIL_APP_PASSWORD not set" }), {
        status: 200, headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    if (!email || !inviteLink) {
      return new Response(JSON.stringify({ ok: false, error: "Missing email or inviteLink" }), {
        status: 400, headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const safeName = String(messName || "House Ledger").replace(/[<>&"]/g, "");
    const who = invitedBy ? `${String(invitedBy).replace(/[<>&"]/g, "")} invited you` : "You were invited";
    const roleLabel = role === "owner" ? "set up" : "manage";
    const html = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#173A31">
        <h2 style="margin:0 0 8px">House Ledger</h2>
        <p style="margin:0 0 16px;color:#5B6E66">${who} to ${roleLabel} <b>${safeName}</b>.</p>
        <p style="margin:0 0 20px">
          <a href="${inviteLink}" style="display:inline-block;background:#173A31;color:#fff;padding:12px 18px;border-radius:12px;text-decoration:none;font-weight:700">Open invite</a>
        </p>
        <p style="font-size:13px;color:#5B6E66;margin:0">Or open this link:<br><a href="${inviteLink}">${inviteLink}</a></p>
        <p style="font-size:12px;color:#5B6E66;margin-top:18px">This link expires in 24 hours. If you didn't expect it, you can ignore this email.</p>
      </div>`;

    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user, pass },
    });

    await transporter.sendMail({
      from,
      to: email,
      subject: `${safeName} — your House Ledger invite`,
      html,
    });

    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { ...cors, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String((e as any)?.message || e) }), {
      status: 200, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});
