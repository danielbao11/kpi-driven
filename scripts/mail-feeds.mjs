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
  rankEvents,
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
const editionDate = new Intl.DateTimeFormat("en-US", {
  timeZone: pacific,
  month: "short",
  day: "numeric",
  year: "numeric",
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

function renderEvent(event) {
  const source = safeLink(event.url) || safeLink(event.sourceUrl);
  const title = source
    ? `<a href="${escape(source)}">${escape(event.title)}</a>`
    : escape(event.title);
  const details = [formatWhen(event), displayLocation(event), event.organizer]
    .filter(Boolean)
    .map(escape)
    .join(" · ");
  const calendar = `<a href="${escape(calendarUrl(event))}">Add to Google Calendar</a>`;
  return `<li><p><strong>${title}</strong><br>${details}<br>${escape(event.reason)}<br>${calendar}</p></li>`;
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

// Match only the linked list item emitted by renderEvent. The calendar link
// records the original year, start, end and room even when the source changes.
const publishedRow =
  /<li><p><strong><a href="([^"<]+)">([^<]*)<\/a><\/strong><br>([^<]*)<br>[^<]*<br><a href="https:\/\/calendar\.google\.com\/calendar\/render\?([^"<]+)">Add to Google Calendar<\/a><\/p><\/li>/g;

function removeArchivedCrossListings(edition, listings) {
  const kept = [];
  const body = edition.body.replace(
    publishedRow,
    (row, href, title, detail, query) => {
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
    },
  );
  return body === edition.body ? edition : { ...edition, body };
}

function newEdition(events, profile, period, id) {
  const ranked = rankEvents(events, profile, now).slice(0, 5);
  const interests = profile.interests.join(", ") || "all campus interests";
  const summary = ranked.length
    ? `<ol>${ranked.map(renderEvent).join("")}</ol>`
    : "<p>No upcoming matches appeared in our latest campus listings. Check the board for other opportunities.</p>";
  const body =
    `<p>Your ${profile.frequency} Berkeley picks for ${escape(interests)}.</p>${summary}` +
    `<p><a href="${escape(site.href)}">Explore the campus board</a></p>`;
  return {
    period,
    date: now.toUTCString(),
    title: `Your ${profile.frequency} Berkeley picks · ${editionDate.format(now)}`,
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
