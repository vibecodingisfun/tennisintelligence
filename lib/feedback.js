// In-app feedback: checks a POST from the MainDraw / GrowGrid apps and builds the
// email that reaches Bo. Pure functions only, so node:test can check them
// (lib/feedback.test.mjs). Used by functions/api/feedback.js.

export const APPS = { maindraw: "MainDraw", growgrid: "GrowGrid", web: "Website" };
export const PLATFORMS = ["ios", "android", "web"];
export const MIN_MESSAGE = 3;
export const MAX_MESSAGE = 4000;
export const MAX_INFO = 200;
export const MAX_REPLY_TO = 254;
export const RATE_WINDOW_MS = 60 * 60 * 1000;
export const RATE_MAX = 5;
export const DAILY_MAIL_CAP = 200;
export const KEEP_DAYS = 365;
/** The optional reply address is blanked after this many days (COPPA: use it to answer, then let it go). */
export const REPLY_KEEP_DAYS = 30;
/** The keyed IP hash only serves the rate limit; it is wiped after this long. */
export const IP_HASH_KEEP_MS = 2 * 60 * 60 * 1000;
/** Rows accepted per 24 h before the endpoint answers 503 (storage flood guard). */
export const DAILY_STORE_CAP = 2000;
export const MAX_BODY_BYTES = 32 * 1024;

export const FROM_ADDRESS = "feedback@tennisintelligence.org";
export const TO_ADDRESS = "taobo2000@gmail.com";

// Plain address check; mostly it keeps line breaks and odd characters out of the
// Reply-To header.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function codePoints(text) {
  return Array.from(text).length;
}

/** Cut to at most `max` code points, never inside a surrogate pair. */
export function cutCodePoints(text, max) {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

/**
 * What the rate limit keys on: the whole IPv4 address, or the /64 prefix of an IPv6 address
 * (one home or phone usually gets a whole /64, so keying on the full address is easy to dodge).
 */
export function ipKeyMaterial(ip) {
  const value = String(ip || "").trim().toLowerCase();
  if (!value.includes(":")) return value;
  const [head, tail = ""] = value.split("::");
  const left = head ? head.split(":") : [];
  const right = value.includes("::") && tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  const groups = value.includes("::") ? [...left, ...Array(Math.max(missing, 0)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

function oneLine(value, max) {
  return cutCodePoints(String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim(), max);
}

/**
 * Checks a parsed JSON payload. Returns `{ ok: true, value }` or `{ ok: false, error }`,
 * where `error` is a short sentence the app can show.
 */
export function validateFeedback(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Send JSON with a message field." };
  }
  const app = String(payload.app ?? "").toLowerCase();
  if (!Object.hasOwn(APPS, app)) return { ok: false, error: "Unknown app." };
  const platform = String(payload.platform ?? "").toLowerCase();
  if (!PLATFORMS.includes(platform)) return { ok: false, error: "Unknown platform." };

  if (typeof payload.message !== "string") return { ok: false, error: "Please write a few words." };
  const message = payload.message.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  // Code points, as the Android and GrowGrid clients count (iOS counts Unicode scalars, the same thing).
  const length = codePoints(message);
  if (length < MIN_MESSAGE) return { ok: false, error: "Please write a few words." };
  if (length > MAX_MESSAGE) return { ok: false, error: `Please keep it under ${MAX_MESSAGE} characters.` };

  const replyTo = oneLine(payload.replyTo, MAX_REPLY_TO + 1);
  if (replyTo && (replyTo.length > MAX_REPLY_TO || !EMAIL_RE.test(replyTo))) {
    return { ok: false, error: "That email address doesn't look right." };
  }
  const info = typeof payload.info === "string" ? oneLine(payload.info, MAX_INFO) : "";
  // Optional per-draft id from the app: a retry after a lost response reuses it, so it is stored once.
  let id = "";
  if (payload.id !== undefined && payload.id !== null && payload.id !== "") {
    id = String(payload.id).toLowerCase();
    if (!UUID_RE.test(id)) return { ok: false, error: "Bad message id." };
  }
  return { ok: true, value: { app, platform, message, replyTo, info, id } };
}

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  return b64.replace(/.{1,76}/g, "$&\r\n").trimEnd();
}

function encodeHeaderWord(text) {
  // RFC 2047 encoded words of at most 75 characters each: whole code points up to 45 UTF-8 bytes
  // → 60 base64 characters + 12 of wrapper = 72. Folded onto continuation lines.
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const enc = new TextEncoder();
  const words = [];
  let chunk = "";
  for (const ch of text) {
    if (chunk && enc.encode(chunk + ch).length > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${base64Utf8(w).replace(/\r\n/g, "")}?=`).join("\r\n ");
}

export function mailSubject(fb) {
  const name = APPS[fb.app];
  const first = oneLine(fb.message, 50);
  return `${name} feedback (${fb.platform === "ios" ? "iOS" : fb.platform === "android" ? "Android" : "web"}): ${first}`;
}

export function mailText(fb, { id, createdAt }) {
  const lines = [
    fb.message,
    "",
    "--",
    `App: ${APPS[fb.app]} · ${fb.platform}`,
    fb.info ? `Device: ${fb.info}` : "Device: (not sent)",
    fb.replyTo ? `Reply to: ${fb.replyTo} (just press Reply)` : "Reply to: none given",
    `Received: ${createdAt}`,
    `Id: ${id}`,
  ];
  return lines.join("\n");
}

/** A complete text/plain MIME message, CRLF line ends. */
export function buildMime(fb, { id, createdAt, messageIdDomain = "tennisintelligence.org" }) {
  const headers = [
    `From: ${APPS[fb.app]} Feedback <${FROM_ADDRESS}>`,
    `To: <${TO_ADDRESS}>`,
    `Subject: ${encodeHeaderWord(mailSubject(fb))}`,
    `Date: ${new Date(createdAt).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${id}@${messageIdDomain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];
  if (fb.replyTo) headers.push(`Reply-To: <${fb.replyTo}>`);
  return `${headers.join("\r\n")}\r\n\r\n${base64Utf8(mailText(fb, { id, createdAt }).replace(/\n/g, "\r\n"))}\r\n`;
}
