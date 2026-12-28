import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { type AppOptions, buildApp } from "../src/app.js";
import { type Model, ModelError, type ModelRequest } from "../src/model.js";

export const tempDir = () => mkdtempSync(join(tmpdir(), "agent-intro-test-"));

export const input = (request: ModelRequest<unknown>) => JSON.parse(request.content[0]!.text);

/** A stand-in for the model. */
export class FakeModel implements Model {
  calls: ModelRequest<unknown>[] = [];
  say: (request: ModelRequest<unknown>) => unknown = (request) => ({ say: `${input(request).nickname} 이야기 ${input(request).chat.length}`, lines_used: [1] });
  summary: (request: ModelRequest<unknown>) => unknown = () => ({
    in_common: [{ text: "둘 다 물을 좋아해요.", first_lines: [1], second_lines: [1] }], may_differ: [],
    openers_for_first: ["첫째가 물을 질문", "질문 2"], openers_for_second: ["둘째가 물을 질문", "질문 2"],
  });
  reply: (request: ModelRequest<unknown>) => unknown = (request) => ({ reply: `답장 ${input(request).messages.at(-1).text}` });

  async json<T>(request: ModelRequest<T>): Promise<T> {
    this.calls.push(request as ModelRequest<unknown>);
    const parsed = request.schema.safeParse(await { say: this.say, summary: this.summary, reply: this.reply }[request.name as "say"](request as ModelRequest<unknown>));
    if (!parsed.success) throw new ModelError("model_bad_output", true);
    request.onUsage?.(100);
    return parsed.data;
  }
}

export const start = (options: Partial<AppOptions> = {}) =>
  buildApp({ dataDir: tempDir(), publicUrl: "https://example.test", model: new FakeModel(), queue: { retryDelayMs: 1 }, ...options });

export const draft = {
  nickname: "바다", looking_for: "dating", facts: { smoking: "no" }, musts: { smoking: ["no"] },
  lines: ["주말에는 수영을 해요.", "전에 만난 사람과 돈 문제로 헤어졌어요.", "매운 음식을 못 먹어요."],
};

export class Client {
  constructor(readonly app: FastifyInstance, readonly id: string, readonly token: string, readonly ownerToken: string) {}

  static async create(app: FastifyInstance, body: object = {}) {
    const reply = (await app.inject({ method: "POST", url: "/v1/profiles", payload: { ...draft, ...body } })).json();
    return new Client(app, reply.id, reply.token, reply.owner_url.split("#")[1]);
  }

  /** A profile whose owner made every line public except those that contain `hidden`. */
  static async confirmed(app: FastifyInstance, body: object = {}, hidden = "돈 문제") {
    const client = await Client.create(app, body);
    const reply = await client.confirm({}, hidden);
    if (reply.statusCode !== 200) throw new Error(reply.body);
    return client;
  }

  call(method: "GET" | "POST" | "DELETE", path: string, payload?: object, token = this.token) {
    return this.app.inject({ method, url: `/v1/profiles/${this.id}${path}`, headers: { authorization: `Bearer ${token}` }, ...(payload && { payload }) });
  }

  async see(token = this.token) {
    return (await this.call("GET", "", undefined, token)).json();
  }

  async confirm(changes: object = {}, hidden = "돈 문제", token = this.ownerToken) {
    const { revision, nickname, looking_for, facts, musts, lines } = await this.see(this.ownerToken);
    const decided = lines.map(({ text }: { text: string }) => ({ text, visibility: text.includes(hidden) ? "private" : "public" }));
    return this.call("POST", "/confirm", { revision, adult: true, nickname, looking_for, facts, musts, lines: decided, ...changes }, token);
  }

  /** What only the owner can do. */
  own(method: "GET" | "POST", path: string, payload?: object) {
    return this.call(method, path, payload, this.ownerToken);
  }

  /** The introduction once the agents have stopped talking. */
  async settled(id: string) {
    for (let i = 0; i < 400; i++) {
      const body = (await this.call("GET", `/introductions/${id}`)).json();
      if (body.state !== "talking") return body;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("still talking");
  }

  async invite(): Promise<string> {
    return (await this.call("POST", "/invites")).json().code;
  }
}
