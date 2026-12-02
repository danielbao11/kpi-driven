import assert from "node:assert/strict";
import test from "node:test";

// Two module instances represent separate tabs. They share the Web Storage
// interface but have independent connection caches and in-memory settings.
function storage() {
  const entries = new Map();
  return {
    get length() {
      return entries.size;
    },
    key(index) {
      return [...entries.keys()][index] ?? null;
    },
    getItem(key) {
      return entries.get(key) ?? null;
    },
    setItem(key, value) {
      entries.set(key, value);
    },
  };
}
let nextTab = 0;
const newTab = () => import("../js/database.js?tab=" + ++nextTab);

test(
  "two tabs preserve unrelated bookmark changes when IndexedDB is unavailable",
  { timeout: 3000 },
  async (t) => {
    const local = storage();
    const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      value: local,
      configurable: true,
    });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, "localStorage", prior);
      else delete globalThis.localStorage;
    });
    local.setItem(
      "berkeley-bulletin:settings:saved",
      JSON.stringify({ updatedAt: 1, value: ["legacy"] }),
    );
    const a = await newTab(),
      b = await newTab();
    assert.deepEqual(await a.readSavedIds(), ["legacy"]);
    const observer = await newTab();
    const observed = new Promise((resolve) => {
      const unsubscribe = observer.subscribeSavedIds((ids) => {
        if (ids.includes("event-one") && ids.includes("event-two"))
          resolve(ids);
      });
      t.after(unsubscribe);
    });
    const writes = await Promise.all([
      a.updateSavedId("event-one", true),
      b.updateSavedId("event-two", true),
    ]);
    assert.deepEqual((await observed).sort(), [
      "event-one",
      "event-two",
      "legacy",
    ]);
    assert.ok(writes.every((write) => write.persisted));
    assert.deepEqual((await a.readSavedIds()).sort(), [
      "event-one",
      "event-two",
      "legacy",
    ]);
    await Promise.all([
      a.updateSavedId("legacy", false),
      b.updateSavedId("event-three", true),
    ]);
    assert.deepEqual((await (await newTab()).readSavedIds()).sort(), [
      "event-one",
      "event-three",
      "event-two",
    ]);
    assert.equal(await a.writeSavedIds(["bulk-selection"]), true);
    assert.deepEqual(await b.readSavedIds(), ["bulk-selection"]);
  },
);

test("a blocked storage environment keeps bookmarks for this session and reports that limitation", async (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("Browser storage is disabled");
    },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete globalThis.localStorage;
  });
  const tab = await newTab();
  assert.deepEqual(await tab.updateSavedId("session-only", true), {
    ids: ["session-only"],
    persisted: false,
  });
  assert.deepEqual(await tab.updateSavedId("session-only", false), {
    ids: [],
    persisted: false,
  });
});
