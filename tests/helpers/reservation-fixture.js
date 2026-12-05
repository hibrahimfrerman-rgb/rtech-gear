"use strict";

async function reserveFixture(store, key, reservation) {
  return store.setJSON(key, reservation, { onlyIfNew: true });
}

module.exports = { reserveFixture };
