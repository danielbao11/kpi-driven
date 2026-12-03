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
  displayLocation,
  isUpcoming,
  parsePreferences,
  pickEdition,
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

test("negative delivery requests do not activate excluded topics or cadences", () => {
  const existing = {
    interests: ["Workshops", "Research"],
    frequency: "monthly",
  };
  const requested = parsePreferences(
    "Send weekly, not daily. Don't send me workshop events, but include research.",
    existing,
  );
  assert.deepEqual(requested.interests, ["Research"]);
  assert.equal(requested.frequency, "weekly");
  assert.deepEqual(
    parsePreferences("weekly, not daily for research workshops").interests,
    ["Research", "Workshops"],
  );
  assert.equal(
    parsePreferences("weekly instead of daily", existing).frequency,
    "weekly",
  );
  assert.equal(
    parsePreferences("not daily or weekly", existing).frequency,
    "monthly",
  );
  assert.equal(
    parsePreferences("no workshops, send daily", existing).frequency,
    "daily",
  );
});

test("exclusion phrasing removes topics and hedges do not", () => {
  const existing = { interests: ["Careers", "Workshops"], frequency: "weekly" };
  assert.deepEqual(
    parsePreferences("Everything but workshops", existing).interests,
    ["Careers"],
  );
  assert.deepEqual(
    parsePreferences("Art and music, nothing about careers", existing)
      .interests,
    ["Arts & culture", "Workshops"],
  );
  assert.deepEqual(
    parsePreferences("No more careers, add research", existing).interests,
    ["Research", "Workshops"],
  );
  assert.deepEqual(
    parsePreferences("Not sure, maybe AI", existing).interests,
    ["AI & technology", "Careers", "Workshops"],
  );
});

test("an event ends at the precise exclusive end time; an unknown-duration event is current at its start", () => {
  const ongoing = event("Sample session", morning, {
    end: "2027-01-31T10:00:00-08:00",
  });
  assert.equal(isUpcoming(ongoing, "2027-01-31T09:59:59.999-08:00"), true);
  assert.equal(isUpcoming(ongoing, ongoing.end), false);
  const noEnd = event("Sample talk", morning);
  assert.equal(isUpcoming(noEnd, morning), true);
  assert.equal(isUpcoming(noEnd, Date.parse(morning) + 1), false);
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
    ["Ongoing program", "Reading circle", "Journal club"],
  );
  // Only the nearest occurrence of the repeated journal club is listed.
  assert.equal(
    ranked.find((e) => e.title === "Journal club").start,
    "2027-01-31T11:00:00-08:00",
  );
  assert.match(ranked[0].reason, /seminar/);
});

test("a cross-listed long talk appears once while parallel sessions, rooms, and times remain distinct", () => {
  const title =
    "Rowan Example | Measuring the Flow of Water Through Porous Stone";
  const listing = {
    end: "2027-01-31T10:00:00-08:00",
    location: "Example Hall (123 Example Road), Room 201",
    tags: ["Research"],
    topicWeights: { Research: 1 },
  };
  const original = event(title, morning, { ...listing, id: "original" });
  const better = event(
    "Campus Colloquium: Rowan Example, “Measuring the Flow of Water Through Porous Stone”",
    morning,
    {
      ...listing,
      id: "cross-post",
      location:
        "Room 201 Example Hall, 123 Example Road, Berkeley, CA 94704, USA",
      topicWeights: { Research: 3 },
    },
  );
  const events = [
    original,
    better,
    {
      ...original,
      id: "different-room",
      location: "Example Hall (123 Example Road), Room 202",
    },
    {
      ...original,
      id: "different-building",
      location: "Another Hall (124 Example Road), Room 201",
    },
    {
      ...original,
      id: "different-time",
      title: "Evening Series: " + title,
      start: "2027-01-31T09:15:00-08:00",
    },
    { ...original, id: "parallel", title: title + " Session B" },
  ];
  const picks = rankEvents(events, { interests: ["Research"] }, morning);
  assert.deepEqual(picks.map((e) => e.id).sort(), [
    "cross-post",
    "different-building",
    "different-room",
    "different-time",
    "parallel",
  ]);
  assert.equal(events.length, 6);
  assert.equal(events[0].id, "original");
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

test("placeholder venues point to the official listing while real venues are kept", () => {
  for (const location of [
    "Other Campus Location (see event description)",
    "Please register to receive the campus location",
    "TBA",
  ])
    assert.equal(displayLocation({ location }), "See event listing");
  assert.equal(displayLocation({ location: "Soda Hall" }), "Soda Hall");
  assert.equal(
    displayLocation({
      location:
        "Room 1102 Berkeley Way West, 2121 Berkeley Way, Berkeley, CA 94704, USA",
    }),
    "Room 1102 Berkeley Way West, 2121 Berkeley Way",
  );
  assert.equal(
    displayLocation({ location: "2121 Allston Way, Berkeley, CA 94720" }),
    "2121 Allston Way",
  );
  assert.equal(displayLocation({ location: "Berkeley Way West" }), "Berkeley Way West");
  assert.equal(
    displayLocation({ location: "210 South Hall and online" }),
    "210 South Hall and online",
  );
});

test("For you lists matches in time order and editions keep their strongest picks in date order", () => {
  const strong = { tags: ["Research", "Careers"], topicWeights: { Research: 3, Careers: 3 } };
  const weak = { tags: ["Research"], topicWeights: { Research: 1 } };
  const listings = [
    event("Strong next week", "2027-02-07T12:00:00-08:00", strong),
    event("Weak today", "2027-01-31T12:00:00-08:00", weak),
    event("Strong today", "2027-01-31T15:00:00-08:00", strong),
    event("Weak tomorrow", "2027-02-01T12:00:00-08:00", weak),
  ];
  const profile = { interests: ["Research", "Careers"] };
  assert.deepEqual(
    rankEvents(listings, profile, morning).map((e) => e.title),
    ["Weak today", "Strong today", "Weak tomorrow", "Strong next week"],
  );
  assert.deepEqual(
    pickEdition(listings, profile, morning, 2).map((e) => e.title),
    ["Strong today", "Strong next week"],
  );
});

test("an all-topics edition features distinct programs over repeating schedules", () => {
  const titled = { tags: ["Research"], topicWeights: { Research: 3 } };
  const listings = [
    event("Building Hours", "2027-01-31T07:00:00-08:00", { end: "2027-01-31T22:00:00-08:00" }),
    ...Array.from({ length: 12 }, (_, i) =>
      event("Building Hours", `2027-02-${String(i + 1).padStart(2, "0")}T07:00:00-08:00`),
    ),
    event("Staff training", "2027-01-31T10:00:00-08:00", { tags: ["Workshops"], topicWeights: { Workshops: 1 } }),
    event("Keynote lecture", "2027-02-05T16:00:00-08:00", titled),
    event("Panel on careers", "2027-02-02T12:00:00-08:00", { tags: ["Careers"], topicWeights: { Careers: 3 } }),
  ];
  assert.deepEqual(
    pickEdition(listings, {}, morning, 5).map((e) => e.title),
    ["Panel on careers", "Keynote lecture"],
  );
});

test("brief descriptions keep one or two readable sentences", async () => {
  const { briefDescription } = await import("../js/engine.js");
  const brief = (description, title = "Campus talk") =>
    briefDescription({ title, description });
  assert.equal(
    brief("RSVP to get the Zoom link. This workshop explains how AI tools affect research. You will practice with real examples. Snacks after."),
    "This workshop explains how AI tools affect research. You will practice with real examples.",
  );
  assert.equal(brief("Abstract:"), "");
  assert.equal(brief(""), "");
  assert.equal(
    brief("Book Talk: An Anticolonial Development", "Book Talk: An Anticolonial Development"),
    "",
  );
  assert.equal(
    brief("We encourage you to join in person, but you can join via zoom: https://berkeley.zoom.us/j/1. The talk covers groundwater recharge in California."),
    "The talk covers groundwater recharge in California.",
  );
  assert.equal(brief("Speaker: Ada Lovelace, UCL For a configuration of \\(\\ell\\) lines we assign signs."), "");
  const long = brief("Students and staff are invited to " + "a very long description of the program ".repeat(10) + "end.");
  assert.ok(long.length <= 220 && long.endsWith("…"));
  assert.equal(
    brief("Abstract: Fluorine NMR is a versatile tool for studying proteins in living cells."),
    "Fluorine NMR is a versatile tool for studying proteins in living cells.",
  );
});

test("brief descriptions skip a restated speaker line and title", async () => {
  const { briefDescription } = await import("../js/engine.js");
  assert.equal(
    briefDescription({
      title: "IPSR Colloquium: Nicole Holliday, “AI as Language Police: Linguistic Surveillance and the Problem of Idealized Speech”",
      description:
        "Nicole Holliday Associate Professor of Linguistics AI as Language Police: Linguistic Surveillance and the Problem of Idealized Speech Linguists take it as axiomatic that speakers vary. This talk asks why.",
    }),
    "Linguists take it as axiomatic that speakers vary.",
  );
});

test("a title that opens the description's sentence is kept", async () => {
  const { briefDescription } = await import("../js/engine.js");
  assert.equal(
    briefDescription({
      title: "Exhibit | Time Capsules: Exploring the Permanent Collection",
      description:
        "In celebrating 15 years, Exploring the Permanent Collection revisits ten earlier exhibitions.",
    }),
    "In celebrating 15 years, Exploring the Permanent Collection revisits ten earlier exhibitions.",
  );
});

test("staff-only and grad-focused events are recognized without catching open ones", async () => {
  const { audience } = await import("../js/engine.js");
  const of = (title, description = "", organizer = "Library") =>
    audience({ title, description, organizer });
  assert.equal(of("BPM 102 People Management", "This workshop is for UC Berkeley Staff."), "staff");
  assert.equal(of("Cost Share", "A specialty workshop.", "Human Resources"), "staff");
  assert.equal(of("BIPOC Support Group", "This virtual space is for faculty and staff to join together."), "staff");
  assert.equal(of("Dissertation Talk: Robot Learning"), "grad");
  assert.equal(of("Job Search Strategies", "Grad students and postdocs may join for one or both sessions."), "grad");
  assert.equal(
    of("Advisory Committee", "Undergraduate and graduate students, staff, faculty, postdoctoral scholars are invited to apply."),
    "",
  );
  assert.equal(of("Intro to Zotero", "Open to students, faculty and staff."), "");
  assert.equal(of("Career fair", "This event is for students looking for internships."), "");
  assert.equal(of("Lecture", "Free and open to the public."), "");
});

test("events get a short kind label from their title or description", async () => {
  const { eventKind } = await import("../js/engine.js");
  const kind = (title, description = "") => eventKind({ title, description });
  assert.equal(kind("Exhibit | Time Capsules: Exploring the Permanent Collection"), "Exhibit");
  assert.equal(kind("Research Librarian Office Hours: Latin America"), "Office hours");
  assert.equal(kind("CTML Seminar Series: Johannes Blom"), "Seminar");
  assert.equal(kind("Dissertation Talk: Robot Learning"), "Dissertation");
  assert.equal(kind("Lunch Poems: Sara Nicholson"), "Poetry");
  assert.equal(kind("House to Haas: Pregame Experience - MBB vs Vanderbilt"), "Game");
  assert.equal(kind("SBIR/STTR Grant Funding", "A webinar on contracts."), "Info session");
  assert.equal(kind("IA BB Practice"), "Team practice");
  assert.equal(kind("Collage Jam!", "Take part in a hands-on collage."), "Workshop");
  assert.equal(kind("Dave Pagliarini: Mining mitochondria"), "Talk");
  assert.equal(kind("UCBRC Book Club - Virtual"), "Book club");
  assert.equal(kind("California Men’s Basketball at Utah"), "Game");
  assert.equal(kind("December Bird Walk"), "Tour");
  assert.equal(kind("Mystery listing"), "");
});
