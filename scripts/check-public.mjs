// After the address becomes public: what a visitor without a sign-in gets, and whether the daily limit holds.
// Run it from outside once this network address has used its two registrations for the day.
// Usage: node scripts/check-public.mjs https://address
import assert from "node:assert/strict";

const base = process.argv[2].replace(/\/$/, "");
const get = (path) => fetch(`${base}${path}`, { redirect: "manual" });
for (const path of ["/", "/privacy", "/app.js", "/app.css", "/i18n.js", "/health", "/v1/samples"]) assert.equal((await get(path)).status, 200, path);
assert.match((await get("/")).headers.get("content-security-policy"), /default-src 'none'/);
assert.ok((await (await get("/llms.txt")).text()).includes(`${base}/mcp`), "the guide shows another address");
assert.equal((await get("/v1/profiles/prf_00000000000000000000000000000000")).status, 401);
console.log("pages, guide and access OK");

// A caller must not get more by claiming to be someone else.
const draft = { nickname: "check", looking_for: "friends_first", lines: ["I like tea."], locale: "en" };
for (const forged of [{}, { "fly-client-ip": "203.0.113.7" }, { "x-forwarded-for": "203.0.113.8" }, { "x-sprite-id": "", "x-sprite-public-internet": "" }]) {
  const reply = await fetch(`${base}/v1/profiles`, { method: "POST", headers: { "content-type": "application/json", ...forged }, body: JSON.stringify(draft) });
  const body = await reply.json();
  if (reply.status === 201) await fetch(`${base}/v1/profiles/${body.id}`, { method: "DELETE", headers: { authorization: `Bearer ${body.token}` } });
  assert.equal(body.error?.code, "visitor_limit", `registered with ${JSON.stringify(forged)}`);
}
console.log("daily limit holds\nPUBLIC CHECK PASSED");
