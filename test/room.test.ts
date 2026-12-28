import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ModelError } from "../src/model.js";
import { Client, FakeModel, input, start, tempDir } from "./helpers.js";

const day = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let model: FakeModel;
let now: number;
let dataDir: string;
beforeEach(() => {
  now = Date.UTC(2026, 11, 31, 12);
  model = new FakeModel();
  dataDir = tempDir();
  app = start({ model, dataDir, now: () => now });
});
afterEach(() => app.close());

const at = (id: string, path = "") => `/introductions/${id}${path}`;
const see = async (client: Client, id: string) => (await client.call("GET", at(id))).json();
const answer = (client: Client, id: string, value: string) => client.own("POST", at(id, "/answer"), { answer: value });
const write = (client: Client, id: string, text: string) => client.own("POST", at(id, "/messages"), { text });
const read = async (client: Client, id: string, after = 0) => (await client.own("GET", at(id, `/messages?after=${after}`))).json();
const ready = async () => {
  const one = await Client.confirmed(app, { nickname: "하나" });
  const two = await Client.confirmed(app, { nickname: "둘", lines: ["물놀이를 좋아해요."] });
  const { id } = (await two.call("POST", "/invites/accept", { code: await one.invite() })).json();
  await one.settled(id);
  return { one, two, id };
};
const open = async () => {
  const pair = await ready();
  await answer(pair.one, pair.id, "yes");
  await answer(pair.two, pair.id, "yes");
  return pair;
};
const ofSample = async () => {
  const me = await Client.confirmed(app);
  const { id } = (await me.call("POST", "/introductions", { sample_id: "sample-yuna" })).json();
  await me.settled(id);
  return { me, id };
};

describe("deciding", () => {
  test("the room opens only when both say yes, and nobody learns of a yes before that", async () => {
    const { one, two, id } = await ready();
    const before = await see(two, id);
    await answer(one, id, "yes");
    expect(await see(two, id)).toEqual(before);
    expect(await see(one, id)).toMatchObject({ outcome: "deciding", my_answer: "yes" });
    for (const client of [one, two]) expect((await write(client, id, "안녕")).json().error.code).toBe("room_not_open");
    expect((await answer(two, id, "yes")).json().outcome).toBe("open");
    expect((await see(one, id)).outcome).toBe("open");
    expect((await answer(one, id, "no")).json().error.code).toBe("already_open");
  });

  test("a refusal, a block and silence look exactly the same to the other person, before and after the deadline", async () => {
    const pairs = [await ready(), await ready(), await ready()];
    for (const { one, id } of pairs) await answer(one, id, "yes");
    await answer(pairs[0]!.two, pairs[0]!.id, "no");
    await pairs[1]!.two.own("POST", at(pairs[1]!.id, "/block"));
    const views = async () => (await Promise.all(pairs.map(({ one, id }) => see(one, id)))).map(({ id: _, ...rest }) => rest);
    const [refused, blocked, silent] = await views();
    expect(silent.outcome).toBe("deciding");
    expect([refused, blocked]).toEqual([silent, silent]);
    now += 2 * day;
    const later = await views();
    expect(later[2]).toMatchObject({ outcome: "closed", chat: [], summary: null, other: { nickname: "둘", lines: [] } });
    expect([later[0], later[1]]).toEqual([later[2], later[2]]);
    expect((await answer(pairs[0]!.one, pairs[0]!.id, "yes")).json().error.code).toBe("too_late");
  });

  test("an answer can be changed until the room opens", async () => {
    const { one, two, id } = await ready();
    await answer(one, id, "yes");
    expect((await answer(two, id, "no")).json().outcome).toBe("closed");
    await answer(one, id, "no");
    expect((await answer(two, id, "yes")).json().outcome).toBe("deciding");
    expect((await answer(one, id, "yes")).json().outcome).toBe("open");
  });

  test("an agent can decide nothing and read no messages", async () => {
    const { one, id } = await open();
    await write(one, id, "비밀 대화");
    const tries = [["POST", "/answer", { answer: "yes" }], ["POST", "/messages", { text: "x" }], ["GET", "/messages"], ["POST", "/leave"], ["POST", "/block"]] as const;
    for (const [method, path, body] of tries) expect((await one.call(method, at(id, path), body)).json().error.code).toBe("owner_required");
    expect((await one.call("GET", "")).body).not.toContain("비밀 대화");
  });

  test("nobody can answer before the agents are done", async () => {
    model.say = () => new Promise(() => {});
    const one = await Client.confirmed(app);
    const { id } = (await one.call("POST", "/introductions", { sample_id: "sample-yuna" })).json();
    expect((await answer(one, id, "yes")).json().error.code).toBe("not_ready");
  });
});

describe("the room", () => {
  test("both see the messages in order, each from their own side", async () => {
    const { one, two, id } = await open();
    await write(one, id, "안녕하세요\n반가워요");
    await write(two, id, "네!");
    expect((await read(one, id)).messages.map((m: any) => [m.number, m.by, m.text])).toEqual([[1, "me", "안녕하세요 반가워요"], [2, "other", "네!"]]);
    expect((await read(two, id, 1)).messages.map((m: any) => m.by)).toEqual(["me"]);
    for (const text of ["", "  ", "가".repeat(501)]) expect((await write(one, id, text)).statusCode).toBe(400);
    // No model reads what two people write to each other.
    expect(model.calls.some((call) => call.name === "reply")).toBe(false);
  });

  test("an outsider gets nothing", async () => {
    const { id } = await open();
    const other = await Client.confirmed(app);
    for (const reply of [await other.own("GET", at(id, "/messages")), await write(other, id, "x"), await answer(other, id, "yes"), await other.own("POST", at(id, "/block"))]) {
      expect(reply.json().error.code).toBe("introduction_not_found");
    }
  });

  test("leaving and blocking look the same to the other person and erase the messages", async () => {
    const everything = () => Buffer.concat(readdirSync(dataDir).map((file) => readFileSync(join(dataDir, file)))).toString("utf8");
    const [left, blocked] = [await open(), await open()];
    for (const { one, id } of [left, blocked]) await write(one, id, "지워질 메시지");
    expect((await left.two.own("POST", at(left.id, "/leave"))).json().outcome).toBe("closed");
    expect((await blocked.two.own("POST", at(blocked.id, "/block"))).statusCode).toBe(204);
    const strip = ({ id: _, ...rest }: any) => rest;
    const view = await see(left.one, left.id);
    expect(view).toMatchObject({ outcome: "closed", chat: [], summary: null, other: { lines: [] } });
    expect(strip(await see(blocked.one, blocked.id))).toEqual(strip(view));
    expect((await write(blocked.one, blocked.id, "x")).json().error.code).toBe("room_not_open");
    expect(everything()).not.toContain("지워질 메시지");
  });

  test("after a block the two cannot be introduced again, and older codes stop working", async () => {
    const { one, two, id } = await open();
    const spare = await one.invite();
    await one.own("POST", at(id, "/block"));
    expect((await one.see()).introductions).toEqual([]);
    expect((await one.call("GET", at(id))).statusCode).toBe(404);
    const third = await Client.confirmed(app);
    expect((await third.call("POST", "/invites/accept", { code: spare })).json().error.code).toBe("invite_not_usable");
    expect((await two.call("POST", "/invites/accept", { code: await one.invite() })).json().error.code).toBe("already_introduced");
  });

  test("deleting a profile closes and erases the room", async () => {
    const { one, two, id } = await open();
    await write(one, id, "안녕");
    await one.call("DELETE", "");
    expect((await two.own("GET", at(id, "/messages"))).statusCode).toBe(404);
  });

  test("200 messages each", async () => {
    const { one, two, id } = await open();
    for (let i = 0; i < 200; i++) await write(one, id, "x");
    expect((await write(one, id, "x")).json().error.code).toBe("too_many_messages");
    expect((await write(two, id, "x")).statusCode).toBe(201);
  });
});

describe("a made-up person", () => {
  const answered = async (me: Client, id: string) => {
    for (let i = 0; i < 400; i++) {
      const body = await read(me, id);
      if (body.ai_reply !== "writing") return body;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("no reply");
  };

  test("says yes, but that shows only after the person has decided; then an AI answers", async () => {
    const { me, id } = await ofSample();
    expect(await see(me, id)).toMatchObject({ sample: true, outcome: "deciding" });
    expect((await answer(me, id, "yes")).json().outcome).toBe("open");
    await write(me, id, "안녕");
    expect(await answered(me, id)).toMatchObject({ ai_reply: null, messages: [{ by: "me" }, { by: "other", text: "답장 안녕" }] });
    const call = model.calls.at(-1)!;
    expect(call.instructions).toContain("say plainly that you are an AI");
    expect(JSON.stringify(call.content)).not.toMatch(/돈 문제|수영을 해요/);
  });

  test("messages written meanwhile are answered once, together", async () => {
    const { me, id } = await ofSample();
    await answer(me, id, "yes");
    let release = () => {};
    const good = model.reply;
    model.reply = async (request) => {
      if (input(request).messages.length === 1) await new Promise<void>((resolve) => (release = resolve));
      return good(request);
    };
    await write(me, id, "하나");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await write(me, id, "둘");
    release();
    expect((await answered(me, id)).messages.map((m: any) => m.text)).toEqual(["하나", "둘", "답장 둘"]);
  });

  test("a failed answer is shown as failed, and writing again works; 20 messages at most", async () => {
    const { me, id } = await ofSample();
    await answer(me, id, "yes");
    const good = model.reply;
    model.reply = () => { throw new ModelError("model_http_400", false); };
    await write(me, id, "안녕");
    expect((await answered(me, id)).ai_reply).toBe("failed");
    model.reply = good;
    await write(me, id, "다시");
    expect((await answered(me, id)).ai_reply).toBeNull();
    for (let i = 0; i < 18; i++) await write(me, id, "x");
    expect((await write(me, id, "x")).json().error.code).toBe("too_many_messages");
  });

  test("a reply does not wait behind agents that are still talking", async () => {
    const { me, id } = await ofSample();
    await answer(me, id, "yes");
    let waiting: (() => void)[] = [];
    const good = model.say;
    model.say = async (request) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return good(request);
    };
    // Fills all six places and leaves two chats in the queue.
    for (let i = 0; i < 4; i++) {
      const other = await Client.confirmed(app);
      for (const sample_id of ["sample-yuna", "sample-doyun"]) await other.call("POST", "/introductions", { sample_id });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(waiting).toHaveLength(6);
    await write(me, id, "안녕");
    model.say = () => { throw new ModelError("model_http_400", false); };
    waiting[0]!();
    expect((await answered(me, id)).messages.at(-1).text).toBe("답장 안녕");
  });
});
