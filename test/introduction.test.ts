import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { samples } from "../src/samples.js";
import { Client, start } from "./helpers.js";

const day = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let now: number;
beforeEach(() => {
  now = Date.UTC(2026, 11, 31, 12);
  app = start({ now: () => now });
});
afterEach(() => app.close());

const accept = (client: Client, code: string) => client.call("POST", "/invites/accept", { code });

test("six made-up people, all marked, in both languages", async () => {
  expect(samples).toHaveLength(6);
  for (const locale of ["ko", "en"]) {
    const list = (await app.inject({ url: `/v1/samples?locale=${locale}` })).json();
    expect(list).toHaveLength(6);
    for (const item of list) {
      expect(item.sample).toBe(true);
      expect(item.nickname).toMatch(/^SAMPLE /);
      expect(Object.keys(item).sort()).toEqual(["id", "lines", "looking_for", "nickname", "sample"]);
    }
  }
});

test("private lines, conditions and ids appear in nothing the other person can read", async () => {
  const a = await Client.confirmed(app, { nickname: "비밀이", musts: { drinking: ["no"] } });
  const b = await Client.confirmed(app, { nickname: "상대", lines: ["책을 읽어요."] });
  const code = await a.invite();
  const accepted = await accept(b, code.toLowerCase().replaceAll("-", " "));
  expect(accepted.statusCode).toBe(201);
  const { id } = accepted.json();
  await b.settled(id);
  const replies = [
    accepted, await b.call("GET", ""), await b.call("GET", `/introductions/${id}`), await b.call("GET", "", undefined, b.ownerToken),
    await accept(b, code), await b.call("POST", "/invites"), await app.inject({ url: "/v1/samples" }),
  ];
  for (const reply of replies) for (const secret of ["돈 문제", "drinking\":[", a.id, a.token, a.ownerToken]) expect(reply.body).not.toContain(secret);
  expect(accepted.json().other.nickname).toBe("비밀이");
  // The numbers have no gap where the private line was.
  expect(accepted.json().other.lines.map((line: any) => line.number)).toEqual([1, 2]);
  // Each owner can see exactly what the other one was given.
  expect((await a.see()).introductions[0].shared_by_me).toEqual(accepted.json().other);
  expect((await a.see()).introductions[0].other).toEqual(accepted.json().shared_by_me);
});

test("a code works once, only for someone else, and only for three days", async () => {
  const [a, b, c] = [await Client.confirmed(app), await Client.confirmed(app), await Client.confirmed(app)];
  const code = await a.invite();
  expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect((await accept(a, code)).json().error.code).toBe("own_invite");
  const both = await Promise.all([accept(b, code), accept(c, code)]);
  expect(both.map((reply) => reply.statusCode).sort()).toEqual([201, 404]);
  expect((await accept(b, await a.invite())).json().error.code).toBe("already_introduced");
  const late = await a.invite();
  now += 3 * day;
  expect((await accept(c, late)).json().error.code).toBe("invite_not_usable");
  expect((await accept(c, "AAAA-AAAA-AAAA")).json().error.code).toBe("invite_not_usable");
});

test("three introductions each, on either side", async () => {
  const a = await Client.confirmed(app);
  const code = await a.invite();
  const meet = (id: string) => a.call("POST", "/introductions", { sample_id: id });
  expect((await meet("sample-yuna")).json()).toMatchObject({ sample: true, other: { nickname: "SAMPLE 유나" } });
  expect((await meet("sample-yuna")).json().error.code).toBe("already_introduced");
  expect((await meet("nobody")).statusCode).toBe(404);
  await meet("sample-doyun");
  await meet("sample-jiwoo");
  expect((await meet("sample-haneul")).json().error.code).toBe("too_many_introductions");
  expect((await a.call("POST", "/invites")).json().error.code).toBe("too_many_introductions");
  const b = await Client.confirmed(app);
  expect((await accept(b, code)).json().error.code).toBe("invite_not_usable");
});

test("deleting a profile takes its introductions and invites with it", async () => {
  const [a, b, c] = [await Client.confirmed(app), await Client.confirmed(app), await Client.confirmed(app)];
  await accept(b, await a.invite());
  const open = await a.invite();
  await a.call("DELETE", "");
  expect((await b.see()).introductions).toEqual([]);
  expect((await accept(c, open)).statusCode).toBe(404);
});

test("an outsider cannot read an introduction", async () => {
  const [a, b, c] = [await Client.confirmed(app), await Client.confirmed(app), await Client.confirmed(app)];
  const { id } = (await accept(b, await a.invite())).json();
  expect((await c.call("GET", `/introductions/${id}`)).statusCode).toBe(404);
});
