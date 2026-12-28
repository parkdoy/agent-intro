import type { Facts, Musts } from "./profile.js";

export type Topic = keyof Facts;

export interface Conditions {
  facts: Facts;
  musts: Musts;
}

export interface Comparison {
  /** False if either person gave an answer the other cannot accept. */
  possible: boolean;
  /** For each person, the topics that matter to them and that the other left blank. */
  first_should_ask: Topic[];
  second_should_ask: Topic[];
}

/** Decided by code alone. A blank answer is a question to ask, never a refusal. */
export function compare(first: Conditions, second: Conditions): Comparison {
  const check = (musts: Musts, facts: Facts) => {
    const topics = (Object.keys(musts) as Topic[]).filter((topic) => musts[topic]);
    return {
      clash: topics.some((topic) => facts[topic] !== null && !(musts[topic] as string[]).includes(facts[topic])),
      ask: topics.filter((topic) => facts[topic] === null),
    };
  };
  const one = check(first.musts, second.facts);
  const two = check(second.musts, first.facts);
  return { possible: !one.clash && !two.clash, first_should_ask: one.ask, second_should_ask: two.ask };
}
