"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resolveMpesaAmount } = require("../netlify/functions/mpesa-stk");
const { resolveExpectedMpesAmount } = require("../netlify/functions/mpesa-callback");

function ringLightOrder() {
  return {
    reference: "RTG-test-ring-light",
    status: "pending",
    items: [{
      id: "RT-P001-white",
      sku: "RT-P001-white",
      name: "Ring Light",
      price: 1,
      qty: 1
    }],
    totals: {
      subtotal: 4686,
      shippingFee: 300,
      total: 4986,
      currency: "KES"
    },
    customer: {
      phone: "254712345678"
    },
    testPricing: {
      mode: "daraja-test",
      amount: 1,
      source: "server"
    }
  };
}

function normalOrder() {
  return {
    reference: "RTG-test-normal",
    status: "pending",
    items: [{
      id: "RT-P011-Black",
      sku: "RT-P011-Black",
      name: "AirPods",
      price: 1448,
      qty: 1
    }],
    totals: {
      subtotal: 1448,
      shippingFee: 300,
      total: 1748,
      currency: "KES"
    },
    customer: {
      phone: "254712345678"
    }
  };
}

function testEnv(overrides) {
  return {
    RTECH_BLOB_CONTEXT: "deploy-preview",
    RTECH_DARAJA_TEST_MODE: "true",
    MPESA_BASE_URL: "https://sandbox.safaricom.co.ke",
    ...(overrides || {})
  };
}

test("STK amount comes from the canonical test order in sandbox mode", () => {
  assert.equal(resolveMpesaAmount(ringLightOrder(), testEnv()), 1);
  assert.equal(resolveMpesaAmount(normalOrder(), testEnv()), 1748);
});

test("STK amount cannot become 1 in production or for another product", () => {
  assert.equal(resolveMpesaAmount(ringLightOrder(), testEnv({ RTECH_BLOB_CONTEXT: "production" })), 4986);
  assert.equal(resolveMpesaAmount(normalOrder(), testEnv()), 1748);
});

test("callback expected amount matches test and normal server-controlled amounts", () => {
  assert.equal(resolveExpectedMpesAmount(ringLightOrder(), testEnv()), 1);
  assert.equal(resolveExpectedMpesAmount(normalOrder(), testEnv()), 1748);
  assert.equal(resolveExpectedMpesAmount(ringLightOrder(), testEnv({ RTECH_BLOB_CONTEXT: "production" })), 4986);
});

test("browser cannot supply STK amount or test mode through the checkout source contract", () => {
  const firstPassPath = path.join(__dirname, "..", "assets", "js", "first-pass.js");
  const source = fs.readFileSync(firstPassPath, "utf8");

  assert.match(source, /checkoutIdentity:\s*getCheckoutIdentity\(\)/);
  assert.doesNotMatch(source, /body:\s*JSON\.stringify\(\{\s*phone,\s*name,\s*email,\s*amount:\s*1/);
});

test("browser STK payload omits browser amount while canonical reference remains", () => {
  const firstPassPath = path.join(__dirname, "..", "assets", "js", "first-pass.js");
  const source = fs.readFileSync(firstPassPath, "utf8");
  const mpesaRequest = source.match(/body:\s*JSON\.stringify\(\{\s*phone,\s*name,\s*email,\s*amount:\s*[^}]+\}\)/);

  assert.equal(mpesaRequest, null);
  assert.match(source, /body:\s*JSON\.stringify\(\{\s*phone,\s*name,\s*email,\s*reference:/);
});
