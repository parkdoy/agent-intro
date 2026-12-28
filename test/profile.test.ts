import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { disclose } from "../src/disclosure.js";
import { Client, draft, start, tempDir } from "./helpers.js";

const day = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let now: number;
let dataDir: string;
beforeEach(() => {
  now = Date.UTC(2026, 11, 31, 12);
  dataDir = tempDir();
  app = start({ dataDir, now: () => now });
});
afterEach(() => app.close());

test("health", async () => {
  expect((await app.inject({ url: "/health" })).json()).toEqual({ status: "ok" });
});

test("a draft is used nowhere until the owner confirms it", async () => {
  const client = await Client.create(app);
  const seen = await client.see();
  expect(seen).toMatchObject({ confirmed: false, shown_to_others: null });
  expect(seen.lines.every((line: any) => line.visibility === "draft")).toBe(true);
  for (const [path, body] of [["/invites", undefined], ["/invites/accept", { code: "x" }], ["/introductions", { sample_id: "sample-yuna" }]] as const) {
    expect((await client.call("POST", path, body)).json().error.code).toBe("owner_not_confirmed");
  }
  expect(() => disclose(seen)).toThrow();
});

test("only the owner's link can confirm, and only for an adult", async () => {
  const client = await Client.create(app);
  expect((await client.confirm({}, "-", client.token)).json().error.code).toBe("owner_required");
  for (const adult of [false, undefined]) expect((await client.confirm({ adult })).statusCode).toBe(400);
  expect((await client.see()).confirmed).toBe(false);
  const reply = await client.confirm();
  expect(reply.json().shown_to_others).toEqual({ nickname: "바다", looking_for: "dating", lines: [{ number: 1, text: "주말에는 수영을 해요." }, { number: 2, text: "매운 음식을 못 먹어요." }] });
});

test("the owner can rewrite and delete lines, but must leave one public", async () => {
  const client = await Client.create(app);
  expect((await client.confirm({}, "")).statusCode).toBe(400);
  await client.confirm({ lines: [{ text: "물을 좋아해요.", visibility: "public" }] });
  expect((await client.see()).lines).toEqual([{ text: "물을 좋아해요.", visibility: "public" }]);
  expect((await client.confirm({ lines: [{ text: "x", visibility: "draft" }] })).statusCode).toBe(400);
});

test("lines an agent adds later stay hidden, and an old page cannot confirm over them", async () => {
  const client = await Client.confirmed(app);
  const { revision } = await client.see();
  expect((await client.call("POST", "/lines", { lines: ["새로 알게 된 비밀"] })).statusCode).toBe(200);
  expect(JSON.stringify((await client.see()).shown_to_others)).not.toContain("비밀");
  expect((await client.confirm({ revision })).json().error.code).toBe("profile_changed");
  expect((await client.call("POST", "/lines", { lines: Array(9).fill("한 줄 더") })).json().error.code).toBe("too_many_lines");
});

test("contact details, control characters and unknown fields are refused or cleaned", async () => {
  const create = (body: object) => app.inject({ method: "POST", url: "/v1/profiles", payload: { ...draft, ...body } });
  for (const line of ["me@example.com 으로 연락해요", "010-1234-5678", "https://example.com/me", "0 1 0 1 2 3 4 5 6 7 8"]) expect((await create({ lines: [line] })).statusCode).toBe(400);
  for (const body of [{ gender: "x" }, { facts: { religion: "x" } }, { musts: { smoking: [] } }, { nickname: "SAMPLE 가짜" }, { lines: [] }, { lines: ["가".repeat(201)] }]) {
    expect((await create(body)).statusCode).toBe(400);
  }
  const client = await Client.create(app, { lines: ["첫\u0000 줄\n\n둘째\u202e 줄", "2019년부터 3년 동안 달렸어요."] });
  expect((await client.see()).lines.map((line: any) => line.text)).toEqual(["첫 줄 둘째 줄", "2019년부터 3년 동안 달렸어요."]);
});

test("one profile's token does not open another", async () => {
  const [a, b] = [await Client.create(app), await Client.create(app)];
  for (const token of [a.token, a.ownerToken, "x".repeat(40)]) expect((await b.call("GET", "", undefined, token)).statusCode).toBe(404);
  expect((await app.inject({ url: `/v1/profiles/${a.id}` })).statusCode).toBe(401);
});

test("deleting and expiry leave nothing behind, on disk as well", async () => {
  const everything = () => Buffer.concat(readdirSync(dataDir).map((file) => readFileSync(join(dataDir, file)))).toString("utf8");
  const client = await Client.confirmed(app);
  expect(everything()).not.toContain(client.ownerToken);
  expect((await client.call("DELETE", "")).statusCode).toBe(204);
  expect((await client.call("GET", "")).statusCode).toBe(404);
  expect(everything()).not.toContain("돈 문제");

  const other = await Client.confirmed(app);
  now += 7 * day;
  expect((await other.call("GET", "")).statusCode).toBe(404);
  await app.close();
  app = start({ dataDir, now: () => now });
  await app.ready();
  expect(everything()).not.toContain("돈 문제");
});

test("two profiles a day per visitor and 100 in all; a refused draft uses nothing up", async () => {
  await app.close();
  app = start({ now: () => now, addressHeader: "x-test-ip" });
  const create = (address: string, body: object = {}) => app.inject({ method: "POST", url: "/v1/profiles", payload: { ...draft, ...body }, headers: { "x-sprite-id": "s", "x-test-ip": address } });
  expect((await create("192.0.2.1", { lines: [] })).statusCode).toBe(400);
  for (let i = 0; i < 2; i++) expect((await create("192.0.2.1")).statusCode).toBe(201);
  const refused = await create("192.0.2.1");
  expect([refused.json().error.code, refused.headers["retry-after"]]).toEqual(["visitor_limit", String(12 * 60 * 60)]);
  for (let i = 0; i < 98; i++) expect((await create(`198.51.100.${i}`)).statusCode).toBe(201);
  expect((await create("203.0.113.1")).json().error.code).toBe("daily_limit");
  now += day / 2;
  expect((await create("192.0.2.1")).statusCode).toBe(201);
});
