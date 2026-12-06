"use strict";

(function exposePaymentResponseParser(root) {
  function parsePaymentResponseBody(body, status) {
    try {
      const payload = JSON.parse(String(body || ""));
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        return payload;
      }
    } catch (_) {
      // Gateways and hosting platforms can return HTML error pages.
    }

    return {
      ok: false,
      code: "UNEXPECTED_PAYMENT_RESPONSE",
      message: `The M-Pesa request returned an unreadable response (HTTP ${Number(status) || 0}). We cannot confirm whether it was accepted. Keep this page open while we check the payment status; do not retry yet.`
    };
  }

  const api = { parsePaymentResponseBody };
  root.RTechPaymentResponse = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
