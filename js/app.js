import {
  INTERESTS,
  parsePreferences,
  rankEvents,
  pickEdition,
  isUpcoming,
  calendarUrl,
  formatWhen,
  displayLocation,
} from "./engine.js";
import {
  loadBulletin,
  readPreferences,
  writePreferences,
  readSavedIds,
  updateSavedId,
  subscribeSavedIds,
} from "./database.js";
import {
  currentSiteBase,
  getDigestFeedUrl,
  getSubscriptionUrl,
} from "./mail.js";
import { downloadCalendar } from "./calendar-file.js";
import { icon, mountIcons } from "./icons.js";

const $ = (selector) => document.querySelector(selector);
const panel = $("#panel");
const content = $("#panel-content");
const records = $("#records");
const safe = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const url = (value) => {
  try {
    const u = new URL(value);
    return /^https?:$/.test(u.protocol) ? safe(u.href) : "";
  } catch {
    return "";
  }
};
const clean = (value) => String(value ?? "").replace(/\s*[\u2014]\s*/g, ", ");
const cap = (value) => value[0].toUpperCase() + value.slice(1);
const fmt = (value, options) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    ...options,
  }).format(new Date(value));
const glyph = (name) => '<i data-icon="' + name + '"></i>';
const defaultProfile = { interests: [], frequency: "weekly" };
let profile = { ...defaultProfile },
  draft,
  saved = new Set(),
  data = { events: [], sources: [] };
let mode = "all",
  limit = 7,
  ready = false,
  timer,
  navigationChanged = false;
let loadFailed = false;
const dateNow = () => new Date();
function updateIssueDate() {
  const date = $("#issue-date");
  date.textContent = fmt(dateNow(), {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
updateIssueDate();
$("#topic").insertAdjacentHTML(
  "beforeend",
  INTERESTS.map((t) => "<option>" + safe(t) + "</option>").join(""),
);
mountIcons();

function applyTheme(dark) {
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  const button = $("[data-action=theme]");
  button.setAttribute("aria-pressed", dark);
  button.title = dark ? "Light mode" : "Dark mode";
  button.querySelector("i").innerHTML = icon(dark ? "sun" : "moon");
  document
    .querySelector('meta[name="theme-color"]')
    .setAttribute("content", dark ? "#111916" : "#fbfaf5");
}
applyTheme(document.documentElement.dataset.theme === "dark");
function signal(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(timer);
  timer = setTimeout(() => toast.classList.remove("visible"), 3000);
}
function profileLabel(p) {
  return p.interests.length ? p.interests.join(", ") : "All campus topics";
}
function syncEdition() {
  $("#side-interests").textContent = profileLabel(profile);
  $("#side-frequency").textContent = cap(profile.frequency);
  const heroButton = $(".hero [data-action=preferences]");
  heroButton.lastChild.textContent = profile.interests.length
    ? "Edit my interests"
    : "Set my interests";
}
function setMode(next, scroll = false) {
  navigationChanged = true;
  mode = next;
  limit = 7;
  $("#topic").value = "";
  $("#when").value = "";
  $("#search").value = "";
  render();
  if (scroll) {
    $("#list-title").focus({ preventScroll: true });
    $("#listings").scrollIntoView({ block: "start" });
  }
}
function empty(title, text, action = "", label = "") {
  return (
    '<div class="empty"><h3>' +
    safe(title) +
    "</h3><p>" +
    safe(text) +
    "</p>" +
    (action
      ? '<button class="button outline" data-action="' +
        action +
        '">' +
        safe(label) +
        "</button>"
      : "") +
    "</div>"
  );
}
// The importer records the exact wording, such as "Lunch provided".
function foodNote(e) {
  if (!e.tags?.includes("Free food")) return "";
  const said = String(e.topicEvidence?.["Free food"] || "").trim();
  return said ? cap(said.toLowerCase()) : "Free food";
}
function eventRow(e, note = "") {
  const food = foodNote(e);
  const marked = saved.has(e.id),
    ctx = mode === "personal" && profile.interests.length;
  const strongestTopic = [...(e.tags || [])].sort(
    (a, b) => (e.topicWeights?.[b] || 0) - (e.topicWeights?.[a] || 0),
  )[0];
  const category = e.matchedInterests?.[0] || strongestTopic || "Campus event";
  const time = note
    ? note
    : e.allDay
    ? "All day"
    : fmt(e.start, { hour: "numeric", minute: "2-digit" }) + " PT";
  return (
    '<article class="record"><time class="date-slip" datetime="' +
    safe(e.start) +
    '"><span>' +
    fmt(e.start, { month: "short" }) +
    "</span><strong>" +
    fmt(e.start, { day: "numeric" }) +
    "</strong></time>" +
    '<div><div class="category">' +
    safe(category) +
    '</div><h4><button type="button" data-event="' +
    safe(e.id) +
    '">' +
    safe(clean(e.title)) +
    "</button></h4>" +
    '<div class="record-meta"><span>' +
    glyph("clock") +
    safe(time) +
    "</span><span>" +
    glyph("pin") +
    safe(clean(displayLocation(e))) +
    "</span>" +
    (food
      ? '<span class="food-badge">' + glyph("food") + safe(food) + "</span>"
      : "") +
    "</div>" +
    (ctx ? '<p class="reason">' + safe(e.reason) + "</p>" : "") +
    "</div>" +
    '<div class="row-actions"><button type="button" class="row-save" aria-label="' +
    (marked ? "Unsave " : "Save ") +
    safe(clean(e.title)) +
    '" data-save="' +
    safe(e.id) +
    '" aria-pressed="' +
    marked +
    '" title="' +
    (marked ? "Remove from saved" : "Save event") +
    '">' +
    glyph("bookmark") +
    '</button><a class="row-save row-cal" href="' +
    url(calendarUrl(e)) +
    '" target="_blank" rel="noopener" aria-label="Add ' +
    safe(clean(e.title)) +
    ' to Google Calendar" title="Add to Google Calendar">' +
    glyph("calendar") +
    "</a></div></article>"
  );
}
// Exhibits are published as one all-day record per day, and gyms, pools and
// buildings publish their hours as a session on almost every day. Gather
// these schedules in one collapsible strip so the board leads with events.
// A weekly seminar meets on four or five days in the window and stays listed.
const SCHEDULE_DAYS = 10;
let ongoingOpen = false;
let recurring = { source: null, lastDay: new Map() };
function recurringSchedules() {
  if (recurring.source === data.events) return recurring.lastDay;
  const days = new Map();
  const lastDay = new Map();
  for (const e of data.events) {
    const key = (e.allDay ? "day|" : "timed|") + e.title;
    const set = days.get(key) || new Set();
    set.add(dayKey(e.start));
    days.set(key, set);
    const end = e.end ? Date.parse(e.end) - 1 : Date.parse(e.start);
    if (!(lastDay.get(key) >= end)) lastDay.set(key, end);
  }
  for (const [key, set] of days)
    if (set.size < (key.startsWith("day|") ? 2 : SCHEDULE_DAYS))
      lastDay.delete(key);
  recurring = { source: data.events, lastDay };
  return lastDay;
}
const scheduleKey = (e) => (e.allDay ? "day|" : "timed|") + e.title;
function scheduleNote(e, lastDay) {
  const through = fmt(lastDay.get(scheduleKey(e)), {
    month: "short",
    day: "numeric",
  });
  if (e.allDay) return "Daily through " + through;
  return (
    "Next " +
    fmt(e.start, { weekday: "short", hour: "numeric", minute: "2-digit" }) +
    " · through " +
    through
  );
}
const isoDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dayKey = (value) => isoDay.format(new Date(value));
function nextDayKey(key) {
  const date = new Date(key + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
// Pacific calendar days covered by a date filter, as [first, last] keys.
function dateWindow(when, now) {
  const today = dayKey(now);
  const addDays = (key, count) => {
    let next = key;
    for (let i = 0; i < count; i++) next = nextDayKey(next);
    return next;
  };
  // 0 = Sunday through 6 = Saturday, in Berkeley time.
  const weekday = new Date(today + "T12:00:00Z").getUTCDay();
  if (when === "today") return [today, today];
  if (when === "weekend") {
    if (weekday === 6) return [today, addDays(today, 1)];
    if (weekday === 0) return [today, today];
    const saturday = addDays(today, 6 - weekday);
    return [saturday, addDays(saturday, 1)];
  }
  return [today, addDays(today, (7 - weekday) % 7)];
}
function dayHeading(key, todayKey, tomorrowKey, sample) {
  const label =
    key < todayKey
      ? "Happening now"
      : key === todayKey
        ? "Today"
        : key === tomorrowKey
          ? "Tomorrow"
          : fmt(sample, { weekday: "long", month: "short", day: "numeric" });
  return '<h3 class="day-head">' + safe(label) + "</h3>";
}
function withDayHeadings(rows, now, floor = "") {
  const todayKey = dayKey(now);
  const tomorrowKey = nextDayKey(todayKey);
  let previous = "";
  return rows
    .map((e) => {
      let key = dayKey(e.start);
      // An event already under way is listed under the first day shown.
      if (key < floor) key = floor;
      if (key < todayKey) key = "0";
      const heading =
        key === previous
          ? ""
          : dayHeading(key, todayKey, tomorrowKey, key + "T12:00:00Z");
      previous = key;
      return heading + eventRow(e);
    })
    .join("");
}
function render() {
  if (!ready) return;
  const topic = $("#topic").value,
    when = $("#when").value,
    search = $("#search").value.trim().toLowerCase();
  const activeProfile = mode === "personal" ? profile : defaultProfile;
  const now = dateNow();
  const upcomingSaved = data.events.filter(
    (event) => saved.has(event.id) && isUpcoming(event, now),
  );
  // Search all source records before choosing a representative for cross-listed events.
  let candidates = mode === "saved" ? upcomingSaved : data.events;
  if (topic) candidates = candidates.filter((e) => e.tags?.includes(topic));
  if (when) {
    const [first, last] = dateWindow(when, now);
    candidates = candidates.filter((e) => {
      const end = e.end ? Date.parse(e.end) - 1 : Date.parse(e.start);
      return dayKey(e.start) <= last && dayKey(end) >= first;
    });
  }
  if (search) {
    candidates = candidates.filter((e) =>
      [
        e.title,
        displayLocation(e),
        e.location,
        e.organizer,
        e.description,
        ...(e.tags || []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(search),
    );
  }
  // Each explicitly saved date remains visible, including repeat performances.
  const rows =
    mode === "saved"
      ? candidates.sort(
          (a, b) =>
            Date.parse(a.start) - Date.parse(b.start) ||
            a.title.localeCompare(b.title),
        )
      : rankEvents(candidates, activeProfile, now);
  for (const button of document.querySelectorAll("[data-mode]"))
    button.setAttribute("aria-pressed", button.dataset.mode === mode);
  $("[data-action=saved]").classList.toggle("active", mode === "saved");
  $("[data-browse]").classList.toggle("active", mode !== "saved");
  $("#saved-count").textContent = upcomingSaved.length
    ? " (" + upcomingSaved.length + ")"
    : "";
  $("#list-title").textContent =
    mode === "saved" ? "Saved events" : "The bulletin board";
  const lastDay = mode === "saved" ? new Map() : recurringSchedules();
  const ongoing = rows.filter((e) => lastDay.has(scheduleKey(e)));
  const listed = ongoing.length ? rows.filter((e) => !ongoing.includes(e)) : rows;
  $("#results-summary").textContent =
    listed.length +
    " upcoming " +
    (listed.length === 1 ? "event" : "events") +
    (ongoing.length ? " and " + ongoing.length + " ongoing" : "");
  const fed = topic ? 0 : listed.filter((e) => foodNote(e)).length;
  let markup = withDayHeadings(
    listed.slice(0, limit),
    now,
    when ? dateWindow(when, now)[0] : "",
  );
  if (ongoing.length) {
    const strip =
      '<details class="ongoing"' +
      (ongoingOpen || (search && !listed.length) ? " open" : "") +
      "><summary>" +
      glyph("library") +
      "<span>Exhibits & recurring hours</span><span class=\"ongoing-count\">" +
      ongoing.length +
      (ongoing.length === 1 ? " listing" : " listings") +
      "</span>" +
      glyph("chevron") +
      "</summary>" +
      ongoing
        .map((e) => eventRow(e, scheduleNote(e, lastDay)))
        .join("") +
      "</details>";
    markup = strip + markup;
  }
  if (fed)
    markup =
      '<button type="button" class="food-callout" data-food>' +
      glyph("food") +
      "<span>Free food at <b>" +
      fed +
      (fed === 1 ? " upcoming event" : " upcoming events") +
      "</b></span><span class=\"food-go\">Show</span></button>" +
      markup;
  if (!rows.length) {
    if (search || topic || when)
      markup = empty(
        "No listings match",
        "Try another day or topic, or clear your search.",
        "reset",
        "Clear filters",
      );
    else if (mode === "saved")
      markup = empty(
        saved.size ? "No upcoming saved events" : "Keep an event here",
        saved.size
          ? "Saved events appear here while they’re on the campus calendar and still upcoming."
          : "Use the bookmark beside a listing to save it on this device.",
        "browse",
        "Browse campus events",
      );
    else if (mode === "personal" && profile.interests.length)
      markup = empty(
        "No upcoming matches",
        "Try a different interest or browse all upcoming events.",
        "preferences",
        "Edit interests",
      );
    else
      markup = empty(
        "No upcoming listings",
        "Check the campus calendar or refresh the board.",
        "retry",
        "Refresh listings",
      );
  } else if (mode === "personal" && !profile.interests.length) {
    markup =
      '<div class="prompt"><span>Choose interests to personalize these listings.</span><button class="text-action" data-action="preferences">Choose interests</button></div>' +
      markup;
  }
  records.innerHTML = markup;
  records.setAttribute("aria-busy", "false");
  mountIcons(records);
  $("#more").hidden = listed.length <= limit;
}
records.addEventListener(
  "toggle",
  (event) => {
    if (event.target.matches(".ongoing")) ongoingOpen = event.target.open;
  },
  true,
);
function show(markup) {
  content.innerHTML = markup;
  mountIcons(content);
  if (!panel.open) {
    panel.dataset.returnEvent = document.activeElement?.dataset.event || "";
    panel.showModal();
  }
  panel.scrollTop = 0;
  const title = $("#panel-title");
  if (title) title.focus({ preventScroll: true });
}
panel.addEventListener("close", () => {
  if (location.hash.startsWith("#event="))
    history.replaceState(null, "", location.pathname + location.search);
  const id = panel.dataset.returnEvent;
  if (id && document.activeElement === document.body) {
    const original = records.querySelector(
      '[data-event="' + CSS.escape(id) + '"]',
    );
    (original || $("#list-title")).focus({ preventScroll: true });
  }
});
const heading = (t) =>
  '<h2 class="dialog-title" id="panel-title" tabindex="-1">' +
  safe(t) +
  "</h2>";
function editPreferences() {
  draft = { interests: [...profile.interests], frequency: profile.frequency };
  requestBase = { ...draft, interests: [...draft.interests] };
  requestPrefix = "";
  show(
    heading("Edit your interests") +
      '<p class="dialog-intro">Tell us what you want to hear about, or choose topics below.</p>' +
      '<form id="pref-form"><label class="field-label" for="request">In your own words</label><textarea id="request" rows="2" placeholder="Send me AI research talks and startup events weekly." aria-describedby="request-response"></textarea><p id="request-response" class="response" aria-live="polite"></p>' +
      '<fieldset><legend>Campus interests</legend><div class="chips" id="interest-chips">' +
      INTERESTS.map(
        (t) =>
          '<button type="button" class="chip" data-interest="' +
          safe(t) +
          '" aria-pressed="' +
          draft.interests.includes(t) +
          '">' +
          safe(t) +
          "</button>",
      ).join("") +
      "</div></fieldset>" +
      '<fieldset><legend>Email frequency</legend><div class="frequency">' +
      ["daily", "weekly", "monthly"]
        .map(
          (f) =>
            '<label class="radio-chip"><input type="radio" name="frequency" value="' +
            f +
            '" ' +
            (draft.frequency === f ? "checked" : "") +
            ">" +
            cap(f) +
            "</label>",
        )
        .join("") +
      "</div></fieldset>" +
      '<p class="helper">Preferences are saved on this device. Set up email delivery from your edition.</p><div class="dialog-actions"><button class="button primary" type="submit">Save preferences</button><button class="button" type="button" data-action="close">Cancel</button></div></form>',
  );
}
function updateDraft() {
  for (const b of content.querySelectorAll("[data-interest]"))
    b.setAttribute(
      "aria-pressed",
      draft.interests.includes(b.dataset.interest),
    );
  for (const r of content.querySelectorAll("[name=frequency]"))
    r.checked = draft.frequency === r.value;
}
// The typed request is read as the student types. It applies to the
// selection as it stood before typing, so retyping never compounds. After a
// manual chip or frequency choice, only text typed later is read on top of it.
let requestBase, requestPrefix, requestTimer;
function describeDraft() {
  return "Your " + draft.frequency + " edition will cover " + profileLabel(draft) + ".";
}
function readRequest(final = false) {
  clearTimeout(requestTimer);
  const field = $("#request");
  if (!field || !requestBase) return true;
  const full = field.value.trim();
  const text = full.startsWith(requestPrefix)
    ? full.slice(requestPrefix.length).trim()
    : full;
  if (!text) {
    draft = { ...requestBase, interests: [...requestBase.interests] };
    updateDraft();
    $("#request-response").textContent = full ? describeDraft() : "";
    return true;
  }
  const parsed = parsePreferences(text, requestBase);
  if (!parsed.recognized) {
    $("#request-response").textContent =
      "I couldn’t match that yet. Try a topic such as workshops, or a frequency such as weekly.";
    if (final) return false;
    return true;
  }
  draft = { interests: parsed.interests, frequency: parsed.frequency };
  updateDraft();
  $("#request-response").textContent = describeDraft();
  return true;
}
function manualChoice(change) {
  readRequest();
  change();
  updateDraft();
  requestBase = { ...draft, interests: [...draft.interests] };
  requestPrefix = $("#request").value.trim();
  if (requestPrefix) $("#request-response").textContent = describeDraft();
}
document.addEventListener("input", (event) => {
  if (event.target.id !== "request") return;
  clearTimeout(requestTimer);
  requestTimer = setTimeout(readRequest, 250);
});
// Calendar descriptions sometimes include a public meeting link as a long
// unbroken line. Keep the organizer's text and make that link usable on a phone.
function eventDescription(event) {
  const links = new Map();
  const linkedText = (text) =>
    clean(text)
      .split(/(https?:\/\/[^\s<>"“”]+)/iu)
      .map((part) => {
        if (!/^https?:\/\//i.test(part) || part.endsWith("…"))
          return safe(part);
        const address = part.replace(/[.,;!?)]+$/, "");
        let host;
        try {
          host = new URL(address).hostname.toLowerCase();
        } catch {
          return safe(part);
        }
        let label;
        if (host === "zoom.us" || host.endsWith(".zoom.us"))
          label = "Open Zoom meeting";
        else if (host === "meet.google.com") label = "Open Google Meet";
        else if (host === "teams.microsoft.com") label = "Open Teams meeting";
        else return safe(part);
        const link =
          '<a href="' +
          url(address) +
          '" target="_blank" rel="noopener">' +
          label +
          "</a>";
        links.set(address, link);
        return link + safe(part.slice(address.length));
      })
      .join("");
  const description = linkedText(event.description);
  const mentioned = new Set(links.keys());
  linkedText(event.location);
  const venueLinks = [...links]
    .filter(([address]) => !mentioned.has(address))
    .map(([, link]) => link);
  return [description, ...venueLinks].filter(Boolean).join(" ");
}
function detail(id) {
  const e = data.events.find((item) => item.id === id);
  if (!e) return;
  const match = rankEvents([e], profile, dateNow())[0];
  show(
    heading(clean(e.title)) +
      '<p class="eyebrow">' +
      safe((e.tags || []).join(" · ") || "Campus event") +
      "</p>" +
      '<ul class="detail-list"><li>' +
      glyph("clock") +
      safe(formatWhen(e)) +
      "</li><li>" +
      glyph("pin") +
      safe(clean(displayLocation(e))) +
      "</li><li>" +
      glyph("library") +
      safe(clean(e.organizer || e.source)) +
      "</li>" +
      (foodNote(e)
        ? '<li class="food-line">' + glyph("food") + safe(foodNote(e)) + "</li>"
        : "") +
      "</ul>" +
      '<p class="event-desc">' +
      eventDescription(e) +
      "</p>" +
      (match && profile.interests.length
        ? '<p class="reason">' + safe(match.reason) + "</p>"
        : "") +
      '<div class="dialog-actions"><a class="button primary" href="' +
      url(e.url) +
      '" target="_blank" rel="noopener">Event listing' +
      glyph("external") +
      '</a><a class="button" href="' +
      url(calendarUrl(e)) +
      '" target="_blank" rel="noopener">' +
      glyph("calendar") +
      'Add to Google Calendar</a></div><p class="more-actions"><button type="button" class="text-action" data-action="share">' +
      glyph("link") +
      'Share link</button><button type="button" class="text-action" data-ics="' +
      safe(id) +
      '">' +
      glyph("calendar") +
      "Apple or Outlook calendar (.ics)</button></p>",
  );
  history.replaceState(null, "", "#event=" + encodeURIComponent(id));
}
// A shared link such as /#event=<id> opens that event once listings load.
function openFromLink() {
  // The email footer links to #preferences.
  if (location.hash === "#preferences") {
    history.replaceState(null, "", location.pathname + location.search);
    settingsReady.then(editPreferences);
    return;
  }
  const match = location.hash.match(/^#event=(.+)$/);
  if (!match || !ready) return;
  let id;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    id = "";
  }
  if (data.events.some((item) => item.id === id)) detail(id);
  else {
    history.replaceState(null, "", location.pathname + location.search);
    signal("That event is no longer on the campus calendar.");
  }
}
window.addEventListener("hashchange", openFromLink);
function subscription() {
  const site = currentSiteBase();
  const feed = getDigestFeedUrl(profile, site);
  show(
    heading("Get the email edition") +
      '<p class="dialog-intro">' +
      safe(cap(profile.frequency)) +
      " picks for " +
      safe(profileLabel(profile)) +
      ".</p>" +
      '<ol class="instruction-list"><li>Open your prefilled signup link below.</li><li>Enter your email at Blogtrottr and leave delivery on “As soon as possible.” Your feed sets the frequency.</li><li>Confirm the subscription in your inbox.</li></ol>' +
      '<div class="dialog-actions"><a class="button primary" href="' +
      url(getSubscriptionUrl(profile, site)) +
      '" target="_blank" rel="noopener">Continue to email signup' +
      glyph("external") +
      '</a><button class="button" data-action="preferences">Edit preferences</button></div>' +
      '<p class="helper delivery-note">Delivery is free and ad-supported. To change an existing subscription, confirm your new edition and use the unsubscribe link in the old one.</p>' +
      '<label class="field-label" for="feed-url">Feed link for RSS readers or manual signup</label><div class="copy-input"><input id="feed-url" readonly value="' +
      safe(feed) +
      '"><button class="button outline" data-action="copy">Copy link</button></div><p class="response" id="copy-result" role="status"></p>',
  );
}
function preview() {
  if (!ready) {
    const message = loadFailed
      ? empty(
          "Calendar unavailable",
          "Try loading the campus listings again.",
          "retry",
          "Try again",
        )
      : '<p class="placeholder" role="status">Loading the latest campus listings…</p>';
    show(
      heading("Your email preview") +
        '<div id="pending-preview">' +
        message +
        "</div>",
    );
    return;
  }
  const rows = pickEdition(data.events, profile, dateNow());
  show(
    heading("Your email preview") +
      '<p class="dialog-intro">A preview with the listings available now. Delivered editions use the listings available at publication.</p>' +
      '<div class="paper-mail"><div class="eyebrow">Berkeley Bulletin · ' +
      safe(cap(profile.frequency)) +
      ' edition</div><h3 class="mail-head">Your picks</h3><p class="helper">' +
      safe(profile.interests.join(" · ") || "All campus topics") +
      "</p>" +
      (rows.length
        ? rows
            .map((e, i) => {
              const day = fmt(e.start, {
                weekday: "long",
                month: "short",
                day: "numeric",
              });
              const food = foodNote(e);
              return (
                (i && day === fmt(rows[i - 1].start, { weekday: "long", month: "short", day: "numeric" })
                  ? ""
                  : '<div class="mail-day">' + safe(day) + "</div>") +
                '<div class="mail-item"><h3><a href="' +
                url(e.url) +
                '" target="_blank" rel="noopener">' +
                safe(clean(e.title)) +
                "</a></h3><p>" +
                safe(formatWhen(e)) +
                " · " +
                safe(clean(displayLocation(e))) +
                "</p>" +
                (food ? '<p class="mail-food">🍴 ' + safe(food) + "</p>" : "") +
                '<p class="mail-why">' +
                safe(e.reason) +
                "</p></div>"
              );
            })
            .join("")
        : '<p class="placeholder">No upcoming matches. Try another interest.</p>') +
      "</div>" +
      '<div class="dialog-actions"><button class="button primary" data-action="subscribe">' +
      glyph("mail") +
      'Get this by email</button><button class="button" data-action="preferences">Edit interests</button></div>',
  );
}
function about() {
  const sources = data.sources.length
    ? data.sources
        .map(
          (s) =>
            '<li><a href="' +
            url(s.url) +
            '" target="_blank" rel="noopener">' +
            safe(clean(s.name)) +
            "</a></li>",
        )
        .join("")
    : '<li><a href="https://events.berkeley.edu/">UC Berkeley Events</a></li>';
  show(
    heading("Sources & credits") +
      '<p class="dialog-intro">Berkeley Bulletin is the KPI Driven team’s Fall 2026 Codebase Ramp Up Program project. It is an independent student demo.</p>' +
      '<p>We check Berkeley calendars daily, remove past events and rank matches to your interests. Use each event’s official listing for changes or registration.</p><ul class="source-list">' +
      sources +
      "</ul>" +
      '<div class="credits helper">Campus photograph by <a href="https://commons.wikimedia.org/wiki/File:UCBerkeleyCampus.jpg">Charlie Nguyen (brainchildvn)</a>, licensed under <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>. Cropped and tinted for this edition. Built by KPI Driven. <a href="https://github.com/danielbao11/kpi-driven">Project repository</a>.</div>',
  );
}
const actions = {
  preferences: editPreferences,
  preview,
  subscribe: subscription,
  about,
  close: () => panel.close(),
  browse: () => setMode("all", true),
  saved: () => setMode("saved", true),
  reset: () => {
    $("#search").value = "";
    $("#topic").value = "";
    $("#when").value = "";
    limit = 7;
    render();
  },
  retry: () => initialize(),
  search: () => {
    const field = $("#search-area");
    field.hidden = !field.hidden;
    $(".search-toggle").setAttribute("aria-expanded", !field.hidden);
    if (!field.hidden) $("#search").focus();
    else {
      $("#search").value = "";
      render();
    }
  },
  theme: () => {
    const dark = document.documentElement.dataset.theme !== "dark";
    try {
      localStorage.setItem("berkeley-bulletin:theme", dark ? "dark" : "light");
    } catch {
      /* The choice still applies for this visit. */
    }
    applyTheme(dark);
  },
  share: async () => {
    const title = $("#panel-title")?.textContent || "Berkeley Bulletin";
    const link = location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title, url: link });
        return;
      } catch (error) {
        if (error?.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(link);
      signal("Event link copied.");
    } catch {
      signal("Copy this page’s address to share the event.");
    }
  },
  copy: async () => {
    const field = $("#feed-url");
    try {
      await navigator.clipboard.writeText(field.value);
      $("#copy-result").textContent =
        "Feed link copied. Paste it into Blogtrottr to subscribe.";
    } catch {
      field.select();
      $("#copy-result").textContent =
        "Link selected. Use your device’s Copy command.";
    }
  },
};
document.addEventListener("click", async (event) => {
  // Frequency radios are handled by the change listener below.
  const b = event.target.closest("button,a");
  if (!b) return;
  if (b.hasAttribute("data-action")) {
    if (["preferences", "preview", "subscribe"].includes(b.dataset.action))
      await settingsReady;
    const fn = actions[b.dataset.action];
    if (fn) await fn();
    return;
  }
  if (b.hasAttribute("data-browse") || b.hasAttribute("data-home")) {
    setMode("all");
    if (b.hasAttribute("data-home")) window.scrollTo({ top: 0 });
    return;
  }
  if (b.hasAttribute("data-food")) {
    $("#topic").value = "Free food";
    limit = 7;
    render();
    $("#list-title").focus({ preventScroll: true });
    return;
  }
  if (b.dataset.mode) {
    setMode(b.dataset.mode);
    return;
  }
  if (b.dataset.event) {
    detail(b.dataset.event);
    return;
  }
  if (b.dataset.ics) {
    const e = data.events.find((item) => item.id === b.dataset.ics);
    if (e) downloadCalendar(e);
    return;
  }
  if (b.dataset.interest) {
    const topic = b.dataset.interest;
    const selected = b.getAttribute("aria-pressed") !== "true";
    manualChoice(() => {
      const topics = new Set(draft.interests);
      if (selected) topics.add(topic);
      else topics.delete(topic);
      draft.interests = INTERESTS.filter((t) => topics.has(t));
    });
    return;
  }
  if (b.dataset.save) {
    const id = b.dataset.save;
    const add = b.getAttribute("aria-pressed") !== "true";
    b.disabled = true;
    const { ids, persisted } = await updateSavedId(id, add);
    saved = new Set(ids);
    render();
    const replacement = [...records.querySelectorAll("[data-save]")].find(
      (el) => el.dataset.save === id,
    );
    (
      replacement ||
      records.querySelector("[data-save]") ||
      $("#list-title")
    ).focus({ preventScroll: true });
    signal(
      (add ? "Event saved" : "Event removed from saved") +
        (persisted ? "." : " for this visit."),
    );
    return;
  }
});
document.addEventListener("change", (e) => {
  if (e.target.name === "frequency" && draft) {
    const frequency = e.target.value;
    manualChoice(() => {
      draft.frequency = frequency;
    });
  }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "pref-form") return;
  e.preventDefault();
  if (!readRequest(true)) {
    $("#request").focus();
    return;
  }
  profile = {
    interests: INTERESTS.filter((t) => draft.interests.includes(t)),
    frequency: draft.frequency,
  };
  const persisted = await writePreferences(profile);
  syncEdition();
  panel.close();
  setMode("personal", true);
  signal(
    persisted
      ? "Preferences saved. Your bulletin is ready."
      : "Preferences updated for this visit.",
  );
});

$("#search").addEventListener("input", () => {
  limit = 7;
  render();
});
$("#when").addEventListener("change", () => {
  limit = 7;
  render();
});
$("#topic").addEventListener("change", () => {
  limit = 7;
  render();
});
$("#more").addEventListener("click", () => {
  const shown = limit;
  limit += 7;
  render();
  const row = records.querySelectorAll(":scope > .record")[shown];
  row?.querySelector("[data-event]")?.focus({ preventScroll: true });
});
// Restore settings independently of the calendar. Slow networks must not
// overwrite new edits or make a returning student subscribe to the default feed.
async function restoreSettings() {
  const [stored, bookmarks] = await Promise.all([
    readPreferences(),
    readSavedIds(),
  ]);
  if (stored && Array.isArray(stored.interests)) {
    profile = {
      interests: stored.interests.filter((topic) => INTERESTS.includes(topic)),
      frequency: ["daily", "weekly", "monthly"].includes(stored.frequency)
        ? stored.frequency
        : "weekly",
    };
  }
  saved = new Set(bookmarks);
  if (!navigationChanged && profile.interests.length) mode = "personal";
  syncEdition();
}

const settingsReady = restoreSettings();
function refreshVisibleRows() {
  const focusId =
    document.activeElement?.dataset.save ||
    document.activeElement?.dataset.event;
  const attr = document.activeElement?.hasAttribute("data-save")
    ? "data-save"
    : "data-event";
  render();
  if (focusId) {
    const next = records.querySelector(
      "[" + attr + '="' + CSS.escape(focusId) + '"]',
    );
    (next || $("#list-title")).focus({ preventScroll: true });
  }
}
subscribeSavedIds((ids) => {
  saved = new Set(ids);
  refreshVisibleRows();
});

let clockTimer;
function refreshClock() {
  clearTimeout(clockTimer);
  if (document.hidden || !ready) return;
  updateIssueDate();
  refreshVisibleRows();
  // Re-evaluate approaching end times and update the masthead across Pacific midnight.
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  let next = now + hour - (now % hour);
  for (const event of data.events) {
    const expires = event.end
      ? Date.parse(event.end)
      : Date.parse(event.start) + 1;
    if (expires > now && expires < next) next = expires;
  }
  clockTimer = setTimeout(refreshClock, Math.max(1, next - now));
}
document.addEventListener("visibilitychange", refreshClock);
async function initialize() {
  loadFailed = false;
  if (panel.open && $("#pending-preview")) preview();
  records.setAttribute("aria-busy", "true");
  try {
    const [snapshot] = await Promise.all([loadBulletin(), settingsReady]);
    data = snapshot;
    ready = true;
    $("#source-info").textContent =
      (data.cached ? "Showing saved listings from " : "Listings checked ") +
      fmt(data.updatedAt, { month: "short", day: "numeric", year: "numeric" }) +
      ". All times Pacific.";
    if (document.hidden) render();
    else refreshClock();
    openFromLink();
    if (panel.open && $("#pending-preview")) preview();
  } catch {
    loadFailed = true;
    if (panel.open && $("#pending-preview")) preview();
    records.innerHTML = empty(
      "Listings couldn’t load",
      "Check your connection and try again.",
      "retry",
      "Try again",
    );
    records.setAttribute("aria-busy", "false");
  }
}
initialize();
