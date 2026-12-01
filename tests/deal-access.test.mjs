import assert from "node:assert/strict";
import test from "node:test";
import { dealReader, matchesDeal, recipientChoices } from "../server/deal-access.mjs";

test("a clicked phone uses only the identifiers of that contact and keeps CRM user context", async () => {
  const field = (field_name, value) => ({ field_name, values: [{ value }] });
  const calls = [];
  const read = dealReader(async (type, id, uid, withRelations) => {
    calls.push({ type, id, uid, withRelations });
    if (type === "leads") return {
      id, responsible_user_id: 21, _embedded: { contacts: [{ id: 32 }, { id: 33 }] },
    };
    return {
      id, name: "Контакт " + id,
      custom_fields_values: [
        field("Телефон", id === "32" ? "+79990000001" : "+79990000002"),
        field("Telegram", id === "32" ? "@example_one" : "@example_two"),
      ],
    };
  });
  const card = await read({ uid: 21 }, "leads", "100", "8 (999) 000-00-01");
  assert.equal(card.assigned, true);
  assert.deepEqual(recipientChoices(card, "Telegram").map(item => item.address), ["+79990000001", "@example_one"]);
  const row = (username) => ({ channel: "Telegram", meta: JSON.stringify({ username }) });
  assert.equal(matchesDeal(row("example_one"), card), true);
  assert.equal(matchesDeal(row("example_two"), card), false);
  assert.equal((await read({ uid: 22 }, "leads", "100")).assigned, false);
  await assert.rejects(() => read({ uid: 21 }, "leads", "100", "+79999999999"), { http: 404 });
  assert.equal(calls[0].withRelations, "contacts");
  assert.equal(calls[3].uid, "22");
});
