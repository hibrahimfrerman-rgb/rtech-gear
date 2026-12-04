"use strict";

const { timingSafeEqual } = require("node:crypto");
const { getOrder } = require("./order-repository");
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

function hasValidStatusToken(order, authorization) {
  const match = /^Bearer\s+(.+)$/i.exec(String(authorization || ""));
  const provided = Buffer.from(match ? match[1] : "");
  const expected = Buffer.from(String(order && order.paymentStatusToken || ""));

  return provided.length > 0 &&
    provided.length === expected.length &&
    timingSafeEqual(provided, expected);
}

function createOrderPaymentStatusHandler(loadOrder = getOrder, initializeBlobContext = initializeBlobs) {
  return async (event) => {
    if (event.httpMethod !== "GET") {
      return jsonResponse(405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "Method not allowed" });
    }

    const query = event.queryStringParameters || {};
    const reference = String(query.reference || "").trim();
    const headers = event.headers || {};
    const authorization = headers.authorization || headers.Authorization;

    if (!reference || reference.length > 80 || !authorization || String(authorization).length > 2048) {
      return jsonResponse(400, { ok: false, code: "INVALID_REQUEST", message: "Invalid payment status request" });
    }

    try {
      initializeBlobContext(event);
      const order = await loadOrder(reference);
      if (!order || !hasValidStatusToken(order, authorization)) {
        return jsonResponse(404, { ok: false, code: "ORDER_NOT_FOUND", message: "Order not found" });
      }

      return jsonResponse(200, {
        ok: true,
        status: order.status,
        paymentStatus: order.payment && order.payment.status || order.status
      });
    } catch (error) {
      console.error("order-payment-status lookup failed:", error && error.message);
      return jsonResponse(503, { ok: false, code: "STATUS_UNAVAILABLE", message: "Payment status is temporarily unavailable" });
    }
  };
}

exports.handler = createOrderPaymentStatusHandler();
exports.createOrderPaymentStatusHandler = createOrderPaymentStatusHandler;
exports.hasValidStatusToken = hasValidStatusToken;
