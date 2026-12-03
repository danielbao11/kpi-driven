import {
  INTERESTS,
  parsePreferences,
  rankEvents,
  pickEdition,
  briefDescription,
  audience,
  eventKind,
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
import { downloadCalendar, downloadSavedCalendar } from "./calendar-file.js";
import { reply, CHAT_EXAMPLES } from "./chat.js";
import { icon, mountIcons } from "./icons.js";

window.bulletinStarted = true;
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
let showRestricted = false;
try {
  showRestricted = Boolean(
    localStorage.getItem("berkeley-bulletin:show-restricted"),
  );
} catch {
  /* Browser storage may be unavailable. */
}
const dateNow = () => new Date();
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
    ? "Change your topics"
    : "Pick your topics";
}
function setMode(next, scroll = false) {
  if (location.hash === "#about") {
    history.replaceState(null, "", location.pathname + location.search);
    showPage();
  }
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
  const marked = saved.has(e.id);
  // The left column answers "when" at a glance. Day headings carry the date,
  // and the footer notes that times are Pacific.
  const startedEarlier = dayKey(e.start) < dayKey(dateNow());
  const when = e.allDay
    ? note
      ? "Daily"
      : "All day"
    : startedEarlier
      ? "Since " + fmt(e.start, { month: "short", day: "numeric" })
      : fmt(e.start, { hour: "numeric", minute: "2-digit" });
  return (
    '<article class="record"><time class="when" datetime="' +
    safe(e.start) +
    '">' +
    safe(when) +
    "</time>" +
    '<div><h4><button type="button" data-event="' +
    safe(e.id) +
    '">' +
    (eventKind(e) ? '<span class="kind">' + safe(eventKind(e)) + "</span>" : "") +
    safe(clean(e.title)) +
    "</button></h4>" +
    '<div class="record-meta"><span>' +
    glyph("pin") +
    safe(clean(displayLocation(e))) +
    "</span>" +
    (note ? "<span>" + glyph("clock") + safe(note) + "</span>" : "") +
    (audience(e)
      ? '<span class="audience-tag">' + (audience(e) === "staff" ? "Staff" : "Grad") + "</span>"
      : "") +
    (food
      ? '<span class="food-badge">' + glyph("food") + safe(food) + "</span>"
      : "") +
    "</div></div>" +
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
  const ranked =
    mode === "saved"
      ? candidates.sort(
          (a, b) =>
            Date.parse(a.start) - Date.parse(b.start) ||
            a.title.localeCompare(b.title),
        )
      : rankEvents(candidates, activeProfile, now);
  // Staff-only and grad-focused listings are hidden unless asked for.
  const restricted =
    mode === "saved" ? 0 : ranked.filter((e) => audience(e)).length;
  const rows =
    showRestricted || !restricted ? ranked : ranked.filter((e) => !audience(e));
  for (const button of document.querySelectorAll("[data-mode]"))
    button.setAttribute("aria-pressed", button.dataset.mode === mode);
  markNavigation();
  $("#saved-count").textContent = upcomingSaved.length
    ? " (" + upcomingSaved.length + ")"
    : "";
  $("#list-title").textContent =
    mode === "saved" ? "Saved" : "Upcoming";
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
        "Try a different day or topic.",
        "reset",
        "Clear filters",
      );
    else if (mode === "saved")
      markup = empty(
        saved.size ? "No upcoming saved events" : "Nothing saved yet",
        saved.size
          ? "Events you saved have already happened."
          : "Tap the bookmark on any event to keep it here.",
        "browse",
        "See all events",
      );
    else if (mode === "personal" && profile.interests.length)
      markup = empty(
        "No upcoming matches",
        "Nothing coming up for these topics. Try adding another.",
        "preferences",
        "Change topics",
      );
    else
      markup = empty(
        "No upcoming listings",
        "The campus calendar came back empty.",
        "retry",
        "Try again",
      );
  } else if (mode === "personal" && !profile.interests.length) {
    markup =
      '<div class="prompt"><span>Pick a few topics and this tab shows what fits.</span><button class="text-action" data-action="preferences">Pick topics</button></div>' +
      markup;
  }
  if (mode === "saved" && rows.length > 1)
    markup =
      '<div class="saved-export"><button type="button" class="button outline" data-export-saved>' +
      glyph("calendar") +
      "Add all " +
      rows.length +
      ' to your calendar</button><span class="helper">One .ics file for Apple, Google or Outlook Calendar.</span></div>' +
      markup;
  if (restricted)
    markup +=
      '<p class="restricted-note">' +
      (showRestricted
        ? "Including " + restricted + " staff and grad events. "
        : restricted +
          (restricted === 1 ? " staff or grad event" : " staff and grad events") +
          " hidden. ") +
      '<button type="button" class="text-action" data-restricted>' +
      (showRestricted ? "Hide them" : "Show them") +
      "</button></p>";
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
    heading("Your topics") +
      '<form id="pref-form"><label class="field-label" for="request">Type what you’re into</label><textarea id="request" rows="2" placeholder="AI talks and startup stuff, weekly" aria-describedby="request-response"></textarea><p id="request-response" class="response" aria-live="polite"></p>' +
      '<fieldset><legend>Or tap topics</legend><div class="chips" id="interest-chips">' +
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
      '<fieldset><legend>Email me</legend><div class="frequency">' +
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
      '<p class="helper">Saved in this browser. The email is a separate sign-up.</p><div class="dialog-actions"><button class="button primary" type="submit">Save</button><button class="button" type="button" data-action="close">Cancel</button></div></form>',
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
  return cap(draft.frequency) + " email: " + profileLabel(draft) + ".";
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
      "Didn’t catch a topic there. Try something like “workshops” or “weekly”.";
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
function detail(id, fromChat = false) {
  const e = data.events.find((item) => item.id === id);
  if (!e) return;
  show(
    heading(clean(e.title)) +
      '<p class="eyebrow">' +
      safe(
        [
          eventKind(e),
          ...(e.tags || []),
          { staff: "For staff", grad: "Grad-focused" }[audience(e)],
        ]
          .filter(Boolean)
          .join(" · ") || "Campus event",
      ) +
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
      "Apple or Outlook calendar (.ics)</button></p>" +
      (fromChat
        ? '<p class="back-to-chat"><button type="button" class="text-action" data-action="ask">← Back to chat</button></p>'
        : ""),
  );
  history.replaceState(null, "", "#event=" + encodeURIComponent(id));
}

// "Ask the Bulletin": a conversation about campus events. The answers come
// from js/chat.js and the conversation lasts for this visit.
const chat = { log: [], state: {} };
function chatEventCard({ event: e, why }) {
  return (
    '<li class="chat-event"><button type="button" data-chat-event="' +
    safe(e.id) +
    '">' +
    (eventKind(e) ? '<span class="kind">' + safe(eventKind(e)) + "</span>" : "") +
    '<span class="chat-event-title">' +
    safe(clean(e.title)) +
    "</span></button><span class=\"chat-event-meta\">" +
    safe(formatWhen(e)) +
    " · " +
    safe(clean(displayLocation(e))) +
    "</span>" +
    (why ? '<span class="chat-why">' + safe(why) + "</span>" : "") +
    "</li>"
  );
}
function chatMessage(entry, index) {
  if (entry.role === "you")
    return '<div class="chat-msg you"><p>' + safe(entry.text) + "</p></div>";
  const latest = index === chat.log.length - 1;
  return (
    '<div class="chat-msg bot"><p>' +
    safe(entry.text) +
    "</p>" +
    (entry.events?.length
      ? '<ul class="chat-events">' + entry.events.map(chatEventCard).join("") + "</ul>"
      : "") +
    (entry.preferences && latest
      ? '<div class="chat-actions"><button type="button" class="button primary" data-chat-save>Save these topics</button></div>'
      : "") +
    (entry.chips?.length && latest
      ? '<div class="chat-chips">' +
        entry.chips
          .map((chip) => '<button type="button" class="chip" data-chip="' + safe(chip) + '">' + safe(chip) + "</button>")
          .join("") +
        "</div>"
      : "") +
    "</div>"
  );
}
function renderChat() {
  const log = $("#chat-log");
  if (!log) return;
  log.innerHTML = chat.log.map(chatMessage).join("");
  mountIcons(log);
  log.lastElementChild?.scrollIntoView({ block: "end" });
}
function openChat() {
  if (!chat.log.length)
    chat.log.push({
      role: "bot",
      text: "Hi! Ask me what’s happening on campus, like free food tonight or AI talks this week. I’ll find events and say why each one fits.",
      chips: CHAT_EXAMPLES,
    });
  show(
    heading("Ask the Bulletin") +
      '<div id="chat-log" class="chat-log" role="log" aria-live="polite"></div>' +
      '<form id="chat-form" class="chat-form"><label class="sr" for="chat-input">Your question</label><input id="chat-input" autocomplete="off" placeholder="Free food this week?" maxlength="200"><button type="submit" class="button primary" aria-label="Send">' +
      glyph("send") +
      "</button></form>",
  );
  renderChat();
  $("#chat-input").focus({ preventScroll: true });
}
async function sendChat(text) {
  const message = String(text || "").trim();
  if (!message) return;
  chat.log.push({ role: "you", text: message });
  if (!ready) {
    chat.log.push({ role: "bot", text: "Still loading events. Try again in a moment." });
    renderChat();
    return;
  }
  const answer = reply(message, chat.state, {
    events: data.events,
    now: dateNow(),
    profile,
    includeRestricted: showRestricted,
  });
  chat.state = answer.state;
  chat.log.push({ role: "bot", ...answer });
  renderChat();
}
document.addEventListener("submit", (event) => {
  if (event.target.id !== "chat-form") return;
  event.preventDefault();
  const input = $("#chat-input");
  sendChat(input.value);
  input.value = "";
  input.focus({ preventScroll: true });
});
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
    signal("That event isn’t on the calendar anymore.");
  }
}
window.addEventListener("hashchange", openFromLink);

// About is its own page at #about. Every other address shows the board.
function showPage() {
  const about = location.hash === "#about";
  const wasAbout = !$("#about-page").hidden;
  $("#board-page").hidden = about;
  $("#about-page").hidden = !about;
  document.title = about
    ? "About · Berkeley Bulletin"
    : "Berkeley Bulletin · Campus events";
  markNavigation();
  if (about && !wasAbout) {
    window.scrollTo({ top: 0 });
    $("#about-title").focus({ preventScroll: true });
  }
}
function markNavigation() {
  const about = !$("#about-page").hidden;
  const browse = $("[data-browse]");
  const aboutLink = $("[data-about]");
  browse.classList.toggle("active", !about && mode !== "saved");
  $("[data-action=saved]").classList.toggle("active", !about && mode === "saved");
  aboutLink.classList.toggle("active", about);
  if (about) aboutLink.setAttribute("aria-current", "page");
  else aboutLink.removeAttribute("aria-current");
}
window.addEventListener("hashchange", showPage);
showPage();
function subscription() {
  const site = currentSiteBase();
  const feed = getDigestFeedUrl(profile, site);
  show(
    heading("Get it by email") +
      '<p class="dialog-intro">' +
      safe(cap(profile.frequency)) +
      ", up to five events: " +
      safe(profileLabel(profile)) +
      ".</p>" +
      '<ol class="instruction-list"><li>Hit the button below. It opens Blogtrottr, a free email service, with your feed filled in.</li><li>Type your email and leave delivery on “As soon as possible”.</li><li>Click the confirmation link they send you.</li></ol>' +
      '<div class="dialog-actions"><a class="button primary" href="' +
      url(getSubscriptionUrl(profile, site)) +
      '" target="_blank" rel="noopener">Sign up on Blogtrottr' +
      glyph("external") +
      '</a><button class="button" data-action="preferences">Change topics</button></div>' +
      '<p class="helper delivery-note">Blogtrottr is free but shows ads. Changing topics later means signing up again with the new link, then unsubscribing from the old email.</p>' +
      '<label class="field-label" for="feed-url">RSS feed link</label><div class="copy-input"><input id="feed-url" readonly value="' +
      safe(feed) +
      '"><button class="button outline" data-action="copy">Copy link</button></div><p class="response" id="copy-result" role="status"></p>',
  );
}
function preview() {
  if (!ready) {
    const message = loadFailed
      ? empty(
          "Calendar unavailable",
          "Couldn’t reach the campus calendar.",
          "retry",
          "Try again",
        )
      : '<p class="placeholder" role="status">Loading events…</p>';
    show(
      heading("Email preview") +
        '<div id="pending-preview">' +
        message +
        "</div>",
    );
    return;
  }
  const rows = pickEdition(
    data.events.filter((e) => !audience(e)),
    profile,
    dateNow(),
  );
  show(
    heading("Email preview") +
      '<p class="dialog-intro">Roughly what your next email would say, based on today’s listings.</p>' +
      '<div class="paper-mail"><h3 class="mail-head">Your ' +
      safe(profile.frequency) +
      ' picks</h3><p class="helper">' +
      safe(profileLabel(profile)) +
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
              const about = briefDescription(e);
              return (
                (i && day === fmt(rows[i - 1].start, { weekday: "long", month: "short", day: "numeric" })
                  ? ""
                  : '<div class="mail-day">' + safe(day) + "</div>") +
                '<div class="mail-item"><h3><a href="' +
                url(e.url) +
                '" target="_blank" rel="noopener">' +
                (eventKind(e) ? '<span class="kind">' + safe(eventKind(e)) + "</span>" : "") +
                safe(clean(e.title)) +
                "</a></h3><p>" +
                safe(formatWhen(e)) +
                " · " +
                safe(clean(displayLocation(e))) +
                "</p>" +
                (about ? '<p class="mail-desc">' + safe(clean(about)) + "</p>" : "") +
                (food ? '<p class="mail-food">🍴 ' + safe(food) + "</p>" : "") +
                "</div>"
              );
            })
            .join("")
        : '<p class="placeholder">No upcoming matches. Try another interest.</p>') +
      "</div>" +
      '<div class="dialog-actions"><button class="button primary" data-action="subscribe">' +
      glyph("mail") +
      'Get it by email</button><button class="button" data-action="preferences">Change topics</button></div>',
  );
}
const actions = {
  ask: openChat,
  preferences: editPreferences,
  preview,
  subscribe: subscription,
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
      signal("Link copied.");
    } catch {
      signal("Copy this page’s address to share the event.");
    }
  },
  copy: async () => {
    const field = $("#feed-url");
    try {
      await navigator.clipboard.writeText(field.value);
      $("#copy-result").textContent =
        "Copied.";
    } catch {
      field.select();
      $("#copy-result").textContent =
        "Selected. Copy it from here.";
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
  if (b.dataset.chip) {
    sendChat(b.dataset.chip.replace(/\s*\(\d+ left\)$/, ""));
    $("#chat-input")?.focus({ preventScroll: true });
    return;
  }
  if (b.dataset.chatEvent) {
    detail(b.dataset.chatEvent, true);
    return;
  }
  if (b.hasAttribute("data-chat-save")) {
    const offer = [...chat.log].reverse().find((entry) => entry.preferences);
    if (!offer) return;
    profile = {
      interests: INTERESTS.filter((t) => offer.preferences.interests.includes(t)),
      frequency: offer.preferences.frequency,
    };
    const persisted = await writePreferences(profile);
    syncEdition();
    delete offer.preferences;
    chat.log.push({
      role: "bot",
      text:
        (persisted ? "Saved! " : "Saved for this visit. ") +
        "Your For you tab now shows these topics. To get the email, use Get it by email.",
      chips: ["What’s on this week for me?"],
    });
    renderChat();
    setMode("personal");
    return;
  }
  if (b.hasAttribute("data-export-saved")) {
    const now = dateNow();
    const upcoming = data.events
      .filter((e) => saved.has(e.id) && isUpcoming(e, now))
      .sort((a, c) => Date.parse(a.start) - Date.parse(c.start));
    if (upcoming.length) {
      downloadSavedCalendar(upcoming);
      signal(
        "Downloaded " +
          upcoming.length +
          " events. Open the file to add them to your calendar.",
      );
    }
    return;
  }
  if (b.hasAttribute("data-restricted")) {
    showRestricted = !showRestricted;
    try {
      localStorage.setItem(
        "berkeley-bulletin:show-restricted",
        showRestricted ? "1" : "",
      );
    } catch {
      /* The choice still applies for this visit. */
    }
    render();
    records.querySelector("[data-restricted]")?.focus({ preventScroll: true });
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
      ? "Saved. Showing events for you."
      : "Updated for this visit.",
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
  refreshVisibleRows();
  // Re-evaluate approaching end times and the Today heading across Pacific midnight.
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
      (data.cached ? "Offline copy from " : "From the UC Berkeley Events calendar, updated ") +
      fmt(data.updatedAt, { month: "short", day: "numeric" }) +
      ". Times are Pacific.";
    if (document.hidden) render();
    else refreshClock();
    openFromLink();
    if (panel.open && $("#pending-preview")) preview();
  } catch {
    loadFailed = true;
    if (panel.open && $("#pending-preview")) preview();
    records.innerHTML = empty(
      "Couldn’t load events",
      "Check your connection and try again.",
      "retry",
      "Try again",
    );
    records.setAttribute("aria-busy", "false");
  }
}
initialize();

// Home-screen installs open instantly and keep working offline.
if ("serviceWorker" in navigator && window.isSecureContext)
  navigator.serviceWorker.register("./sw.js").catch(() => {
    /* The site works the same without it. */
  });
