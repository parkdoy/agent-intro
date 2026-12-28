import { HttpError } from "./errors.js";
import type { Profile } from "./profile.js";

declare const checked: unique symbol;

/**
 * What may leave a profile. Only disclose() can make one, so code that sends data to the
 * other person or to a model takes this type and cannot be handed a whole profile by mistake.
 */
export interface Disclosed {
  readonly [checked]: true;
  nickname: string;
  looking_for: Profile["looking_for"];
  /** Numbered from 1 without gaps, so the numbers do not show that something was held back. */
  lines: { number: number; text: string }[];
}

export function disclose(profile: Pick<Profile, "nickname" | "looking_for" | "lines" | "confirmed">): Disclosed {
  if (!profile.confirmed) throw new HttpError(409, "owner_not_confirmed", "The owner has to confirm this profile first.");
  return {
    nickname: profile.nickname,
    looking_for: profile.looking_for,
    lines: profile.lines.filter((line) => line.visibility === "public").map((line, index) => ({ number: index + 1, text: line.text })),
  } as Disclosed;
}
