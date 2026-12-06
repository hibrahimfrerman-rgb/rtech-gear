"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  TEST_AMOUNT_KES,
  isDarajaTestModeEnabled,
  isAuthorizedRingLightTestItem,
  resolveDarajaTestPricing
} = require("../netlify/functions/test-pricing-policy");
const { buildOrder } = require("../netlify/functions/order-repository");

function enabledTestEnv(overrides) {
  return {
    RTECH_BLOB_CONTEXT: "deploy-preview",
    RTECH_DARAJA_TEST_MODE: "true",
    MPESA_BASE_URL: "https://sandbox.safaricom.co.ke",
    ...(overrides || {})
  };
}

function ringLightItems() {
  return [{
    id: "RT-P001-white",
    sku: "RT-P001-white",
    name: "10 Inch Ring Light With 7ft (210CM) Tripod Stand - white",
    price: 1,
    qty: 1
  }];
}

function normalItems() {
  return [{
    id: "RT-P011-Black",
    sku: "RT-P011-Black",
    name: "RTech AirPod 3",
    price: 1448,
    qty: 1
  }];
}

test("test mode is disabled by default and for missing or malformed configuration", () => {
  assert.equal(isDarajaTestModeEnabled({}), false);
  assert.equal(isDarajaTestModeEnabled({ RTECH_BLOB_CONTEXT: "dev" }), false);
  assert.equal(isDarajaTestModeEnabled(enabledTestEnv({ RTECH_DARAJA_TEST_MODE: "TRUE " })), false);
  assert.equal(isDarajaTestModeEnabled(enabledTestEnv({ RTECH_DARAJA_TEST_MODE: "1" })), false);
  assert.equal(isDarajaTestModeEnabled(enabledTestEnv({ MPESA_BASE_URL: "https://api.safaricom.co.ke" })), false);
});

test("production configuration cannot activate test mode", () => {
  assert.equal(isDarajaTestModeEnabled(enabledTestEnv({ RTECH_BLOB_CONTEXT: "production" })), false);
  assert.equal(isDarajaTestModeEnabled(enabledTestEnv({
    RTECH_BLOB_CONTEXT: "production",
    RTECH_DARAJA_TEST_MODE: "true",
    MPESA_BASE_URL: "https://sandbox.safaricom.co.ke"
  })), false);
});

test("deliberate test configuration permits only the authorized ring-light test amount", () => {
  assert.equal(isAuthorizedRingLightTestItem(ringLightItems()), true);
  assert.equal(isAuthorizedRingLightTestItem(normalItems()), false);

  assert.deepEqual(resolveDarajaTestPricing({
    env: enabledTestEnv(),
    items: ringLightItems()
  }), {
    testMode: true,
    testAmount: TEST_AMOUNT_KES
  });

  assert.deepEqual(resolveDarajaTestPricing({
    env: enabledTestEnv(),
    items: normalItems()
  }), {
    testMode: false,
    testAmount: null
  });
});

test("browser test fields cannot activate test mode or change the amount", () => {
  const result = resolveDarajaTestPricing({
    env: enabledTestEnv(),
    items: normalItems(),
    browserTestMode: true,
    browserTestAmount: 1
  });

  assert.deepEqual(result, {
    testMode: false,
    testAmount: null
  });

  const liveResult = resolveDarajaTestPricing({
    env: { RTECH_BLOB_CONTEXT: "production", RTECH_DARAJA_TEST_MODE: "true", MPESA_BASE_URL: "https://sandbox.safaricom.co.ke" },
    items: ringLightItems(),
    browserTestMode: true,
    browserTestAmount: 1
  });

  assert.deepEqual(liveResult, {
    testMode: false,
    testAmount: null
  });
});

test("test metadata is server-generated and never replaces real totals or catalog price", () => {
  const catalogPath = path.join(__dirname, "..", "assets", "data", "products.json");
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const ringLight = catalog.find((product) => product.id === "rt-lt-rl10-2729104");
  assert.equal(ringLight.price_ksh, 1);
  assert.equal(ringLight.variants[0].price_ksh, 1);

  const previousContext = process.env.RTECH_BLOB_CONTEXT;
  const previousTestMode = process.env.RTECH_DARAJA_TEST_MODE;
  const previousBaseUrl = process.env.MPESA_BASE_URL;

  try {
    process.env.RTECH_BLOB_CONTEXT = "deploy-preview";
    process.env.RTECH_DARAJA_TEST_MODE = "true";
    process.env.MPESA_BASE_URL = "https://sandbox.safaricom.co.ke";

    const order = buildOrder({
      customer: { name: "Test", phone: "254712345678", email: "test@example.com" },
      items: ringLightItems(),
      totals: { subtotal: 1, shippingFee: 0, total: 1, currency: "KES" },
      delivery: { deliveryMode: "pickup" },
      payment: { method: "M-Pesa" },
      testMode: true,
      testAmount: 999
    });

    assert.deepEqual(order.testPricing, {
      mode: "daraja-test",
      amount: 1,
      source: "server"
    });
    assert.equal(order.totals.subtotal, 1);
    assert.equal(order.totals.total, 1);
  } finally {
    if (previousContext === undefined) delete process.env.RTECH_BLOB_CONTEXT;
    else process.env.RTECH_BLOB_CONTEXT = previousContext;
    if (previousTestMode === undefined) delete process.env.RTECH_DARAJA_TEST_MODE;
    else process.env.RTECH_DARAJA_TEST_MODE = previousTestMode;
    if (previousBaseUrl === undefined) delete process.env.MPESA_BASE_URL;
    else process.env.MPESA_BASE_URL = previousBaseUrl;
  }
});

test("live environment produces no test metadata", () => {
  const previousContext = process.env.RTECH_BLOB_CONTEXT;
  const previousTestMode = process.env.RTECH_DARAJA_TEST_MODE;
  const previousBaseUrl = process.env.MPESA_BASE_URL;

  try {
    process.env.RTECH_BLOB_CONTEXT = "production";
    process.env.RTECH_DARAJA_TEST_MODE = "true";
    process.env.MPESA_BASE_URL = "https://sandbox.safaricom.co.ke";

    const order = buildOrder({
      customer: { name: "Customer", phone: "254712345678", email: "customer@example.com" },
      items: ringLightItems(),
      totals: { subtotal: 4686, shippingFee: 300, total: 4986, currency: "KES" },
      delivery: { deliveryMode: "ship" },
      payment: { method: "M-Pesa" },
      testMode: true,
      testAmount: 1
    });

    assert.equal(order.testPricing, undefined);
  } finally {
    if (previousContext === undefined) delete process.env.RTECH_BLOB_CONTEXT;
    else process.env.RTECH_BLOB_CONTEXT = previousContext;
    if (previousTestMode === undefined) delete process.env.RTECH_DARAJA_TEST_MODE;
    else process.env.RTECH_DARAJA_TEST_MODE = previousTestMode;
    if (previousBaseUrl === undefined) delete process.env.MPESA_BASE_URL;
    else process.env.MPESA_BASE_URL = previousBaseUrl;
  }
});
