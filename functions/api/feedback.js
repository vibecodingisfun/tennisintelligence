// POST /api/feedback: the in-app "Send feedback" box in MainDraw and GrowGrid.
// Saves the message in a private D1 table (never listed by any GET) and hands it to the
// feedback-mailer Worker (service binding MAILER), which emails Bo. The Worker's hourly cron
// retries unmailed rows and applies retention (lib/feedback-db.js).
// Apps send JSON: { app, platform, message, replyTo?, info?, id? }. Nothing travels in the URL.
import { MAX_BODY_BYTES, validateFeedback } from "../../lib/feedback.js";
import { cleanup, ensureSchema, ipHash, mailRow, retryUnmailed, storeFeedback } from "../../lib/feedback-db.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Native apps send no Origin and no Sec-Fetch-Site. A browser page elsewhere could post with a
 * "simple" request (no preflight), so anything cross-site is refused.
 */
function crossSite(request) {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site === "cross-site") return true;
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    const host = new URL(origin).hostname;
    return !(host === "tennisintelligence.org" || host.endsWith(".tennisintelligence.org"));
  } catch {
    return true;
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const db = env.DB;
  if (!db || !env.MAILER) {
    console.error("feedback: missing binding", { db: !!db, mailer: !!env.MAILER });
    return json({ error: "Feedback is not available right now." }, 503);
  }
  if (crossSite(request)) return json({ error: "Not allowed." }, 403);

  const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return json({ error: "Send JSON." }, 415);

  // Read the bytes ourselves: Content-Length can be absent (chunked) or wrong.
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) return json({ error: "That message is too long." }, 413);
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: "Send JSON with a message field." }, 400);
  }
  const checked = validateFeedback(payload);
  if (!checked.ok) return json({ error: checked.error }, 400);
  const fb = checked.value;

  try {
    await ensureSchema(db);
    const nowMs = Date.now();
    const id = fb.id || crypto.randomUUID();
    const createdAt = new Date(nowMs).toISOString();
    const ipHashValue = await ipHash(db, request.headers.get("CF-Connecting-IP"), nowMs, env.FEEDBACK_IP_SALT || "");
    const stored = await storeFeedback(db, fb, { id, createdAt, ipHashValue, nowMs });

    if (stored === "rate_limited") {
      return json({ error: "Too many messages from this network. Please try again in an hour." }, 429);
    }
    if (stored === "full") return json({ error: "Feedback is busy right now. Please try again later." }, 503);
    if (stored === "duplicate") return json({ ok: true, id }, 201);

    const send = async (raw) => {
      const res = await env.MAILER.fetch("https://feedback-mailer/send", {
        method: "POST",
        headers: { "content-type": "message/rfc822" },
        body: raw,
      });
      if (!res.ok) console.error("feedback mail failed", res.status);
      return res.ok;
    };
    const row = { id, app: fb.app, platform: fb.platform, message: fb.message, reply_to: fb.replyTo, info: fb.info, created_at: createdAt };
    // Mail after answering; if it fails or the daily cap is reached, the hourly cron retries (and so
    // does the next message, in case the cron is not running).
    context.waitUntil(
      mailRow(db, row, send, nowMs)
        .then(() => retryUnmailed(db, send, nowMs))
        .then(() => cleanup(db, nowMs))
        .catch((err) => console.error("feedback after-send", err)),
    );
    return json({ ok: true, id }, 201);
  } catch (err) {
    console.error("feedback POST", err);
    return json({ error: "Could not send that. Please try again." }, 500);
  }
}

export function onRequest() {
  return json({ error: "Use POST." }, 405);
}
