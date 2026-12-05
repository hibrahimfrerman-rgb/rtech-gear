"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  CHECKOUT_IDEMPOTENCY_STORE_NAME,
  ORDER_STORE_NAME,
  createOrderRepository,
  fingerprintCheckoutPayload
} = require("../netlify/functions/order-repository");
const { createOrderSaveHandler } = require("../netlify/functions/order-save");
const { FakeBlobs } = require("./helpers/fake-blobs");

function makePayload(overrides) {
  return {
    checkoutIdentity: randomUUID(),
    customer: {
      name: " Ada Lovelace ",
      phone: "+254 712 345 678",
      email: "Ada@example.com"
    },
    items: [
      {
        id: "sku-one",
        name: "Widget",
        price: 250,
        qty: 2,
        attributes: { color: "blue", size: "small" }
      }
    ],
    totals: {
      subtotal: 500,
      shippingFee: 100,
      total: 600,
      currency: "KES"
    },
    delivery: {
      county: " Nairobi ",
      location: " Westlands ",
      latitude: "-1.2",
      longitude: "36.8",
      notes: "",
      deliveryMode: "ship"
    },
    payment: { method: "M-Pesa" },
    ...(overrides || {})
  };
}

function makeRepository(fakeBlobs) {
  return createOrderRepository({
    getStore: (name) => fakeBlobs.getStore(name),
    blobOptions: () => ({}),
    env: { RTECH_BLOB_CONTEXT: "production" }
  });
}

function makeEvent(payload) {
  return {
    httpMethod: "POST",
    body: JSON.stringify(payload)
  };
}

async function responseJson(response) {
  return JSON.parse(response.body);
}

test("same checkout identity and canonical payload return one fixed order reference", async () => {
  const fakeBlobs = new FakeBlobs();
  const repository = makeRepository(fakeBlobs);
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const payload = makePayload();

  const firstResponse = await handler(makeEvent(payload));
  const repeatedResponse = await handler(makeEvent(payload));
  const first = await responseJson(firstResponse);
  const repeated = await responseJson(repeatedResponse);

  assert.equal(firstResponse.statusCode, 200);
  assert.equal(first.created, true);
  assert.equal(first.initiatePayment, false);
  assert.equal(repeatedResponse.statusCode, 200);
  assert.equal(repeated.created, false);
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.initiatePayment, false);
  assert.equal(first.order.reference, repeated.order.reference);
  assert.equal(fakeBlobs.getStore(ORDER_STORE_NAME).records.size, 1);
  assert.equal(fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME).records.size, 1);
});

test("simultaneous order-save requests create one order and one mapping", async () => {
  const fakeBlobs = new FakeBlobs();
  const repository = makeRepository(fakeBlobs);
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const payload = makePayload();

  const responses = await Promise.all(
    Array.from({ length: 10 }, () => handler(makeEvent(payload)))
  );
  const bodies = await Promise.all(responses.map(responseJson));
  const references = new Set(bodies.filter((body) => body.ok).map((body) => body.order.reference));

  assert.ok(responses.every((response) => response.statusCode === 200));
  assert.equal(references.size, 1);
  assert.equal(bodies.filter((body) => body.created).length, 1);
  assert.equal(fakeBlobs.getStore(ORDER_STORE_NAME).records.size, 1);
  assert.equal(fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME).records.size, 1);
});

test("canonical fingerprint normalizes defined fields and ignores object key order", async () => {
  const first = makePayload();
  const equivalent = makePayload({
    checkoutIdentity: first.checkoutIdentity,
    customer: {
      name: "Ada Lovelace",
      phone: "0712345678",
      email: "ada@example.com"
    },
    items: [
      {
        attributes: { size: "small", color: "blue" },
        qty: 2,
        price: 250,
        name: "Widget",
        id: "sku-one"
      }
    ],
    totals: {
      currency: "kes",
      total: "600",
      shippingFee: "100",
      subtotal: "500"
    },
    delivery: {
      deliveryMode: "SHIP",
      notes: "",
      longitude: "36.800",
      latitude: "-1.200",
      location: "Westlands",
      county: "Nairobi"
    }
  });

  assert.equal(
    fingerprintCheckoutPayload(first),
    fingerprintCheckoutPayload(equivalent)
  );
});

test("Kenyan phone numbers are normalized and invalid numbers are rejected", () => {
  const payload = makePayload();
  const canonical = fingerprintCheckoutPayload(payload);
  const localWithoutCountryCode = {
    ...payload,
    customer: { ...payload.customer, phone: "712-345-678" }
  };

  assert.equal(fingerprintCheckoutPayload(localWithoutCountryCode), canonical);

  for (const phone of [
    "",
    "not-a-phone",
    "+1 212 555 0100",
    "25471234567",
    "0712abc5678",
    "++254712345678",
    "0712345678-",
    "07--12345678"
  ]) {
    assert.throws(
      () => fingerprintCheckoutPayload({
        ...payload,
        customer: { ...payload.customer, phone }
      }),
      (error) => error.code === "INVALID_CHECKOUT_PAYLOAD",
      `expected ${JSON.stringify(phone)} to be rejected`
    );
  }
});

test("payment method is required and restricted to supported providers", () => {
  const payload = makePayload();

  for (const payment of [undefined, null, {}, { method: "" }, { method: "Cash" }]) {
    assert.throws(
      () => fingerprintCheckoutPayload({ ...payload, payment }),
      (error) => error.code === "INVALID_CHECKOUT_PAYLOAD"
    );
  }

  for (const [inputMethod, expectedMethod] of [
    ["m-pesa", "M-Pesa"],
    ["DPO", "DPO"],
    ["paypal", "PayPal"]
  ]) {
    const fingerprint = fingerprintCheckoutPayload({
      ...payload,
      payment: { method: inputMethod }
    });
    const canonicalFingerprint = fingerprintCheckoutPayload({
      ...payload,
      payment: { method: expectedMethod }
    });
    assert.equal(fingerprint, canonicalFingerprint);
  }
});

test("subtotal, shipping fee and total must be present and nonblank finite numbers", () => {
  const payload = makePayload();

  for (const field of ["subtotal", "shippingFee", "total"]) {
    for (const invalidValue of [undefined, null, "", "   ", "NaN", Infinity, true]) {
      const totals = { ...payload.totals, [field]: invalidValue };
      assert.throws(
        () => fingerprintCheckoutPayload({ ...payload, totals }),
        (error) => error.code === "INVALID_CHECKOUT_PAYLOAD",
        `expected totals.${field}=${JSON.stringify(invalidValue)} to be rejected`
      );
    }

    const missingTotalField = { ...payload.totals };
    delete missingTotalField[field];
    assert.throws(
      () => fingerprintCheckoutPayload({ ...payload, totals: missingTotalField }),
      (error) => error.code === "INVALID_CHECKOUT_PAYLOAD",
      `expected missing totals.${field} to be rejected`
    );
  }

  assert.equal(
    fingerprintCheckoutPayload({
      ...payload,
      totals: { subtotal: "500", shippingFee: "100", total: "600", currency: "KES" }
    }),
    fingerprintCheckoutPayload(payload)
  );
});

test("coordinates accept finite numeric values or empty values only", () => {
  const payload = makePayload();
  const normalizedNumericCoordinates = {
    ...payload,
    delivery: { ...payload.delivery, latitude: -1.25, longitude: "36.8" }
  };
  assert.equal(
    fingerprintCheckoutPayload(normalizedNumericCoordinates),
    fingerprintCheckoutPayload({
      ...payload,
      delivery: { ...payload.delivery, latitude: "-1.25", longitude: 36.8 }
    })
  );

  for (const coordinate of ["north", "Infinity", "NaN", "0x10", true, Infinity, NaN]) {
    assert.throws(
      () => fingerprintCheckoutPayload({
        ...payload,
        delivery: { ...payload.delivery, latitude: coordinate }
      }),
      (error) => error.code === "INVALID_CHECKOUT_PAYLOAD",
      `expected coordinate ${JSON.stringify(coordinate)} to be rejected`
    );
  }

  for (const coordinate of [undefined, null, "", "   "]) {
    assert.equal(
      fingerprintCheckoutPayload({
        ...payload,
        delivery: { ...payload.delivery, latitude: coordinate }
      }),
      fingerprintCheckoutPayload({
        ...payload,
        delivery: { ...payload.delivery, latitude: "" }
      })
    );
  }
});

test("canonical item keys cannot collapse during Unicode or prototype-key normalization", () => {
  const payload = makePayload({
    items: [JSON.parse('{"__proto__":"first","id":"sku-one"}')]
  });
  const changedPrototypeKey = {
    ...payload,
    items: [JSON.parse('{"__proto__":"second","id":"sku-one"}')]
  };

  assert.notEqual(
    fingerprintCheckoutPayload(payload),
    fingerprintCheckoutPayload(changedPrototypeKey)
  );
  assert.throws(
    () => fingerprintCheckoutPayload({
      ...payload,
      items: [Object.fromEntries([
        [String.fromCharCode(0x00E9), "one"],
        ["e" + String.fromCharCode(0x0301), "two"]
      ])]
    }),
    (error) => error.code === "INVALID_CHECKOUT_PAYLOAD"
  );
});

test("changed canonical payload under the same identity returns a clear 409", async () => {
  const fakeBlobs = new FakeBlobs();
  const repository = makeRepository(fakeBlobs);
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const payload = makePayload();

  await handler(makeEvent(payload));
  const conflictResponse = await handler(makeEvent({
    ...payload,
    items: [{ ...payload.items[0], qty: 3 }]
  }));
  const conflict = await responseJson(conflictResponse);

  assert.equal(conflictResponse.statusCode, 409);
  assert.equal(conflict.code, "CHECKOUT_IDEMPOTENCY_CONFLICT");
  assert.equal(fakeBlobs.getStore(ORDER_STORE_NAME).records.size, 1);
  assert.equal(fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME).records.size, 1);
});

test("fingerprint is generated by the repository, not accepted from the request", async () => {
  const fakeBlobs = new FakeBlobs();
  const repository = makeRepository(fakeBlobs);
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const payload = makePayload();

  const firstResponse = await handler(makeEvent({
    ...payload,
    payloadFingerprint: "client-controlled-value"
  }));
  const repeatResponse = await handler(makeEvent({
    ...payload,
    payloadFingerprint: "different-client-value"
  }));
  const first = await responseJson(firstResponse);
  const repeated = await responseJson(repeatResponse);
  const mapping = await fakeBlobs
    .getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME)
    .get(`checkout/${payload.checkoutIdentity}`, { type: "json" });

  assert.equal(firstResponse.statusCode, 200);
  assert.equal(repeatResponse.statusCode, 200);
  assert.equal(repeated.order.reference, first.order.reference);
  assert.equal(mapping.payloadFingerprint, fingerprintCheckoutPayload(payload));
  assert.notEqual(mapping.payloadFingerprint, "client-controlled-value");
});

test("checkout identity case differences resolve to the same mapping", async () => {
  const fakeBlobs = new FakeBlobs();
  const repository = makeRepository(fakeBlobs);
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const payload = makePayload();

  const first = await responseJson(await handler(makeEvent(payload)));
  const repeated = await responseJson(await handler(makeEvent({
    ...payload,
    checkoutIdentity: payload.checkoutIdentity.toUpperCase()
  })));

  assert.equal(first.order.reference, repeated.order.reference);
  assert.equal(repeated.duplicate, true);
  assert.equal(fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME).records.size, 1);
});

test("interrupted order write recovers using the reserved reference", async () => {
  const fakeBlobs = new FakeBlobs();
  const orderStore = fakeBlobs.getStore(ORDER_STORE_NAME);
  const originalSetJSON = orderStore.setJSON.bind(orderStore);
  let failFirstOrderWrite = true;
  orderStore.setJSON = async (...args) => {
    if (failFirstOrderWrite) {
      failFirstOrderWrite = false;
      throw new Error("synthetic order-store interruption");
    }
    return originalSetJSON(...args);
  };

  const repository = makeRepository(fakeBlobs);
  const payload = makePayload();
  await assert.rejects(
    repository.createOrGetOrderForCheckout(payload),
    /synthetic order-store interruption/
  );

  const mappingStore = fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME);
  const reservedMapping = await mappingStore.getWithMetadata(
    `checkout/${payload.checkoutIdentity}`,
    { type: "json" }
  );
  assert.equal(reservedMapping.data.status, "reserving");

  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const recoveryResponses = await Promise.all(
    Array.from({ length: 4 }, () => handler(makeEvent(payload)))
  );
  const recoveryBodies = await Promise.all(recoveryResponses.map(responseJson));
  const references = new Set(
    recoveryBodies.filter((body) => body.ok).map((body) => body.order.reference)
  );
  const completedMapping = await mappingStore.getWithMetadata(
    `checkout/${payload.checkoutIdentity}`,
    { type: "json" }
  );

  assert.ok(recoveryResponses.every((response) => response.statusCode === 200));
  assert.equal(references.size, 1);
  assert.equal([...references][0], reservedMapping.data.reference);
  assert.equal(completedMapping.data.reference, reservedMapping.data.reference);
  assert.equal(completedMapping.data.status, "created");
  assert.equal(fakeBlobs.getStore(ORDER_STORE_NAME).records.size, 1);
});

test("failed mapping completion recovers the written order at the same reference", async () => {
  const fakeBlobs = new FakeBlobs();
  const mappingStore = fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME);
  const originalSetJSON = mappingStore.setJSON.bind(mappingStore);
  let failMappingCompletion = true;
  mappingStore.setJSON = async (key, value, options) => {
    if (options && options.onlyIfMatch && failMappingCompletion) {
      failMappingCompletion = false;
      throw new Error("synthetic mapping completion interruption");
    }
    return originalSetJSON(key, value, options);
  };

  const repository = makeRepository(fakeBlobs);
  const payload = makePayload();
  await assert.rejects(
    repository.createOrGetOrderForCheckout(payload),
    /synthetic mapping completion interruption/
  );

  const orderStore = fakeBlobs.getStore(ORDER_STORE_NAME);
  const mappingKey = `checkout/${payload.checkoutIdentity}`;
  const interruptedMapping = await mappingStore.getWithMetadata(mappingKey, { type: "json" });
  assert.equal(interruptedMapping.data.status, "reserving");
  assert.equal(orderStore.records.size, 1);

  const originalReference = interruptedMapping.data.reference;
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const recoveryResponse = await handler(makeEvent(payload));
  const recovered = await responseJson(recoveryResponse);
  const completedMapping = await mappingStore.getWithMetadata(mappingKey, { type: "json" });

  assert.equal(recoveryResponse.statusCode, 200);
  assert.equal(recovered.created, false);
  assert.equal(recovered.duplicate, true);
  assert.equal(recovered.order.reference, originalReference);
  assert.equal(completedMapping.data.reference, originalReference);
  assert.equal(completedMapping.data.status, "created");
  assert.equal(orderStore.records.size, 1);
});

test("missing and malformed checkout identities fail before storage writes", async () => {
  const fakeBlobs = new FakeBlobs();
  const repository = makeRepository(fakeBlobs);
  const handler = createOrderSaveHandler(repository.createOrGetOrderForCheckout, () => {});
  const payload = makePayload();

  const missingResponse = await handler(makeEvent({
    ...payload,
    checkoutIdentity: undefined
  }));
  const malformedResponse = await handler(makeEvent({
    ...payload,
    checkoutIdentity: "not-a-uuid"
  }));
  const invalidTextResponse = await handler(makeEvent({
    ...payload,
    customer: { ...payload.customer, email: { unexpected: "object" } }
  }));

  assert.equal(missingResponse.statusCode, 400);
  assert.equal((await responseJson(missingResponse)).code, "CHECKOUT_IDENTITY_REQUIRED");
  assert.equal(malformedResponse.statusCode, 400);
  assert.equal((await responseJson(malformedResponse)).code, "INVALID_CHECKOUT_IDENTITY");
  assert.equal(invalidTextResponse.statusCode, 400);
  assert.equal((await responseJson(invalidTextResponse)).code, "INVALID_CHECKOUT_PAYLOAD");
  assert.equal(fakeBlobs.getStore(ORDER_STORE_NAME).records.size, 0);
  assert.equal(fakeBlobs.getStore(CHECKOUT_IDEMPOTENCY_STORE_NAME).records.size, 0);
});

test("order-save initializes Lambda Blobs context before repository access", async () => {
  const sequence = [];

  const handler = createOrderSaveHandler(
    async () => {
      sequence.push("repository");
      return {
        created: true,
        order: { reference: "RTG-test" }
      };
    },
    (event) => {
      assert.equal(event.httpMethod, "POST");
      sequence.push("initialize");
    }
  );

  const response = await handler(makeEvent(makePayload()));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(sequence, ["initialize", "repository"]);
});
