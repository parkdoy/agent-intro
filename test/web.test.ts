import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Facts, LookingFor } from "../src/profile.js";
// @ts-expect-error the browser module has no types
import { messages } from "../public/i18n.js";
import { start } from "./helpers.js";

let app: FastifyInstance;
beforeEach(() => {
  app = start();
});
afterEach(() => app.close());

const keys = (value: any, path = ""): string[] => (typeof value === "string" ? [path] : Object.entries(value).flatMap(([key, inner]) => keys(inner, `${path}.${key}`)));
const texts = (value: any): string[] => (typeof value === "string" ? [value] : Object.values(value).flatMap(texts));

test("Korean and English have the same texts and placeholders, none empty", () => {
  expect(keys(messages.en)).toEqual(keys(messages.ko));
  const holes = (list: string[]) => list.map((text) => (text.match(/\{\w+\}/g) ?? []).sort().join());
  expect(holes(texts(messages.en))).toEqual(holes(texts(messages.ko)));
  expect(texts(messages).every((text) => text.trim())).toBe(true);
});

test("the screens promise nothing about the match", () => {
  expect(JSON.stringify(messages)).not.toMatch(/\d\s*%|천생연분|운명|궁합|잘 맞|보장|안전|guarantee|soulmate|perfect match|\bsafe\b/i);
});

test("every answer, state and error the server can send has a text", () => {
  for (const [topic, value] of Object.entries(Facts.shape)) {
    expect(Object.keys(messages.ko.conditions.options[topic]).sort()).toEqual([...(value as any).unwrap().unwrap().options].sort());
  }
  expect(Object.keys(messages.ko.looking_for)).toEqual(LookingFor.options);
  const source = ["service", "usage"].map((name) => readFileSync(`src/${name}.ts`, "utf8")).join("");
  const codes = [...source.matchAll(/HttpError\((?:\d+), "(\w+)"/g)].map((match) => match[1]!);
  expect(codes.length).toBeGreaterThan(15);
  // The screens never cause these: they are for agents, or show the page for a lost address.
  const others = ["token_required", "profile_not_found", "too_many_lines", "sample_not_found", "introduction_not_found", "not_failed", "not_ready"];
  expect(codes.filter((code) => !(code in messages.ko.errors) && !others.includes(code))).toEqual([]);
});

test("pages come with a strict policy and hold no profile data", async () => {
  for (const url of ["/", "/privacy", `/me/prf_${"0".repeat(32)}`]) {
    const page = await app.inject(url);
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-security-policy"]).toMatch(/^default-src 'none'; script-src 'self'; style-src 'self'/);
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
  }
  for (const url of ["/app.js", "/app.css", "/i18n.js", "/icon.svg"]) expect((await app.inject(url)).statusCode).toBe(200);
  for (const url of ["/package.json", "/..%2fpackage.json"]) expect((await app.inject(url)).statusCode).toBe(404);
  expect((await app.inject("/v1/samples")).headers["cache-control"]).toBe("no-store");
});

test("the browser code never writes HTML from strings", () => {
  expect(readFileSync("public/app.js", "utf8")).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
});
