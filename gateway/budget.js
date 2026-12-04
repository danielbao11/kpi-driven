import { ChatError, dateKey } from './validation.js';
// One global Durable Object; reserve before EVERY model attempt, including failures.
export async function reserve(storage, env, now = Date.now(), tokens = 32000) {
  const limits = ['RPM','RPD','TPM'].map(k => Number(env[`GEMINI_FREE_${k}`]));
  if (!storage?.transaction || limits.some(n => !Number.isSafeInteger(n) || n <= 0)) throw new ChatError('quota_not_configured', 503);
  if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > 32000) throw new ChatError('context_too_large', 413);
  const [rpm,rpd,tpm] = limits, day = dateKey(now);
  await storage.transaction(async tx => {
    const old = await tx.get('budget') || {};
    const recent = (old.recent || []).map(t => typeof t === 'number' ? {at:t,tokens:32000} : t).filter(t => t.at > now - 60000);
    // Serialized UTF-8 bytes conservatively bound text input tokens, including declarations.
    if (recent.length >= Math.min(3, Math.floor(rpm * .8)) || recent.reduce((n,t)=>n+t.tokens,0)+tokens > Math.floor(tpm * .8) || (old.day === day ? old.count : 0) >= Math.min(12, Math.floor(rpd * .8))) throw new ChatError('demo_budget_exhausted', 429);
    await tx.put('budget', {day, count:(old.day === day ? old.count : 0)+1, recent:[...recent,{at:now,tokens}]});
  });
}
