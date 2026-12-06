"use strict";

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

class FakeBlobStore {
  constructor(name) {
    this.name = name;
    this.records = new Map();
    this.nextEtag = 1;
  }

  async get(key, options) {
    const record = this.records.get(key);
    if (!record) return null;

    if (options && options.type && options.type !== "json") {
      throw new TypeError("FakeBlobStore only implements JSON reads");
    }

    return cloneJson(record.value);
  }

  async getWithMetadata(key, options) {
    const record = this.records.get(key);
    if (!record) return null;

    if (options && options.type && options.type !== "json") {
      throw new TypeError("FakeBlobStore only implements JSON reads");
    }

    return {
      data: cloneJson(record.value),
      etag: record.etag,
      metadata: {}
    };
  }

  async setJSON(key, value, options) {
    if (typeof key !== "string" || key.length === 0) {
      throw new TypeError("Blob key must be a non-empty string");
    }

    const writeOptions = options || {};
    const hasOnlyIfNew = Object.prototype.hasOwnProperty.call(writeOptions, "onlyIfNew");
    const hasOnlyIfMatch = Object.prototype.hasOwnProperty.call(writeOptions, "onlyIfMatch");

    if (hasOnlyIfNew && hasOnlyIfMatch) {
      throw new Error("'onlyIfMatch' and 'onlyIfNew' are mutually exclusive");
    }

    // This synchronous check-and-write models one atomic adapter operation
    // within this Node process; it does not emulate remote Blobs infrastructure.
    const existing = this.records.get(key);
    if (writeOptions.onlyIfNew && existing) {
      return { modified: false };
    }

    if (hasOnlyIfMatch) {
      if (!existing || existing.etag !== writeOptions.onlyIfMatch) {
        return { modified: false };
      }
    }

    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new TypeError("Value is not JSON serializable");
    }

    const etag = `"fake-${this.nextEtag++}"`;
    this.records.set(key, { value: JSON.parse(serialized), etag });
    return { etag, modified: true };
  }
}

class FakeBlobs {
  constructor() {
    this.stores = new Map();
  }

  getStore(name) {
    if (!this.stores.has(name)) {
      this.stores.set(name, new FakeBlobStore(name));
    }
    return this.stores.get(name);
  }
}

module.exports = { FakeBlobs, FakeBlobStore };
