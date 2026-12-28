import { Client as McpClient, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Client, draft, start } from "./helpers.js";

let app: FastifyInstance;
let mcp: McpClient;

async function connect(mode: "auto" | "legacy" = "auto", extra: Record<string, string> = {}) {
  const client = new McpClient({ name: "test", version: "1.0.0" }, mode === "auto" ? { versionNegotiation: { mode: "auto" } } : {});
  await client.connect(new StreamableHTTPClientTransport(new URL("https://example.test/mcp"), {
    fetch: async (url, init) => {
      const response = await app.inject({
        method: (init?.method ?? "GET") as "GET", url: new URL(url).pathname,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), ...extra }, ...(init?.body ? { payload: init.body as string } : {}),
      });
      const empty = [202, 204].includes(response.statusCode);
      return new Response(empty ? null : response.body, { status: response.statusCode, headers: response.headers as Record<string, string> });
    },
  }));
  return client;
}

const use = async (name: string, args: object = {}, client = mcp) => {
  const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as any;
  const text = result.content[0].text as string;
  return { failed: result.isError === true, text, data: text.startsWith("{") ? JSON.parse(text) : null };
};
const register = async (body: object = {}) => {
  const { data } = await use("create_profile", { ...draft, ...body });
  return { key: { profile_id: data.id, token: data.token }, owner: new Client(app, data.id, data.token, data.owner_url.split("#")[1]), data };
};

beforeEach(async () => {
  app = start({ addressHeader: "x-test-ip" });
  await app.ready();
  mcp = await connect();
});
afterEach(async () => {
  await mcp.close();
  await app.close();
});

test("the planned tools, and none that confirms, accepts or reads a room", async () => {
  const { tools } = await mcp.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual(["accept_invite", "create_invite", "create_profile", "get_introduction", "get_status", "list_sample_people", "start_introduction"]);
  expect(mcp.getInstructions()).toContain("owner_url");
});

test("from registering to the result, with the owner deciding", async () => {
  const { key, owner, data } = await register();
  expect(data.owner_url).toMatch(/^https:\/\/example\.test\/me\/prf_[a-f0-9]{32}#aio_/);
  expect((await use("get_status", key)).data).toMatchObject({ confirmed: false, shown_to_others: null });
  expect((await use("start_introduction", { ...key, sample_id: "sample-yuna" })).data.error.code).toBe("owner_not_confirmed");

  await owner.confirm();
  const status = await use("get_status", key);
  expect(status.data).toMatchObject({ confirmed: true, private_lines: 1, introductions_left: 3 });
  expect(status.text).not.toContain("돈 문제");

  const { people } = (await use("list_sample_people")).data;
  expect(people).toHaveLength(6);
  const begun = await use("start_introduction", { ...key, sample_id: people.at(-1).id });
  expect(begun.data.next_step).toContain("get_introduction");
  await owner.settled(begun.data.id);
  const result = await use("get_introduction", { ...key, introduction_id: begun.data.id });
  expect(result.data).toMatchObject({ state: "ready", outcome: "deciding", sample: true });
  expect(result.data.chat).toHaveLength(6);
  expect(result.text).not.toContain("돈 문제");
  expect((await use("get_status", key)).data.introductions).toEqual([expect.objectContaining({ id: begun.data.id, state: "ready" })]);
});

test("two agents meet through a code", async () => {
  const [a, b] = [await register(), await register({ nickname: "숲" })];
  await Promise.all([a.owner.confirm(), b.owner.confirm()]);
  const { code } = (await use("create_invite", a.key)).data;
  const { data } = await use("accept_invite", { ...b.key, code });
  await a.owner.settled(data.id);
  const seen = await use("get_introduction", { ...a.key, introduction_id: data.id });
  expect(seen.data.other.nickname).toBe("숲");
  for (const secret of [b.key.profile_id, b.key.token, "돈 문제"]) expect(seen.text).not.toContain(secret);
  expect((await use("accept_invite", { ...b.key, code })).data.error.code).toBe("invite_not_usable");
});

test("the owner's token, another person's token and bad input are refused", async () => {
  const [a, b] = [await register(), await register()];
  expect((await use("get_status", { ...a.key, token: a.owner.ownerToken })).data.error.code).toBe("agent_token_required");
  expect((await use("get_status", { ...a.key, token: b.key.token })).data.error.code).toBe("profile_not_found");
  for (const bad of [{ lines: ["call 010-1234-5678"] }, { gender: "x" }]) expect((await use("create_profile", { ...draft, ...bad })).failed).toBe(true);
});

test("registering here counts towards the same daily allowance", async () => {
  const visitor = await connect("legacy", { "x-sprite-id": "s", "x-test-ip": "203.0.113.9" });
  for (const failed of [false, false, true]) expect((await use("create_profile", draft, visitor)).failed).toBe(failed);
  const rest = await app.inject({ method: "POST", url: "/v1/profiles", payload: draft, headers: { "x-sprite-id": "s", "x-test-ip": "203.0.113.9" } });
  expect(rest.json().error.code).toBe("visitor_limit");
  await visitor.close();
});

test("a page from elsewhere may not call it, and large or odd messages are refused", async () => {
  const send = (headers: Record<string, string>, payload: string) => app.inject({ method: "POST", url: "/mcp", headers, payload });
  expect((await send({ origin: "https://evil.test", "content-type": "application/json" }, "{}")).statusCode).toBe(403);
  expect((await send({ "content-type": "text/plain" }, "hi")).statusCode).toBeGreaterThanOrEqual(400);
  expect((await send({ "content-type": "application/json" }, `"${"x".repeat(70_000)}"`)).statusCode).toBe(413);
});

test("the guide for agents names every tool and the right address", async () => {
  const { body } = await app.inject("/llms.txt");
  expect(body).toContain("https://example.test/mcp");
  for (const { name } of (await mcp.listTools()).tools) expect(body).toContain(name);
});
