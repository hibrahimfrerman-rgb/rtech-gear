"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveMpesaAmount } = require("../netlify/functions/mpesa-stk");
const { resolveExpectedMpesAmount } = require("../netlify/functions/mpesa-callback");
const {
  TEST_AMOUNT_KES,
  isDarajaTestModeEnabled,
  resolveDarajaTestPricing
} = require("../netlify/functions/test-pricing-policy");

const AUTHORIZED_ITEMS = [{ id: "RT-P001-white", sku: "RT-P001-white", price: 1, qty: 1 }];
const UNAUTHORIZED_ITEMS = [{ id: "RT-P011-Black", sku: "RT-P011-Black", price: 1448, qty: 1 }];

function testEnv(overrides = {}) {
  return {
    RTECH_BLOB_CONTEXT: "deploy-preview",
    RTECH_DARAJA_TEST_MODE: "true",
    MPESA_BASE_URL: "https://sandbox.safaricom.co.ke",
    ...overrides
  };
}

function orderWith(items) {
  return {
    items,
    totals: { subtotal: 1448, shippingFee: 300, total: 1748, currency: "KES" }
  };
}

test("deploy preview enables the authorized sandbox test price", () => {
  assert.deepEqual(resolveDarajaTestPricing({ env: testEnv(), items: AUTHORIZED_ITEMS }), {
    testMode: true,
    testAmount: TEST_AMOUNT_KES
  });
});

test("branch deploy and dev enable the authorized sandbox test price", () => {
  for (const context of ["branch-deploy", "dev"]) {
    assert.equal(isDarajaTestModeEnabled(testEnv({ RTECH_BLOB_CONTEXT: context })), true, context);
  }
});

test("production never enables test pricing", () => {
  assert.equal(isDarajaTestModeEnabled(testEnv({ RTECH_BLOB_CONTEXT: "production" })), false);
});

test("missing and unsupported authoritative contexts fail closed", () => {
  for (const context of [undefined, "preview", "production ", "DEPLOY-PREVIEW"]) {
    const env = testEnv();
    if (context === undefined) delete env.RTECH_BLOB_CONTEXT;
    else env.RTECH_BLOB_CONTEXT = context;
    // Netlify's CONTEXT must not override a missing or invalid blob context.
    env.CONTEXT = "deploy-preview";
    assert.equal(isDarajaTestModeEnabled(env), false, String(context));
  }
});

test("missing or false test-mode flag fails closed", () => {
  assert.equal(isDarajaTestModeEnabled(testEnv({ RTECH_DARAJA_TEST_MODE: undefined })), false);
  assert.equal(isDarajaTestModeEnabled(testEnv({ RTECH_DARAJA_TEST_MODE: "false" })), false);
  assert.equal(isDarajaTestModeEnabled(testEnv({ RTECH_DARAJA_TEST_MODE: " true " })), true);
});

test("only the exact sandbox Daraja base URL enables test mode", () => {
  assert.equal(isDarajaTestModeEnabled(testEnv({ MPESA_BASE_URL: "https://api.safaricom.co.ke" })), false);
  assert.equal(isDarajaTestModeEnabled(testEnv({ MPESA_BASE_URL: " https://sandbox.safaricom.co.ke" })), false);
});

test("unauthorized products cannot receive test pricing", () => {
  assert.deepEqual(resolveDarajaTestPricing({ env: testEnv(), items: UNAUTHORIZED_ITEMS }), {
    testMode: false,
    testAmount: null
  });
  assert.equal(resolveMpesaAmount(orderWith(UNAUTHORIZED_ITEMS), testEnv()), 1748);
  assert.equal(resolveExpectedMpesAmount(orderWith(UNAUTHORIZED_ITEMS), testEnv()), 1748);
});

test("STK charge and callback expected amount agree for an authorized test order", () => {
  const order = orderWith(AUTHORIZED_ITEMS);
  assert.equal(resolveMpesaAmount(order, testEnv()), TEST_AMOUNT_KES);
  assert.equal(resolveExpectedMpesAmount(order, testEnv()), TEST_AMOUNT_KES);
});
