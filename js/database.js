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
// Old installations store one array under "saved". Keep that as the base and
// overlay per-event selections. Independent bookmarks never compete to replace
// the same array, either in IndexedDB or in the localStorage fallback.
const bookmarkPrefix = "bookmark:";
const bookmarkMemory = new Map();
const channelName = "berkeley-bulletin:bookmarks";
let bookmarkChannel;
let subscribers = 0;

function localBookmark(id) {
  try {
    return JSON.parse(
      localStorage.getItem(FALLBACK_PREFIX + bookmarkPrefix + id),
    );
  } catch {
    return null;
  }
}

function mergeBookmark(rows, row) {
  if (!row || typeof row.id !== "string" || typeof row.selected !== "boolean")
    return;
  const previous = rows.get(row.id);
  if (!previous || row.updatedAt >= previous.updatedAt) rows.set(row.id, row);
}

export async function readSavedIds() {
  const legacy = await readSetting("saved");
  const ids = new Set(Array.isArray(legacy) ? legacy : []);
  const rows = new Map(bookmarkMemory);
  try {
    const prefix = FALLBACK_PREFIX + bookmarkPrefix;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix))
        mergeBookmark(rows, localBookmark(key.slice(prefix.length)));
    }
  } catch {
    /* Sandboxed tabs may have no localStorage. */
  }
  try {
    const db = await openDatabase();
    if (db) {
      const tx = db.transaction("settings", "readonly");
      const done = completion(tx);
      const query = tx
        .objectStore("settings")
        .getAll(IDBKeyRange.bound(bookmarkPrefix, "bookmark;", false, true));
      await done;
      for (const row of query.result) mergeBookmark(rows, row);
    }
  } catch {
    /* Use localStorage or session-only state. */
  }
  for (const { id, selected } of rows.values()) {
    if (selected) ids.add(id);
    else ids.delete(id);
  }
  return [...ids];
}

async function storeBookmark(id, selected) {
  // Preserve ordering across quick toggles, even if the wall clock returns
  // the same millisecond twice. The database allocates its revision inside
  // a serialized readwrite transaction.
  const previous = localBookmark(id);
  let row = {
    id,
    selected,
    updatedAt: Math.max(
      Date.now(),
      (previous?.updatedAt || 0) + 1,
      (bookmarkMemory.get(id)?.updatedAt || 0) + 1,
    ),
  };
  let persisted = false;
  try {
    const db = await openDatabase();
    if (db) {
      const tx = db.transaction("settings", "readwrite");
      const done = completion(tx);
      const store = tx.objectStore("settings");
      const key = bookmarkPrefix + id;
      const query = store.get(key);
      query.onsuccess = () => {
        row.updatedAt = Math.max(
          row.updatedAt,
          (query.result?.updatedAt || 0) + 1,
        );
        store.put(row, key);
      };
      await done;
      persisted = true;
    }
  } catch {
    /* The fallback below stores the same single-event change. */
  }
  try {
    const mirror = localBookmark(id);
    if (!persisted)
      row.updatedAt = Math.max(row.updatedAt, (mirror?.updatedAt || 0) + 1);
    if (!mirror || row.updatedAt >= mirror.updatedAt) {
      localStorage.setItem(
        FALLBACK_PREFIX + bookmarkPrefix + id,
        JSON.stringify(row),
      );
    }
    persisted = true;
  } catch {
    /* IndexedDB or session memory still retains the selection. */
  }
  mergeBookmark(bookmarkMemory, row);
  return persisted;
}

function announceBookmarkChange() {
  try {
    const channel = bookmarkChannel || new BroadcastChannel(channelName);
    channel.postMessage("updated");
    if (!bookmarkChannel) channel.close();
  } catch {
    /* localStorage also sends cross-tab storage events. */
  }
}

export async function updateSavedId(id, selected) {
  if (typeof id !== "string" || !id || typeof selected !== "boolean") {
    throw new TypeError("Expected an event ID and a boolean bookmark state.");
  }
  const persisted = await storeBookmark(id, selected);
  if (persisted) announceBookmarkChange();
  return { ids: await readSavedIds(), persisted };
}

export async function writeSavedIds(ids) {
  const desired = new Set(
    Array.from(ids ?? []).filter((id) => typeof id === "string" && id),
  );
  const before = new Set(await readSavedIds());
  const changed = [...new Set([...before, ...desired])].filter(
    (id) => before.has(id) !== desired.has(id),
  );
  const writes = await Promise.all(
    changed.map((id) => storeBookmark(id, desired.has(id))),
  );
  if (changed.length && writes.some(Boolean)) announceBookmarkChange();
  return writes.every(Boolean);
}

export function subscribeSavedIds(callback) {
  let active = true;
  let revision = 0;
  const notify = async () => {
    const at = ++revision;
    const ids = await readSavedIds();
    if (active && at === revision) callback(ids);
  };
  const onStorage = (event) => {
    if (
      event.key === null ||
      event.key === FALLBACK_PREFIX + "saved" ||
      event.key.startsWith(FALLBACK_PREFIX + bookmarkPrefix)
    )
      notify();
  };
  globalThis.addEventListener?.("storage", onStorage);
  try {
    bookmarkChannel ||= new BroadcastChannel(channelName);
    bookmarkChannel.addEventListener("message", notify);
  } catch {
    /* A storage event is enough when BroadcastChannel is unavailable. */
  }
  subscribers++;
  return () => {
    if (!active) return;
    active = false;
    globalThis.removeEventListener?.("storage", onStorage);
    bookmarkChannel?.removeEventListener("message", notify);
    if (--subscribers === 0) {
      bookmarkChannel?.close();
      bookmarkChannel = undefined;
    }
  };
}
