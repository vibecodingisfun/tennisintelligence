// The only thing that sends feedback mail. Two entry points:
// - fetch: a finished MIME message from functions/api/feedback.js (service binding MAILER; no public URL).
// - scheduled (hourly cron): retry unmailed rows, apply retention (lib/feedback-db.js).
// Mail goes through Email Routing to Bo's verified Gmail (fixed in wrangler.toml).
import { EmailMessage } from "cloudflare:email";
import { cleanup, ensureSchema, retryUnmailed } from "../../lib/feedback-db.js";

const FROM = "feedback@tennisintelligence.org";
const TO = "taobo2000@gmail.com";

async function sendRaw(env, raw) {
  await env.MAIL.send(new EmailMessage(FROM, TO, raw));
  return true;
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Use POST", { status: 405 });
    const raw = await request.text();
    if (!raw || raw.length > 64 * 1024) return new Response("Bad message", { status: 400 });
    try {
      await sendRaw(env, raw);
      return new Response("sent");
    } catch (err) {
      return new Response(`send failed: ${err?.message || err}`, { status: 502 });
    }
  },

  async scheduled(controller, env, ctx) {
    const nowMs = Date.now();
    ctx.waitUntil((async () => {
      await ensureSchema(env.DB);
      const result = await retryUnmailed(env.DB, (raw) => sendRaw(env, raw), nowMs);
      await cleanup(env.DB, nowMs);
      if (result.sent || result.left) console.log("feedback cron", result);
    })());
  },
};
