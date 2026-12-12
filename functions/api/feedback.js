// POST /api/feedback: the in-app "Send feedback" box in MainDraw and GrowGrid.
// Saves the message in a private D1 table (never listed by any GET) and hands it
// to the feedback-mailer Worker (service binding MAILER), which emails Bo.
// Apps send JSON: { app, platform, message, replyTo?, info? }. Nothing travels in the URL.
import {
  DAILY_MAIL_CAP, KEEP_DAYS, RATE_MAX, RATE_WINDOW_MS, buildMime, validateFeedback,
} from "../../lib/feedback.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

// Keyed hash of the IP for the rate limit. FEEDBACK_IP_SALT is optional (Pages secret);
// the hash is wiped two hours after the post either way.
async function ipKey(request, salt) {
  const ip = request.headers.get("CF-Connecting-IP") || "";
  if (!ip) return "";
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(salt || "ti-feedback"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      app TEXT NOT NULL,
      platform TEXT NOT NULL,
      message TEXT NOT NULL,
      reply_to TEXT NOT NULL DEFAULT '',
      info TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      ip_hash TEXT NOT NULL DEFAULT '',
      mailed INTEGER NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (created_at DESC)`),
  ]);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const db = env.DB;
  if (!db) return json({ error: "Feedback is not available right now." }, 503);

  const type = request.headers.get("content-type") || "";
  if (!type.includes("application/json")) return json({ error: "Send JSON." }, 415);
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 32 * 1024) return json({ error: "That message is too long." }, 413);

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Send JSON with a message field." }, 400);
  }
  const checked = validateFeedback(payload);
  if (!checked.ok) return json({ error: checked.error }, 400);
  const fb = checked.value;

  try {
    await ensureSchema(db);
    const now = Date.now();
    const ipHash = await ipKey(request, env.FEEDBACK_IP_SALT);
    if (ipHash) {
      const since = new Date(now - RATE_WINDOW_MS).toISOString();
      const row = await db.prepare(
        `SELECT COUNT(*) AS n FROM feedback WHERE ip_hash = ? AND created_at >= ?`,
      ).bind(ipHash, since).first();
      if (Number(row?.n || 0) >= RATE_MAX) {
        return json({ error: "Too many messages from this network. Please try again in an hour." }, 429);
      }
    }

    const id = crypto.randomUUID();
    const createdAt = new Date(now).toISOString();
    const dayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const twoHoursAgo = new Date(now - 2 * RATE_WINDOW_MS).toISOString();
    const oldest = new Date(now - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const [mailedToday] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE mailed = 1 AND created_at >= ?`).bind(dayAgo),
      db.prepare(`DELETE FROM feedback WHERE created_at < ?`).bind(oldest),
      // The IP hash only serves the 1-hour rate limit; wipe it soon after.
      db.prepare(`UPDATE feedback SET ip_hash = '' WHERE ip_hash != '' AND created_at < ?`).bind(twoHoursAgo),
      db.prepare(
        `INSERT INTO feedback (id, app, platform, message, reply_to, info, created_at, ip_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, fb.app, fb.platform, fb.message, fb.replyTo, fb.info, createdAt, ipHash),
    ]);

    // Saved either way; mail only under the daily cap so a flood can't bury the inbox.
    const underCap = Number(mailedToday?.results?.[0]?.n || 0) < DAILY_MAIL_CAP;
    if (underCap && env.MAILER) {
      const send = env.MAILER.fetch("https://feedback-mailer/send", {
        method: "POST",
        headers: { "content-type": "message/rfc822" },
        body: buildMime(fb, { id, createdAt }),
      }).then(async (res) => {
        if (res.ok) await db.prepare(`UPDATE feedback SET mailed = 1 WHERE id = ?`).bind(id).run();
        else console.error("feedback mail failed", res.status, await res.text());
      }).catch((err) => console.error("feedback mail error", err));
      context.waitUntil(send);
    }
    return json({ ok: true, id }, 201);
  } catch (err) {
    console.error("feedback POST", err);
    return json({ error: "Could not send that. Please try again." }, 500);
  }
}

export function onRequest() {
  return json({ error: "Use POST." }, 405);
}
