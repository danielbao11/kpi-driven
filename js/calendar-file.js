import { calendarRange } from "./engine.js";
const utf8 = new TextEncoder();

function utcStamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function dateLines(event) {
  const [start, end] = calendarRange(event);
  const prefix = event.allDay ? ";VALUE=DATE:" : ":";
  return ["DTSTART" + prefix + start, "DTEND" + prefix + end];
}

function escapeText(value) {
  return String(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\n|\r/g, "\\n")
    .replace(/([,;])/g, "\\$1");
}

function foldLine(line) {
  let result = "";
  let bytes = 0;
  for (const character of line) {
    const width = utf8.encode(character).length;
    if (bytes + width > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += character;
    bytes += width;
  }
  return result;
}

export function downloadCalendar(event) {
  const title = event.title || "Berkeley event";
  const uid = event.id || [event.start, title].join("/");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Berkeley Bulletin//Campus events//EN",
    "BEGIN:VEVENT",
    "UID:" + escapeText(uid) + "@berkeley-bulletin",
    "DTSTAMP:" + utcStamp(new Date()),
    ...dateLines(event),
    "SUMMARY:" + escapeText(title),
  ];
  if (event.location) lines.push("LOCATION:" + escapeText(event.location));
  if (event.description)
    lines.push("DESCRIPTION:" + escapeText(event.description));
  if (event.url && URL.canParse(event.url)) {
    const url = new URL(event.url);
    if (["https:", "http:"].includes(url.protocol))
      lines.push("URL:" + url.href);
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  const content = lines.map(foldLine).join("\r\n") + "\r\n";
  const objectUrl = URL.createObjectURL(
    new Blob([content], { type: "text/calendar;charset=utf-8" }),
  );
  const slug = title
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  const link = document.createElement("a");
  link.download =
    "berkeley-" + (Array.from(slug).slice(0, 55).join("") || "event") + ".ics";
  link.href = objectUrl;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
