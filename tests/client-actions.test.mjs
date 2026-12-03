import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { organizationSms } from "../server/organization-sms.mjs";

test("paired SIM, access and actual handset availability are distinct", () => {
  const sims = [];
  const service = {
    overview: () => ({ connected: false }),
    devices: { routes: () => sims, online: (s) => s.online },
  };
  const summary = () =>
    organizationSms(service, { uid: "1" }, { granted: (id) => id === "work" });
  assert.equal(summary().connected, false);
  sims.push({ id: "other", device: "d", name: "private" });
  assert.deepEqual(summary(), { connected: true, senders: [] });
  sims.push({ id: "work", device: "d", name: "Office", online: false });
  assert.deepEqual(summary().senders, [{ name: "Office", online: false }]);
  sims[1].online = true;
  assert.equal(summary().senders[0].online, true);
});

test("a lost response retries only the unconfirmed ID and overlapping clicks do not dispatch", async () => {
  const scope = {
    window: { addEventListener() {} },
    document: { getElementById: () => ({ addEventListener() {} }) },
  };
  vm.runInNewContext(
    readFileSync(
      new URL("../dist/conversation-actions.js", import.meta.url),
      "utf8",
    ),
    scope,
  );
  const batch = { text: "Test", rows: [{ id: "first" }, { id: "second" }] },
    calls = [];
  const run = () =>
    scope.deliverBatch(
      batch,
      async ({ id }) => {
        calls.push(id);
        if (calls.length === 2) throw Error("connection lost");
        return { id, status: "sent" };
      },
      () => {},
    );
  await Promise.all([run(), run()]);
  await run();
  assert.deepEqual(calls, ["first", "second", "second"]);
  assert.ok(batch.rows.every((x) => x.confirmed));
});
