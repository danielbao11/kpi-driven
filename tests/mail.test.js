import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("a previous issue belongs to its publication site as well as its period", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bulletin-feed-origin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = join(dir, "events.json");
  const out = join(dir, "feeds");
  const script = fileURLToPath(
    new URL("../scripts/mail-feeds.mjs", import.meta.url),
  );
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
