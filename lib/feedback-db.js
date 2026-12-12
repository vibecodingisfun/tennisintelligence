// D1 side of in-app feedback, shared by the Pages Function (functions/api/feedback.js) and the
// feedback-mailer Worker's hourly cron (workers/feedback-mailer/worker.js).
import {
  DAILY_MAIL_CAP, DAILY_STORE_CAP, IP_HASH_KEEP_MS, KEEP_DAYS, RATE_MAX, RATE_WINDOW_MS, REPLY_KEEP_DAYS,
  buildMime, ipKeyMaterial,
} from "./feedback.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

export async function ensureSchema(db) {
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
    db.prepare(`CREATE TABLE IF NOT EXISTS feedback_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`),
  ]);
}

/**
 * A random key per UTC day, kept only in D1, for hashing IPs. A Pages secret (FEEDBACK_IP_SALT) is
 * mixed in when set. Old days' keys are deleted by cleanup(), so old hashes can't be reversed.
 */
async function dailySalt(db, nowMs, secret = "") {
  const key = `salt:${iso(nowMs).slice(0, 10)}`;
  const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await db.prepare(`INSERT OR IGNORE INTO feedback_meta (key, value, created_at) VALUES (?, ?, ?)`)
    .bind(key, fresh, iso(nowMs)).run();
  const row = await db.prepare(`SELECT value FROM feedback_meta WHERE key = ?`).bind(key).first();
  return `${row?.value || fresh}${secret}`;
}

export async function ipHash(db, ip, nowMs, secret) {
  const material = ipKeyMaterial(ip);
  if (!material) return "";
  const salt = await dailySalt(db, nowMs, secret);
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(material));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Stores one message. Returns "stored", "duplicate" (same id already stored: answer 201, don't mail),
 * "rate_limited" or "full". The rate-limit check and the insert are one statement, so parallel
 * requests can't all slip under the limit.
 */
export async function storeFeedback(db, fb, { id, createdAt, ipHashValue, nowMs }) {
  const existing = await db.prepare(`SELECT 1 AS x FROM feedback WHERE id = ?`).bind(id).first();
  if (existing) return "duplicate";
  const today = await db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE created_at >= ?`)
    .bind(iso(nowMs - DAY_MS)).first();
  if (Number(today?.n || 0) >= DAILY_STORE_CAP) return "full";

  const since = iso(nowMs - RATE_WINDOW_MS);
  const result = await db.prepare(
    `INSERT OR IGNORE INTO feedback (id, app, platform, message, reply_to, info, created_at, ip_hash)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE ?8 = '' OR (SELECT COUNT(*) FROM feedback WHERE ip_hash = ?8 AND created_at >= ?9) < ?10`,
  ).bind(id, fb.app, fb.platform, fb.message, fb.replyTo, fb.info, createdAt, ipHashValue, since, RATE_MAX).run();
  if (Number(result?.meta?.changes || 0) === 1) return "stored";
  const again = await db.prepare(`SELECT 1 AS x FROM feedback WHERE id = ?`).bind(id).first();
  return again ? "duplicate" : "rate_limited";
}

/** Messages mailed (or being mailed) in the last 24 h, for the daily mail cap. */
async function mailedLastDay(db, nowMs) {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE mailed = 1 AND created_at >= ?`)
    .bind(iso(nowMs - DAY_MS)).first();
  return Number(row?.n || 0);
}

/**
 * Mails one stored row if the daily cap allows. The row is claimed (mailed = 1) before sending, so a
 * burst can't overshoot the cap and the cron can't send it twice; a failed send puts it back to 0.
 * `send(raw)` resolves true on success.
 */
export async function mailRow(db, row, send, nowMs) {
  if (await mailedLastDay(db, nowMs) >= DAILY_MAIL_CAP) return false;
  const claim = await db.prepare(`UPDATE feedback SET mailed = 1 WHERE id = ? AND mailed = 0`).bind(row.id).run();
  if (Number(claim?.meta?.changes || 0) !== 1) return false;
  const fb = { app: row.app, platform: row.platform, message: row.message, replyTo: row.reply_to, info: row.info };
  let ok = false;
  try {
    ok = await send(buildMime(fb, { id: row.id, createdAt: row.created_at }));
  } catch {
    ok = false;
  }
  if (!ok) await db.prepare(`UPDATE feedback SET mailed = 0 WHERE id = ?`).bind(row.id).run();
  return ok;
}

/** Retention: IP hash after 2 h, reply address after 30 days, the whole row after 365 days, old salts. */
export async function cleanup(db, nowMs) {
  await db.batch([
    db.prepare(`UPDATE feedback SET ip_hash = '' WHERE ip_hash != '' AND created_at < ?`).bind(iso(nowMs - IP_HASH_KEEP_MS)),
    db.prepare(`UPDATE feedback SET reply_to = '' WHERE reply_to != '' AND created_at < ?`).bind(iso(nowMs - REPLY_KEEP_DAYS * DAY_MS)),
    db.prepare(`DELETE FROM feedback WHERE created_at < ?`).bind(iso(nowMs - KEEP_DAYS * DAY_MS)),
    db.prepare(`DELETE FROM feedback_meta WHERE key LIKE 'salt:%' AND created_at < ?`).bind(iso(nowMs - 2 * DAY_MS)),
    db.prepare(`DELETE FROM feedback_meta WHERE key LIKE 'notice:%' AND created_at < ?`).bind(iso(nowMs - 7 * DAY_MS)),
  ]);
}

/**
 * Hourly: retry rows from the last 3 days that were never mailed; if some are still waiting because
 * the daily cap is reached, send one short notice per day so nothing sits unseen.
 */
export async function retryUnmailed(db, send, nowMs) {
  const { results } = await db.prepare(
    `SELECT id, app, platform, message, reply_to, info, created_at FROM feedback
     WHERE mailed = 0 AND created_at >= ? ORDER BY created_at LIMIT 25`,
  ).bind(iso(nowMs - 3 * DAY_MS)).all();
  let sent = 0;
  for (const row of results || []) {
    if (await mailRow(db, row, send, nowMs)) sent += 1;
    else if (await mailedLastDay(db, nowMs) >= DAILY_MAIL_CAP) break;
  }
  const waiting = await db.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE mailed = 0`).first();
  const left = Number(waiting?.n || 0);
  if (left > 0 && await mailedLastDay(db, nowMs) >= DAILY_MAIL_CAP) {
    const key = `notice:${iso(nowMs).slice(0, 10)}`;
    const mark = await db.prepare(`INSERT OR IGNORE INTO feedback_meta (key, value, created_at) VALUES (?, '1', ?)`)
      .bind(key, iso(nowMs)).run();
    if (Number(mark?.meta?.changes || 0) === 1) {
      const id = crypto.randomUUID();
      const notice = {
        app: "web", platform: "web", replyTo: "", info: "",
        message: `The daily feedback mail cap (${DAILY_MAIL_CAP}) is reached and ${left} message(s) are waiting in D1 (table feedback, mailed = 0). They will be mailed as the cap frees up. Many messages at once may be spam.`,
      };
      try { await send(buildMime(notice, { id, createdAt: iso(nowMs) })); } catch { /* next hour */ }
    }
  }
  return { sent, left };
}
