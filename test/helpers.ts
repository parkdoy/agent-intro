import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { type AppOptions, buildApp } from "../src/app.js";

export const tempDir = () => mkdtempSync(join(tmpdir(), "agent-intro-test-"));

export const start = (options: Partial<AppOptions> = {}) => buildApp({ dataDir: tempDir(), publicUrl: "https://example.test", ...options });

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

  async see() {
    return (await this.call("GET", "")).json();
  }

  async confirm(changes: object = {}, hidden = "돈 문제", token = this.ownerToken) {
    const { revision, nickname, looking_for, facts, musts, lines } = await this.see();
    const decided = lines.map(({ text }: { text: string }) => ({ text, visibility: text.includes(hidden) ? "private" : "public" }));
    return this.call("POST", "/confirm", { revision, adult: true, nickname, looking_for, facts, musts, lines: decided, ...changes }, token);
  }

  async invite(): Promise<string> {
    return (await this.call("POST", "/invites")).json().code;
  }
}
