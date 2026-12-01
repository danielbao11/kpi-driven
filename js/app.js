import {
  INTERESTS,
  parsePreferences,
  rankEvents,
  calendarUrl,
  formatWhen,
} from "./engine.js";
import {
  loadBulletin,
  readPreferences,
  writePreferences,
  readSavedIds,
  writeSavedIds,
} from "./database.js";
import { getDigestFeedUrl, getSubscriptionUrl } from "./mail.js";
import { downloadCalendar } from "./calendar-file.js";
import { mountIcons } from "./icons.js";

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
$("#issue-date").textContent = fmt(dateNow(), {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});
$("#topic").insertAdjacentHTML(
  "beforeend",
  INTERESTS.map((t) => "<option>" + safe(t) + "</option>").join(""),
);
mountIcons();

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
  $("#search").value = "";
  render();
  if (scroll) $("#listings").scrollIntoView({ block: "start" });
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
function eventRow(e) {
  const marked = saved.has(e.id),
    ctx = mode === "personal" && profile.interests.length;
  const strongestTopic = [...(e.tags || [])].sort(
    (a, b) => (e.topicWeights?.[b] || 0) - (e.topicWeights?.[a] || 0),
  )[0];
  const category = e.matchedInterests?.[0] || strongestTopic || "Campus event";
  const time = e.allDay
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
    '</div><h3><button type="button" data-event="' +
    safe(e.id) +
    '">' +
    safe(clean(e.title)) +
    "</button></h3>" +
    '<div class="record-meta"><span>' +
    glyph("clock") +
    safe(time) +
    "</span><span>" +
    glyph("pin") +
    safe(clean(e.location || "See event listing")) +
    "</span></div>" +
    (ctx ? '<p class="reason">' + safe(e.reason) + "</p>" : "") +
    "</div>" +
    '<button type="button" class="row-save" aria-label="' +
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
    "</button></article>"
  );
}
function render() {
  if (!ready) return;
  const topic = $("#topic").value,
    search = $("#search").value.trim().toLowerCase();
  const activeProfile = mode === "personal" ? profile : defaultProfile;
  // Filter before de-duplicating occurrences so the saved date remains accessible.
  const candidates =
    mode === "saved" ? data.events.filter((e) => saved.has(e.id)) : data.events;
  let rows = rankEvents(candidates, activeProfile, dateNow());
  if (topic) rows = rows.filter((e) => e.tags?.includes(topic));
  if (search)
    rows = rows.filter((e) =>
      [e.title, e.location, e.organizer, e.description, ...(e.tags || [])]
        .join(" ")
        .toLowerCase()
        .includes(search),
    );
  for (const button of document.querySelectorAll("[data-mode]"))
    button.setAttribute("aria-pressed", button.dataset.mode === mode);
  $("[data-action=saved]").classList.toggle("active", mode === "saved");
  $("[data-browse]").classList.toggle("active", mode !== "saved");
  $("#saved-count").textContent = saved.size ? " (" + saved.size + ")" : "";
  $("#list-title").textContent =
    mode === "saved" ? "Saved events" : "The bulletin board";
  $("#results-summary").textContent =
    rows.length + " upcoming " + (rows.length === 1 ? "event" : "events");
  let markup = rows.slice(0, limit).map(eventRow).join("");
  if (!rows.length) {
    if (search || topic)
      markup = empty(
        "No listings match",
        "Try another topic or clear your search.",
        "reset",
        "Clear filters",
      );
    else if (mode === "saved")
      markup = empty(
        "Keep an event here",
        "Use the bookmark beside a listing to save it on this device.",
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
  $("#more").hidden = rows.length <= limit;
}
function show(markup) {
  content.innerHTML = markup;
  mountIcons(content);
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
  const title = $("#panel-title");
  if (title) title.focus({ preventScroll: true });
}
const heading = (t) =>
  '<h2 class="dialog-title" id="panel-title" tabindex="-1">' +
  safe(t) +
  "</h2>";
function editPreferences() {
  draft = { interests: [...profile.interests], frequency: profile.frequency };
  show(
    heading("Edit your interests") +
      '<p class="dialog-intro">Tell us what you want to hear about, or choose topics below.</p>' +
      '<form id="pref-form"><label class="field-label" for="request">In your own words</label><textarea id="request" rows="2" placeholder="Send me AI research talks and startup events weekly."></textarea><button type="button" class="interpret" data-action="apply-request">Apply request</button><p id="request-response" class="response" aria-live="polite"></p>' +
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
function summarizeManualChoice() {
  const field = $("#request");
  if (!field.value.trim()) return;
  if (!parsePreferences(field.value, draft).recognized)
    field.dataset.applied = field.value.trim();
  $("#request-response").textContent =
    "Selected for your " +
    draft.frequency +
    " edition: " +
    profileLabel(draft) +
    ".";
}
function applyRequest() {
  const text = $("#request").value.trim();
  if (!text) {
    $("#request-response").textContent =
      "Enter a request, or choose topics below.";
    return false;
  }
  const parsed = parsePreferences(text, draft);
  if (!parsed.recognized) {
    $("#request-response").textContent =
      "I couldn’t match that request. Try a topic below, such as workshops, or a frequency such as weekly.";
    return false;
  }
  draft = { interests: parsed.interests, frequency: parsed.frequency };
  updateDraft();
  $("#request-response").textContent =
    "Your " +
    draft.frequency +
    " edition will cover " +
    profileLabel(draft) +
    ".";
  $("#request").dataset.applied = text;
  return true;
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
      safe(clean(e.location || "See event listing")) +
      "</li><li>" +
      glyph("library") +
      safe(clean(e.organizer || e.source)) +
      "</li></ul>" +
      '<p class="event-desc">' +
      safe(clean(e.description)) +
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
      'Google Calendar</a><button class="button" data-ics="' +
      safe(id) +
      '">Download .ics</button></div>',
  );
}
function subscription() {
  const feed = getDigestFeedUrl(profile);
  show(
    heading("Get the email edition") +
      '<p class="dialog-intro">' +
      safe(cap(profile.frequency)) +
      " picks for " +
      safe(profileLabel(profile)) +
      ".</p>" +
      '<ol class="instruction-list"><li>Open your prefilled signup link below.</li><li>Enter your email at Blogtrottr and leave delivery on “As soon as possible.” Your feed sets the frequency.</li><li>Confirm the subscription in your inbox.</li></ol>' +
      '<div class="dialog-actions"><a class="button primary" href="' +
      url(getSubscriptionUrl(profile)) +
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
  const rows = rankEvents(data.events, profile, dateNow()).slice(0, 5);
  show(
    heading("Your email preview") +
      '<p class="dialog-intro">A preview with the listings available now. Delivered editions use the listings available at publication.</p>' +
      '<div class="paper-mail"><div class="eyebrow">Berkeley Bulletin · ' +
      safe(profile.frequency) +
      '</div><h3 class="mail-head">The Campus Edit.</h3><p class="helper">' +
      safe(profileLabel(profile)) +
      "</p>" +
      (rows.length
        ? rows
            .map(
              (e) =>
                '<div class="mail-item"><h3><a href="' +
                url(e.url) +
                '" target="_blank" rel="noopener">' +
                safe(clean(e.title)) +
                "</a></h3><p>" +
                safe(formatWhen(e)) +
                " · " +
                safe(clean(e.location)) +
                "</p><p>" +
                safe(e.reason) +
                "</p></div>",
            )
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
  "apply-request": applyRequest,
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
    const t = b.dataset.interest;
    draft.interests = draft.interests.includes(t)
      ? draft.interests.filter((i) => i !== t)
      : [...draft.interests, t];
    updateDraft();
    summarizeManualChoice();
    return;
  }
  if (b.dataset.save) {
    const id = b.dataset.save,
      add = !saved.has(id);
    if (add) saved.add(id);
    else saved.delete(id);
    const persisted = await writeSavedIds([...saved]);
    render();
    const replacement = [...records.querySelectorAll("[data-save]")].find(
      (el) => el.dataset.save === id,
    );
    (
      replacement ||
      records.querySelector("[data-save]") ||
      $("[data-action=saved]")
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
    draft.frequency = e.target.value;
    summarizeManualChoice();
  }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "pref-form") return;
  e.preventDefault();
  const input = $("#request");
  if (
    input.value.trim() &&
    input.value.trim() !== input.dataset.applied &&
    !applyRequest()
  ) {
    input.focus();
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
$("#topic").addEventListener("change", () => {
  limit = 7;
  render();
});
$("#more").addEventListener("click", () => {
  const shown = limit;
  limit += 7;
  render();
  const row = records.querySelectorAll(".record")[shown];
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
    render();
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
