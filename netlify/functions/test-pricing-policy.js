"use strict";

const TEST_AMOUNT_KES = 1;
const TEST_VARIANT_IDS = new Set([
  "RT-P001-white",
  "rt-lt-rl10-2729104"
]);

function isDarajaTestModeEnabled(env) {
  const environment = env || process.env;
  const context = typeof environment.CONTEXT === "string"
    ? environment.CONTEXT.trim().toLowerCase()
    : "";

  if (!["dev", "branch-deploy", "deploy-preview"].includes(context)) {
    return false;
  }

  if (typeof environment.RTECH_DARAJA_TEST_MODE !== "string") {
    return false;
  }
  if (environment.RTECH_DARAJA_TEST_MODE.trim() !== "true") {
    return false;
  }

  if (typeof environment.MPESA_BASE_URL !== "string") {
    return false;
  }
  if (environment.MPESA_BASE_URL.trim() !== "https://sandbox.safaricom.co.ke") {
    return false;
  }

  return true;
}

function isAuthorizedRingLightTestItem(items) {
  if (!Array.isArray(items)) return false;

  return items.some((item) => {
    if (!item || typeof item !== "object") return false;
    const identifier = [item.id, item.sku, item.variantId]
      .filter((value) => typeof value === "string")
      .some((value) => TEST_VARIANT_IDS.has(value.trim()));
    return identifier;
  });
}

function resolveDarajaTestPricing({
  env,
  items,
  browserTestMode,
  browserTestAmount
} = {}) {
  void browserTestMode;
  void browserTestAmount;

  if (!isDarajaTestModeEnabled(env)) {
    return {
      testMode: false,
      testAmount: null
    };
  }

  if (!isAuthorizedRingLightTestItem(items)) {
    return {
      testMode: false,
      testAmount: null
    };
  }

  return {
    testMode: true,
    testAmount: TEST_AMOUNT_KES
  };
}

module.exports = {
  TEST_AMOUNT_KES,
  isDarajaTestModeEnabled,
  isAuthorizedRingLightTestItem,
  resolveDarajaTestPricing
};
