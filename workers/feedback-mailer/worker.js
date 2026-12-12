// Receives a finished MIME message from functions/api/feedback.js and sends it
// through Email Routing to Bo's verified Gmail (fixed in wrangler.toml).
import { EmailMessage } from "cloudflare:email";

const FROM = "feedback@tennisintelligence.org";
const TO = "taobo2000@gmail.com";

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Use POST", { status: 405 });
    const raw = await request.text();
    if (!raw || raw.length > 64 * 1024) return new Response("Bad message", { status: 400 });
    try {
      await env.MAIL.send(new EmailMessage(FROM, TO, raw));
      return new Response("sent");
    } catch (err) {
      return new Response(`send failed: ${err?.message || err}`, { status: 502 });
    }
  },
};
