
/* order-update-payment.js
   ============================================================
   R-TECH GEAR — ORDER PAYMENT UPDATE ENDPOINT (Sprint 4A)
   ============================================================ */

const { updateOrderPayment } = require("./order-repository");
const { initializeBlobs } = require("./blob-lambda");

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function createOrderUpdatePaymentHandler(
  updatePayment = updateOrderPayment,
  initializeBlobContext = initializeBlobs
) {
  return async (event) => {
    if (event.httpMethod !== "POST") {
      return {
        statusCode: 405,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: false, message: "Method not allowed" })
      };
    }

    let payload;
    try {
      payload = JSON.parse(event.body || "{}");
    } catch (err) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: false, message: "Invalid JSON body" })
      };
    }

    const { reference, status, payment } = payload;

    if (!isNonEmptyString(reference)) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: false, message: "reference is required" })
      };
    }

    try {
      initializeBlobContext(event);
      const order = await updatePayment(reference, { status, payment });

      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true, order })
      };
    } catch (err) {
      const notFound = /not found/i.test(err.message || "");

      return {
        statusCode: notFound ? 404 : 500,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ok: false,
          message: notFound
            ? `Order ${reference} not found`
            : "Could not update order. Please try again."
        })
      };
    }
  };
}

exports.handler = createOrderUpdatePaymentHandler();
exports.createOrderUpdatePaymentHandler = createOrderUpdatePaymentHandler;
