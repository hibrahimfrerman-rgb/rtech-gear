/* order-repository.js
   Shared data-access module for canonical Order records.

   Order records are stored in "rtech-orders" under their reference.
   Checkout identity reservations are stored separately in
   "rtech-order-idempotency" under "checkout/<identity>".
*/

"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { getStore: netlifyGetStore } = require("@netlify/blobs");
const {
  blobOptions: defaultBlobOptions,
  createBlobStoreResolver
} = require("./blob-context");
const { resolveDarajaTestPricing } = require("./test-pricing-policy");

const ORDER_STORE_NAME = "rtech-orders";
const CHECKOUT_IDEMPOTENCY_STORE_NAME = "rtech-order-idempotency";
const CHECKOUT_IDENTITY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createRepositoryError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeText(value, { lowercase = false, uppercase = false } = {}) {
  if (value == null) return "";
  if (typeof value !== "string") {
    throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout text fields must be strings.");
  }

  const normalized = value.normalize("NFC").trim();
  if (lowercase) return normalized.toLowerCase();
  if (uppercase) return normalized.toUpperCase();
  return normalized;
}

function normalizePhone(value) {
  const phone = normalizeText(value);
  if (!/^\+?[0-9]+(?:[ -][0-9]+)*$/.test(phone)) {
    throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "customer.phone must be a valid Kenyan phone number.");
  }

  const digits = phone.replace(/[ -]/g, "").replace(/^\+/, "");
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "customer.phone must be a valid Kenyan phone number.");
}

function normalizeCoordinate(value) {
  if (value == null) return "";
  if (typeof value !== "string" && typeof value !== "number") {
    throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout coordinates must be numeric.");
  }
  const text = typeof value === "number" ? String(value) : normalizeText(value);
  if (!text) return "";

  if (typeof value === "string" && !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout coordinates must be numeric.");
  }
  const number = Number(text);
  if (!Number.isFinite(number)) {
    throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout coordinates must be finite.");
  }
  return String(number);
}

function normalizeJsonValue(value) {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return value.normalize("NFC");
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout data contains an invalid number.");
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map(normalizeJsonValue);

  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout items must contain JSON data.");
    }

    return Object.keys(value).sort().reduce((normalized, key) => {
      if (value[key] === undefined) {
        throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout items must contain JSON data.");
      }
      const normalizedKey = key.normalize("NFC");
      if (Object.prototype.hasOwnProperty.call(normalized, normalizedKey)) {
        throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout item keys must be unique after normalization.");
      }
      Object.defineProperty(normalized, normalizedKey, {
        value: normalizeJsonValue(value[key]),
        enumerable: true,
        configurable: true,
        writable: true
      });
      return normalized;
    }, {});
  }

  throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout items must contain JSON data.");
}

function normalizeCheckoutPayload({
  customer,
  items,
  totals,
  delivery,
  payment
} = {}) {
  if (!customer || !Array.isArray(items) || !totals) {
    throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", "Checkout data is incomplete.");
  }

  const numericTotalFields = ["subtotal", "shippingFee", "total"];
  const normalizedTotals = {};
  for (const field of numericTotalFields) {
    const value = totals[field];
    if (
      value == null ||
      (typeof value === "string" && value.trim() === "") ||
      (typeof value !== "number" && typeof value !== "string")
    ) {
      throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", `totals.${field} must be a finite number.`);
    }
    const number = Number(value);
    if (!Number.isFinite(number)) {
      throw createRepositoryError("INVALID_CHECKOUT_PAYLOAD", `totals.${field} must be a finite number.`);
    }
    normalizedTotals[field] = Object.is(number, -0) ? 0 : number;
  }

  const methodText = normalizeText(payment && payment.method);
  const methodKey = methodText.toLowerCase();
  const supportedMethods = {
    "m-pesa": "M-Pesa",
    dpo: "DPO",
    paypal: "PayPal"
  };
  if (!Object.prototype.hasOwnProperty.call(supportedMethods, methodKey)) {
    throw createRepositoryError(
      "INVALID_CHECKOUT_PAYLOAD",
      "payment.method must be M-Pesa, DPO or PayPal."
    );
  }
  const method = supportedMethods[methodKey];

  return {
    customer: {
      name: normalizeText(customer.name),
      phone: normalizePhone(customer.phone),
      email: normalizeText(customer.email, { lowercase: true })
    },
    items: normalizeJsonValue(items),
    totals: {
      ...normalizedTotals,
      currency: normalizeText(totals.currency || "KES", { uppercase: true })
    },
    delivery: {
      county: normalizeText(delivery && delivery.county),
      location: normalizeText(delivery && delivery.location),
      latitude: normalizeCoordinate(delivery && delivery.latitude),
      longitude: normalizeCoordinate(delivery && delivery.longitude),
      notes: normalizeText(delivery && delivery.notes),
      deliveryMode: normalizeText(delivery && delivery.deliveryMode || "ship", { lowercase: true })
    },
    payment: { method }
  };
}

function stableStringify(value) {
  return JSON.stringify(normalizeJsonValue(value));
}

function fingerprintCheckoutPayload(payload) {
  const canonicalPayload = normalizeCheckoutPayload(payload);
  return createHash("sha256")
    .update(stableStringify(canonicalPayload), "utf8")
    .digest("hex");
}

function buildOrder({ customer, items, totals, delivery, payment, reference } = {}) {
  const now = new Date().toISOString();
  const testPricing = resolveDarajaTestPricing({ items });

  const order = {
    reference: reference || `RTG-${Date.now()}`,
    paymentStatusToken: randomUUID(),
    status: "pending",
    createdAt: now,
    updatedAt: now,

    customer: {
      name: (customer && customer.name) || "",
      phone: (customer && customer.phone) || "",
      email: (customer && customer.email) || ""
    },

    items: Array.isArray(items) ? items : [],

    totals: {
      subtotal: Number((totals && totals.subtotal) || 0),
      shippingFee: Number((totals && totals.shippingFee) || 0),
      total: Number((totals && totals.total) || 0),
      currency: (totals && totals.currency) || "KES"
    },

    delivery: {
      county: (delivery && delivery.county) || "",
      location: (delivery && delivery.location) || "",
      latitude: (delivery && delivery.latitude) || "",
      longitude: (delivery && delivery.longitude) || "",
      notes: (delivery && delivery.notes) || "",
      deliveryMode: (delivery && delivery.deliveryMode) || "ship"
    },

    payment: {
      method: (payment && payment.method) || "",
      checkoutRequestId: (payment && payment.checkoutRequestId) || null,
      merchantRequestId: (payment && payment.merchantRequestId) || null,
      dpoToken: (payment && payment.dpoToken) || null,
      receipt: (payment && payment.receipt) || null
    }
  };

  if (testPricing.testMode) {
    order.testPricing = {
      mode: "daraja-test",
      amount: testPricing.testAmount,
      source: "server"
    };
  }

  return order;
}

function createOrderRepository({
  getStore = netlifyGetStore,
  blobOptions = defaultBlobOptions,
  env = process.env
} = {}) {
  const getContextualStore = createBlobStoreResolver(getStore, blobOptions, env);

  function ordersStore() {
    return getContextualStore(ORDER_STORE_NAME);
  }

  function checkoutIdentityStore() {
    return getContextualStore(CHECKOUT_IDEMPOTENCY_STORE_NAME);
  }

  async function createOrder(orderInput) {
    const order = buildOrder(orderInput);
    const result = await ordersStore().setJSON(order.reference, order, { onlyIfNew: true });
    if (!result.modified) {
      throw new Error(`Order ${order.reference} already exists`);
    }
    return order;
  }

  async function getOrder(reference) {
    if (!isNonEmptyString(reference)) return null;
    const order = await ordersStore().get(reference, { type: "json" });
    return order == null ? null : order;
  }

  async function updateOrderPayment(reference, { status, payment } = {}) {
    const existing = await getOrder(reference);
    if (!existing) {
      throw new Error(`Order ${reference} not found`);
    }

    const updated = {
      ...existing,
      status: status || existing.status,
      payment: {
        ...existing.payment,
        ...payment
      },
      updatedAt: new Date().toISOString()
    };

    await ordersStore().setJSON(reference, updated);
    return updated;
  }

  async function getVerifiedOrder(reference, expectedFingerprint) {
    const existing = await getOrder(reference);
    if (!existing) return null;

    if (fingerprintCheckoutPayload(existing) !== expectedFingerprint) {
      throw createRepositoryError(
        "CHECKOUT_ORDER_REFERENCE_CONFLICT",
        "The reserved order reference contains different checkout data."
      );
    }

    return existing;
  }

  async function createOrRecoverOrder(reference, canonicalPayload, expectedFingerprint) {
    const orderStore = ordersStore();
    const order = buildOrder({ ...canonicalPayload, reference });
    const write = await orderStore.setJSON(reference, order, { onlyIfNew: true });

    if (write.modified) {
      return { order, created: true };
    }

    const existing = await getVerifiedOrder(reference, expectedFingerprint);
    if (!existing) {
      throw createRepositoryError(
        "CHECKOUT_CREATION_IN_PROGRESS",
        "Order creation is still being completed. Retry this checkout."
      );
    }

    return { order: existing, created: false };
  }

  async function finalizeCheckoutMapping(mappingStore, mappingKey, mapping, etag) {
    const completedMapping = {
      ...mapping,
      status: "created",
      updatedAt: new Date().toISOString()
    };
    const update = await mappingStore.setJSON(mappingKey, completedMapping, { onlyIfMatch: etag });

    if (update.modified) return;

    const latest = await mappingStore.getWithMetadata(mappingKey, { type: "json" });
    if (
      latest &&
      latest.data.reference === mapping.reference &&
      latest.data.payloadFingerprint === mapping.payloadFingerprint &&
      latest.data.status === "created"
    ) {
      return;
    }

    throw createRepositoryError(
      "CHECKOUT_CREATION_IN_PROGRESS",
      "Order creation is still being completed. Retry this checkout."
    );
  }

  async function createOrGetOrderForCheckout({
    checkoutIdentity,
    customer,
    items,
    totals,
    delivery,
    payment
  } = {}) {
    if (typeof checkoutIdentity !== "string") {
      throw createRepositoryError(
        "INVALID_CHECKOUT_IDENTITY",
        "A valid checkout identity is required."
      );
    }

    const normalizedIdentity = checkoutIdentity.trim().toLowerCase();
    if (!CHECKOUT_IDENTITY_PATTERN.test(normalizedIdentity)) {
      throw createRepositoryError(
        "INVALID_CHECKOUT_IDENTITY",
        "A valid checkout identity is required."
      );
    }

    const canonicalPayload = normalizeCheckoutPayload({ customer, items, totals, delivery, payment });
    const payloadFingerprint = createHash("sha256")
      .update(stableStringify(canonicalPayload), "utf8")
      .digest("hex");
    const mappingKey = `checkout/${normalizedIdentity}`;
    const mappingStore = checkoutIdentityStore();
    const proposedMapping = {
      checkoutIdentity: normalizedIdentity,
      reference: `RTG-${Date.now()}-${randomUUID()}`,
      payloadFingerprint,
      status: "reserving",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const reservation = await mappingStore.setJSON(mappingKey, proposedMapping, { onlyIfNew: true });
    let mapping;
    let mappingEtag;

    if (reservation.modified) {
      if (!reservation.etag) {
        throw createRepositoryError(
          "CHECKOUT_CREATION_IN_PROGRESS",
          "Checkout reservation needs recovery. Retry this checkout."
        );
      }
      mapping = proposedMapping;
      mappingEtag = reservation.etag;
    } else {
      const existingMapping = await mappingStore.getWithMetadata(mappingKey, { type: "json" });
      if (!existingMapping) {
        throw createRepositoryError(
          "CHECKOUT_CREATION_IN_PROGRESS",
          "Checkout reservation is not yet visible. Retry this checkout."
        );
      }

      mapping = existingMapping.data;
      mappingEtag = existingMapping.etag;

      if (mapping.payloadFingerprint !== payloadFingerprint) {
        throw createRepositoryError(
          "CHECKOUT_IDEMPOTENCY_CONFLICT",
          "This checkout identity was already used with different order data."
        );
      }

      if (mapping.status === "created") {
        const order = await getVerifiedOrder(mapping.reference, payloadFingerprint);
        if (!order) {
          throw createRepositoryError(
            "CHECKOUT_CREATION_IN_PROGRESS",
            "Order creation is still being completed. Retry this checkout."
          );
        }
        return { order, created: false };
      }

      if (mapping.status !== "reserving" || !mappingEtag) {
        throw createRepositoryError(
          "CHECKOUT_CREATION_IN_PROGRESS",
          "Checkout reservation needs recovery. Retry this checkout."
        );
      }
    }

    const result = await createOrRecoverOrder(mapping.reference, canonicalPayload, payloadFingerprint);
    await finalizeCheckoutMapping(mappingStore, mappingKey, mapping, mappingEtag);
    return result;
  }

  return {
    createOrder,
    createOrGetOrderForCheckout,
    getOrder,
    updateOrderPayment
  };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

const defaultRepository = createOrderRepository();

module.exports = {
  ORDER_STORE_NAME,
  CHECKOUT_IDEMPOTENCY_STORE_NAME,
  CHECKOUT_IDENTITY_PATTERN,
  buildOrder,
  createOrder: defaultRepository.createOrder,
  createOrderRepository,
  createOrGetOrderForCheckout: defaultRepository.createOrGetOrderForCheckout,
  fingerprintCheckoutPayload,
  getOrder: defaultRepository.getOrder,
  normalizeCheckoutPayload,
  updateOrderPayment: defaultRepository.updateOrderPayment
};
