# Berkeley Bulletin

[Open the bulletin](https://danielbao11.github.io/kpi-driven/)

KPI Driven’s Fall 2026 Codebase Ramp Up Program project helps Berkeley students discover campus events and receive a personal email edition. The board uses real data from [UC Berkeley Events](https://events.berkeley.edu/). Its daily refresh looks 35 days ahead.

## A two-minute demo

1. Open **Pick your topics** and type “Send me AI research talks and workshops weekly.” The topic chips update as you type. Save, and the For you tab lists matching events by day and time.
2. Open **Ask a question** and try “free food this week”, then “what about tomorrow?”, “only seminars” or “email me weekly about startups”. Each answer lists matching events with the reason they match, suggests follow-ups that will find something, and loosens the request (saying how) when nothing matches exactly. It runs on the device with rules in `js/chat.js`, so it needs no API key.
3. Use the **When** menu to narrow the board to today, this weekend or this week. Exhibits and gym or building hours that repeat every day sit in the collapsed **Exhibits & recurring hours** row, and the orange bar shows events with free food.
4. Open an event for its time, venue, organizer, official listing and calendar links, or use the calendar icon on any row to add it to Google Calendar in one click. **Share link** copies an address that opens that event directly. Bookmark it, then reopen the site to see that the device remembers it.
5. Under **Change topics**, enter “Only startups, monthly.” Save and open **Preview the email** to see how the picks and cadence changed.
6. Open **Email edition** and select **Sign up on Blogtrottr**. Blogtrottr opens with your personalized feed address already filled in. Enter your own email there, leave the delivery setting on “As soon as possible” and confirm in your inbox. Each email links to unsubscribe. A different topic selection or cadence has a different feed URL, so replace an old subscription to change what reaches your inbox.

## How the demo works

The browser imports the daily snapshot into IndexedDB and retrieves event and preference records during the main user journey. The importer consolidates cross-listings and stores topic weights with the phrases that produced them. The recommendation engine removes expired records, scores topics using the event title, category and description, and shows the nearest matching occurrence of recurring events. The natural-language preference editor recognizes seven campus-interest categories and supports additions, removals (“everything but workshops”, “nothing about careers”) and changes of cadence. It uses transparent rules and runs on the device.

Staff-only events and grad-focused ones such as dissertation talks are hidden by default, with a link on the board to show them, and emails leave them out. The Saved view can export every saved event as one calendar file. On a phone, Add to Home Screen installs the site as an app that opens offline with the last events it loaded.

The site uses its light paper theme by default. The moon button in the header switches to dark mode, and the device remembers the choice.

The public Pages workflow creates an RSS edition for each combination of interests and daily, weekly or monthly delivery. A stable issue ID prevents duplicate deliveries within an edition period. Weekly issues turn over on Monday and monthly issues on the first of the month in Berkeley time. Delivery begins after the subscriber confirms with Blogtrottr and the provider detects a new issue. The board and preview always use current listings. Published issues keep their original picks and timestamp. If two departments list the same talk, a correction can remove the duplicate row in the public feed under the original issue ID. The full email address and subscription confirmation stay with the delivery service. The free plan includes ads. [Delivery help](https://blogtrottr.com/help)

The scheduled job runs at 14:17 UTC on a standard public GitHub Actions runner. If the campus calendar is unavailable, the build tries the latest published snapshot. The board displays its actual update date and removes events that have already ended.

## Run locally

Requires Python 3.9+ to serve or refresh listings and Node.js 22+ to generate RSS feeds. There are no package dependencies or API keys.

```sh
python3 -m http.server 8080
```

Open http://localhost:8080. Run `npm test` for the ranking, preference, calendar, newsletter scheduling and calendar importer regression tests. To refresh the bundled calendar or build email feeds, run the following from the repository root.

```sh
python3 scripts/refresh_events.py
node scripts/mail-feeds.mjs --out _site/feeds
```

## Credits

Designed and built by Daniel, Irene, Paul and Kate for Codebase’s Fall 2026 Ramp Up Program. Campus photo by [Charlie Nguyen (brainchildvn)](https://commons.wikimedia.org/wiki/File:UCBerkeleyCampus.jpg), licensed under [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/), cropped and tinted. DM Sans is bundled with its SIL Open Font License in the assets directory. This is an independent student project, not affiliated with UC Berkeley.
