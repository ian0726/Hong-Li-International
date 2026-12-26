interface Bucket {
  get(key:string):Promise<{text():Promise<string>}|null>;
  put(key:string,value:string):Promise<unknown>;
}
const paths=new Set(["/api/products","/api/settings","/api/categories","/api/brands"]);
const prefix="system/public-catalog-v1/";
const revisionKey=prefix+"revision";
const pending=new Map<string,Promise<Response>>();
function reply(body:string,state:string,time:number){
  return new Response(body,{headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","X-Catalog-Cache":state,"X-Catalog-Saved-At":new Date(time).toISOString()}});
}
export async function publicCatalogResponse(request:Request,bucket:Bucket,fetchLive:()=>Promise<Response>):Promise<Response>{
  const url=new URL(request.url);
  const mutation=!["GET","HEAD","OPTIONS"].includes(request.method) && /^\/api\/(products|categories|brands|settings|excel|catalog|uploads)(\/|$)/.test(url.pathname);
  if(mutation){
    const response=await fetchLive();
    if(response.ok){try{await bucket.put(revisionKey,crypto.randomUUID());}catch{console.error("Public catalog invalidation failed; cached data expires within five minutes");}}
    return response;
  }
  if(request.method!=="GET" || request.headers.has("cookie") || request.headers.has("authorization") || !paths.has(url.pathname))return fetchLive();
  let revision:string,entry:{revision:string;savedAt:number;body:string}|null=null;
  const key=prefix+url.pathname.slice(5)+".json";
  try {
    revision=await (await bucket.get(revisionKey))?.text() || "initial";
    const saved=await bucket.get(key);
    if(saved){const value=JSON.parse(await saved.text());if(value.revision===revision && typeof value.body==="string" && Number.isFinite(value.savedAt))entry=value;}
  }catch{return fetchLive();}
  if(entry && Date.now()-entry.savedAt<300000)return reply(entry.body,"HIT",entry.savedAt);
  const pendingKey=key+":"+revision;
  if(pending.has(pendingKey))return (await pending.get(pendingKey)!).clone();
  const work=(async()=>{
    try {
      const response=await fetchLive();
      if(response.ok && response.headers.get("content-type")?.includes("application/json") && !response.headers.has("set-cookie")){
        const body=await response.clone().text(),savedAt=Date.now();
        try{await bucket.put(key,JSON.stringify({revision,savedAt,body}));}catch{console.warn("Public catalog snapshot write failed");}
        return reply(body,"MISS",savedAt);
      }
      if(response.status>=500 && entry && Date.now()-entry.savedAt<86400000)return reply(entry.body,"STALE",entry.savedAt);
      return response;
    }catch(error){
      if(entry && Date.now()-entry.savedAt<86400000)return reply(entry.body,"STALE",entry.savedAt);
      throw error;
    }
  })();
  pending.set(pendingKey,work);
  try{return (await work).clone();}finally{pending.delete(pendingKey);}
}
