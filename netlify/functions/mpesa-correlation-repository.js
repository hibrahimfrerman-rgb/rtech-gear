"use strict";

const { getStore: netlifyGetStore } = require("@netlify/blobs");
const {
  blobOptions: defaultBlobOptions,
  createBlobStoreResolver
} = require("./blob-context");

const CORRELATION_STORE_NAME = "mpesa-correlations";

function createMpesaCorrelationRepository({
  getStore = netlifyGetStore,
  blobOptions = defaultBlobOptions,
  env = process.env
} = {}) {
  const getContextualStore = createBlobStoreResolver(getStore, blobOptions, env);

  function store() {
    return getContextualStore(CORRELATION_STORE_NAME);
  }

  return {
    get(checkoutRequestId) {
      return store().get(checkoutRequestId, { type: "json" });
    },
    save(correlation) {
      return store().setJSON(correlation.checkoutRequestId, correlation);
    }
  };
}

const defaultRepository = createMpesaCorrelationRepository();

module.exports = {
  CORRELATION_STORE_NAME,
  createMpesaCorrelationRepository,
  getMpesaCorrelation: defaultRepository.get,
  saveMpesaCorrelation: defaultRepository.save
};
