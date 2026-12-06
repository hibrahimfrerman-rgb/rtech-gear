const { getOrder } = require("./order-repository");
const { resolveDarajaTestPricing } = require("./test-pricing-policy");
const { saveMpesaCorrelation } = require("./mpesa-correlation-repository");
const { initializeBlobs } = require("./blob-lambda");

/* mpesa-stk.js
   Production Safaricom Daraja STK Push endpoint.
   Called by first-pass.js's handlePayment() when payment method === "M-Pesa".
   Frontend contract (unchanged): POST { phone, name, email, amount } -> { ok, message }
*/

// Sandbox by default; set MPESA_BASE_URL="https://api.safaricom.co.ke" in Netlify env for production.
const DARAJA_BASE_URL = process.env.MPESA_BASE_URL || "https://sandbox.safaricom.co.ke";
const MPESA_CALLBACK_PATH = "/.netlify/functions/mpesa-callback";
const DEFAULT_OAUTH_TIMEOUT_MS = 8000;
const DEFAULT_STK_TIMEOUT_MS = 18000;

function isPublicHostname(hostname) {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some((part) => part > 255)) return false;
    return !(parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168));
  }
  return host.includes(".");
}

function resolveCallbackUrl(env = process.env) {
  const configured = String(env.MPESA_CALLBACK_URL || "").trim();
  if (!configured) return null;

  try {
    const url = new URL(configured);
    if (url.protocol !== "https:" || !isPublicHostname(url.hostname) || url.username || url.password) {
      return null;
    }
    url.pathname = MPESA_CALLBACK_PATH;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch (_) {
    return null;
  }
}

function safeProviderDetail(value) {
  return typeof value === "string" ? value.replace(/[\r\n\t]+/g, " ").slice(0, 300) : undefined;
}

// Daraja requires timestamp as YYYYMMDDHHmmss.
function getTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear().toString() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

// Password = base64(Shortcode + Passkey + Timestamp), per Daraja spec.
function getPassword(shortcode, passkey, timestamp) {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString("base64");
}

// Accepts 07XX/01XX/+2547XX/2547XX and normalises to 2547XXXXXXXX / 2541XXXXXXXX.
function normalizeMsisdn(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("254")) return digits;
  if (digits.startsWith("0")) return "254" + digits.slice(1);
  if (digits.startsWith("7") || digits.startsWith("1")) return "254" + digits;
  return digits;
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs, phase) {
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer;

  console.info("Daraja request started:", { phase });

  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const error = new Error("Daraja request timed out");
        error.code = `DARAJA_${phase.toUpperCase()}_TIMEOUT`;
        reject(error);
      }, timeoutMs);
    });
    const response = await Promise.race([
      fetchImpl(url, { ...options, signal: controller.signal }),
      timeout
    ]);
    console.info("Daraja response received:", {
      phase,
      status: response.status,
      durationMs: Date.now() - startedAt
    });
    return response;
  } catch (error) {
    console.error("Daraja request failed:", {
      phase,
      timedOut: error && error.code === `DARAJA_${phase.toUpperCase()}_TIMEOUT`,
      durationMs: Date.now() - startedAt
    });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// OAuth: exchange consumer key/secret for a short-lived access token.
async function getAccessToken(consumerKey, consumerSecret, fetchImpl, timeoutMs) {
  const credentials = Buffer.from(`${consumerKey}:${consumerSecret}`).toString("base64");
  const res = await fetchWithTimeout(fetchImpl, `${DARAJA_BASE_URL}/oauth/v1/generate?grant_type=client_credentials`, {
    method: "GET",
    headers: { Authorization: `Basic ${credentials}` }
  }, timeoutMs, "oauth");

  if (!res.ok) throw new Error("OAuth token request failed");

  const data = await res.json();
  if (!data.access_token) throw new Error("OAuth token missing in response");

  return data.access_token;
}

function resolveMpesaAmount(order, env = process.env) {
  const testPricing = resolveDarajaTestPricing({
    env,
    items: order && order.items
  });

  if (testPricing.testMode) return testPricing.testAmount;
  return Math.round(Number(order && order.totals && order.totals.total));
}

function createMpesaStkHandler(dependencies = {}) {
  const loadOrder = dependencies.getOrder || getOrder;
  const saveCorrelation = dependencies.saveMpesaCorrelation || saveMpesaCorrelation;
  const initializeBlobContext = dependencies.initializeBlobs || initializeBlobs;
  const env = dependencies.env || process.env;
  const fetchImpl = dependencies.fetch || ((...args) => globalThis.fetch(...args));
  const oauthTimeoutMs = dependencies.oauthTimeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS;
  const stkTimeoutMs = dependencies.stkTimeoutMs ?? DEFAULT_STK_TIMEOUT_MS;

  return async (event) => {
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: false, message: "Method not allowed" })
    };
  }

  const {
    MPESA_CONSUMER_KEY,
    MPESA_CONSUMER_SECRET,
    MPESA_SHORTCODE,
    MPESA_PASSKEY,
    MPESA_CALLBACK_URL
  } = env;

  // Missing-env-var check (same pattern as dpo-create-token.js in this codebase).
  const missing = [];
  if (!MPESA_CONSUMER_KEY) missing.push("MPESA_CONSUMER_KEY");
  if (!MPESA_CONSUMER_SECRET) missing.push("MPESA_CONSUMER_SECRET");
  if (!MPESA_SHORTCODE) missing.push("MPESA_SHORTCODE");
  if (!MPESA_PASSKEY) missing.push("MPESA_PASSKEY");
  const callbackUrl = resolveCallbackUrl(env);
  if (!callbackUrl) missing.push("MPESA_CALLBACK_URL (valid HTTPS public URL required)");

  if (missing.length) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: false,
        message: "M-Pesa is not configured. Missing environment variables.",
        missing
      })
    };
  }

  const parsedCallback = new URL(callbackUrl);
  console.info("M-Pesa callback endpoint:", `${parsedCallback.hostname}${parsedCallback.pathname}`);

  // Request body parsing.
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

  const phone = normalizeMsisdn(payload.phone);
  // AccountReference max 12 chars, TransactionDesc max 13 chars per Daraja spec.
  const orderReference = String(
  payload.reference ||
  payload.orderNumber ||
  payload.orderId ||
  ""
).trim();

  if (!orderReference) {
    return {
      statusCode: 400,
      body: JSON.stringify({ ok: false, message: "Invalid or missing order reference" })
    };
  }

  let order;
  const orderLookupStartedAt = Date.now();
  try {
    console.info("M-Pesa order lookup started");
    initializeBlobContext(event);
    order = await loadOrder(orderReference);
    console.info("M-Pesa order lookup completed:", {
      found: Boolean(order),
      durationMs: Date.now() - orderLookupStartedAt
    });
  } catch (error) {
    console.error("M-Pesa order lookup failed:", {
      durationMs: Date.now() - orderLookupStartedAt
    });
    return {
      statusCode: 502,
      body: JSON.stringify({ ok: false, message: "Unable to load canonical order" })
    };
  }

  if (!order) {
    return {
      statusCode: 404,
      body: JSON.stringify({ ok: false, message: "Canonical order not found" })
    };
  }

  const amount = resolveMpesaAmount(order, env);

const darajaAccountReference = orderReference.slice(0, 12);
  const description = String(payload.description || "RTech order").slice(0, 13);

  if (!/^254(7|1)\d{8}$/.test(phone)) {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: false, message: "Invalid or missing phone number" })
    };
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: false, message: "Invalid or missing amount" })
    };
  }

  // OAuth step.
  let accessToken;
  try {
    accessToken = await getAccessToken(
      MPESA_CONSUMER_KEY,
      MPESA_CONSUMER_SECRET,
      fetchImpl,
      oauthTimeoutMs
    );
  } catch (err) {
    return {
      statusCode: 502,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: false, message: "Unable to authenticate with M-Pesa. Please try again." })
    };
  }

  const timestamp = getTimestamp();
  const password = getPassword(MPESA_SHORTCODE, MPESA_PASSKEY, timestamp);

  const stkPayload = {
    BusinessShortCode: MPESA_SHORTCODE,
    Password: password,
    Timestamp: timestamp,
    TransactionType: "CustomerPayBillOnline",
    Amount: amount,
    PartyA: phone,
    PartyB: MPESA_SHORTCODE,
    PhoneNumber: phone,
    CallBackURL: callbackUrl,
    AccountReference: darajaAccountReference,
    TransactionDesc: description
  };

  // STK Push step.
  try {
    const stkRes = await fetchWithTimeout(fetchImpl, `${DARAJA_BASE_URL}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify(stkPayload)
    }, stkTimeoutMs, "stk");

    let stkData = {};
    try {
      stkData = await stkRes.json();
    } catch (_) {
      // Keep provider response parsing failures from hiding its HTTP status.
    }

    if (!stkRes.ok || stkData.ResponseCode !== "0") {
      console.error("Daraja STK request rejected:", {
        status: stkRes.status,
        errorCode: safeProviderDetail(stkData.errorCode),
        errorMessage: safeProviderDetail(stkData.errorMessage),
        responseDescription: safeProviderDetail(stkData.ResponseDescription),
        callbackHost: parsedCallback.hostname,
        callbackPath: parsedCallback.pathname
      });
      return {
        statusCode: 502,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ok: false,
          message: stkData.errorMessage || stkData.ResponseDescription || "STK Push request was rejected."
        })
      };
    }

    const checkoutRequestId = stkData.CheckoutRequestID;

    const correlationStartedAt = Date.now();
    console.info("M-Pesa correlation save started");
    await saveCorrelation({
      accountReference: orderReference,
      checkoutRequestId,
      merchantRequestId: stkData.MerchantRequestID,
      createdAt: new Date().toISOString()
    });
    console.info("M-Pesa correlation save completed:", {
      durationMs: Date.now() - correlationStartedAt
    });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: true,
        message: "STK Push sent. Check your phone to complete payment.",
        merchantRequestId: stkData.MerchantRequestID,
        checkoutRequestId: stkData.CheckoutRequestID
      })
    };
  } catch (err) {
    const timedOut = err && err.code === "DARAJA_STK_TIMEOUT";
    return {
      statusCode: 502,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: false,
        code: timedOut ? "DARAJA_STK_TIMEOUT" : "MPESA_REQUEST_FAILED",
        message: timedOut
          ? "M-Pesa did not confirm the request in time. Check payment status before retrying."
          : "M-Pesa request failed. Please try again."
      })
    };
  }
  };
}

exports.handler = createMpesaStkHandler();
exports.createMpesaStkHandler = createMpesaStkHandler;
exports.resolveMpesaAmount = resolveMpesaAmount;
exports.resolveCallbackUrl = resolveCallbackUrl;

