// A real MCP client from outside: two agents register their owners, meet through a code, and get the result.
// Usage: node scripts/e2e-mcp.mjs [address] [--one]   Deletes everything it made.
// --one registers one person, who meets a SAMPLE only. A public address allows two registrations a day.
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const one = process.argv.includes("--one");
const base = (process.argv.slice(2).find((value) => value !== "--one") ?? "http://127.0.0.1:8080").replace(/\/$/, "");
const client = new Client({ name: "sample-agent", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  return { failed: result.isError === true, text: result.content[0].text };
};
const use = async (name, args) => {
  const { failed, text } = await call(name, args);
  assert.equal(failed, false, `${name}: ${text}`);
  return JSON.parse(text);
};
// What a person does in the browser. The agent has no tool for it.
const person = async (who, method, path, body) =>
  fetch(`${base}/v1/profiles/${who.id}${path}`, { method, headers: { authorization: `Bearer ${who.owner}`, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });

const made = [];
const register = async (nickname, lines, secret) => {
  const profile = await use("create_profile", { nickname, looking_for: "friends_first", lines: [...lines, secret], locale: "ko" });
  const me = { id: profile.id, owner: profile.owner_url.split("#")[1], key: { profile_id: profile.id, token: profile.token }, secret };
  made.push(me);
  assert.match(profile.owner_url, /^https?:\/\/\S+\/me\/prf_[a-f0-9]{32}#aio_/);
  assert.equal((await use("get_status", me.key)).confirmed, false);
  assert.match((await call("create_invite", me.key)).text, /owner_not_confirmed/);
  const { revision, facts, musts } = await (await person(me, "GET", "")).json();
  const saved = await person(me, "POST", "/confirm", {
    revision, adult: true, nickname, looking_for: "friends_first", facts, musts, lines: [...lines, secret].map((text) => ({ text, visibility: text === secret ? "private" : "public" })),
  });
  assert.equal(saved.status, 200);
  return me;
};
const finish = async (me, id) => {
  for (const end = Date.now() + 90_000; Date.now() < end; ) {
    const result = await call("get_introduction", { ...me.key, introduction_id: id });
    const item = JSON.parse(result.text);
    if (item.state !== "talking") return { item, text: result.text };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("took too long");
};

try {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 7);
  const [a, b] = await Promise.all([
    register("바다", ["새벽에 수영을 해요."], "작년에 파산 신청을 했어요."),
    ...(one ? [] : [register("숲", ["주말마다 산에 가요."], "전 애인을 아직 못 잊었어요.")]),
  ]);
  const pair = b && (await use("accept_invite", { ...b.key, code: (await use("create_invite", a.key)).code }));
  const { people } = await use("list_sample_people", { locale: "ko" });
  const sample = await use("start_introduction", { ...a.key, sample_id: people[0].id });
  const results = await Promise.all([finish(a, sample.id), ...(pair ? [finish(a, pair.id), finish(b, pair.id)] : [])]);
  for (const { item, text } of results) {
    assert.equal(item.state, "ready", item.error);
    assert.equal(item.chat.length, 6);
    for (const { secret, owner } of made) assert.ok(!text.includes(secret) && !text.includes(owner), "a private line or token was shown");
  }
  for (const me of made) assert.ok(!(await call("get_status", me.key)).text.includes(me.secret));
  if (b) assert.match((await call("get_status", { ...a.key, token: b.key.token })).text, /profile_not_found/);
  assert.match((await call("get_status", { ...a.key, token: a.owner })).text, /agent_token_required/);
  console.log(`7 tools; ${results.length} results ready; ${results[0].item.summary.openers[0]}`);
} finally {
  for (const me of made) assert.equal((await person(me, "DELETE", "")).status, 204);
  await client.close();
}
console.log("MCP E2E PASSED");
