// node --test lib/feedback.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMime, mailSubject, validateFeedback, MAX_MESSAGE } from "./feedback.js";

const good = { app: "maindraw", platform: "ios", message: "The draw page is great!", info: "MainDraw 8.7.3 (90) · iOS 26.1 · iPhone17,1" };

test("accepts a normal message", () => {
  const r = validateFeedback(good);
  assert.equal(r.ok, true);
  assert.equal(r.value.replyTo, "");
});

test("rejects unknown app, platform, short or long messages", () => {
  assert.equal(validateFeedback({ ...good, app: "other" }).ok, false);
  assert.equal(validateFeedback({ ...good, app: "constructor" }).ok, false);
  assert.equal(validateFeedback({ ...good, platform: "windows" }).ok, false);
  assert.equal(validateFeedback({ ...good, message: "  hi " }).ok, false);
  assert.equal(validateFeedback({ ...good, message: "x".repeat(MAX_MESSAGE + 1) }).ok, false);
  assert.equal(validateFeedback(null).ok, false);
  assert.equal(validateFeedback([good]).ok, false);
});

test("reply address: optional, checked, no header injection", () => {
  assert.equal(validateFeedback({ ...good, replyTo: "parent@example.com" }).value.replyTo, "parent@example.com");
  assert.equal(validateFeedback({ ...good, replyTo: "not-an-email" }).ok, false);
  const inj = validateFeedback({ ...good, replyTo: "a@b.com\r\nBcc: x@y.com" });
  assert.equal(inj.ok, false);
});

test("info is one short line", () => {
  const r = validateFeedback({ ...good, info: "a\r\nBcc: x@y.com" + "z".repeat(500) });
  assert.equal(r.ok, true);
  assert.ok(!/[\r\n]/.test(r.value.info));
  assert.ok(r.value.info.length <= 200);
});

test("MIME: headers have no stray line breaks, body round-trips UTF-8", () => {
  const fb = validateFeedback({ ...good, message: "Line one\nÉmoji 🎾 and 中文\nBcc: evil@x.com", replyTo: "p@example.org" }).value;
  const mime = buildMime(fb, { id: "abc", createdAt: "2026-12-12T15:00:00.000Z" });
  const [head, body] = mime.split("\r\n\r\n");
  const names = head.split("\r\n").map((l) => l.split(":")[0]);
  assert.deepEqual(names, ["From", "To", "Subject", "Date", "Message-ID", "MIME-Version", "Content-Type", "Content-Transfer-Encoding", "Reply-To"]);
  assert.ok(head.includes("Reply-To: <p@example.org>"));
  assert.ok(head.includes("Subject: =?UTF-8?B?"));
  const decoded = Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8");
  assert.ok(decoded.includes("🎾 and 中文"));
  assert.ok(decoded.includes("Device: MainDraw 8.7.3 (90)"));
});

test("subject is ASCII-only when the message is", () => {
  const fb = validateFeedback(good).value;
  assert.equal(mailSubject(fb), "MainDraw feedback (iOS): The draw page is great!");
  const mime = buildMime(fb, { id: "x", createdAt: "2026-12-12T15:00:00.000Z" });
  assert.ok(mime.includes("Subject: MainDraw feedback (iOS): The draw page is great!\r\n"));
  assert.ok(!mime.includes("Reply-To"));
});
