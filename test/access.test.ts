import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Client, start } from "./helpers.js";

let app: FastifyInstance;
const routes: string[] = [];
beforeEach(() => {
  app = start();
});
afterEach(() => app.close());

const OWNER_ONLY = [["POST", "/confirm"], ["POST", "/introductions/:item/answer"], ["GET", "/introductions/:item/messages"], ["POST", "/introductions/:item/messages"], ["POST", "/introductions/:item/leave"], ["POST", "/introductions/:item/block"]] as const;
const EITHER = [["GET", ""], ["DELETE", ""], ["POST", "/lines"], ["POST", "/invites"], ["POST", "/invites/accept"], ["POST", "/introductions"], ["GET", "/introductions/:item"], ["POST", "/introductions/:item/restart"]] as const;

test("every profile address is in the lists below", () => {
  const known = [...OWNER_ONLY, ...EITHER].map(([, path]) => `/v1/profiles/:id${path}`);
  const lines = app.printRoutes({ commonPrefix: false }).split("\n");
  const stack: string[] = [];
  for (const line of lines) {
    const found = /^([│\s]*)[├└]── (\S+)/.exec(line);
    if (!found) continue;
    const depth = found[1]!.length / 4;
    stack.length = depth;
    stack[depth] = found[2]!;
    if (/\((?=[A-Z])/.test(line)) routes.push(stack.join(""));
  }
  const profile = [...new Set(routes.filter((path) => path.startsWith("/v1/profiles/:id")))];
  expect(profile.sort()).toEqual([...new Set(known)].sort());
});

test("nobody opens another person's profile or introduction, on any address", async () => {
  const [a, b, outsider] = [await Client.confirmed(app), await Client.confirmed(app, { nickname: "숲" }), await Client.confirmed(app, { nickname: "별" })];
  const { id } = (await b.call("POST", "/invites/accept", { code: await a.invite() })).json();
  await a.settled(id);
  const before = await a.see(a.ownerToken);
  for (const [method, path] of [...OWNER_ONLY, ...EITHER]) {
    const url = path.replace(":item", id);
    const payload = method === "POST" ? { payload: {} } : {};
    expect((await app.inject({ method, url: `/v1/profiles/${a.id}${url}`, ...payload })).statusCode, `${method} ${path} without a token`).toBe(401);
    for (const token of [outsider.token, outsider.ownerToken, b.token, b.ownerToken]) {
      expect((await a.call(method, url, method === "POST" ? {} : undefined, token)).json().error.code, `${method} ${path}`).toBe("profile_not_found");
    }
    // With their own profile, but someone else's introduction.
    if (path.includes(":item")) {
      const body = path.endsWith("answer") ? { answer: "yes" } : path.endsWith("messages") && method === "POST" ? { text: "x" } : {};
      expect((await outsider.call(method, url, method === "POST" ? body : undefined, outsider.ownerToken)).json().error.code, `${method} ${path}`).toBe("introduction_not_found");
    }
  }
  for (const [method, path] of OWNER_ONLY) {
    expect((await a.call(method, path.replace(":item", id), method === "POST" ? {} : undefined)).json().error.code, `${method} ${path} by the agent`).toBe("owner_required");
  }
  expect(await a.see(a.ownerToken)).toEqual(before);
});

test("the agent is told how many lines are private, not what they say", async () => {
  const me = await Client.confirmed(app);
  expect((await me.call("GET", "")).body).not.toContain("돈 문제");
  const added = await me.call("POST", "/lines", { lines: ["새 문장"] });
  expect(added.body).not.toContain("돈 문제");
  expect(added.json()).toMatchObject({ private_lines: 1 });
  // Nothing was lost: the owner still has it.
  const { lines } = await me.see(me.ownerToken);
  expect(lines.map((line: { visibility: string }) => line.visibility).sort()).toEqual(["draft", "private", "public", "public"]);
});
