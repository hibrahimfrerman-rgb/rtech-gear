"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parsePaymentResponseBody } = require("../assets/js/payment-response");

test("payment response parser returns valid JSON objects unchanged", () => {
  const payload = { ok: true, message: "STK request accepted" };
  assert.deepEqual(parsePaymentResponseBody(JSON.stringify(payload), 200), payload);
});

test("HTML gateway timeout becomes a safe unknown-payment response", () => {
  const result = parsePaymentResponseBody("<!DOCTYPE html><html>Gateway timeout</html>", 504);

  assert.equal(result.ok, false);
  assert.equal(result.code, "UNEXPECTED_PAYMENT_RESPONSE");
  assert.match(result.message, /HTTP 504/);
  assert.match(result.message, /do not retry yet/i);
  assert.doesNotMatch(result.message, /Unexpected token|<html>/i);
});

test("payment response parser rejects JSON arrays as invalid API responses", () => {
  const result = parsePaymentResponseBody("[]", 200);
  assert.equal(result.code, "UNEXPECTED_PAYMENT_RESPONSE");
});

test("checkout loads and uses the safe M-Pesa response parser", () => {
  const root = path.join(__dirname, "..");
  const checkout = fs.readFileSync(path.join(root, "checkout.html"), "utf8");
  const source = fs.readFileSync(path.join(root, "assets/js/first-pass.js"), "utf8");

  assert.match(checkout, /assets\/js\/payment-response\.js[\s\S]*assets\/js\/first-pass\.js/);
  assert.match(source, /RTechPaymentResponse\.parsePaymentResponseBody\([\s\S]*await r\.text\(\)/);
});
