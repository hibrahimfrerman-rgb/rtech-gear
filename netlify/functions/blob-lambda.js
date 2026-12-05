"use strict";

const { connectLambda } = require("@netlify/blobs");

function initializeBlobs(event) {
  connectLambda(event);
}

module.exports = { initializeBlobs };
