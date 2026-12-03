import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";
import {
  areCrossListed,
  calendarRange,
  calendarUrl,
  formatWhen,
  displayLocation,
  INTERESTS,
  pickEdition,
} from "../js/engine.js";
import { FREQUENCIES, getDigestFeedPath, SITE_URL } from "../js/mail.js";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "_site/feeds" },
    base: { type: "string", default: SITE_URL },
    data: { type: "string", default: "data/events.json" },
    now: { type: "string", default: new Date().toISOString() },
    "reuse-published": { type: "boolean", default: false },
  },
});
const site = new URL(values.base.replace(/\/?$/, "/"));
const now = new Date(values.now);
const out = resolve(values.out);
const pacific = "America/Los_Angeles";
const localDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: pacific,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const entities = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escape = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => entities[char]);
const calendarDate = (date) => new Date(date).toISOString().slice(0, 10);

// Calendar periods follow Berkeley time and remain stable across DST and year changes.
function periodKey(frequency) {
  const parts = Object.fromEntries(
    localDate.formatToParts(now).map((p) => [p.type, p.value]),
  );
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  if (frequency === "daily") return day;
  if (frequency === "monthly") return day.slice(0, 7);
  const monday = new Date(`${day}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return calendarDate(monday);
}

function safeLink(href) {
  try {
    const url = new URL(href);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

// Email clients ignore stylesheets, so every element carries inline styles.
// The palette matches the light theme of the board.
const css = {
  wrap: "max-width:600px;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#172e28;line-height:1.5;",
  kicker: "margin:0;font-family:Menlo,Consolas,monospace;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;color:#a94327;",
  title: "margin:6px 0 4px;font-family:Georgia,'Times New Roman',serif;font-weight:normal;font-size:30px;line-height:1.15;color:#172e28;",
  muted: "margin:0;font-size:14px;color:#52635b;",
  day: "margin:28px 0 0;padding-bottom:6px;border-bottom:1px solid #c9d0c2;font-family:Menlo,Consolas,monospace;font-size:12px;font-weight:normal;letter-spacing:0.1em;text-transform:uppercase;color:#a94327;",
  list: "list-style:none;margin:0;padding:0;",
  item: "margin:0;padding:16px 0;border-bottom:1px solid #e3e7dc;",
  name: "margin:0;font-family:Georgia,'Times New Roman',serif;font-size:20px;line-height:1.25;",
  link: "color:#144c3b;text-decoration:none;",
  meta: "margin:6px 0 0;font-size:14px;color:#52635b;",
  food: "margin:8px 0 0;font-size:13px;font-weight:600;color:#8a3d12;",
  why: "margin:6px 0 0;font-size:13px;color:#144c3b;",
  actions: "margin:10px 0 0;font-size:14px;",
  action: "color:#144c3b;font-weight:600;",
  footer: "margin:28px 0 0;padding-top:16px;border-top:3px double #9da99d;font-size:14px;",
};

function whyLine(event) {
  const reason = String(event.reason || "");
  const mentions = reason.match(/^The event listing mentions (.+)\.$/);
  return mentions ? "Mentions " + mentions[1] : reason;
}

function foodLine(event) {
  if (!event.tags?.includes("Free food")) return "";
  const said = String(event.topicEvidence?.["Free food"] || "Free food").trim();
  return "🍴 " + said[0].toUpperCase() + said.slice(1).toLowerCase();
}

// One self-contained <li> per event. publishedRow below must keep matching it
// so issued editions can still be corrected.
function renderEvent(event) {
  const source = safeLink(event.url) || safeLink(event.sourceUrl);
  const title = source
    ? `<a href="${escape(source)}" style="${css.link}">${escape(event.title)}</a>`
    : escape(event.title);
  const details = [formatWhen(event), displayLocation(event), event.organizer]
    .filter(Boolean)
    .map(escape)
    .join(" · ");
  const food = foodLine(event);
  const calendar = `<a href="${escape(calendarUrl(event))}" style="${css.action}">Add to Google Calendar</a>`;
  const listing = source
    ? ` · <a href="${escape(source)}" style="${css.action}">Event details</a>`
    : "";
  return (
    `<li style="${css.item}"><p style="${css.name}">${title}</p>` +
    `<p style="${css.meta}">${details}</p>` +
    (food ? `<p style="${css.food}">${escape(food)}</p>` : "") +
    `<p style="${css.why}">${escape(whyLine(event))}</p>` +
    `<p style="${css.actions}">${calendar}${listing}</p></li>`
  );
}

const dayLabel = new Intl.DateTimeFormat("en-US", {
  timeZone: pacific,
  weekday: "long",
  month: "short",
  day: "numeric",
});
function renderDays(events) {
  const groups = [];
  for (const event of events) {
    const key = localDate.format(new Date(event.start));
    if (groups.at(-1)?.key !== key) groups.push({ key, events: [] });
    groups.at(-1).events.push(event);
  }
  return groups
    .map(
      ({ events: day }) =>
        `<h2 style="${css.day}">${escape(dayLabel.format(new Date(day[0].start)))}</h2>` +
        `<ol style="${css.list}">${day.map(renderEvent).join("")}</ol>`,
    )
    .join("");
}

const shortDate = new Intl.DateTimeFormat("en-US", {
  timeZone: pacific,
  month: "short",
  day: "numeric",
});
const monthName = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
});
function periodLabel(frequency, period) {
  if (frequency === "daily")
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(new Date(period + "T12:00:00Z"));
  if (frequency === "monthly")
    return monthName.format(new Date(period + "-15T12:00:00Z"));
  return "Week of " + shortDate.format(new Date(period + "T20:00:00Z"));
}

function subjectLine(frequency, period, picks) {
  const when = periodLabel(frequency, period);
  if (!picks.length) return `${when}: no new Berkeley picks`;
  const first = picks[0].title;
  const lead = first.length > 60 ? first.slice(0, 57).trimEnd() + "…" : first;
  return picks.length === 1
    ? `${when}: ${lead}`
    : `${when}: ${lead} + ${picks.length - 1} more`;
}

function officialListingsByUrl(events) {
  const listings = new Map();
  for (const event of events) {
    const href = safeLink(event.url);
    if (!href || !/(^|\.)berkeley\.edu$/.test(new URL(href).hostname)) continue;
    const key = escape(href);
    // Some recurring campus events reuse one URL for multiple occurrences.
    listings.set(key, listings.has(key) ? null : event);
  }
  return listings;
}

// Match only the linked list items emitted by renderEvent, in the current
// styled layout and the earlier plain one. The calendar link records the
// original year, start, end and room even when the source changes.
const publishedRows = [
  /<li><p><strong><a href="([^"<]+)">([^<]*)<\/a><\/strong><br>([^<]*)<br>[^<]*<br><a href="https:\/\/calendar\.google\.com\/calendar\/render\?([^"<]+)">Add to Google Calendar<\/a><\/p><\/li>/g,
  /<li style="[^"<]*"><p style="[^"<]*"><a href="([^"<]+)" style="[^"<]*">([^<]*)<\/a><\/p><p style="[^"<]*">([^<]*)<\/p>(?:<p style="[^"<]*">[^<]*<\/p>){1,2}<p style="[^"<]*"><a href="https:\/\/calendar\.google\.com\/calendar\/render\?([^"<]+)" style="[^"<]*">Add to Google Calendar<\/a>(?: · <a href="[^"<]+" style="[^"<]*">Event details<\/a>)?<\/p><\/li>/g,
];

function removeArchivedCrossListings(edition, listings) {
  const kept = [];
  const check = (row, href, title, detail, query) => {
      const event = listings.get(href);
      if (!event || escape(event.title) !== title || event.allDay) return row;
      if (!(Date.parse(event.end) > Date.parse(event.start))) return row;
      const calendar = new URLSearchParams(query.replaceAll("&amp;", "&"));
      if (
        !detail.startsWith(escape(formatWhen(event)) + " · ") ||
        calendar.get("dates") !== calendarRange(event).join("/") ||
        calendar.get("location") !== (event.location || "") ||
        calendar.get("text") !== event.title
      )
        return row;
      if (kept.some((other) => other !== event && areCrossListed(other, event)))
        return "";
      kept.push(event);
      return row;
  };
  let body = edition.body;
  for (const pattern of publishedRows) body = body.replace(pattern, check);
  // A day whose only row was removed loses its heading too.
  body = body.replace(/<h2 style="[^"<]*">[^<]*<\/h2><ol style="[^"<]*"><\/ol>/g, "");
  return body === edition.body ? edition : { ...edition, body };
}

function newEdition(events, profile, period, id) {
  const picks = pickEdition(events, profile, now);
  const edition = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" }[
    profile.frequency
  ];
  const topics = profile.interests.join(" · ") || "All campus topics";
  const settings = new URL("#preferences", site).href;
  const summary = picks.length
    ? renderDays(picks)
    : `<p style="${css.meta}">No new matches turned up in the latest campus listings. The board has everything else happening on campus.</p>`;
  const body =
    `<div style="${css.wrap}">` +
    `<p style="${css.kicker}">Berkeley Bulletin · ${edition} edition</p>` +
    `<h1 style="${css.title}">${escape(periodLabel(profile.frequency, period))}</h1>` +
    `<p style="${css.muted}">${escape(topics)}</p>` +
    summary +
    `<p style="${css.footer}"><a href="${escape(site.href)}" style="${css.action}">Open the board</a> · ` +
    `<a href="${escape(settings)}" style="${css.action}">Change topics or frequency</a></p>` +
    `<p style="${css.muted}">Listings come from the UC Berkeley Events calendar. Check each event’s official page for changes. Use the unsubscribe link in this email to stop receiving it.</p>` +
    `</div>`;
  return {
    period,
    date: now.toUTCString(),
    title: subjectLine(profile.frequency, period, picks),
    id,
    body,
  };
}

function rss(profile, edition, path) {
  const audience = profile.interests.join(", ") || "Campus";
  const title = `Berkeley Bulletin · ${audience} · ${profile.frequency}`;
  const self = new URL(path, site).href;
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escape(title)}</title><link>${escape(site.href)}</link>
    <description>Upcoming UC Berkeley opportunities selected for ${escape(audience)}.</description>
    <language>en-us</language><lastBuildDate>${edition.date}</lastBuildDate>
    <atom:link href="${escape(self)}" rel="self" type="application/rss+xml"/>
    <item><title>${escape(edition.title)}</title><link>${escape(site.href)}</link>
      <guid isPermaLink="false">${escape(edition.id)}</guid><pubDate>${edition.date}</pubDate>
      <description>${escape(edition.body)}</description>
    </item>
  </channel>
</rss>\n`;
}

async function previousEditions() {
  const filename = "editions.json.gz";
  let bytes;
  try {
    bytes = await readFile(join(out, filename));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!values["reuse-published"]) return {};
    const response = await fetch(new URL(`feeds/${filename}`, site), {
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 404) return {};
    if (!response.ok)
      throw new Error(`Prior editions responded with ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const payload = JSON.parse(
    bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes,
  );
  if (payload.version !== 1 || !payload.editions)
    throw new Error("Unrecognized prior editions");
  return payload.editions;
}

const { events } = JSON.parse(await readFile(resolve(values.data), "utf8"));
if (!Array.isArray(events))
  throw new Error("Event snapshot must contain an events array");
const previous = await previousEditions();
const listings = officialListingsByUrl(events);
const editions = {};
let topics = [[]];
for (const interest of INTERESTS)
  topics = topics.concat(topics.map((names) => [...names, interest]));
for (const frequency of FREQUENCIES) {
  const period = periodKey(frequency);
  for (const interests of topics) {
    const profile = { frequency, interests };
    const path = getDigestFeedPath(profile);
    const id = `${new URL(path, site).href}#${period}`;
    const edition =
      previous[path]?.id === id
        ? removeArchivedCrossListings(previous[path], listings)
        : newEdition(events, profile, period, id);
    editions[path] = edition;
    const file = join(out, path.slice("feeds/".length));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, rss(profile, edition, path));
  }
}
await writeFile(
  join(out, "editions.json.gz"),
  gzipSync(JSON.stringify({ version: 1, editions })),
);
console.log(
  `Generated ${Object.keys(editions).length} public digest feeds in ${out}.`,
);
