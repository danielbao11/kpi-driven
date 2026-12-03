import assert from "node:assert/strict";
import test from "node:test";
import { reply, understand } from "../js/chat.js";

// Wednesday, Dec 2, 2026 at 11 AM in Berkeley.
const now = new Date("2026-12-02T19:00:00Z");
const event = (title, start, fields = {}) => ({
  id: title,
  title,
  start,
  end: new Date(Date.parse(start) + 3600000).toISOString(),
  allDay: false,
  location: "Soda Hall",
  description: "",
  tags: [],
  ...fields,
});
const events = [
  event("Robotics Seminar: Legged robots", "2026-12-03T16:00:00-08:00", {
    tags: ["AI & technology", "Research"],
  }),
  event("Startup Founders Panel", "2026-12-02T18:00:00-08:00", {
    tags: ["Entrepreneurship", "Free food"],
    topicEvidence: { "Free food": "Pizza provided" },
  }),
  event("Wind Ensemble Concert", "2026-12-05T19:30:00-08:00", { tags: ["Arts & culture"] }),
  event("Climate Policy Talk", "2026-12-09T12:00:00-08:00", {
    description: "A talk on climate adaptation.",
  }),
  event("Dissertation Talk: Robot Learning", "2026-12-03T11:00:00-08:00", {
    tags: ["AI & technology"],
  }),
  event("Open Rec Basketball", "2026-12-02T19:00:00-08:00"),
];
const ask = (message, state = {}) =>
  reply(message, state, { events, now, profile: { interests: [], frequency: "weekly" } });
const titles = (answer) => (answer.events || []).map((item) => item.event.title);

test("questions find matching events and explain each one", () => {
  const food = ask("free food tonight?");
  assert.deepEqual(titles(food), ["Startup Founders Panel"]);
  assert.equal(food.events[0].why, "Matches: pizza provided");
  assert.deepEqual(titles(ask("any concerts this weekend")), ["Wind Ensemble Concert"]);
  assert.deepEqual(titles(ask("robotics seminars tomorrow")), ["Robotics Seminar: Legged robots"]);
  assert.match(ask("robotics seminars tomorrow").events[0].why, /AI & technology/);
});

test("follow-ups keep the subject while new questions start fresh", () => {
  const first = ask("AI events this week");
  assert.deepEqual(titles(first), ["Robotics Seminar: Legged robots"]);
  const tomorrow = ask("what about tomorrow?", first.state);
  assert.deepEqual(titles(tomorrow), ["Robotics Seminar: Legged robots"]);
  const fresh = ask("climate talks", tomorrow.state);
  assert.deepEqual(titles(fresh), ["Climate Policy Talk"]);
  assert.equal(fresh.state.request.when, undefined);
  assert.deepEqual(titles(ask("anything tonight?", fresh.state)), ["Startup Founders Panel"]);
});

test("no exact match loosens the request and says how", () => {
  const answer = ask("concerts tomorrow");
  assert.match(answer.text, /any day, not just tomorrow/);
  assert.deepEqual(titles(answer), ["Wind Ensemble Concert"]);
  const none = ask("chess tournament");
  assert.equal(none.events, undefined);
  assert.match(none.text, /couldn’t find/);
});

test("grad-only events, exams and gym hours stay out unless asked for", () => {
  assert.ok(!titles(ask("AI events")).includes("Dissertation Talk: Robot Learning"));
  assert.ok(!titles(ask("anything today")).includes("Open Rec Basketball"));
  const gym = ask("gym today");
  assert.deepEqual(titles(gym), ["Open Rec Basketball"]);
});

test("email requests become preferences to save", () => {
  const answer = ask("email me weekly about startups and careers");
  assert.deepEqual(answer.preferences, {
    interests: ["Careers", "Entrepreneurship"],
    frequency: "weekly",
  });
  assert.equal(ask("hi").chips.length > 0, true);
  assert.equal(understand("start over").intent, "reset");
});

test("suggested follow-ups always find something, and “for me” uses saved topics", () => {
  for (const message of ["AI events this week", "concerts this weekend", "anything tonight"]) {
    const answer = ask(message);
    for (const chip of answer.chips.filter((chip) => !/^More/.test(chip)))
      assert.ok(ask(chip, answer.state).events?.length, `${message} → ${chip}`);
  }
  const mine = reply("what’s on this week for me?", {}, {
    events,
    now,
    profile: { interests: ["Entrepreneurship"], frequency: "weekly" },
  });
  assert.deepEqual(titles(mine), ["Startup Founders Panel"]);
});

test("a full new question after a search or email setup starts fresh", () => {
  const ai = ask("AI events this week");
  const food = ask("free food this week", ai.state);
  assert.deepEqual(titles(food), ["Startup Founders Panel"]);
  const email = ask("email me weekly about careers", ai.state);
  assert.deepEqual(email.state, {});
  assert.deepEqual(titles(ask("concerts this weekend", email.state)), ["Wind Ensemble Concert"]);
});
