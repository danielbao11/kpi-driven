export async function sendChat(endpoint, token, turn, signal, fetcher=fetch) {
  const url=new URL(endpoint,location.href);
  if (url.protocol !== 'https:' && !(['localhost','127.0.0.1'].includes(url.hostname) && url.protocol === 'http:')) throw new Error('invalid_endpoint');
  const response=await fetcher(url,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify(turn),signal,credentials:'omit',redirect:'error'});
  if (!response.ok) throw new Error(response.status === 429 ? 'quota_exhausted' : 'assistant_unavailable');
  const raw=await response.text();
  if (raw.length>20000) throw new Error('invalid_response');
  const data=JSON.parse(raw);
  if (typeof data.message !== 'string' || data.message.length>1600 || !Array.isArray(data.event_ids) || data.event_ids.length>5 || data.event_ids.some(id=>typeof id !== 'string') || data.model_generated !== true || !data.state || !['live-provider','mock-test'].includes(data.verification)) throw new Error('invalid_response');
  return data;
}
