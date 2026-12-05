/* blob-context.js
   Shared helpers for environment-scoped Netlify Blobs stores and options.
*/

const STORE_PREFIX_BY_CONTEXT = {
  "deploy-preview": "sandbox-deploy-preview",
  "branch-deploy": "sandbox-branch-deploy",
  dev: "sandbox-dev"
};

function blobOptions(env = process.env) {
  const opts = {};
  const siteID = env.NETLIFY_SITE_ID || env.NETLIFY_PROJECT_ID || env.NETLIFY_BLOBS_SITE_ID;
  const token = env.NETLIFY_AUTH_TOKEN || env.NETLIFY_BLOBS_TOKEN || env.NETLIFY_TOKEN;
  if (siteID) opts.siteID = siteID;
  if (token) opts.token = token;
  return opts;
}

function resolveBlobStoreName(name, env = process.env) {
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new TypeError("A valid logical Blobs store name is required.");
  }

  const context = env && env.RTECH_BLOB_CONTEXT;
  if (context === "production") return name;

  const prefix = Object.prototype.hasOwnProperty.call(STORE_PREFIX_BY_CONTEXT, context)
    ? STORE_PREFIX_BY_CONTEXT[context]
    : null;
  if (!prefix) {
    throw new Error("RTECH_BLOB_CONTEXT is missing or unsupported; refusing to select a Blobs store.");
  }

  return `${prefix}-${name}`;
}

function createBlobStoreResolver(getStore, getOptions = blobOptions, env = process.env) {
  if (typeof getStore !== "function") {
    throw new TypeError("A Blobs getStore function is required.");
  }

  return (name) => getStore(resolveBlobStoreName(name, env), getOptions(env));
}

module.exports = {
  blobOptions,
  createBlobStoreResolver,
  resolveBlobStoreName
};
