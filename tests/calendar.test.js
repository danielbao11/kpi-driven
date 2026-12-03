import assert from "node:assert/strict";
import test from "node:test";
import { calendarFile } from "../js/calendar-file.js";

test("saved events export as one calendar file with every event", () => {
  const events = [
    {
      id: "a1",
      title: "Robotics talk; part 1",
      start: "2027-02-01T12:00:00-08:00",
      end: "2027-02-01T13:00:00-08:00",
      location: "Soda Hall, Room 306",
      url: "https://events.berkeley.edu/event/1",
    },
    {
      id: "b2",
      title: "Exhibit",
      start: "2027-02-02T00:00:00-08:00",
      end: "2027-02-03T00:00:00-08:00",
      allDay: true,
    },
  ];
  const ics = calendarFile(events, new Date("2027-01-01T00:00:00Z"));
  assert.equal(ics.match(/BEGIN:VEVENT/g).length, 2);
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
  assert.match(ics, /UID:a1@berkeley-bulletin/);
  assert.match(ics, /SUMMARY:Robotics talk\\; part 1/);
  assert.match(ics, /LOCATION:Soda Hall\\, Room 306/);
  assert.match(ics, /DTSTART:20270201T200000Z/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270202/);
  assert.ok(ics.split("\r\n").every((line) => new TextEncoder().encode(line).length <= 75));
});
