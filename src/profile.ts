import { z } from "zod";

const CONTACT = /[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\.|\d(?:[\s.()-]*\d){7,}/i;

export const hasContact = (value: string) => CONTACT.test(value);

/** Removes invisible characters and line breaks. */
export const clean = (value: string) => value.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();

/** One line of plain text. The contact check catches slips; it cannot catch everything. */
const text = (max: number) =>
  z
    .string()
    .transform(clean)
    .pipe(z.string().min(1).max(max).refine((value) => !hasContact(value), "contact details are not allowed"));

export const LookingFor = z.enum(["friends_first", "dating", "long_term"]);

/** Things code can compare. A person's own answer is one value, or null if not given. */
const TOPICS = {
  smoking: z.enum(["no", "sometimes", "yes"]),
  drinking: z.enum(["no", "sometimes", "often"]),
  children: z.enum(["want", "do_not_want", "undecided"]),
  pets: z.enum(["have", "fine", "cannot"]),
  long_distance: z.enum(["fine", "not_fine"]),
} as const;

export const Facts = z.strictObject({
  smoking: TOPICS.smoking.nullable().default(null),
  drinking: TOPICS.drinking.nullable().default(null),
  children: TOPICS.children.nullable().default(null),
  pets: TOPICS.pets.nullable().default(null),
  long_distance: TOPICS.long_distance.nullable().default(null),
});

const accepted = <T extends z.ZodType>(value: T) => z.array(value).min(1).max(3).optional();

/** For each topic that matters, the answers the other person may have. */
export const Musts = z.strictObject({
  smoking: accepted(TOPICS.smoking),
  drinking: accepted(TOPICS.drinking),
  children: accepted(TOPICS.children),
  pets: accepted(TOPICS.pets),
  long_distance: accepted(TOPICS.long_distance),
});

export type Facts = z.infer<typeof Facts>;
export type Musts = z.infer<typeof Musts>;

export const MAX_LINES = 12;
export const LineText = text(200);

const basics = {
  nickname: text(24).refine((value) => !/sample/i.test(value), "SAMPLE is only for made-up people"),
  looking_for: LookingFor,
};

/** What an agent sends. Nothing in it is used until the owner confirms it. */
export const Draft = z.strictObject({
  ...basics,
  facts: Facts.default(() => Facts.parse({})),
  musts: Musts.default({}),
  lines: z.array(LineText).min(1).max(MAX_LINES),
  locale: z.enum(["ko", "en"]).default("ko"),
});

/** What the owner decides. Lines that are left out are deleted. */
export const Confirmation = z.strictObject({
  revision: z.number().int(),
  /** The owner says they are 19 or older. Nobody checks it. */
  adult: z.literal(true),
  ...basics,
  facts: Facts,
  musts: Musts,
  lines: z.array(z.strictObject({ text: LineText, visibility: z.enum(["public", "private"]) })).max(MAX_LINES)
    .refine((lines) => lines.some((line) => line.visibility === "public"), "at least one line must be public"),
});

export interface Line {
  text: string;
  /** A draft is a line the owner has not decided on yet. */
  visibility: "draft" | "public" | "private";
}

export interface Profile {
  id: string;
  nickname: string;
  looking_for: z.infer<typeof LookingFor>;
  locale: "ko" | "en";
  facts: Facts;
  musts: Musts;
  lines: Line[];
  revision: number;
  confirmed: boolean;
}
