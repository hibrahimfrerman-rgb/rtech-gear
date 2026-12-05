"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildOrder } = require("../netlify/functions/order-repository");
const { createOrderPaymentStatusHandler } = require("../netlify/functions/order-payment-status");

function makeEvent({ method = "GET", reference = "RTG-test", token, authorization } = {}) {
  return {
    httpMethod: method,
    queryStringParameters: { reference },
    headers: {
      authorization: authorization || (token ? `Bearer ${token}` : "")
    }
  };
}

function makeOrder(overrides = {}) {
  return buildOrder({
    customer: { name: "Customer", phone: "254700000000", email: "customer@example.com" },
    items: [{ id: "sku-1", name: "Item", price: 1, qty: 1 }],
    totals: { subtotal: 1, total: 1, currency: "KES" },
    payment: { method: "M-Pesa", status: "pending" },
    reference: "RTG-test",
    ...overrides
  });
}

async function responseJson(response) {
  return JSON.parse(response.body);
}

test("order payment status requires the order-specific bearer token and returns no customer data", async () => {
  const order = makeOrder();
  const calls = [];
  const handler = createOrderPaymentStatusHandler(
    async (reference) => {
      calls.push(reference);
      return order;
    },
    () => {}
  );

  const denied = await handler(makeEvent({ token: "wrong-token" }));
  const allowed = await handler(makeEvent({ token: order.paymentStatusToken }));
  const result = await responseJson(allowed);

  assert.equal(denied.statusCode, 404);
  assert.equal(allowed.statusCode, 200);
  assert.equal(result.status, "pending");
  assert.equal(result.paymentStatus, "pending");
  assert.deepEqual(Object.keys(result).sort(), ["ok", "paymentStatus", "status"]);
  assert.deepEqual(calls, ["RTG-test", "RTG-test"]);
});

test("order payment status reflects the callback's paid state", async () => {
  const order = makeOrder({
    payment: { method: "M-Pesa", status: "paid", receipt: "REDACTED-RECEIPT" }
  });
  order.status = "paid";
  const handler = createOrderPaymentStatusHandler(async () => order, () => {});
  const response = await handler(makeEvent({ token: order.paymentStatusToken }));

  assert.equal(response.statusCode, 200);
  assert.equal((await responseJson(response)).paymentStatus, "paid");
});

test("payment status endpoint rejects non-GET methods without loading order data", async () => {
  let loadCalled = false;
  const handler = createOrderPaymentStatusHandler(
    async () => { loadCalled = true; return makeOrder(); },
    () => {}
  );
  const response = await handler(makeEvent({ method: "POST", token: "token" }));

  assert.equal(response.statusCode, 405);
  assert.equal(loadCalled, false);
});

test("payment status endpoint rejects missing reference or token", async () => {
  const handler = createOrderPaymentStatusHandler(async () => makeOrder(), () => {});
  const noReference = await handler(makeEvent({ reference: "", token: "token" }));
  const noToken = await handler(makeEvent({ reference: "RTG-test" }));

  assert.equal(noReference.statusCode, 400);
  assert.equal(noToken.statusCode, 400);
});
