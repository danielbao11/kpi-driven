export class ChatError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
export const LIMITS = Object.freeze({ body: 16000, message: 700, history: 8, events: 5000, catalog: 2000000, rounds: 4, calls: 8, modelBody: 32000, modelResponse: 64000 });
export function object(value, allowed, required = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw new ChatError("invalid_arguments");
  return value;
}
export function text(value, max = LIMITS.message, allowEmpty = false) {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new ChatError("invalid_arguments");
  return value;
}
export function strings(value, max = 20, allowed = null) {
  if (!Array.isArray(value) || value.length > max) throw new ChatError("invalid_arguments");
  const result = value.map(item => text(item, 120));
  if (new Set(result).size !== result.length || (allowed && result.some(item => !allowed.includes(item)))) throw new ChatError("invalid_arguments");
  return result;
}
export async function boundedJson(response, max) {
  const reader = response.body?.getReader();
  if (!reader) throw new ChatError("invalid_response", 502);
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) { await reader.cancel(); throw new ChatError("request_too_large", 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw new ChatError("invalid_json"); }
  } finally { reader.releaseLock(); }
}

export function dateKey(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new ChatError("invalid_arguments");
  const fields = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date).map(p => [p.type, p.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
export function isoDate(value) {
  text(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + "T12:00:00Z")) || new Date(value + "T12:00:00Z").toISOString().slice(0, 10) !== value) throw new ChatError("invalid_arguments");
  return value;
}
