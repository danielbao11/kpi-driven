import { INTERESTS } from "./engine.js";

export const SITE_URL = "https://danielbao11.github.io/kpi-driven/";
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
