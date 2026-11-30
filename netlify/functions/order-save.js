/* POST /.netlify/functions/order-save
   Creates or recovers one canonical order for a checkout identity.
   This endpoint does not initiate a payment.
*/

"use strict";

const { createOrGetOrderForCheckout } = require("./order-repository");
const { initializeBlobs } = require("./blob-lambda");

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(payload)
  };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function createOrderSaveHandler(createCheckoutOrder = createOrGetOrderForCheckout, initializeBlobContext = initializeBlobs) {
  return async (event) => {
    if (event.httpMethod !== "POST") {
      return jsonResponse(405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "Method not allowed" });
    }

    let payload;
    try {
      payload = JSON.parse(event.body || "{}");
    } catch (error) {
      return jsonResponse(400, { ok: false, code: "INVALID_JSON", message: "Invalid JSON body" });
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return jsonResponse(400, { ok: false, code: "INVALID_REQUEST_BODY", message: "Invalid request body" });
    }

    const {
      checkoutIdentity,
      customer,
      items,
      totals,
      delivery,
      payment
    } = payload;

    if (!isNonEmptyString(checkoutIdentity)) {
      return jsonResponse(400, {
        ok: false,
        code: "CHECKOUT_IDENTITY_REQUIRED",
        message: "A checkout identity is required."
      });
    }

    const errors = [];
    if (!customer || !isNonEmptyString(customer.name)) errors.push("customer.name is required");
    if (!customer || !isNonEmptyString(customer.phone)) errors.push("customer.phone is required");
    if (!Array.isArray(items) || items.length === 0) errors.push("items must be a non-empty array");
    if (!totals || !(Number(totals.total) > 0)) errors.push("totals.total must be greater than 0");

    if (errors.length) {
      return jsonResponse(400, {
        ok: false,
        code: "INVALID_ORDER_DATA",
        message: "Invalid order data",
        errors
      });
    }

    try {
      initializeBlobContext(event);
      const result = await createCheckoutOrder({
        checkoutIdentity: checkoutIdentity.trim(),
        customer,
        items,
        totals,
        delivery,
        payment
      });

      return jsonResponse(200, {
        ok: true,
        created: result.created,
        duplicate: !result.created,
        initiatePayment: false,
        order: result.order
      });
    } catch (error) {
      if (error && error.code === "INVALID_CHECKOUT_IDENTITY") {
        return jsonResponse(400, {
          ok: false,
          code: error.code,
          message: error.message
        });
      }

      if (error && error.code === "INVALID_CHECKOUT_PAYLOAD") {
        return jsonResponse(400, {
          ok: false,
          code: error.code,
          message: error.message
        });
      }

      if (error && error.code === "CHECKOUT_IDEMPOTENCY_CONFLICT") {
        return jsonResponse(409, {
          ok: false,
          code: error.code,
          message: error.message
        });
      }

      if (error && error.code === "CHECKOUT_CREATION_IN_PROGRESS") {
        return jsonResponse(202, {
          ok: false,
          code: error.code,
          message: error.message
        });
      }

      console.error("order-save: checkout order creation failed:", error && error.message, error && error.stack);
      return jsonResponse(500, {
        ok: false,
        code: "ORDER_SAVE_FAILED",
        message: "Could not save order. Please try again."
      });
    }
  };
}

exports.handler = createOrderSaveHandler();
exports.createOrderSaveHandler = createOrderSaveHandler;
