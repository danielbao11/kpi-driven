import { INTERESTS } from "./engine.js";

// Fallback for local development and scripts. The deployed site and the Pages
// workflow use their real address, so renaming the repository needs no edit here.
export const SITE_URL = "https://danielbao11.github.io/kpi-driven/";

export function currentSiteBase(location = globalThis.location) {
  try {
    const page = new URL("./", location.href);
    const local = /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(page.hostname);
    return page.protocol === "https:" && !local ? page.href : SITE_URL;
  } catch {
    return SITE_URL;
  }
}
export const DELIVERY_SERVICE_URL = "https://blogtrottr.com/";
export const FREQUENCIES = ["daily", "weekly", "monthly"];

const topicSlug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-$/, "");

// Use stable topic names, so a change to the order of the chips preserves feed URLs.
export function getDigestFeedPath(profile = {}) {
  const topics = INTERESTS.filter((name) => profile.interests?.includes(name));
  const topic = topics.map(topicSlug).sort().join("_") || "campus";
  const frequency = FREQUENCIES.includes(profile.frequency)
    ? profile.frequency
    : "weekly";
  return `feeds/${frequency}/${topic}.xml`;
}

export function getDigestFeedUrl(profile = {}, siteBase = SITE_URL) {
  return new URL(getDigestFeedPath(profile), siteBase.replace(/\/?$/, "/"))
    .href;
}

export function getSubscriptionUrl(profile = {}, siteBase = SITE_URL) {
  const signup = new URL(DELIVERY_SERVICE_URL);
  signup.searchParams.set("subscribe", getDigestFeedUrl(profile, siteBase));
  return signup.href;
}
