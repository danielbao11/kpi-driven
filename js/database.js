// Campus events and subscription settings are device-local. No sign-in or
// hosted database is needed for a student to build and revisit an issue.
const DB_NAME = "berkeley-bulletin-v1";
const FALLBACK_PREFIX = "berkeley-bulletin:settings:";
const memory = new Map();
let connection;
let recentSnapshot;

function openDatabase() {
  if (connection) return connection;
  connection = new Promise((resolve) => {
    let request;
    try {
      if (!globalThis.indexedDB) return resolve(null);
      request = globalThis.indexedDB.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("events", { keyPath: "id" });
      db.createObjectStore("settings");
      db.createObjectStore("catalog");
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => {
      blocked = true;
      resolve(null);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        connection = undefined;
        return;
      }
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  });
  return connection;
}

function completion(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () =>
      reject(
        transaction.error || new Error("Local database transaction failed."),
      );
    transaction.onerror = () =>
      reject(transaction.error || new Error("Local database access failed."));
  });
}

function validSnapshot(data) {
  return (
    data &&
    Array.isArray(data.events) &&
    Array.isArray(data.sources) &&
    Number.isFinite(Date.parse(data.updatedAt)) &&
    data.events.every(
      (event) =>
        event && typeof event.id === "string" && event.title && event.start,
    )
  );
}

async function storeSnapshot(db, snapshot) {
  const tx = db.transaction(["events", "catalog"], "readwrite");
  const done = completion(tx);
  const catalog = tx.objectStore("catalog");
  const query = catalog.get("meta");
  query.onsuccess = () => {
    // An older CDN response from another tab must not roll back the catalog.
    if (
      query.result &&
      Date.parse(query.result.updatedAt) >= Date.parse(snapshot.updatedAt)
    )
      return;
    const store = tx.objectStore("events");
    store.clear();
    for (const event of snapshot.events) store.put(event);
    catalog.put(
      { updatedAt: snapshot.updatedAt, sources: snapshot.sources },
      "meta",
    );
  };
  await done;
}

async function readSnapshot(db) {
  const tx = db.transaction(["events", "catalog"], "readonly");
  const done = completion(tx);
  const metareq = tx.objectStore("catalog").get("meta");
  const records = tx.objectStore("events").getAll();
  await done;
  if (!metareq.result) return null;
  // getAll returns primary-key order. The feed's browsing order is chronological.
  const events = records.result.sort(
    (a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title),
  );
  return { ...metareq.result, events };
}

export async function loadBulletin(snapshotUrl = "./data/events.json") {
  const dbPromise = openDatabase();
  let networkData, networkError;
  try {
    const response = await fetch(snapshotUrl, { cache: "no-cache" });
    if (!response.ok)
      throw new Error("The campus calendar returned " + response.status + ".");
    networkData = await response.json();
    if (!validSnapshot(networkData))
      throw new Error("The campus calendar file is invalid.");
  } catch (error) {
    networkError = error;
    networkData = null;
  }
  const db = await dbPromise;
  if (db) {
    // A quota/write failure can still leave the previous catalog readable.
    let stored = true;
    try {
      if (networkData) await storeSnapshot(db, networkData);
    } catch {
      stored = false;
    }
    try {
      const data = await readSnapshot(db);
      if (
        data &&
        (stored ||
          !networkData ||
          Date.parse(data.updatedAt) >= Date.parse(networkData.updatedAt))
      ) {
        recentSnapshot = data;
        return { ...data, cached: !networkData, temporary: false };
      }
    } catch {
      // Private browsing and storage eviction can make IDB unavailable.
    }
  }
  if (networkData) {
    recentSnapshot = networkData;
    return { ...networkData, cached: false, temporary: true };
  }
  if (recentSnapshot)
    return { ...recentSnapshot, cached: true, temporary: true };
  throw networkError || new Error("The campus calendar could not be loaded.");
}

async function readSetting(key) {
  let row = memory.get(key);
  try {
    const local = JSON.parse(localStorage.getItem(FALLBACK_PREFIX + key));
    if (local && (!row || local.updatedAt > row.updatedAt)) row = local;
  } catch {
    /* Browser storage may be disabled. */
  }
  try {
    const db = await openDatabase();
    if (db) {
      const tx = db.transaction("settings", "readonly");
      const done = completion(tx);
      const req = tx.objectStore("settings").get(key);
      await done;
      if (req.result && (!row || req.result.updatedAt >= row.updatedAt))
        row = req.result;
    }
  } catch {
    /* Use the localStorage or in-memory copy. */
  }
  return row?.value;
}

async function writeSetting(key, value) {
  const row = { updatedAt: Date.now(), value };
  memory.set(key, row);
  let persisted = false;
  try {
    localStorage.setItem(FALLBACK_PREFIX + key, JSON.stringify(row));
    persisted = true;
  } catch {
    /* IndexedDB can still be available. */
  }
  try {
    const db = await openDatabase();
    if (db) {
      const tx = db.transaction("settings", "readwrite");
      const done = completion(tx);
      tx.objectStore("settings").put(row, key);
      await done;
      persisted = true;
    }
  } catch {
    /* Keep preferences for this session. */
  }
  return persisted;
}

export async function readPreferences() {
  return (await readSetting("profile")) || null;
}
export function writePreferences(profile) {
  return writeSetting("profile", profile);
}
export async function readSavedIds() {
  const ids = await readSetting("saved");
  return Array.isArray(ids) ? ids : [];
}
export function writeSavedIds(ids) {
  return writeSetting(
    "saved",
    [...new Set(ids)].filter((id) => typeof id === "string"),
  );
}
