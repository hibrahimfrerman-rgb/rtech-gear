"use strict";

const { after, test } = require("node:test");
const assert = require("node:assert/strict");
const { FakeBlobs } = require("./helpers/fake-blobs");
const { reserveFixture } = require("./helpers/reservation-fixture");

function makeBarrier(parties) {
  let arrived = 0;
  let release;
  const open = new Promise((resolve) => {
    release = resolve;
  });

  return async function waitAtBarrier() {
    arrived += 1;
    if (arrived === parties) release();
    await open;
  };
}

test("conditional creation allows exactly one simultaneous reservation", async () => {
  const store = new FakeBlobs().getStore("reservations");
  const barrier = makeBarrier(2);
  const results = await Promise.all(
    ["attempt-a", "attempt-b"].map(async (attemptId) => {
      await barrier();
      return reserveFixture(store, "order/RTG-1", { attemptId });
    })
  );

  assert.equal(results.filter((result) => result.modified).length, 1);
  assert.equal(results.filter((result) => !result.modified).length, 1);

  const record = await store.get("order/RTG-1", { type: "json" });
  assert.ok(["attempt-a", "attempt-b"].includes(record.attemptId));
  assert.equal(store.records.size, 1);
});

test("several simultaneous reservations still create one record", async () => {
  const store = new FakeBlobs().getStore("reservations");
  const attemptIds = Array.from({ length: 12 }, (_, index) => `attempt-${index}`);
  const barrier = makeBarrier(attemptIds.length);
  const results = await Promise.all(
    attemptIds.map(async (attemptId) => {
      await barrier();
      return reserveFixture(store, "order/RTG-2", { attemptId });
    })
  );

  assert.equal(results.filter((result) => result.modified).length, 1);
  assert.equal(results.filter((result) => !result.modified).length, attemptIds.length - 1);
  assert.equal(store.records.size, 1);
});

test("a repeated reservation conflicts and leaves the original record unchanged", async () => {
  const store = new FakeBlobs().getStore("reservations");
  const first = await reserveFixture(store, "order/RTG-3", { attemptId: "original" });
  const second = await reserveFixture(store, "order/RTG-3", { attemptId: "duplicate" });

  assert.equal(first.modified, true);
  assert.equal(second.modified, false);
  assert.deepEqual(await store.get("order/RTG-3", { type: "json" }), { attemptId: "original" });
});

test("different reservation keys do not block one another", async () => {
  const store = new FakeBlobs().getStore("reservations");
  const results = await Promise.all([
    reserveFixture(store, "order/RTG-a", { attemptId: "a" }),
    reserveFixture(store, "order/RTG-b", { attemptId: "b" })
  ]);

  assert.deepEqual(results.map((result) => result.modified), [true, true]);
  assert.equal(store.records.size, 2);
});

test("current ETag replacement succeeds and advances the ETag", async () => {
  const store = new FakeBlobs().getStore("reservations");
  const created = await store.setJSON("order/RTG-4", { state: "reserved" }, { onlyIfNew: true });
  const current = await store.getWithMetadata("order/RTG-4", { type: "json" });
  const updated = await store.setJSON(
    "order/RTG-4",
    { state: "dispatching" },
    { onlyIfMatch: current.etag }
  );

  assert.equal(created.modified, true);
  assert.equal(updated.modified, true);
  assert.notEqual(updated.etag, current.etag);
});

test("stale ETag replacement is rejected without changing the newer record", async () => {
  const store = new FakeBlobs().getStore("reservations");
  await store.setJSON("order/RTG-5", { state: "reserved" }, { onlyIfNew: true });
  const stale = await store.getWithMetadata("order/RTG-5", { type: "json" });
  const currentUpdate = await store.setJSON(
    "order/RTG-5",
    { state: "dispatching" },
    { onlyIfMatch: stale.etag }
  );
  const staleUpdate = await store.setJSON(
    "order/RTG-5",
    { state: "provider_rejected" },
    { onlyIfMatch: stale.etag }
  );

  assert.equal(currentUpdate.modified, true);
  assert.deepEqual(staleUpdate, { modified: false });
  assert.deepEqual(await store.get("order/RTG-5", { type: "json" }), { state: "dispatching" });
});

test("concurrent updates using one ETag allow exactly one winner", async () => {
  const store = new FakeBlobs().getStore("reservations");
  await store.setJSON("order/RTG-6", { state: "reserved" }, { onlyIfNew: true });
  const initial = await store.getWithMetadata("order/RTG-6", { type: "json" });
  const barrier = makeBarrier(2);
  const results = await Promise.all(
    ["dispatching", "provider_rejected"].map(async (state) => {
      await barrier();
      return store.setJSON(
        "order/RTG-6",
        { state },
        { onlyIfMatch: initial.etag }
      );
    })
  );

  assert.equal(results.filter((result) => result.modified).length, 1);
  assert.equal(results.filter((result) => !result.modified).length, 1);
});

test("the fake adapter rejects mutually exclusive write conditions", async () => {
  const store = new FakeBlobs().getStore("reservations");
  await assert.rejects(
    store.setJSON("order/RTG-7", {}, { onlyIfNew: true, onlyIfMatch: '"fake-1"' }),
    /mutually exclusive/
  );
});

test("the test reservation fixture only uses the verified conditional-write contract", async () => {
  const store = new FakeBlobs().getStore("reservations");
  const result = await reserveFixture(store, "order/RTG-fixture", { attemptId: "fixture-only" });

  assert.deepEqual(result, { etag: '"fake-1"', modified: true });
  assert.deepEqual(await store.get("order/RTG-fixture", { type: "json" }), {
    attemptId: "fixture-only"
  });
});
