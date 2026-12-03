// Topic labels are shared by the preference form, the importer and the digest.
const vocabulary = {
  "AI & technology":
    /\b(?:ai|ml|artificial intelligence|machine learning|technology|tech|software|hardware|eecs|engineering|robotics|computer science|coding|data science|computing|backend|frontend)\b/gi,
  Research:
    /\b(?:research(?:ers?)?|labs?|academia|academic talks?|seminars?|colloquia|dissertations?)\b/gi,
  Careers:
    /\b(?:careers?|jobs?|internships?|networking|recruit(?:ing|ment|ers?)|big tech|hiring|professional development)\b/gi,
  Entrepreneurship:
    /\b(?:entrepreneur(?:s|ship|ial)?|start[ -]?ups?|founders?|venture capital|accelerators?|pitch competitions?)\b/gi,
  "Arts & culture":
    /\b(?:arts?|artists?|culture|cultural|music|exhibits?|exhibitions?|museums?|theat(?:er|re)|dance|films?|movies?|poetry|concerts?)\b/gi,
  Workshops:
    /\b(?:workshops?|hands[ -]on|classes|tutorials?|clinics?|training)\b/gi,
  "Free food":
    /\b(?:free (?:food|snacks?|pizza|coffee|meals?|lunch|dinner|breakfast)|food|refreshments|meals?|pizza)\b/gi,
};
export const INTERESTS = Object.freeze(Object.keys(vocabulary));
const LA = "America/Los_Angeles";
const cadence =
  /\b(daily|every day|each day|once a day|weekly|every week|each week|once a week|monthly|every month|each month|once a month)\b/gi;
// A negative verb can govern several topics until the user adds a new clause.
// "Everything but X" excludes X, and hedges such as "not sure" negate nothing.
const negativeVerb = String.raw`(?:don['’]t|do not) (?:want|send|show|include|recommend|add|give|like)(?: me)?|(?:everything|anything|all) but|nothing (?:about|on|related to|for)|none of|no more|no longer|not interested in|not into|without|remove|exclude|avoid|skip|drop|except|no|not(?! sure\b| certain\b)`;
const actions = new RegExp(
  String.raw`\b(${negativeVerb}|add|include|keep|also want|interested in|but|instead add)\b|[.;!?]`,
  "gi",
);
const negative = new RegExp(`^(?:${negativeVerb})$`, "i");

// Apply negation to the frequency phrase itself. A distant negative topic,
// as in "no workshops, send weekly", does not negate the requested cadence.
const negatesCadence =
  /\b(?:not|no|never|instead of|rather than|(?:don['’]t|do not) (?:send|email|deliver)(?: me)?)(?: (?:a|an|the|emails?|digests?|newsletters?|issues?))*\s*$/i;
function requestedCadence(text) {
  let accepted = "";
  const negatedSpans = [];
  let priorEnd = 0;
  let priorNegated = false;
  for (const match of text.matchAll(cadence)) {
    const prefix = text.slice(priorEnd, match.index);
    const negativePrefix = prefix.match(negatesCadence);
    const negated =
      negativePrefix || (priorNegated && /^\s*(?:or|and)\s*$/i.test(prefix));
    if (negativePrefix)
      negatedSpans.push([
        priorEnd + negativePrefix.index,
        match.index + match[0].length,
      ]);
    if (!negated) accepted = match[0].toLowerCase();
    priorEnd = match.index + match[0].length;
    priorNegated = negated;
  }
  return { accepted, negatedSpans };
}

export function parsePreferences(input, existing = {}) {
  const text = String(input || "");
  const current = new Set(
    (existing.interests || []).filter((topic) => INTERESTS.includes(topic)),
  );
  const existingFrequency = ["daily", "weekly", "monthly"].includes(
    existing.frequency,
  )
    ? existing.frequency
    : "weekly";
  const { accepted: lastCadence, negatedSpans } = requestedCadence(text);
  const frequency = !lastCadence
    ? existingFrequency
    : /day|daily/.test(lastCadence)
      ? "daily"
      : /week/.test(lastCadence)
        ? "weekly"
        : "monthly";

  const operations = [...text.matchAll(actions)]
    .filter(
      (match) =>
        !negatedSpans.some(
          ([start, end]) => match.index >= start && match.index < end,
        ),
    )
    .map((match) => ({
      position: match.index,
      action: negative.test(match[0]) ? "remove" : "add",
    }));
  const mentions = Object.entries(vocabulary)
    .flatMap(([topic, pattern]) =>
      [...text.matchAll(pattern)].map((match) => ({
        position: match.index,
        topic,
      })),
    )
    .sort((a, b) => a.position - b.position);
  const replace =
    mentions.length > 0 &&
    /\b(?:only|replace my interests with|switch (?:my )?(?:topics|interests) to)\b/i.test(
      text,
    );
  const selection = new Set(replace ? [] : current);
  let intent = "add";
  let actionIndex = 0;
  for (const mention of mentions) {
    while (
      actionIndex < operations.length &&
      operations[actionIndex].position <= mention.position
    ) {
      intent = operations[actionIndex++].action;
    }
    if (intent === "remove") selection.delete(mention.topic);
    else selection.add(mention.topic);
  }
  const interests = INTERESTS.filter((topic) => selection.has(topic));
  return {
    interests,
    frequency,
    recognized: mentions.length > 0 || Boolean(lastCadence),
    added: interests.filter((topic) => !current.has(topic)),
    removed: [...current].filter((topic) => !selection.has(topic)),
    mentioned: [...new Set(mentions.map((mention) => mention.topic))],
    frequencyDetected: Boolean(lastCadence),
  };
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

export function isUpcoming(event, now = new Date()) {
  const moment = typeof now === "number" ? now : new Date(now).getTime();
  const start = Date.parse(event.start);
  const end = event.end ? Date.parse(event.end) : start;
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    (event.end ? end > moment : start >= moment)
  );
}

function normalizedWords(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Different campus calendars may move the room to the other end of the
// address or append the city. Keep every building, street and room identifier.
function crossListingSlot(event) {
  if (event.allDay || !event.end) return null;
  let venue = normalizedWords(event.location)
    .replace(/(?:^| )berkeley ca(?:lifornia)?(?: \d{5})?(?: usa)?$/, "")
    .trim();
  const room = venue.match(/\b(?:room|rm|suite) (\d+[a-z]?)\b/);
  if (room) venue = venue.replace(room[0], "").replace(/ +/g, " ").trim();
  if (
    !venue ||
    /^(?:online|virtual|zoom|tba|tbd|see event listing)$/.test(venue)
  )
    return null;
  return [
    Date.parse(event.start),
    Date.parse(event.end),
    venue,
    room?.[1] || "",
  ].join("|");
}

function sameTalkTitle(first, second) {
  const [shorter, longer] =
    first.length <= second.length ? [first, second] : [second, first];
  const words = shorter.split(" ").length;
  // A short series label before a distinctive full talk title is common.
  // Extra text after the title could instead identify a separate session.
  return (
    shorter.length >= 38 &&
    words >= 7 &&
    longer.split(" ").length - words <= 6 &&
    (longer === shorter || longer.endsWith(" " + shorter))
  );
}

export function areCrossListed(first, second) {
  const slot = crossListingSlot(first);
  return Boolean(
    slot &&
      slot === crossListingSlot(second) &&
      sameTalkTitle(normalizedWords(first.title), normalizedWords(second.title)),
  );
}

export function rankEvents(events, profile = {}, now = new Date()) {
  const interests = new Set(
    (profile.interests || []).filter((topic) => INTERESTS.includes(topic)),
  );
  const moment = new Date(now).getTime();
  if (!Number.isFinite(moment))
    throw new TypeError("Expected a valid reference date");
  const candidates = [];
  for (const event of events) {
    if (!isUpcoming(event, moment)) continue;
    const matchedInterests = (event.tags || []).filter((topic) =>
      interests.has(topic),
    );
    if (interests.size && !matchedInterests.length) continue;
    const evidence = matchedInterests.reduce(
      (total, topic) => total + (event.topicWeights?.[topic] || 1),
      0,
    );
    const score = matchedInterests.length * 10 + evidence;
    const terms = matchedInterests
      .map((topic) => event.topicEvidence?.[topic])
      .filter(Boolean);
    let reason = "Listed on the UC Berkeley campus calendar.";
    if (terms.length) {
      reason =
        "Mentions " +
        list.format(terms.slice(0, 2).map((term) => "“" + term + "”"));
    } else if (score) {
      reason =
        "Matches your interest in " +
        list.format(
          matchedInterests.map((tag) =>
            tag === "AI & technology" ? tag : tag.toLowerCase(),
          ),
        ) +
        ".";
    }
    candidates.push({ ...event, matchedInterests, score, reason });
  }
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      Date.parse(a.start) - Date.parse(b.start) ||
      a.title.localeCompare(b.title),
  );
  // Cross-listings are merged by the importer. Show only the nearest relevant
  // occurrence of recurring events so a single exhibit cannot fill an issue.
  const seen = new Set();
  const titlesBySlot = new Map();
  const unique = candidates.filter((event) => {
    const key =
      event.title.trim().toLowerCase() +
      "|" +
      (event.location || "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    const slot = crossListingSlot(event);
    if (slot) {
      const titles = titlesBySlot.get(slot) || [];
      const title = normalizedWords(event.title);
      if (titles.some((previous) => sameTalkTitle(previous, title)))
        return false;
      titles.push(title);
      titlesBySlot.set(slot, titles);
    }
    return true;
  });
  if (interests.size) {
    // The score order above decides which cross-listing survives. Present
    // matches in time order, as the board's time column reads.
    return unique.sort(
      (a, b) =>
        Date.parse(a.start) - Date.parse(b.start) ||
        b.score - a.score ||
        a.title.localeCompare(b.title),
    );
  }

  // For the general board, list public programs before routine facility hours.
  // A topic in a title or official category carries more weight than a mention in the body.
  const programPriority = (event) =>
    Math.max(0, ...Object.values(event.topicWeights || {})) >= 2 ? 0 : 1;
  return unique.sort(
    (a, b) =>
      a.start.slice(0, 10).localeCompare(b.start.slice(0, 10)) ||
      programPriority(a) - programPriority(b) ||
      Number(a.allDay) - Number(b.allDay) ||
      Date.parse(a.start) - Date.parse(b.start) ||
      a.title.localeCompare(b.title),
  );
}

// A one or two word label for what kind of event a listing is, shown before
// its title. The title is checked first, then the opening of the description.
const kinds = [
  ["Dissertation", /\b(?:dissertation|thesis defense|qualifying exam)\b/i],
  ["Exhibit", /\b(?:exhibit(?:ion)?s?|installation)\b/i],
  ["Office hours", /\boffice hours\b/i],
  ["Info session", /\binfo(?:rmation(?:al)?)? sessions?\b|\bwebinar\b/i],
  ["Workshop", /\b(?:workshops?|bootcamp|hands[ -]on|training)\b/i],
  ["Book talk", /\b(?:book (?:talk|chat|launch|reading)|author talk)\b/i],
  ["Book club", /\bbook club\b/i],
  ["Seminar", /\bseminars?\b/i],
  ["Colloquium", /\bcolloqui(?:um|a)\b/i],
  ["Lecture", /\b(?:lectures?|keynote)\b/i],
  ["Panel", /\b(?:panel|roundtable|town hall)\b/i],
  ["Conference", /\b(?:conference|symposium|summit|forum|institute \d|annual .* institute)\b/i],
  ["Support group", /\bsupport group\b/i],
  ["Concert", /\b(?:concert|recital|gamelan|choir|orchestra|ensemble|jazz)\b/i],
  ["Performance", /\b(?:performance|theat(?:er|re)|dance|opera|comedy|improv)\b/i],
  ["Film", /\b(?:film|screening|movie|cinema)\b/i],
  ["Poetry", /\b(?:poems?|poetry)\b/i],
  ["Game", /\bvs\.?\s|\b(?:basketball|football|volleyball|soccer|baseball|softball|water polo|tennis|rugby)\b.*\bat [A-Z]|\b(?:basketball|football|volleyball|soccer|baseball|softball|water polo) (?:game|match)\b/i],
  ["Team practice", /\b(?:IA|team) [A-Z]{2,3} [Pp]ractice\b/],
  ["Fitness", /\b(?:open rec|lap swim|yoga|fitness|climbing|physed|building hours)\b/i],
  ["Tour", /\b(?:tours?|bird walk|nature walk|hike)\b/i],
  ["Deadline", /\b(?:deadline|applications? (?:open|due))\b/i],
  ["Fair", /\b(?:career fair|job fair|fair|expo)\b/i],
  ["Meetup", /\b(?:meetup|meet-up|social|mixer|networking|happy hour|gathering|study hall|kaffeeklatsch|lunch)\b/i],
  ["Talk", /\b(?:talks?|talking|conversation|presents|speaker)\b/i],
];
// "Jane Doe: Title" or "Jane Doe | Title" is how departments list a talk.
const speakerTitle = /^\p{Lu}[\p{L}.'’-]+(?: \p{Lu}[\p{L}.'’-]+){1,3}\s*[:|]\s/u;
export function eventKind(event) {
  const title = String(event.title || "");
  const opening = String(event.description || "").slice(0, 160);
  for (const text of [title, opening])
    for (const [label, pattern] of kinds) if (pattern.test(text)) return label;
  return speakerTitle.test(title) ? "Talk" : "";
}

// Who an event is meant for, when the listing says it is not for students
// in general: "staff" (employee trainings, HR) or "grad" (dissertation talks,
// sessions for graduate students or postdocs). "" means everyone. A sentence
// that also names undergraduates, students in general or several groups
// counts as open to all.
const staffOffices =
  /^(?:human resources|controller'?s office|research administration|people & culture|business process management)\b/i;
const staffAudience =
  /\b(?:(?:is|are) (?:intended |designed |only )?for|open (?:only )?to|staff only|employees only)\b[^.]*\b(?:staff|employees|supervisors|managers)\b/i;
const gradTitle = /\b(?:dissertation (?:talk|defense|seminar)|thesis defense|qualifying exam)\b/i;
const gradAudience =
  /\b(?:grad(?:uate)? students?|ph\.?d\.? students?|doctoral students?|postdocs?|postdoctoral (?:scholars?|fellows?))\b[^.]*\b(?:may|can|are (?:invited|welcome|encouraged)|only)\b|\b(?:for|open (?:only )?to|designed for)\b[^.]*\b(?:grad(?:uate)? students?|ph\.?d\.? students?|doctoral students?|postdocs?)\b/i;
const everyone = /\b(?:undergrad\w*|all students|students, faculty|students and (?:faculty|staff)|everyone|general public|public is welcome|open to the public)\b/i;
export function audience(event) {
  const sentences = String(event.description || "").split(/(?<=[.!?])\s+/);
  const says = (pattern, extra = /$^/) =>
    sentences.some((sentence) => {
      if (everyone.test(sentence) || extra.test(sentence)) return false;
      return pattern.test(sentence);
    });
  if (staffOffices.test(event.organizer || "") || says(staffAudience, /\bstudents?\b/i))
    return "staff";
  if (gradTitle.test(event.title || "") || says(gradAudience, /\b(?:staff|faculty)\b/i))
    return "grad";
  return "";
}

// A one or two sentence summary for emails and previews. Campus descriptions
// often open with a label, logistics or the title again, and some contain
// math markup or meeting links, so those sentences are skipped. Returns ""
// when nothing readable is left.
const logistics =
  /^(?:rsvp|register|registration|please|click|zoom|link|doors open|light refreshments|refreshments|lunch|parking|this event (?:is|will be) (?:free|hybrid|virtual|in person)|we encourage you to join|join (?:us )?(?:in person|remotely|online|via|on zoom))\b/i;
const label =
  /^(?:abstract|speakers?|presenters?|description|summary|overview|about|title|bio|host(?:ed by)?|moderator)\s*:\s*/i;
export function briefDescription(event, limit = 220) {
  const title = normalizedWords(event.title);
  let text = String(event.description || "")
    .replace(/https?:\/\/\S*[^\s.,;:!?)]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Skip a speaker line and restated title at the start, as in
  // "Jane Doe, Professor … Talk Title Linguists take it as axiomatic …".
  const lower = text.toLowerCase();
  let skip = 0;
  for (const fragment of String(event.title || "").split(/[:|“”"]/)) {
    const piece = fragment.trim().toLowerCase();
    if (piece.length < 20) continue;
    const at = lower.indexOf(piece);
    if (at >= 0 && at < 250) skip = Math.max(skip, at + piece.length);
  }
  if (skip) {
    const rest = text.slice(skip).replace(/^[\s.,;:”"’)–-]+/, "");
    // Only when a new sentence follows. "Time Capsules revisits…" keeps
    // the title, since it is the subject of the sentence.
    if (rest.length >= 40 && /^["“(]?[A-Z]/.test(rest)) text = rest;
  }
  if (!text) return "";
  const sentences = text
    .split(/(?<=[.!?])\s+(?=["“(]?[A-Z0-9])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => {
      if (/^(?:speakers?|presenters?)\s*:/i.test(sentence)) return false;
      const body = sentence.replace(label, "");
      const words = normalizedWords(body);
      return (
        words.length >= 20 &&
        words.split(" ").length >= 5 &&
        !logistics.test(body) &&
        !/\\[([]|\$\$|zoom\.us|passcode|meeting id/i.test(body) &&
        !(title && (words === title || title.startsWith(words) || words.startsWith(title)))
      );
    })
    .map((sentence) => sentence.replace(label, ""));
  if (!sentences.length) return "";
  let brief = sentences[0];
  if (brief.length > limit) {
    brief = brief.slice(0, limit - 1).replace(/\s+\S*$/, "").replace(/[\s,;:–-]+$/, "") + "…";
  } else if (sentences[1] && brief.length + 1 + sentences[1].length <= limit) {
    brief += " " + sentences[1];
  }
  return brief;
}

// Without chosen topics, an edition features the period's most distinctive
// programs: listings whose title or official category names a topic, never
// exhibits or facility hours that repeat across many days.
function highlights(events, ranked, count) {
  const days = new Map();
  for (const event of events) {
    const key = event.title;
    const set = days.get(key) || new Set();
    set.add(localDate(event.start));
    days.set(key, set);
  }
  const repeats = (event) => days.get(event.title).size >= (event.allDay ? 2 : 10);
  const strength = (event) =>
    Math.max(0, ...Object.values(event.topicWeights || {})) * 10 +
    (event.tags || []).length;
  const order = new Map(ranked.map((event, index) => [event, index]));
  const chosen = ranked
    .filter((event) => !repeats(event) && strength(event) >= 20)
    .sort(
      (a, b) =>
        strength(b) - strength(a) ||
        Date.parse(a.start) - Date.parse(b.start) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, count);
  return chosen.length
    ? chosen.sort((a, b) => order.get(a) - order.get(b))
    : ranked.slice(0, count);
}

// An edition keeps its strongest matches across the whole period, then lists
// them in date order like the board.
export function pickEdition(events, profile = {}, now = new Date(), count = 5) {
  const ranked = rankEvents(events, profile, now);
  if (!ranked.some((event) => event.score)) return highlights(events, ranked, count);
  const order = new Map(ranked.map((event, index) => [event, index]));
  const chosen = new Set(
    [...ranked]
      .sort(
        (a, b) =>
          b.score - a.score ||
          Date.parse(a.start) - Date.parse(b.start) ||
          a.title.localeCompare(b.title),
      )
      .slice(0, count),
  );
  return ranked.filter((event) => chosen.has(event)).sort(
    (a, b) => order.get(a) - order.get(b),
  );
}

const day = new Intl.DateTimeFormat("en-US", {
  timeZone: LA,
  weekday: "short",
  month: "short",
  day: "numeric",
});
const time = new Intl.DateTimeFormat("en-US", {
  timeZone: LA,
  hour: "numeric",
  minute: "2-digit",
});
// Organizers sometimes enter a placeholder instead of a venue.
const placeholderVenue =
  /^(?:other campus location\b.*|.*\bsee (?:the )?event description\b.*|please register to receive\b.*|tba|tbd|to be (?:announced|determined))$/i;

// Everything here is in Berkeley, so a trailing city, ZIP and country only
// lengthens the line. Calendar exports keep the full address.
const citySuffix =
  /,?\s*Berkeley,?\s*(?:CA|California)(?:\s+\d{5}(?:-\d{4})?)?(?:,?\s*(?:USA|United States))?\s*$/i;

export function displayLocation(event) {
  const raw = (event.location || "").trim().replace(citySuffix, "");
  if (placeholderVenue.test(raw)) return "See event listing";
  const link = raw.match(/https?:\/\/\S+/i);
  if (!link) return raw || "See event listing";
  const venue = raw.replace(link[0], "").trim();
  const meeting = /zoom\.us|meet\.google\.com|teams\.microsoft\.com/i.test(
    link[0],
  );
  if (!meeting) return venue || "See event listing";
  return venue ? venue + " or online" : "Online";
}

export function formatWhen(event) {
  const start = new Date(event.start);
  const end = event.end && new Date(event.end);
  if (event.allDay) {
    const last = end && new Date(end.getTime() - 1);
    const dates =
      last && day.format(last) !== day.format(start)
        ? day.format(start) + " to " + day.format(last)
        : day.format(start);
    return dates + " · All day";
  }
  let value = day.format(start) + " · " + time.format(start);
  if (end && end > start)
    value +=
      day.format(start) === day.format(end)
        ? " to " + time.format(end)
        : " to " + day.format(end) + " " + time.format(end);
  return value + " PT";
}

const calendarDay = new Intl.DateTimeFormat("en-US", {
  timeZone: LA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function localDate(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parts = calendarDay.formatToParts(new Date(value));
  const fields = Object.fromEntries(
    parts.map(({ type, value }) => [type, value]),
  );
  return [fields.year, fields.month, fields.day].join("-");
}

export function calendarRange(event) {
  if (event.allDay) {
    const start = localDate(event.start);
    let end = event.end && localDate(event.end);
    if (!end || end <= start) {
      const tomorrow = new Date(start + "T00:00:00Z");
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      end = tomorrow.toISOString().slice(0, 10);
    }
    return [start, end].map((date) => date.replaceAll("-", ""));
  }
  const start = new Date(event.start);
  const suppliedEnd = event.end && new Date(event.end);
  const end =
    suppliedEnd > start ? suppliedEnd : new Date(start.getTime() + 3600000);
  return [start, end].map((date) =>
    date
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, ""),
  );
}

export function calendarUrl(event) {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: calendarRange(event).join("/"),
    details: [event.description, event.url].filter(Boolean).join("\n\n"),
    location: event.location || "",
    ctz: LA,
  });
  return "https://calendar.google.com/calendar/render?" + params;
}
