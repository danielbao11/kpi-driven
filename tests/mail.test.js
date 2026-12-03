import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync, gunzipSync } from "node:zlib";

const script = fileURLToPath(
  new URL("../scripts/mail-feeds.mjs", import.meta.url),
);

test("a previous issue belongs to its publication site as well as its period", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bulletin-feed-origin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = join(dir, "events.json");
  const out = join(dir, "feeds");
  await writeFile(fixture, JSON.stringify({ events: [] }));

  function publish(base, now) {
    execFileSync(process.execPath, [
      script,
      "--data",
      fixture,
      "--out",
      out,
      "--base",
      base,
      "--now",
      now,
    ]);
    return readFile(join(out, "weekly", "research.xml"), "utf8");
  }

  const original = "https://old.example/campus/";
  const first = await publish(original, "2026-12-01T17:00:00Z");
  assert.equal(await publish(original, "2026-12-02T17:00:00Z"), first);

  const moved = await publish(
    "https://new.example/bulletin/",
    "2026-12-02T17:00:00Z",
  );
  assert.match(
    moved,
    /https:\/\/new\.example\/bulletin\/feeds\/weekly\/research\.xml#2026-11-30/,
  );
  assert.doesNotMatch(moved, /old\.example/);
});

test("archived cross-listings lose only the later verified row", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bulletin-issued-listing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = join(dir, "events.json");
  const out = join(dir, "feeds");
  const archive = join(out, "editions.json.gz");
  const title =
    "How coastal plants respond to increasingly warm and dry summers";
  const first = {
    title,
    start: "2026-12-07T10:00:00-08:00",
    end: "2026-12-07T11:00:00-08:00",
    location: "Birge Hall, Room 110",
    url: "https://events.berkeley.edu/event/1",
    tags: ["Research"],
  };
  const second = {
    ...first,
    title: "Biology Colloquium: " + title,
    location: "Room 110, Birge Hall",
    url: "https://events.berkeley.edu/event/2",
    tags: ["Careers"],
  };
  // A shared official URL cannot prove which occurrence an archived row describes.
  const recurring = {
    ...second,
    url: "https://events.berkeley.edu/event/series",
  };
  const events = [
    first,
    second,
    recurring,
    {
      ...recurring,
      start: "2026-12-14T10:00:00-08:00",
      end: "2026-12-14T11:00:00-08:00",
    },
  ];
  await writeFile(data, JSON.stringify({ events }));
  const publish = () =>
    execFileSync(process.execPath, [
      script,
      "--data",
      data,
      "--out",
      out,
      "--now",
      "2026-12-01T17:00:00Z",
    ]);
  const readArchive = async () =>
    JSON.parse(gunzipSync(await readFile(archive)));
  publish();
  const history = await readArchive();
  const originals = structuredClone(history.editions);
  const researchRow =
    originals["feeds/daily/research.xml"].body.match(/<li[^>]*>.*?<\/li>/)[0];
  const careersRow =
    originals["feeds/daily/careers.xml"].body.match(/<li[^>]*>.*?<\/li>/)[0];
  assert.ok(careersRow.includes(second.url));
  const cases = [
    ["daily", "research", researchRow, careersRow, true],
    ["daily", "careers", careersRow, researchRow, true],
    [
      "weekly",
      "research",
      researchRow,
      careersRow.replace("20261207T180000Z", "20261214T180000Z"),
      false,
    ],
    [
      "weekly",
      "careers",
      researchRow,
      careersRow.replace(second.url, recurring.url),
      false,
    ],
    [
      "monthly",
      "research",
      researchRow,
      careersRow.replace("Add to Google Calendar", "Older template"),
      false,
    ],
    [
      "monthly",
      "careers",
      researchRow,
      careersRow.replace("Birge+Hall", "Different+Hall"),
      false,
    ],
  ];
  const expected = structuredClone(originals);
  for (const [frequency, topic, keep, next, verified] of cases) {
    const key = `feeds/${frequency}/${topic}.xml`;
    const template = originals[key].body;
    const inject = (rows) =>
      template.replace(/(<ol[^>]*>).*?<\/ol>/, (_, open) => open + rows + "</ol>");
    history.editions[key].body = inject(keep + next);
    expected[key].body = inject(verified ? keep : keep + next);
  }
  await writeFile(archive, gzipSync(JSON.stringify(history)));
  publish();
  assert.deepEqual((await readArchive()).editions, expected);
  publish();
  assert.deepEqual((await readArchive()).editions, expected);
});

test("the deployed site builds feed links from its own address", async () => {
  const { currentSiteBase, getDigestFeedUrl, SITE_URL } = await import(
    "../js/mail.js"
  );
  const renamed = currentSiteBase({
    href: "https://danielbao11.github.io/the-berkeley-bulletin/index.html",
  });
  assert.equal(renamed, "https://danielbao11.github.io/the-berkeley-bulletin/");
  assert.equal(
    getDigestFeedUrl({ interests: [], frequency: "daily" }, renamed),
    "https://danielbao11.github.io/the-berkeley-bulletin/feeds/daily/campus.xml",
  );
  assert.equal(currentSiteBase({ href: "http://localhost:8080/" }), SITE_URL);
  assert.equal(currentSiteBase(undefined), SITE_URL);
});
