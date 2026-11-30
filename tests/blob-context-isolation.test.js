"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  CHECKOUT_IDEMPOTENCY_STORE_NAME,
  ORDER_STORE_NAME,
  createOrderRepository
} = require("../netlify/functions/order-repository");
const {
  createBlobStoreResolver,
  resolveBlobStoreName
} = require("../netlify/functions/blob-context");
const {
  CORRELATION_STORE_NAME,
  createMpesaCorrelationRepository
} = require("../netlify/functions/mpesa-correlation-repository");
const { FakeBlobs } = require("./helpers/fake-blobs");

const checkoutIdentity = "d3d5a35b-a480-4c80-a5ce-123456789abc";

function checkoutPayload(overrides = {}) {
  return {
    checkoutIdentity,
    customer: { name: "Test Customer", phone: "0712345678", email: "test@example.com" },
    items: [{ id: "sku-one", name: "Widget", price: 250, qty: 2 }],
    totals: { subtotal: 500, shippingFee: 100, total: 600, currency: "KES" },
    delivery: { county: "Nairobi", location: "Westlands" },
    payment: { method: "M-Pesa" },
    ...overrides
  };
}

function createOrderRepositoryFor(fakeBlobs, env) {
  return createOrderRepository({
    getStore: (name) => fakeBlobs.getStore(name),
    blobOptions: () => ({}),
    env
  });
}

function createCorrelationRepositoryFor(fakeBlobs, env) {
  return createMpesaCorrelationRepository({
    getStore: (name) => fakeBlobs.getStore(name),
    blobOptions: () => ({}),
    env
  });
}

test("production keeps existing names and Deploy Preview gets a distinct namespace", () => {
  const storeNames = [ORDER_STORE_NAME, CHECKOUT_IDEMPOTENCY_STORE_NAME, CORRELATION_STORE_NAME];
  for (const name of storeNames) {
    assert.equal(resolveBlobStoreName(name, { RTECH_BLOB_CONTEXT: "production" }), name);
    assert.equal(
      resolveBlobStoreName(name, { RTECH_BLOB_CONTEXT: "deploy-preview" }),
      `sandbox-deploy-preview-${name}`
    );
  }
  assert.equal(
    resolveBlobStoreName(ORDER_STORE_NAME, {
      CONTEXT: "production",
      RTECH_BLOB_CONTEXT: "deploy-preview"
    }),
    `sandbox-deploy-preview-${ORDER_STORE_NAME}`
  );
  assert.notEqual(
    resolveBlobStoreName(ORDER_STORE_NAME, { RTECH_BLOB_CONTEXT: "branch-deploy" }),
    resolveBlobStoreName(ORDER_STORE_NAME, { RTECH_BLOB_CONTEXT: "dev" })
  );
});

test("orders and checkout idempotency mappings remain isolated by environment", async () => {
  const fakeBlobs = new FakeBlobs();
  const previewRepository = createOrderRepositoryFor(fakeBlobs, { RTECH_BLOB_CONTEXT: "deploy-preview" });
  const productionRepository = createOrderRepositoryFor(fakeBlobs, { RTECH_BLOB_CONTEXT: "production" });

  const preview = await previewRepository.createOrGetOrderForCheckout(checkoutPayload());
  const productionPayload = checkoutPayload({
    delivery: { county: "Nairobi", location: "Kilimani" }
  });
  const production = await productionRepository.createOrGetOrderForCheckout(productionPayload);

  assert.notEqual(preview.order.reference, production.order.reference);
  assert.equal(
    (await previewRepository.createOrGetOrderForCheckout(checkoutPayload())).order.reference,
    preview.order.reference
  );
  assert.equal(
    (await productionRepository.createOrGetOrderForCheckout(productionPayload)).order.reference,
    production.order.reference
  );
  assert.equal(await previewRepository.getOrder(production.order.reference), null);
  assert.equal(await productionRepository.getOrder(preview.order.reference), null);

  const previewMappings = fakeBlobs.getStore(`sandbox-deploy-preview-${CHECKOUT_IDEMPOTENCY_STORE_NAME}`);
  const productionMappings = fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME);
  const mappingKey = `checkout/${checkoutIdentity}`;
  assert.equal((await previewMappings.get(mappingKey, { type: "json" })).reference, preview.order.reference);
  assert.equal((await productionMappings.get(mappingKey, { type: "json" })).reference, production.order.reference);
  assert.equal(fakeBlobs.getStore(`sandbox-deploy-preview-${ORDER_STORE_NAME}`).records.size, 1);
  assert.equal(fakeBlobs.getStore(ORDER_STORE_NAME).records.size, 1);
});

test("STK correlation writes and callback reads share the same environment-scoped store", async () => {
  const fakeBlobs = new FakeBlobs();
  const previewEnv = { RTECH_BLOB_CONTEXT: "deploy-preview" };
  const previewOrders = createOrderRepositoryFor(fakeBlobs, previewEnv);
  const productionOrders = createOrderRepositoryFor(fakeBlobs, { RTECH_BLOB_CONTEXT: "production" });
  const stkCorrelationRepository = createCorrelationRepositoryFor(fakeBlobs, previewEnv);
  const callbackCorrelationRepository = createCorrelationRepositoryFor(fakeBlobs, previewEnv);
  const previewOrder = await previewOrders.createOrGetOrderForCheckout(checkoutPayload());
  const correlation = {
    accountReference: previewOrder.order.reference,
    checkoutRequestId: "ws_CO_test_123",
    merchantRequestId: "merchant_test_123"
  };

  await stkCorrelationRepository.save(correlation);
  assert.deepEqual(await callbackCorrelationRepository.get(correlation.checkoutRequestId), correlation);
  const callbackOrder = await previewOrders.getOrder(correlation.accountReference);
  assert.ok(callbackOrder);
  await previewOrders.updateOrderPayment(correlation.accountReference, {
    status: "paid",
    payment: { checkoutRequestId: correlation.checkoutRequestId }
  });
  assert.equal((await previewOrders.getOrder(correlation.accountReference)).status, "paid");
  assert.equal(await productionOrders.getOrder(correlation.accountReference), null);

  const productionCallbackRepository = createCorrelationRepositoryFor(fakeBlobs, {
    RTECH_BLOB_CONTEXT: "production"
  });
  assert.equal(await productionCallbackRepository.get(correlation.checkoutRequestId), null);
  await productionCallbackRepository.save({ ...correlation, accountReference: "RTG-production-order" });
  assert.equal(
    (await callbackCorrelationRepository.get(correlation.checkoutRequestId)).accountReference,
    correlation.accountReference
  );
  assert.ok(fakeBlobs.stores.has(`sandbox-deploy-preview-${CORRELATION_STORE_NAME}`));
  assert.ok(fakeBlobs.stores.has(CORRELATION_STORE_NAME));
});

test("missing and unsupported contexts fail closed before creating a production store", async () => {
  for (const env of [
    {},
    { RTECH_BLOB_CONTEXT: "preview" },
    { RTECH_BLOB_CONTEXT: "production " },
    { RTECH_BLOB_CONTEXT: "toString" },
    { RTECH_BLOB_CONTEXT: "__proto__" },
    { CONTEXT: "production" }
  ]) {
    assert.throws(() => resolveBlobStoreName(ORDER_STORE_NAME, env), /RTECH_BLOB_CONTEXT/);
  }

  const fakeBlobs = new FakeBlobs();
  const missingContextRepository = createOrderRepositoryFor(fakeBlobs, {});
  await assert.rejects(missingContextRepository.getOrder("RTG-test-order"), /RTECH_BLOB_CONTEXT/);

  const invalidContextCorrelationRepository = createCorrelationRepositoryFor(fakeBlobs, {
    RTECH_BLOB_CONTEXT: "preview"
  });
  assert.throws(
    () => invalidContextCorrelationRepository.get("ws_CO_test_123"),
    /RTECH_BLOB_CONTEXT/
  );
  assert.equal(fakeBlobs.stores.size, 0);
});

test("the injectable store resolver passes scoped names to storage", async () => {
  const names = [];
  const resolver = createBlobStoreResolver(
    (name) => {
      names.push(name);
      return name;
    },
    () => ({}),
    { RTECH_BLOB_CONTEXT: "deploy-preview" }
  );

  assert.equal(resolver(ORDER_STORE_NAME), `sandbox-deploy-preview-${ORDER_STORE_NAME}`);
  assert.deepEqual(names, [`sandbox-deploy-preview-${ORDER_STORE_NAME}`]);
});
