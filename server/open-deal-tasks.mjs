import { crmId } from "./deal-access.mjs";

export function openDealTasks(readCollection, onChange, now=Date.now) {
  const users = new Map();

  async function refresh(uid, cache, ids) {
    let changed = false;
    try {
      for (let offset=0; offset<ids.length; offset+=80) {
        const batch = ids.slice(offset, offset+80);
        const groups = new Map(batch.map(id=>[id,new Map()]));
        const rows = await readCollection("tasks",uid,"entity_id",batch,"",{
          entity_type:"leads", is_completed:"0",
        });
        for (const task of rows) {
          const bucket=groups.get(String(task.entity_id));
          if (!bucket || task.entity_type!=="leads" || task.is_completed!==false ||
              !Number.isSafeInteger(task.complete_till) || task.complete_till<=0 || !crmId(task.id)) continue;
          bucket.set(String(task.id),{
            id:String(task.id),lead:String(task.entity_id),deadline:task.complete_till,
            title:String(task.text||"").trim().slice(0,600),
          });
        }
        for (const [id,byId] of groups) {
          const tasks=[...byId.values()].sort((a,b)=>a.deadline-b.deadline||a.id.localeCompare(b.id));
          const old=cache.entries.get(id);
          if (!old || JSON.stringify(old.tasks)!==JSON.stringify(tasks)) changed=true;
          cache.entries.set(id,{tasks,until:now()+30000});
        }
      }
    } catch {
      cache.retryAt=now()+30000;
    } finally {
      cache.loading=false;
      if (changed) onChange(uid);
    }
  }

  return (uid, ids) => {
    if (!ids.length) return new Map();
    if (!users.has(uid)) {
      if (users.size>=80) users.delete(users.keys().next().value);
      users.set(uid,{entries:new Map(),loading:false,retryAt:0});
    }
    const cache=users.get(uid);
    const wanted=new Set(ids);
    const time=now();
    for (const [id,entry] of cache.entries) if (!wanted.has(id) && entry.until<=time) cache.entries.delete(id);
    const pending=ids.filter(id=>(cache.entries.get(id)?.until||0)<=time);
    if (pending.length && !cache.loading && cache.retryAt<=time) {
      cache.loading=true;
      void refresh(uid,cache,pending);
    }
    return new Map(ids.flatMap(id=>{
      const entry=cache.entries.get(id);
      // A brief outage shouldn't remove readable data. Expire old snapshots.
      return entry && entry.until+60000>time ? [[id,entry.tasks]] : [];
    }));
  };
}
