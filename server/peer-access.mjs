import { identifiers,crmId } from "./deal-access.mjs";

// Lookup for a shared line only. Private account contacts stay on the local
// side of the workspace join. Never use this cache to grant a user access.
export function companyPeerReader(origin,token,request=fetch) {
  const cache=new Map();
  function store(key,result) {
    if (cache.size>=2048) cache.delete(cache.keys().next().value);
    cache.set(key,{until:Date.now()+25000,result});
  }
  async function lookup(uid,key) {
    if (!origin || !token || !crmId(uid)) return false;
    const query=key.replace(/^(?:[+]|tg:|tgid:|maxid:)/,"");
    if (!/^[a-z0-9_]{3,32}$/i.test(query)) return false;
    for(const type of ["contacts","leads"]) {
      const url=new URL("/api/v4/"+type,origin);
      url.search=new URLSearchParams({query,limit:"100",...(type==="contacts"?{with:"leads"}:{})});
      const response=await request(url,{headers:{Authorization:"Bearer "+token,"X-Context-User-ID":uid},
        redirect:"error",signal:AbortSignal.timeout(8000)});
      if(response.status===204) continue;
      if(!response.ok) throw Error("CRM verification failed");
      const items=(await response.json())._embedded?.[type];
      if(!Array.isArray(items)) throw Error("Invalid CRM result");
      if(items.some(item=>crmId(item.id) && identifiers(item).has(key) &&
          (type==="leads" || item._embedded?.leads?.some(lead=>crmId(lead.id))))) return true;
    }
    return false;
  }
  async function check(uid,keys) {
    for(const key of new Set(keys)) {
      let entry=cache.get(key);
      if (!entry || entry.until<=Date.now()) {
        const result=lookup(uid,key);
        store(key,result);
        entry=cache.get(key);
        result.catch(()=>{if(cache.get(key)===entry)cache.delete(key);});
      }
      if(await entry.result) return true;
    }
    return false;
  }
  check.remember=deal=>{
    if (deal.type==="leads" && crmId(deal.id))
      for(const key of deal.keys.keys()) store(key,true);
  };
  return check;
}
