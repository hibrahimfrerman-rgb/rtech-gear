"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createOrderUpdatePaymentHandler
} = require("../netlify/functions/order-update-payment");

test("order-update-payment initializes Blobs before repository access", async () => {
  const sequence = [];

  const handler = createOrderUpdatePaymentHandler(
    async (reference, update) => {
      sequence.push("repository");
      assert.equal(reference, "RTG-test");
      assert.equal(update.status, "paid");
      return { reference, status: "paid" };
    },
    (event) => {
      assert.equal(event.httpMethod, "POST");
      sequence.push("initialize");
    }
  );

  const response = await handler({
    httpMethod: "POST",
    body: JSON.stringify({
      reference: "RTG-test",
      status: "paid",
      payment: { method: "M-Pesa" }
    })
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(sequence, ["initialize", "repository"]);
});

test("mpesa-stk initializes Blobs before canonical order lookup", async () => {
  const { createMpesaStkHandler } =
    require("../netlify/functions/mpesa-stk");

  const sequence = [];

  const handler = createMpesaStkHandler({
    getOrder: async (reference) => {
      assert.equal(reference, "RTG-test");
      sequence.push("repository");

      return {
        reference,
        items: [{ variantId: "RT-P001-white" }],
        totals: { total: 1000 }
      };
    },

    initializeBlobs: (event) => {
      assert.equal(event.httpMethod, "POST");
      sequence.push("initialize");
    },

    env: {
      MPESA_CONSUMER_KEY: "test-key",
      MPESA_CONSUMER_SECRET: "test-secret",
      MPESA_SHORTCODE: "TEST_SHORTCODE_PLACEHOLDER",
      MPESA_PASSKEY: "test-passkey",
      MPESA_CALLBACK_URL: "https://example.test/callback",
      MPESA_BASE_URL: "https://sandbox.safaricom.co.ke",
      CONTEXT: "deploy-preview",
      RTECH_DARAJA_TEST_MODE: "true"
    }
  });

  const response = await handler({
    httpMethod: "POST",
    body: JSON.stringify({
      reference: "RTG-test",
      phone: "not-a-phone"
    })
  });

  assert.equal(response.statusCode, 400);
  assert.match(
    JSON.parse(response.body).message,
    /Invalid or missing phone number/
  );
  assert.deepEqual(sequence, ["initialize", "repository"]);
});
test("mpesa-callback initializes Blobs before correlation, order lookup, and payment update", async () => {
  const { createMpesaCallbackHandler } =
    require("../netlify/functions/mpesa-callback");

  const sequence = [];

  const handler = createMpesaCallbackHandler({
    getMpesaCorrelation: async (id) => {
      assert.equal(id, "ws_CO_test");
      sequence.push("correlation");
      return { accountReference: "RTG-test" };
    },

    getOrder: async (reference) => {
      assert.equal(reference, "RTG-test");
      sequence.push("order");
      return { reference, status: "pending" };
    },

    updateOrderPayment: async (reference, update) => {
      assert.equal(reference, "RTG-test");
      assert.equal(update.status, "failed");
      assert.equal(update.payment.checkoutRequestId, "ws_CO_test");
      sequence.push("update");
    },

    initializeBlobs: (event) => {
      assert.equal(event.httpMethod, "POST");
      sequence.push("initialize");
    }
  });

  const response = await handler({
    httpMethod: "POST",
    body: JSON.stringify({
      Body: {
        stkCallback: {
          ResultCode: 1032,
          ResultDesc: "Request cancelled",
          CheckoutRequestID: "ws_CO_test",
          MerchantRequestID: "merchant_test"
        }
      }
    })
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(sequence, [
    "initialize",
    "correlation",
    "order",
    "update"
  ]);
});

test("mpesa-callback does not update an already-paid order for a duplicate callback", async () => {
  const { createMpesaCallbackHandler } =
    require("../netlify/functions/mpesa-callback");

  const sequence = [];

  const handler = createMpesaCallbackHandler({
    getMpesaCorrelation: async () => {
      sequence.push("correlation");
      return { accountReference: "RTG-test" };
    },

    getOrder: async () => {
      sequence.push("order");
      return {
        reference: "RTG-test",
        status: "paid",
        payment: { checkoutRequestId: "ws_CO_test" }
      };
    },

    updateOrderPayment: async () => {
      sequence.push("update");
      throw new Error("Duplicate callback must not update payment");
    },

    initializeBlobs: () => {
      sequence.push("initialize");
    }
  });

  const response = await handler({
    httpMethod: "POST",
    body: JSON.stringify({
      Body: {
        stkCallback: {
          ResultCode: 1032,
          ResultDesc: "Request cancelled",
          CheckoutRequestID: "ws_CO_test",
          MerchantRequestID: "merchant_test"
        }
      }
    })
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(sequence, [
    "initialize",
    "correlation",
    "order"
  ]);
});

test("mpesa-callback OPTIONS probe returns 200 without processing payment data", async () => {
  const { createMpesaCallbackHandler } =
    require("../netlify/functions/mpesa-callback");

  const handler = createMpesaCallbackHandler({
    getMpesaCorrelation: async () => {
      throw new Error("OPTIONS must not look up payment correlation");
    },
    getOrder: async () => {
      throw new Error("OPTIONS must not look up orders");
    },
    updateOrderPayment: async () => {
      throw new Error("OPTIONS must not update payment");
    },
    initializeBlobs: () => {
      throw new Error("OPTIONS must not initialize payment storage");
    }
  });

  const response = await handler({ httpMethod: "OPTIONS", body: "{}" });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    ok: true,
    message: "Callback endpoint ready"
  });
});
