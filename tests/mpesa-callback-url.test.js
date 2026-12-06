"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  createMpesaStkHandler,
  resolveCallbackUrl
} = require("../netlify/functions/mpesa-stk");

test("configured callback URL preserves its HTTPS host and callback route", () => {
  const resolved = new URL(resolveCallbackUrl({
    MPESA_CALLBACK_URL: "https://deploy-preview-1--r-tech-gear-store.netlify.app/api/payment-result?ignored=yes#ignored"
  }));

  assert.equal(resolved.hostname, "deploy-preview-1--r-tech-gear-store.netlify.app");
  assert.equal(resolved.pathname, "/api/payment-result");
  assert.equal(resolved.search, "");
  assert.equal(resolved.hash, "");
});

test("arbitrary public HTTPS callback paths fail closed", () => {
  assert.equal(resolveCallbackUrl({
    MPESA_CALLBACK_URL: "https://configured.example/custom/path"
  }), null);
});

test("missing callback configuration does not fall back to Netlify deploy URLs", () => {
  assert.equal(resolveCallbackUrl({
    DEPLOY_PRIME_URL: "https://preview.example",
    URL: "https://site.example"
  }), null);
});

test("invalid callback URL fails closed", () => {
  assert.equal(resolveCallbackUrl({ MPESA_CALLBACK_URL: "not a URL" }), null);
});

test("local callback hosts fail closed", () => {
  assert.equal(resolveCallbackUrl({
    MPESA_CALLBACK_URL: "https://localhost/api/payment-result"
  }), null);
});

test("non-HTTPS callback URL fails closed", () => {
  assert.equal(resolveCallbackUrl({
    MPESA_CALLBACK_URL: "http://configured.example/api/payment-result"
  }), null);
});

test("Netlify routes the configured callback path to the existing callback function", async () => {
  const netlifyConfig = fs.readFileSync(
    path.join(__dirname, "..", "netlify.toml"),
    "utf8"
  );
  assert.match(
    netlifyConfig,
    /\[\[redirects\]\]\s*from = "\/api\/payment-result"\s*to = "\/\.netlify\/functions\/mpesa-callback"\s*status = 200/
  );

  const { handler } = require("../netlify/functions/mpesa-callback");
  const response = await handler({ httpMethod: "GET", body: "" });
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).message, "Callback endpoint ready");
});

test("STK uses only the configured callback URL and canonical order amount", async () => {
  const configuredCallbackUrl =
    "https://deploy-preview-1--r-tech-gear-store.netlify.app/api/payment-result";
  const requests = [];
  const handler = createMpesaStkHandler({
    getOrder: async (reference) => ({
      reference,
      items: [],
      totals: { total: 1750 }
    }),
    initializeBlobs: () => {},
    saveMpesaCorrelation: async () => {},
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (requests.length === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: "synthetic-token" })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ResponseCode: "0",
          CheckoutRequestID: "synthetic-checkout",
          MerchantRequestID: "synthetic-merchant"
        })
      };
    },
    env: {
      MPESA_CONSUMER_KEY: "synthetic-key",
      MPESA_CONSUMER_SECRET: "synthetic-secret",
      MPESA_SHORTCODE: "synthetic-shortcode",
      MPESA_PASSKEY: "synthetic-passkey",
      MPESA_CALLBACK_URL: configuredCallbackUrl,
      MPESA_BASE_URL: "https://sandbox.safaricom.co.ke"
    }
  });

  const response = await handler({
    httpMethod: "POST",
    body: JSON.stringify({
      reference: "RTG-synthetic-order",
      phone: "0712345678",
      amount: 1,
      callbackUrl: "https://customer-controlled.example/callback"
    })
  });

  assert.equal(response.statusCode, 200);
  const stkPayload = JSON.parse(requests[1].options.body);
  assert.equal(stkPayload.CallBackURL, configuredCallbackUrl);
  assert.equal(stkPayload.Amount, 1750);
});
