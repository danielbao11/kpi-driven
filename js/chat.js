// "Ask the Bulletin": answers plain-language questions about campus events.
// Everything runs on the device with transparent rules. understand() turns a
// message into a structured request; reply() finds and explains matches. A
// language model could later replace understand() without touching the rest.
import {
  INTERESTS,
  audience,
  eventKind,
  isUpcoming,
  parsePreferences,
  rankEvents,
} from "./engine.js";

const LA = "America/Los_Angeles";
const isoDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: LA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const hourOf = new Intl.DateTimeFormat("en-US", {
  timeZone: LA,
  hour: "numeric",
  hourCycle: "h23",
});
const dayName = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  month: "short",
  day: "numeric",
});
const dayKey = (value) => isoDay.format(new Date(value));
function addDays(key, count) {
  const date = new Date(key + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
const weekdayOf = (key) => new Date(key + "T12:00:00Z").getUTCDay();

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// Words that name a kind of event, mapped to eventKind() labels.
const KIND_WORDS = [
  [/\bseminars?\b/, ["Seminar", "Colloquium"]],
  [/\bcolloqui(?:um|a)\b/, ["Colloquium"]],
  [/\b(?:talks?|lectures?|speakers?)\b/, ["Talk", "Lecture", "Seminar", "Colloquium", "Book talk", "Panel"]],
  [/\bworkshops?\b/, ["Workshop"]],
  [/\b(?:exhibits?|exhibitions?|galler(?:y|ies)|museums?)\b/, ["Exhibit"]],
  [/\b(?:concerts?|music|recitals?)\b/, ["Concert"]],
  [/\b(?:films?|movies?|screenings?)\b/, ["Film"]],
  [/\b(?:games?|sports?)\b/, ["Game"]],
  [/\binfo(?:rmation)? sessions?\b/, ["Info session"]],
  [/\boffice hours\b/, ["Office hours"]],
  [/\b(?:book talks?|book clubs?|readings?)\b/, ["Book talk", "Book club"]],
  [/\b(?:meetups?|socials?|networking|mixers?)\b/, ["Meetup"]],
  [/\b(?:panels?)\b/, ["Panel"]],
  [/\b(?:tours?|walks?|hikes?)\b/, ["Tour"]],
  [/\b(?:performances?|shows?|theat(?:er|re)|dance)\b/, ["Performance", "Concert"]],
  [/\b(?:gym|fitness|yoga|swim|climbing)\b/, ["Fitness"]],
];

const STOPWORDS = new Set(
  `a an the and or but of to in on at for from with about near by into is are was be am
  i im i'm me my we us our you your it its this that these those there here what whats what's
  which who where when how any anything some something stuff things thing event events happening
  going go show find tell give get see look looking want would like love interested into
  please can could do does did will just also only more other else again then now
  campus berkeley cal uc around up out over all every lot lots good cool fun best top
  free food pizza snacks snack eat eating lunch dinner breakfast coffee provided
  today tonight tomorrow weekend week next this coming morning afternoon evening night
  online virtual zoom remote person in-person day days time times new hey hi hello`
    .split(/\s+/)
    .filter(Boolean),
);

// Turn one message into a request, filling gaps from the conversation so far.
export function understand(message, previous = {}, now = new Date()) {
  const text = String(message || "").toLowerCase().replace(/[’]/g, "'").trim();
  const today = dayKey(now);
  const request = { ...previous, page: 0 };

  if (/^(?:hi|hey|hello|yo|help|what can you do|how does this work)\b[\s!?.]*$/.test(text))
    return { intent: "help", request: previous };
  if (/\b(?:start over|reset|new search|clear)\b/.test(text)) return { intent: "reset", request: {} };
  if (/^(?:more|show more|next|keep going|what else|any more|anything else)\b/.test(text))
    return { intent: "more", request: { ...previous, page: (previous.page || 0) + 1 } };

  // Setting up the email edition.
  if (/\b(?:email|newsletter|subscribe|sign me up|send me|set my (?:topics|interests))\b/.test(text)) {
    return { intent: "preferences", request: previous };
  }

  // "what about…", "only…" and similar keep the conversation's subject and
  // filters. "Anything…" or "what's on…" asks about everything.
  const everything = /\b(?:anything|everything|what'?s on|whats on|what'?s happening|what is happening|what is on)\b/.test(text);
  const refine = /^(?:only|just)\b/.test(text);
  let followUp = !everything && /^(?:what about|how about|and|also|only|just|any|what if|instead|ok|okay)\b/.test(text);
  const fresh = {};

  // When.
  let when = null;
  if (/\btonight\b/.test(text)) {
    when = { from: today, to: today, label: "tonight" };
    fresh.part = "evening";
  } else if (/\btoday\b/.test(text)) when = { from: today, to: today, label: "today" };
  else if (/\btomorrow\b/.test(text)) when = { from: addDays(today, 1), to: addDays(today, 1), label: "tomorrow" };
  else if (/\bnext week\b/.test(text)) {
    const monday = addDays(today, ((8 - weekdayOf(today)) % 7) || 7);
    when = { from: monday, to: addDays(monday, 6), label: "next week" };
  } else if (/\bweekend\b/.test(text)) {
    const day = weekdayOf(today);
    const saturday = day === 6 ? today : day === 0 ? addDays(today, -1) : addDays(today, 6 - day);
    when = { from: day === 0 ? today : saturday, to: addDays(saturday, 1), label: "this weekend" };
  } else if (/\b(?:this week|week)\b/.test(text))
    when = { from: today, to: addDays(today, (7 - weekdayOf(today)) % 7), label: "this week" };
  else {
    const named = WEEKDAYS.findIndex((name) => new RegExp(`\\b${name.slice(0, 3)}(?:${name.slice(3)})?\\b`).test(text));
    const dated = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})\b/);
    if (dated) {
      const month = MONTHS.indexOf(dated[1]) + 1;
      let year = Number(today.slice(0, 4));
      const key = (y) => `${y}-${String(month).padStart(2, "0")}-${dated[2].padStart(2, "0")}`;
      if (key(year) < today) year += 1;
      when = { from: key(year), to: key(year), label: dayName.format(new Date(key(year) + "T12:00:00Z")) };
    } else if (named >= 0) {
      const key = addDays(today, (named - weekdayOf(today) + 7) % 7);
      when = { from: key, to: key, label: dayName.format(new Date(key + "T12:00:00Z")) };
    }
  }
  if (when) fresh.when = when;

  // Part of the day.
  if (!fresh.part) {
    if (/\bmorning\b/.test(text)) fresh.part = "morning";
    else if (/\bafternoon\b/.test(text)) fresh.part = "afternoon";
    else if (/\b(?:evening|night)\b/.test(text)) fresh.part = "evening";
  }

  // Free food and format.
  const food = /\b(?:free food|food|pizza|snacks?|eat|free lunch|lunch provided|refreshments|boba|coffee)\b/.test(text);
  if (food) fresh.food = true;
  if (/\b(?:online|virtual|zoom|remote)\b/.test(text)) fresh.online = true;
  if (/\bin[- ]person\b/.test(text)) fresh.online = false;

  // Subject: topics, kinds and remaining keywords. Words that name a kind of
  // event ("concerts", "seminars") set the kind only, not a topic as well.
  const kinds = KIND_WORDS.filter(([pattern]) => pattern.test(text)).flatMap(([, labels]) => labels);
  const withoutKinds = KIND_WORDS.reduce(
    (rest, [pattern]) => rest.replace(new RegExp(pattern.source, "g"), " "),
    text,
  );
  const mentioned = parsePreferences(withoutKinds).mentioned.filter((topic) => topic !== "Free food");
  const consumed = new RegExp(
    [
      ...KIND_WORDS.map(([pattern]) => pattern.source),
      "\\b(?:ai|ml|tech|technology|research|careers?|jobs?|internships?|startups?|entrepreneurship|founders?|arts?|culture|workshops?)\\b",
      "\\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\\b",
      "\\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? \\d{1,2}\\b",
    ].join("|"),
    "g",
  );
  const keywords = text
    .replace(consumed, " ")
    .split(/[^a-z0-9&+#'-]+/)
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter((word) => word.length > 2 && !STOPWORDS.has(word));

  const hasSubject = mentioned.length || kinds.length || keywords.length;
  // A short message with only a time or filter ("tomorrow?", "free food")
  // refines the previous question; anything longer starts a new one.
  if (!hasSubject && !everything && text.split(/\s+/).length <= 2) followUp = true;
  if (refine && hasSubject) {
    request.topics = [...new Set([...(previous.topics || []), ...mentioned])];
    request.kinds = kinds.length ? [...new Set(kinds)] : previous.kinds || [];
    request.keywords = [...new Set([...(previous.keywords || []), ...keywords])];
  } else if (hasSubject || !followUp) {
    request.topics = mentioned;
    request.kinds = [...new Set(kinds)];
    request.keywords = keywords;
  }
  if (!followUp && !food) delete request.food;
  if (!followUp && !when) delete request.when;
  if (!followUp && !fresh.part) delete request.part;
  if (!followUp && fresh.online === undefined) delete request.online;
  Object.assign(request, fresh);
  return { intent: "search", request };
}

// "robotics" also finds "robot", "workshops" finds "workshop".
const stem = (word) => (word.length > 5 ? word.replace(/(?:ics|ies|es|s|ing)$/, "") : word.replace(/s$/, ""));
function matches(event, request) {
  const reasons = [];
  if (request.topics?.length) {
    const hit = request.topics.filter((topic) => event.tags?.includes(topic));
    if (!hit.length) return null;
    reasons.push(hit.join(", "));
  }
  if (request.kinds?.length) {
    const kind = eventKind(event);
    if (!request.kinds.includes(kind)) return null;
    reasons.push(kind.toLowerCase());
  }
  if (request.keywords?.length) {
    const haystack = [event.title, event.description, event.location, event.organizer]
      .join(" ")
      .toLowerCase();
    const found = request.keywords.filter((word) => haystack.includes(stem(word)));
    if (found.length < Math.min(request.keywords.length, 2)) return null;
    reasons.push("mentions “" + found.join("”, “") + "”");
  }
  if (request.food) {
    if (!event.tags?.includes("Free food")) return null;
    reasons.push((event.topicEvidence?.["Free food"] || "free food").toLowerCase());
  }
  if (request.online !== undefined) {
    const online = /\b(?:online|virtual|zoom)\b/i.test(event.location || "");
    if (online !== request.online) return null;
    reasons.push(online ? "online" : "in person");
  }
  if (request.when) {
    const start = dayKey(event.start);
    const end = event.end ? dayKey(Date.parse(event.end) - 1) : start;
    if (start > request.when.to || end < request.when.from) return null;
  }
  if (request.part && !event.allDay) {
    const hour = Number(hourOf.format(new Date(event.start)));
    const ok =
      request.part === "morning" ? hour < 12 : request.part === "afternoon" ? hour >= 12 && hour < 17 : hour >= 17;
    if (!ok) return null;
  } else if (request.part && event.allDay) return null;
  return reasons;
}

// Exam slots and gym or building hours only appear when asked for.
const routine = (event) =>
  /^(?:exam|final exam|physed)\b/i.test(event.title || "") || eventKind(event) === "Fitness";
function search(events, request, now, includeRestricted) {
  const upcoming = rankEvents(events, {}, now).filter(
    (event) =>
      (includeRestricted || !audience(event)) &&
      (!routine(event) || request.kinds?.includes("Fitness")),
  );
  const found = [];
  for (const event of upcoming) {
    const reasons = matches(event, request);
    if (reasons) found.push({ event, why: reasons });
  }
  // Answers read in time order, with all-day listings after timed ones.
  return found.sort(
    (a, b) =>
      dayKey(a.event.start).localeCompare(dayKey(b.event.start)) ||
      Number(a.event.allDay) - Number(b.event.allDay) ||
      Date.parse(a.event.start) - Date.parse(b.event.start),
  );
}

function describe(request) {
  const subject =
    [
      request.topics?.join(" & "),
      request.kinds?.length ? kindNoun(request.kinds[0]) : "",
      request.keywords?.length ? "“" + request.keywords.join(" ") + "”" : "",
    ]
      .filter(Boolean)
      .join(" ") || "events";
  const bits = [
    request.food ? "with free food" : "",
    request.online === true ? "online" : request.online === false ? "in person" : "",
    request.when?.label || "",
    request.part && request.when?.label !== "tonight" ? "in the " + request.part : "",
  ].filter(Boolean);
  return [subject, ...bits].join(" ");
}
function kindNoun(kind) {
  const plural = { "Office hours": "office hours", "Info session": "info sessions", Fitness: "fitness sessions" };
  return plural[kind] || kind.toLowerCase() + "s";
}

const PAGE = 5;
// Answer a message. Returns text, matching events with reasons, suggested
// follow-ups, the updated conversation state and, for email requests, the
// preferences to offer saving.
export function reply(message, state = {}, { events = [], now = new Date(), profile = {}, includeRestricted = false } = {}) {
  const { intent, request } = understand(message, state.request || {}, now);
  // "for me" and "my topics" mean the topics the student saved.
  if (intent === "search" && /\b(?:for me|my (?:topics|interests))\b/i.test(message) && profile.interests?.length)
    request.topics = [...profile.interests];

  if (intent === "help")
    return {
      text: "Ask me about anything on campus. I’ll find matching events and say why each one fits.",
      chips: ["Free food this week", "AI talks tomorrow", "Concerts this weekend", "Email me weekly about startups"],
      state: { request },
    };
  if (intent === "reset")
    return { text: "Okay, starting fresh. What are you looking for?", chips: ["What’s on today?", "Free food this week"], state: {} };
  if (intent === "preferences") {
    const parsed = parsePreferences(message, profile);
    if (!parsed.recognized)
      return {
        text: "I can set up your email. Tell me topics and how often, like “email me weekly about AI and careers”.",
        chips: ["Email me weekly about AI and careers"],
        state: { request },
      };
    const topics = parsed.interests.length ? parsed.interests.join(", ") : "all campus topics";
    return {
      text: `Got it: a ${parsed.frequency} email about ${topics}. Save these as your topics?`,
      preferences: { interests: parsed.interests, frequency: parsed.frequency },
      chips: [],
      state: {},
    };
  }
  if (intent === "more" && !Object.keys(request).some((key) => key !== "page"))
    return { text: "More of what? Try “AI talks this week”.", chips: ["AI talks this week"], state: {} };

  let effective = { ...request };
  let found = search(events, effective, now, includeRestricted);
  // Nothing found: loosen the request one step at a time and say how.
  const loosened = [];
  for (const [field, note] of [
    ["part", (r) => `any time of day`],
    ["when", (r) => `any day, not just ${r.when.label}`],
    ["online", () => "in person or online"],
    ["kinds", () => "any kind of event"],
    ["keywords", (r) => (r.topics?.length ? `${r.topics.join(" & ")} events in general` : "")],
  ]) {
    if (found.length || effective[field] === undefined || (Array.isArray(effective[field]) && !effective[field].length)) continue;
    // Dropping the keywords only makes sense when a topic is left to search.
    if (field === "keywords" && !effective.topics?.length) continue;
    loosened.push(note(effective));
    effective = { ...effective, [field]: Array.isArray(effective[field]) ? [] : undefined };
    found = search(events, effective, now, includeRestricted);
  }

  const asked = describe(request);
  if (!found.length)
    return {
      text: `I couldn’t find any ${asked} on the calendar right now. Try a broader topic or another day.`,
      chips: ["What’s on this week?", "Free food this week", "Start over"],
      state: { request },
    };

  const page = request.page || 0;
  const shown = found.slice(page * PAGE, page * PAGE + PAGE);
  if (!shown.length)
    return { text: "That’s everything I found.", chips: ["Start over"], state: { request } };
  const intro = loosened.length
    ? `Nothing matched ${asked} exactly, so I looked at ${loosened.join(" and ")}. Here’s what I found:`
    : page
      ? `More ${asked}:`
      : `${found.length === 1 ? "One match" : found.length + " matches"} for ${asked}${found.length > PAGE ? ", soonest first" : ""}:`;
  const left = found.length - (page * PAGE + shown.length);
  const chips = [];
  if (left > 0) chips.push(`More (${left} left)`);
  // Only suggest follow-ups that would find something.
  const finds = (chip) => {
    const next = understand(chip, request, now).request;
    return search(events, next, now, includeRestricted).length > 0;
  };
  for (const chip of [
    !request.food && "Only free food",
    !request.when && "Just this weekend",
    request.when && request.when.label !== "tomorrow" && "What about tomorrow?",
    request.when?.label !== "next week" && "What about next week?",
  ])
    if (chip && chips.length < 3 && finds(chip)) chips.push(chip);
  return {
    text: intro,
    events: shown.map(({ event, why }) => ({ event, why: why.length ? "Matches: " + why.join(" · ") : "" })),
    chips,
    state: { request },
  };
}

export const CHAT_EXAMPLES = [
  "Free food this week",
  "AI talks tomorrow",
  "Anything tonight?",
  "Concerts this weekend",
];
export { INTERESTS };
