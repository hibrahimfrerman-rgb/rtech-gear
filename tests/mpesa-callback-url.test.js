"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveCallbackUrl } = require("../netlify/functions/mpesa-stk");

test("configured callback URL uses the direct function endpoint", () => {
  const resolved = new URL(resolveCallbackUrl({
    MPESA_CALLBACK_URL: "https://configured.example/custom/path?ignored=yes#ignored",
    DEPLOY_PRIME_URL: "https://preview.example"
  }));

  assert.equal(resolved.hostname, "configured.example");
  assert.equal(resolved.pathname, "/.netlify/functions/mpesa-callback");
  assert.equal(resolved.search, "");
  assert.equal(resolved.hash, "");
});

test("configured callback URL path is normalized to the direct function endpoint", () => {
  const resolved = new URL(resolveCallbackUrl({
    MPESA_CALLBACK_URL: "https://configured.example/another/path"
  }));

  assert.equal(resolved.pathname, "/.netlify/functions/mpesa-callback");
});

test("missing callback configuration does not fall back to Netlify deploy URLs", () => {
  assert.equal(resolveCallbackUrl({
    DEPLOY_PRIME_URL: "https://preview.example",
    URL: "https://site.example"
  }), null);
});

test("invalid callback configuration does not fall back to Netlify deploy URLs", () => {
  for (const configured of [
    "not a URL",
    "http://configured.example",
    "https://localhost"
  ]) {
    assert.equal(resolveCallbackUrl({
      MPESA_CALLBACK_URL: configured,
      DEPLOY_PRIME_URL: "https://preview.example",
      URL: "https://site.example"
    }), null);
  }
});
