import assert from "node:assert/strict";

// Only the packaged Compose test preloads this module. The app still fetches
// the card through its normal amoCRM adapter and enforces its normal ACL.
const fetchReal = globalThis.fetch;
const fixtureOrigin = "https://fixture.amocrm.ru";
const owner = process.env.BECHAT_FOUNDER_ID;

globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.origin !== fixtureOrigin) return fetchReal(input, options);

  const headers = new Headers(options?.headers);
  assert.equal(headers.get("authorization"), "Bearer compose-workbook-fixture");
  assert.equal(options?.method ?? "GET", "GET");
  const employee = headers.get("x-context-user-id");
  if (employee !== owner && employee !== "98") return new Response(null, {status: 404});
  const card = /^\/api\/v4\/leads\/(\d+)$/.exec(url.pathname)?.[1];
  if (!["42","43"].includes(card)) return new Response(null, {status: 404});
  assert.equal(url.searchParams.get("with"), "contacts");
  return Response.json({
    id: Number(card),
    name: "Workbook QA",
    responsible_user_id: Number(owner),
    custom_fields_values: [{
      field_code: "PHONE",
      values: [{value: card === "42" ? "+12025550101" : "+12025550102"}],
    }],
  });
};
