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
const actions =
  /\b(don['’]t want|do not want|no longer|not interested in|not into|without|remove|exclude|avoid|skip|drop|no|not|except|add|include|keep|also want|interested in|but|instead add)\b|[.;!?]/gi;
const negative =
  /^(don['’]t want|do not want|no longer|not interested in|not into|without|remove|exclude|avoid|skip|drop|no|not|except)$/i;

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
  const matchedCadences = [...text.matchAll(cadence)];
  const lastCadence = matchedCadences.at(-1)?.[0].toLowerCase() || "";
  const frequency = !lastCadence
    ? existingFrequency
    : /day|daily/.test(lastCadence)
      ? "daily"
      : /week/.test(lastCadence)
        ? "weekly"
        : "monthly";

  const operations = [...text.matchAll(actions)].map((match) => ({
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
    recognized: mentions.length > 0 || matchedCadences.length > 0,
    added: interests.filter((topic) => !current.has(topic)),
    removed: [...current].filter((topic) => !selection.has(topic)),
    mentioned: [...new Set(mentions.map((mention) => mention.topic))],
    frequencyDetected: Boolean(lastCadence),
  };
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

export function rankEvents(events, profile = {}, now = new Date()) {
  const interests = new Set(
    (profile.interests || []).filter((topic) => INTERESTS.includes(topic)),
  );
  const moment = new Date(now).getTime();
  if (!Number.isFinite(moment))
    throw new TypeError("Expected a valid reference date");
  const candidates = [];
  for (const event of events) {
    const start = Date.parse(event.start);
    const end = event.end ? Date.parse(event.end) : start;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      (event.end ? end <= moment : start < moment)
    )
      continue;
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
        "The event listing mentions " +
        list.format(terms.slice(0, 2).map((term) => "“" + term + "”")) +
        ".";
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
  const unique = candidates.filter((event) => {
    const key =
      event.title.trim().toLowerCase() +
      "|" +
      (event.location || "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (interests.size) return unique;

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
export function displayLocation(event) {
  const raw = (event.location || "").trim();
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
