"use strict";

const { after, test } = require("node:test");
const assert = require("node:assert/strict");
const { createFakeDarajaProvider, FIXTURES } = require("./helpers/fake-daraja");
const { installNetworkGuard } = require("./helpers/network-guard");

const networkGuard = installNetworkGuard();
after(() => {
  try {
    networkGuard.assertNoUnexpectedAttempts();
  } finally {
    networkGuard.restore();
  }
});

test("fake provider is explicit and uses only its synthetic endpoint", async () => {
  const provider = createFakeDarajaProvider(["accepted"]);
  const response = await provider.initiateStk({ amount: 10, phone: "254700000000" });

  assert.equal(provider.kind, "fake-daraja-test-only");
  assert.equal(provider.endpoint, "fake://daraja/stk-push");
  assert.equal(provider.callCount, 1);
  assert.deepEqual(response, FIXTURES.accepted);
  assert.equal(Object.hasOwn(provider, "consumerKey"), false);
  assert.equal(Object.hasOwn(provider, "consumerSecret"), false);
  assert.equal(Object.hasOwn(provider, "accessToken"), false);
  assert.deepEqual(networkGuard.attempts, []);
});

test("fake provider returns deterministic acceptance, rejection and unknown fixtures", async () => {
  const provider = createFakeDarajaProvider(["accepted", "rejected", "unknown", "duplicate"]);

  assert.deepEqual(await provider.initiateStk({ sequence: 1 }), FIXTURES.accepted);
  assert.deepEqual(await provider.initiateStk({ sequence: 2 }), FIXTURES.rejected);
  assert.deepEqual(await provider.initiateStk({ sequence: 3 }), FIXTURES.unknown);
  assert.deepEqual(await provider.initiateStk({ sequence: 4 }), FIXTURES.duplicate);
  assert.equal(provider.callCount, 4);
});

test("delayed responses are controlled explicitly without sleeps", async () => {
  const provider = createFakeDarajaProvider(["delayed"]);
  const responsePromise = provider.initiateStk({ sequence: "delayed" });

  assert.equal(provider.callCount, 1);
  provider.releaseNextDelayedResponse();
  assert.deepEqual(await responsePromise, FIXTURES.accepted);
});

test("timeouts are synthetic errors and never make a network request", async () => {
  const provider = createFakeDarajaProvider(["timeout"]);

  await assert.rejects(
    provider.initiateStk({ sequence: "timeout" }),
    (error) => error.code === "FAKE_PROVIDER_TIMEOUT"
  );
  assert.equal(provider.callCount, 1);
  assert.deepEqual(networkGuard.attempts, []);
});

test("test network guard blocks a Safaricom endpoint before any connection", () => {
  const error = networkGuard.expectBlocked(
    () => globalThis.fetch("https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest")
  );
  assert.match(error.message, /Network access blocked by synthetic test guard/);
  assert.deepEqual(networkGuard.attempts, []);
});

test("test network guard blocks direct HTTPS requests before any connection", () => {
  const https = require("node:https");

  const error = networkGuard.expectBlocked(
    () => https.request("https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest")
  );
  assert.match(error.message, /Network access blocked by synthetic test guard/);
  assert.deepEqual(networkGuard.attempts, []);
});

test("unknown fake-provider fixtures fail closed", () => {
  const provider = createFakeDarajaProvider(["unconfigured"]);

  return assert.rejects(
    provider.initiateStk({ sequence: "invalid" }),
    /Unknown fake Daraja outcome/
  );
});
