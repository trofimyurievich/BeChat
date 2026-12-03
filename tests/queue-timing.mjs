import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { fixture } from "./sms-fixture.mjs";

// Optional wall-clock experiment, not part of the fast unit suite.
let cleanup;
const {sync, enqueue, route, id, imports} = fixture({ after(fn) { cleanup=fn; } });
try {
  const start=performance.now(), expected=[id,enqueue(),enqueue(),enqueue()], waits=[];
  let events=[];
  while (waits.length<expected.length) {
    if (performance.now()-start>45000) throw Error("SMS queue stalled");
    const {jobs}=await sync(...events);
    events=[];
    if (jobs.length) {
      assert.equal(jobs.length,1);
      const job=jobs[0];
      assert.equal(job.id,expected[waits.length]);
      waits.push(Math.round(performance.now()-start));
      events.push({type:"sent",id:job.id,route,event:randomUUID()});
    }
    await delay(100);
  }
  await sync(...events);
  assert.deepEqual(imports,expected);
  console.log("One mock SIM, four queued, sync every 100ms, handoff ms",waits);
} finally { cleanup(); }
