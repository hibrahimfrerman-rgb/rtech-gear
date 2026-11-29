"use strict";

const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");
const dns = require("node:dns");

function installNetworkGuard() {
  const attempts = [];
  const restorers = [];

  function describeAttempt(args) {
    const first = args[0];
    if (typeof first === "string" || first instanceof URL) return String(first);
    if (first && typeof first === "object") {
      const host = first.hostname || first.host || "";
      const protocol = first.protocol || "";
      return `${protocol}${host}`;
    }
    return "unspecified network destination";
  }

  function blockedNetworkCall(...args) {
    const destination = describeAttempt(args);
    attempts.push(destination);
    throw new Error(`Network access blocked by synthetic test guard: ${destination}`);
  }

  function replace(target, key) {
    const original = target[key];
    target[key] = blockedNetworkCall;
    restorers.push(() => {
      target[key] = original;
    });
  }

  replace(globalThis, "fetch");
  for (const key of ["request", "get"]) replace(http, key);
  for (const key of ["request", "get"]) replace(https, key);
  for (const key of ["connect", "createConnection"]) replace(net, key);
  replace(tls, "connect");
  for (const key of ["lookup", "resolve", "resolve4", "resolve6"]) {
    if (typeof dns[key] === "function") replace(dns, key);
  }

  return {
    attempts,
    expectBlocked(action) {
      const previousCount = attempts.length;
      let error;

      try {
        action();
      } catch (caught) {
        error = caught;
      }

      if (!error || attempts.length !== previousCount + 1) {
        throw new Error("Expected exactly one blocked network attempt");
      }

      attempts.splice(previousCount, 1);
      return error;
    },
    assertNoUnexpectedAttempts() {
      if (attempts.length) {
        throw new Error(`Unexpected network attempts: ${attempts.join(", ")}`);
      }
    },
    restore() {
      while (restorers.length) restorers.pop()();
    }
  };
}

module.exports = { installNetworkGuard };
