import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  calendarRange,
  calendarUrl,
  parsePreferences,
  rankEvents,
} from "../js/engine.js";

const morning = "2027-01-31T09:00:00-08:00";
function event(title, start, fields = {}) {
  return {
    title,
    start,
    allDay: false,
    tags: [],
    location: "Example Hall",
    ...fields,
  };
}

test("requests add and remove topics, update cadence, and preserve unrelated preferences", () => {
  const original = { interests: ["Careers", "Workshops"], frequency: "daily" };
  const next = parsePreferences("AI/ML weekly but no careers", original);
  assert.deepEqual(next.interests, ["AI & technology", "Workshops"]);
  assert.deepEqual(next.added, ["AI & technology"]);
  assert.deepEqual(next.removed, ["Careers"]);
  assert.equal(next.frequency, "weekly");

  const replacement = parsePreferences("only startups monthly", next);
  assert.deepEqual(replacement.interests, ["Entrepreneurship"]);
  assert.equal(replacement.frequency, "monthly");
  assert.equal(parsePreferences("once a day", replacement).frequency, "daily");
  const unknown = parsePreferences("a foggy morning", replacement);
  assert.equal(unknown.recognized, false);
  assert.deepEqual(unknown.interests, replacement.interests);
  assert.equal(unknown.frequency, "monthly");
});

test("ranking uses source evidence and excludes unrelated, malformed and expired occurrences", () => {
  const fields = {
    tags: ["Research"],
    topicWeights: { Research: 3 },
    topicEvidence: { Research: "seminar" },
  };
  const listings = [
    event("Completed program", "2027-01-31T08:00:00-08:00", {
      ...fields,
      end: morning,
    }),
    event("Ongoing program", "2027-01-31T08:30:00-08:00", {
      ...fields,
      end: "2027-01-31T10:00:00-08:00",
    }),
    event("Unrelated program", morning),
    event("Date to be confirmed", "not a date", fields),
    event("Reading circle", "2027-01-31T10:30:00-08:00", {
      tags: ["Research"],
    }),
    event("Journal club", "2027-01-31T11:00:00-08:00", fields),
    event("Journal club", "2027-02-01T11:00:00-08:00", fields),
  ];
  const ranked = rankEvents(listings, { interests: ["Research"] }, morning);
  assert.deepEqual(
    ranked.map((e) => e.title),
    ["Ongoing program", "Journal club", "Reading circle"],
  );
  assert.equal(ranked[1].start, "2027-01-31T11:00:00-08:00");
  assert.match(ranked[0].reason, /seminar/);
});

test("browsing orders by local day, then strong source evidence, then timed programs", () => {
  const later = "2027-01-31T18:00:00-08:00";
  const strong = { topicWeights: { Research: 2 } };
  const allDay = { ...strong, allDay: true, end: "2027-02-01T00:00:00-08:00" };
  const listings = [
    event("Tomorrow's lecture", "2027-02-01T08:00:00-08:00", strong),
    event("Facility access", morning, { topicWeights: { Research: 1 } }),
    event("Gallery exhibition", "2027-01-31T00:00:00-08:00", allDay),
    event("Evening lecture", later, strong),
  ];
  assert.deepEqual(
    rankEvents(listings, {}, morning).map((e) => e.title),
    [
      "Evening lecture",
      "Gallery exhibition",
      "Facility access",
      "Tomorrow's lecture",
    ],
  );
});

test("calendar links preserve all-day boundaries and allocate one hour when a timed end is missing", () => {
  assert.deepEqual(
    calendarRange({ start: "2026-11-01T00:00:00-07:00", allDay: true }),
    ["20261101", "20261102"],
  );
  assert.deepEqual(
    calendarRange({ start: "2026-12-31", end: "2027-01-02", allDay: true }),
    ["20261231", "20270102"],
  );
  const listing = event("Drafting & Design", morning);
  const url = new URL(calendarUrl(listing));
  assert.equal(
    url.searchParams.get("dates"),
    "20270131T170000Z/20270131T180000Z",
  );
  assert.equal(url.searchParams.get("text"), listing.title);
});

test("email editions remain stable within a period and roll over at Pacific midnight", async (t) => {
  // January 31, 2027 is a Sunday. At the next Berkeley midnight the
  // day, Monday-based week and calendar month all change together.
  const directory = await mkdtemp(join(tmpdir(), "berkeley-bulletin-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "fixture.json");
  const out = join(directory, "feeds");
  const script = fileURLToPath(
    new URL("../scripts/mail-feeds.mjs", import.meta.url),
  );
  await writeFile(
    input,
    JSON.stringify({
      events: [event("Fictional forum", "2027-02-02T12:00:00-08:00")],
    }),
  );
  async function publish(now) {
    execFileSync(process.execPath, [
      script,
      "--data",
      input,
      "--out",
      out,
      "--base",
      "https://example.org/",
      "--now",
      now,
    ]);
    return Promise.all(
      ["daily", "weekly", "monthly"].map((frequency) =>
        readFile(join(out, frequency, "campus.xml"), "utf8"),
      ),
    );
  }
  const sunday = await publish("2027-02-01T07:00:00Z");
  assert.deepEqual(await publish("2027-02-01T07:59:59Z"), sunday);
  assert.match(sunday[0], /campus\.xml#2027-01-31</);
  assert.match(sunday[1], /campus\.xml#2027-01-25</);
  assert.match(sunday[2], /campus\.xml#2027-01</);
  const monday = await publish("2027-02-01T08:00:00Z");
  assert.match(monday[0], /campus\.xml#2027-02-01</);
  assert.match(monday[1], /campus\.xml#2027-02-01</);
  assert.match(monday[2], /campus\.xml#2027-02</);
});
