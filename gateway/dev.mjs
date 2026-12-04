// Loopback-only development adapter. Never deploy this HTTP server.
import http from 'node:http';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,extname} from 'node:path';
import worker,{ChatGateway} from './worker.js';
import {runAgent} from './agent.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const mock=process.argv.includes('--mock');
const port=Number(process.env.PORT || 8080);
const origin=`http://localhost:${port}`;
let env={};
if(!mock){
  try{for(const line of (await readFile(new URL('.dev.vars',import.meta.url),'utf8')).split('\n')){const match=line.match(/^([A-Z_]+)=(.*)$/);if(match)env[match[1]]=match[2].replace(/^"(.*)"$/,'$1');}}
  catch{console.error('Missing gateway/.dev.vars. Follow gateway/README.md; never paste credentials into chat.');process.exit(1);}
}
env={...env,LOCAL_DEVELOPMENT:'true',ALLOWED_ORIGINS:origin,CATALOG_URL:'https://kpi-driven-team.github.io/kpi-driven/data/events.json'};
const storeFile=new URL('.local/budget.json',import.meta.url);
let queue=Promise.resolve();
const storage={transaction(fn){const job=queue.then(async()=>{let data={};try{data=JSON.parse(await readFile(storeFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  const result=await fn({get:async key=>data[key],put:async(key,value)=>{data[key]=value;}});
  await mkdir(new URL('.local/',import.meta.url),{recursive:true});await writeFile(`${storeFile.pathname}.tmp`,JSON.stringify(data),{mode:0o600});await rename(`${storeFile.pathname}.tmp`,storeFile);return result;});queue=job.catch(()=>{});return job;}};
const durable=new ChatGateway({storage},env);
env.CHAT_GATEWAY={idFromName:x=>x,get:()=>({fetch:(url,init)=>durable.fetch(new Request(url,init))})};
http.createServer(async(req,res)=>{
 try{
  const pathname=new URL(req.url,origin).pathname;
  if(pathname==='/chat'){
   const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>16000){res.writeHead(413);res.end();return;}chunks.push(chunk);}
   let response;
   if(mock){
    const catalog=JSON.parse(await readFile(resolve(root,'data/events.json'),'utf8'));
    let call=0,ids=[];
    const result=await runAgent(JSON.parse(Buffer.concat(chunks).toString()),{catalog,generate:async body=>{
      if(call++===0)return {candidates:[{content:{role:'model',parts:[{functionCall:{name:'recommend_events',args:{}}}]}}]};
      const output=body.contents.at(-1).parts[0].functionResponse.response;ids=output.events?.map(e=>e.id)||[];
      return {candidates:[{content:{role:'model',parts:[{functionCall:{name:'respond_to_user',args:{message:'This is a fixed mock transport testing real tool execution and verified cards. No live Gemini request was made.',event_ids:ids}}}]}}]};
    }});
    response=Response.json({...result,verification:'mock-test'});
   }else response=await worker.fetch(new Request(origin+'/chat',{method:req.method,headers:req.headers,body:Buffer.concat(chunks)}),env);
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
  }
  if(mock && pathname==='/js/chat-config.js'){res.writeHead(200,{'content-type':'text/javascript','cache-control':'no-store'});res.end(`export const CHAT_ENDPOINT=${JSON.stringify(origin+'/chat')};`);return;}
  const path=resolve(root,'.'+decodeURIComponent(pathname==='/'?'/index.html':pathname));
  if(!path.startsWith(root) || pathname.split('/').some(p=>p.startsWith('.')) || /\/(gateway|tests|database)\//.test(pathname)){res.writeHead(404);res.end();return;}
  const content=await readFile(path);res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2','.webp':'image/webp','.png':'image/png'})[extname(path)]||'application/octet-stream','cache-control':'no-store'});res.end(content);
 }catch{res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:'local_demo_unavailable'}));}
}).listen(port,'127.0.0.1',()=>console.log(`${mock?'MOCK TEST TRANSPORT (no live Gemini)':'Local Gemini gateway'}: ${origin}`));
