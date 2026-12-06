"use strict";

const FIXTURES = Object.freeze({
  accepted: Object.freeze({
    ResponseCode: "0",
    MerchantRequestID: "FAKE-MERCHANT-001",
    CheckoutRequestID: "FAKE-CHECKOUT-001",
    ResponseDescription: "Synthetic STK accepted"
  }),
  rejected: Object.freeze({
    ResponseCode: "1",
    MerchantRequestID: "FAKE-MERCHANT-REJECTED",
    ResponseDescription: "Synthetic provider rejection"
  }),
  unknown: Object.freeze({
    outcome: "unknown",
    message: "Synthetic ambiguous provider outcome"
  }),
  duplicate: Object.freeze({
    ResponseCode: "0",
    MerchantRequestID: "FAKE-MERCHANT-001",
    CheckoutRequestID: "FAKE-CHECKOUT-001",
    ResponseDescription: "Repeated synthetic response"
  })
});

const TIMEOUT = Object.freeze({
  name: "FakeProviderTimeout",
  code: "FAKE_PROVIDER_TIMEOUT",
  message: "Synthetic provider timeout"
});

function createFakeDarajaProvider(outcomes) {
  const queue = (outcomes || ["accepted"]).slice();
  const pending = [];
  const calls = [];

  return {
    kind: "fake-daraja-test-only",
    endpoint: "fake://daraja/stk-push",
    calls,
    get callCount() {
      return calls.length;
    },
    async initiateStk(request) {
      calls.push(request);
      const outcome = queue.length ? queue.shift() : "accepted";

      if (outcome === "delayed") {
        return new Promise((resolve) => {
          pending.push(() => resolve({ ...FIXTURES.accepted }));
        });
      }
      if (outcome === "timeout") {
        throw Object.assign(new Error(TIMEOUT.message), {
          name: TIMEOUT.name,
          code: TIMEOUT.code
        });
      }
      if (!Object.prototype.hasOwnProperty.call(FIXTURES, outcome)) {
        throw new TypeError(`Unknown fake Daraja outcome: ${outcome}`);
      }

      return { ...FIXTURES[outcome] };
    },
    releaseNextDelayedResponse() {
      const release = pending.shift();
      if (!release) throw new Error("No delayed fake response is pending");
      release();
    }
  };
}

module.exports = { createFakeDarajaProvider, FIXTURES };
