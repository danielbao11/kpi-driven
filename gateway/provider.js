import { ChatError, LIMITS, boundedJson } from './validation.js';
import { DEFAULT_MODEL } from './agent.js';
export function geminiGenerator(env, storage, reserve, fetcher = fetch) {
  return async body => {
    const model = env.GEMINI_MODEL || DEFAULT_MODEL;
    if (model !== DEFAULT_MODEL || !env.GEMINI_API_KEY) throw new ChatError('provider_not_configured', 503);
    const serialized = JSON.stringify(body);
    if (new TextEncoder().encode(serialized).length > LIMITS.modelBody) throw new ChatError('context_too_large', 413);
    await reserve(storage, env, Date.now(), new TextEncoder().encode(serialized).length);
    let response;
    try { response = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method:'POST', redirect:'error', headers:{'content-type':'application/json','x-goog-api-key':env.GEMINI_API_KEY}, body:serialized, signal:AbortSignal.timeout(20000),
    }); } catch { throw new ChatError('provider_unavailable', 503); }
    if (!response.ok) throw new ChatError(response.status === 429 ? 'provider_quota_exhausted' : 'provider_unavailable', response.status === 429 ? 429 : 503);
    return boundedJson(response, LIMITS.modelResponse);
  };
}
