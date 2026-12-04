import { ChatError, LIMITS, boundedJson } from './validation.js';
import { validateTurn, runAgent, DEFAULT_MODEL } from './agent.js';
import { validateCatalog } from './tools.js';
import { reserve } from './budget.js';
import { geminiGenerator } from './provider.js';
const json = (data, status=200, headers={}) => new Response(JSON.stringify(data), {status, headers:{'content-type':'application/json','cache-control':'no-store',...headers}});
export function configured(env) {
  if (env.DEMO_ENABLED !== 'true' || env.FREE_TIER_CONFIRMED !== 'true' || !env.DEMO_ACCESS_TOKEN || env.DEMO_ACCESS_TOKEN.length < 32 || !env.GEMINI_API_KEY || (env.GEMINI_MODEL || DEFAULT_MODEL) !== DEFAULT_MODEL) throw new ChatError('demo_not_configured',503);
}
async function equal(a,b) {
  const digest = s => crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
  const [x,y] = await Promise.all([digest(a),digest(b)]);
  return new Uint8Array(x).reduce((n,v,i)=>n | (v ^ new Uint8Array(y)[i]),0) === 0;
}
export default { async fetch(request,env) {
  const origin=request.headers.get('origin'), allowed=(env.ALLOWED_ORIGINS || '').split(',');
  const cors=allowed.includes(origin) ? {'access-control-allow-origin':origin,'vary':'Origin'} : {};
  try {
    if (!origin || !allowed.includes(origin)) throw new ChatError('origin_denied',403);
    if (new URL(request.url).pathname !== '/chat') throw new ChatError('not_found',404);
    if (request.method === 'OPTIONS') return new Response(null,{status:204,headers:{...cors,'access-control-allow-methods':'POST','access-control-allow-headers':'Content-Type,Authorization'}});
    if (request.method !== 'POST') throw new ChatError('method_denied',405);
    configured(env);
    // US-only, invitation-only adult demo. This is NOT sufficient for public rollout.
    if (request.cf?.country !== 'US' && !(env.LOCAL_DEVELOPMENT === 'true' && ['localhost','127.0.0.1'].includes(new URL(request.url).hostname))) throw new ChatError('region_denied',403);
    if (!await equal(request.headers.get('authorization') || '',`Bearer ${env.DEMO_ACCESS_TOKEN}`)) throw new ChatError('access_denied',401);
    if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new ChatError('invalid_request',415);
    const body=validateTurn(await boundedJson(request,LIMITS.body));
    if (!env.CHAT_GATEWAY) throw new ChatError('budget_unavailable',503);
    const stub=env.CHAT_GATEWAY.get(env.CHAT_GATEWAY.idFromName('global-demo-budget-v1'));
    const response=await stub.fetch('https://internal/chat',{method:'POST',body:JSON.stringify(body)});
    return new Response(response.body,{status:response.status,headers:{...cors,'content-type':'application/json','cache-control':'no-store'}});
  } catch (e) { return json({error:e instanceof ChatError ? e.code : 'assistant_unavailable'},e instanceof ChatError ? e.status : 503,cors); }
}};
export class ChatGateway {
  constructor(state,env) { this.storage=state.storage; this.env=env; }
  async fetch(request) {
    try {
      configured(this.env);
      const turn=validateTurn(await boundedJson(request,LIMITS.body));
      // Only the fixed publication catalog is fetched. No user/model supplied URLs.
      const url=new URL(this.env.CATALOG_URL);
      if (url.protocol !== 'https:' || url.hostname !== 'kpi-driven-team.github.io' || url.pathname !== '/kpi-driven/data/events.json' || url.search || url.hash) throw new ChatError('catalog_not_configured',503);
      const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw new ChatError('catalog_unavailable',503);
      const catalog=validateCatalog(await boundedJson(response,LIMITS.catalog));
      const result=await runAgent(turn,{catalog,model:this.env.GEMINI_MODEL || DEFAULT_MODEL,generate:geminiGenerator(this.env,this.storage,reserve)});
      return json(result);
    } catch(e) { return json({error:e instanceof ChatError ? e.code : 'assistant_unavailable'},e instanceof ChatError ? e.status : 503); }
  }
}
