import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { type IntroductionRow, type MessageRow, openDb, type ProfileRow } from "./db.js";
import { disclose, type Disclosed } from "./disclosure.js";
import { type Locale, replyAsSample, type Side, speak, summarise, type Summary, type Turn, TURNS } from "./delegate.js";
import { HttpError } from "./errors.js";
import { type Comparison, compare } from "./match.js";
import type { Model } from "./model.js";
import { Queue, type QueueOptions } from "./queue.js";
import { clean, Confirmation, Draft, LineText, MAX_LINES, type Profile } from "./profile.js";
import { sampleProfile, samples } from "./samples.js";
import { DEFAULT_LIMITS, Usage, type UsageLimits, type Visitor } from "./usage.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LIFETIME_MS = 7 * DAY_MS;
const INVITE_MS = 3 * DAY_MS;
const DECIDE_MS = 2 * DAY_MS;
const LIMITS = { invites: 10, introductions: 3, restarts: 2, messages: 200, messagesToSample: 20 };
/** No letters or digits that are easily mixed up. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

const LinesBody = z.strictObject({ lines: z.array(LineText).min(1).max(MAX_LINES) });
const CodeBody = z.strictObject({ code: z.string().max(40) });
const AnswerBody = z.strictObject({ answer: z.enum(["yes", "no"]) });
const MessageBody = z.strictObject({ text: z.string().max(2000).transform(clean).pipe(z.string().min(1).max(500)) });
const SampleBody = z.strictObject({ sample_id: z.string().max(40) });

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const newId = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "")}`;
const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
const newCode = () => Array.from({ length: 12 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
const iso = (time: number) => new Date(time).toISOString();

export type Scope = "agent" | "owner";

export interface ServiceOptions {
  dataDir: string;
  publicUrl: string;
  model: Model;
  queue?: QueueOptions;
  now?: () => number;
  limits?: Partial<UsageLimits>;
}

/** Everything the REST API does. */
export class Service {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  readonly usage: Usage;
  private readonly model: Model;
  private readonly queue: Queue;

  constructor(private readonly options: ServiceOptions) {
    mkdirSync(options.dataDir, { recursive: true });
    this.db = openDb(join(options.dataDir, "agent-intro.db"));
    this.now = options.now ?? Date.now;
    this.usage = new Usage(this.db, this.now, { ...DEFAULT_LIMITS, ...options.limits });
    this.model = this.usage.budgeted(options.model);
    this.queue = new Queue(
      this.db,
      {
        talk: { run: (id, signal) => this.talk(id, signal), failed: (id, code) => this.talkFailed(id, code) },
        // The person sees that no answer came and can write again.
        reply: { run: (id, signal) => this.replyInRoom(id, signal), failed: () => {} },
      },
      options.queue,
    );
  }

  start(): void {
    this.purgeExpired();
    this.queue.start();
  }

  stop(): void {
    this.queue.stop();
    this.db.close();
  }

  // --- access ---

  /** Finds the profile a token belongs to. A wrong token looks the same as a missing profile. */
  access(profileId: string, authorization: string | undefined): { row: ProfileRow; scope: Scope } {
    const token = /^Bearer (\S{20,100})$/.exec(authorization ?? "")?.[1];
    if (!token) throw new HttpError(401, "token_required", "Send the profile token as a Bearer token.");
    const row = this.row(profileId);
    const hash = sha256(token);
    const scope: Scope | null = !row ? null : sameHash(hash, row.owner_token_hash) ? "owner" : sameHash(hash, row.agent_token_hash) ? "agent" : null;
    if (!row || !scope) throw new HttpError(404, "profile_not_found", "No profile matches this token.");
    return { row, scope };
  }

  private row(id: string): ProfileRow | undefined {
    return this.db.prepare("SELECT * FROM profiles WHERE id = ? AND expires_at > ?").get(id, this.now()) as unknown as ProfileRow | undefined;
  }

  // --- profile ---

  createProfile(body: unknown, visitor: Visitor) {
    const draft = Draft.parse(body);
    this.usage.takeProfile(visitor);
    const id = newId("prf");
    const token = newToken("aia");
    const ownerToken = newToken("aio");
    const created = this.now();
    this.db
      .prepare(
        `INSERT INTO profiles (id, agent_token_hash, owner_token_hash, nickname, looking_for, locale, facts_json, musts_json, lines_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, sha256(token), sha256(ownerToken), draft.nickname, draft.looking_for, draft.locale, JSON.stringify(draft.facts), JSON.stringify(draft.musts),
        JSON.stringify(draft.lines.map((text) => ({ text, visibility: "draft" }))), created, created + LIFETIME_MS,
      );
    return {
      id,
      token,
      // After "#", so the owner's token never reaches server logs.
      owner_url: `${this.options.publicUrl}/me/${id}#${ownerToken}`,
      expires_at: iso(created + LIFETIME_MS),
    };
  }

  /** An agent may suggest more lines at any time. They stay drafts until the owner decides. */
  suggestLines(row: ProfileRow, scope: Scope, body: unknown) {
    const { lines } = LinesBody.parse(body);
    const all = [...this.profile(row).lines, ...lines.map((text) => ({ text, visibility: "draft" as const }))];
    if (all.length > MAX_LINES) throw new HttpError(409, "too_many_lines", `A profile can have ${MAX_LINES} lines.`);
    this.db.prepare("UPDATE profiles SET lines_json = ?, revision = revision + 1 WHERE id = ?").run(JSON.stringify(all), row.id);
    return this.describe(this.row(row.id)!, scope);
  }

  confirm(row: ProfileRow, scope: Scope, body: unknown) {
    this.ownerOnly(scope);
    const { revision, nickname, looking_for, facts, musts, lines } = Confirmation.parse(body);
    const saved = this.db
      .prepare(
        `UPDATE profiles SET nickname = ?, looking_for = ?, facts_json = ?, musts_json = ?, lines_json = ?, confirmed_at = ?, revision = revision + 1
         WHERE id = ? AND revision = ?`,
      )
      .run(nickname, looking_for, JSON.stringify(facts), JSON.stringify(musts), JSON.stringify(lines), this.now(), row.id, revision);
    if (saved.changes !== 1) throw new HttpError(409, "profile_changed", "The profile changed after you opened it. Read it again.");
    this.erase();
    return this.describe(this.row(row.id)!, scope);
  }

  /** The owner's screen says "only me" for a private line, so the agent is told only how many there are. */
  describe(row: ProfileRow, scope: Scope) {
    const profile = this.profile(row);
    return {
      ...profile,
      lines: scope === "owner" ? profile.lines : profile.lines.filter((line) => line.visibility !== "private"),
      private_lines: profile.lines.filter((line) => line.visibility === "private").length,
      /** Exactly what another person would be shown now. */
      shown_to_others: profile.confirmed ? disclose(profile) : null,
      introductions_left: LIMITS.introductions - row.introduction_seq,
      introductions: this.introductionRows(row.id).filter((item) => !this.hidden(row, item)).map((item) => this.describeIntroduction(row, item)),
      expires_at: iso(row.expires_at),
    };
  }

  deleteProfile(id: string): void {
    this.db.prepare("DELETE FROM profiles WHERE id = ?").run(id);
    this.erase();
  }

  purgeExpired(): void {
    this.usage.forgetEarlierDays();
    this.db.prepare("DELETE FROM invites WHERE expires_at <= ?").run(this.now());
    const { changes } = this.db.prepare("DELETE FROM profiles WHERE expires_at <= ?").run(this.now());
    if (changes) this.erase();
  }

  /** Removes deleted rows from the write-ahead log as well. */
  private erase(): void {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  private ownerOnly(scope: Scope): void {
    if (scope !== "owner") throw new HttpError(403, "owner_required", "Only the owner can do this, through their own link.");
  }

  private profile(row: ProfileRow): Profile {
    return {
      id: row.id,
      nickname: row.nickname,
      looking_for: row.looking_for,
      locale: row.locale,
      facts: JSON.parse(row.facts_json),
      musts: JSON.parse(row.musts_json),
      lines: JSON.parse(row.lines_json),
      revision: row.revision,
      confirmed: row.confirmed_at !== null,
    };
  }

  // --- finding someone ---

  samples(locale: "ko" | "en") {
    return samples.map((sample) => ({ id: sample.id, sample: true, ...disclose(sampleProfile(sample, locale)) }));
  }

  createInvite(row: ProfileRow) {
    disclose(this.profile(row));
    if (row.invite_seq >= LIMITS.invites) throw new HttpError(409, "too_many_invites", `A profile can make ${LIMITS.invites} invites.`);
    this.mustHaveTurn(row);
    const code = newCode();
    const expires = Math.min(this.now() + INVITE_MS, row.expires_at);
    this.db.prepare("INSERT INTO invites (code_hash, profile_id, expires_at) VALUES (?, ?, ?)").run(sha256(code), row.id, expires);
    this.db.prepare("UPDATE profiles SET invite_seq = invite_seq + 1 WHERE id = ?").run(row.id);
    return { code: code.match(/.{4}/g)!.join("-"), expires_at: iso(expires) };
  }

  /** Uses up the code and introduces its maker to this profile. */
  acceptInvite(row: ProfileRow, body: unknown) {
    const code = CodeBody.parse(body).code.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const mine = disclose(this.profile(row));
    this.mustHaveTurn(row);
    const hash = sha256(code);
    // Wrong, used, expired and no longer possible all look the same, so a code reveals nothing.
    const unusable = () => new HttpError(404, "invite_not_usable", "This invite cannot be used. Ask for a new one.");
    const invite = this.db.prepare("SELECT profile_id FROM invites WHERE code_hash = ? AND expires_at > ?").get(hash, this.now()) as { profile_id: string } | undefined;
    const host = invite && this.row(invite.profile_id);
    if (!host) throw unusable();
    if (host.id === row.id) throw new HttpError(409, "own_invite", "Give this code to someone else.");
    const met = this.introductionRows(row.id).some((item) => item.first_id === host.id || item.second_id === host.id);
    if (met) throw new HttpError(409, "already_introduced", "You two have already been introduced.");
    if (host.introduction_seq >= LIMITS.introductions) throw unusable();
    this.db.prepare("DELETE FROM invites WHERE code_hash = ?").run(hash);
    const other = this.profile(host);
    return this.introduce(host, disclose(other), { second_id: row.id, sample_id: null }, mine, compare(other, this.profile(row)), row);
  }

  meetSample(row: ProfileRow, body: unknown) {
    const { sample_id } = SampleBody.parse(body);
    const mine = disclose(this.profile(row));
    const sample = samples.find((item) => item.id === sample_id);
    if (!sample) throw new HttpError(404, "sample_not_found", "No such made-up person.");
    if (this.introductionRows(row.id).some((item) => item.sample_id === sample_id)) throw new HttpError(409, "already_introduced", "You two have already been introduced.");
    this.mustHaveTurn(row);
    return this.introduce(row, mine, { second_id: null, sample_id }, disclose(sampleProfile(sample, row.locale)), compare(this.profile(row), sample), row);
  }

  getIntroduction(row: ProfileRow, id: string) {
    return this.describeIntroduction(row, this.introduction(row, id));
  }

  private introduction(row: ProfileRow, id: string): IntroductionRow {
    const item = this.introductionRows(row.id).find((introduction) => introduction.id === id);
    if (!item || this.hidden(row, item)) throw new HttpError(404, "introduction_not_found", "No such introduction.");
    return item;
  }

  private side(row: ProfileRow, item: IntroductionRow): Side {
    return item.first_id === row.id ? "first" : "second";
  }

  private hidden(row: ProfileRow, item: IntroductionRow): boolean {
    return item[`${this.side(row, item)}_hidden`] === 1;
  }

  private mustHaveTurn(row: ProfileRow): void {
    if (row.introduction_seq >= LIMITS.introductions) throw new HttpError(409, "too_many_introductions", `A profile can have ${LIMITS.introductions} introductions.`);
  }

  private introduce(first: ProfileRow, firstShared: Disclosed, second: { second_id: string | null; sample_id: string | null }, secondShared: Disclosed, comparison: Comparison, viewer: ProfileRow) {
    const id = newId("int");
    this.db
      .prepare("INSERT INTO introductions (id, first_id, second_id, sample_id, first_shared_json, second_shared_json, state, comparison_json, locale, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, first.id, second.second_id, second.sample_id, JSON.stringify(firstShared), JSON.stringify(secondShared), comparison.possible ? "talking" : "not_possible", JSON.stringify(comparison), first.locale, this.now());
    this.db.prepare("UPDATE profiles SET introduction_seq = introduction_seq + 1 WHERE id = ? OR id = ?").run(first.id, second.second_id);
    if (comparison.possible) this.queue.add(id, "talk", id);
    return this.getIntroduction(viewer, id);
  }

  private introductionRows(profileId: string): IntroductionRow[] {
    return this.db.prepare("SELECT * FROM introductions WHERE first_id = ? OR second_id = ? ORDER BY created_at, id").all(profileId, profileId) as unknown as IntroductionRow[];
  }

  // --- the agents' chat ---

  /** Starts a failed chat again from where it stopped. */
  restart(row: ProfileRow, id: string) {
    const item = this.introduction(row, id);
    if (item.state !== "failed") throw new HttpError(409, "not_failed", "This chat has not failed.");
    if (item.restarts >= LIMITS.restarts) throw new HttpError(409, "too_many_restarts", `A chat can be started again ${LIMITS.restarts} times.`);
    this.db.prepare("UPDATE introductions SET state = 'talking', error = NULL, restarts = restarts + 1 WHERE id = ?").run(id);
    this.queue.add(id, "talk", id);
    return this.getIntroduction(row, id);
  }

  /** Every reply is saved at once, so a restart goes on from there and pays for nothing twice. */
  private async talk(id: string, signal: AbortSignal): Promise<void> {
    const read = () => this.db.prepare("SELECT * FROM introductions WHERE id = ?").get(id) as unknown as IntroductionRow | undefined;
    for (;;) {
      const item = read();
      // Someone deleted their profile, and the introduction went with it.
      if (!item || item.state !== "talking") return;
      const shared: Record<Side, Disclosed> = { first: JSON.parse(item.first_shared_json), second: JSON.parse(item.second_shared_json) };
      const turns = JSON.parse(item.turns_json) as Turn[];
      if (turns.length < TURNS) {
        const by = turns.length % 2 === 0 ? "first" : "second";
        turns.push(await speak(this.model, shared[by], by, turns, item.locale, signal));
        if (signal.aborted) return;
        this.db.prepare("UPDATE introductions SET turns_json = ? WHERE id = ?").run(JSON.stringify(turns), id);
        continue;
      }
      const summaries = JSON.parse(item.summaries_json) as Partial<Record<Locale, Summary>>;
      const readers = this.db.prepare("SELECT DISTINCT locale FROM profiles WHERE id = ? OR id = ?").all(item.first_id, item.second_id) as { locale: Locale }[];
      const missing = readers.find(({ locale }) => !summaries[locale]);
      if (!missing) {
        this.db.prepare("UPDATE introductions SET state = 'ready', decide_by = ? WHERE id = ?").run(this.now() + DECIDE_MS, id);
        // A made-up person always says yes. The first person's screen does not say so before they decide.
        if (item.sample_id) this.db.prepare("UPDATE introductions SET second_answer = 'yes' WHERE id = ?").run(id);
        return;
      }
      summaries[missing.locale] = await summarise(this.model, shared.first, shared.second, missing.locale, signal);
      if (signal.aborted) return;
      this.db.prepare("UPDATE introductions SET summaries_json = ? WHERE id = ?").run(JSON.stringify(summaries), id);
    }
  }

  private talkFailed(id: string, code: string): void {
    this.db.prepare("UPDATE introductions SET state = 'failed', error = ? WHERE id = ?").run(code, id);
  }

  // --- deciding and the chat room ---

  /**
   * What one person may know. Until the time is up, "deciding" can mean that the other person has
   * not answered, has said yes or has said no. After that, a refusal and no answer look the same.
   */
  private outcome(me: Side, item: IntroductionRow): "deciding" | "open" | "closed" | null {
    if (item.state !== "ready") return null;
    if (item.opened_at !== null) return item.ended_at === null ? "open" : "closed";
    return item[`${me}_answer`] === "no" || this.now() >= item.decide_by! ? "closed" : "deciding";
  }

  /** The room opens at the second yes. An answer can be changed until then. */
  answer(row: ProfileRow, scope: Scope, id: string, body: unknown) {
    this.ownerOnly(scope);
    const { answer } = AnswerBody.parse(body);
    const item = this.introduction(row, id);
    if (item.state !== "ready") throw new HttpError(409, "not_ready", "The agents have not finished talking.");
    if (item.opened_at !== null) throw new HttpError(409, "already_open", "The chat room has already been opened.");
    if (this.now() >= item.decide_by!) throw new HttpError(409, "too_late", "The time to decide is over.");
    this.db.prepare(`UPDATE introductions SET ${this.side(row, item)}_answer = ? WHERE id = ?`).run(answer, id);
    this.db.prepare("UPDATE introductions SET opened_at = ? WHERE id = ? AND first_answer = 'yes' AND second_answer = 'yes'").run(this.now(), id);
    return this.getIntroduction(row, id);
  }

  private room(row: ProfileRow, scope: Scope, id: string): IntroductionRow {
    this.ownerOnly(scope);
    const item = this.introduction(row, id);
    if (this.outcome(this.side(row, item), item) !== "open") throw new HttpError(409, "room_not_open", "There is no open chat room.");
    return item;
  }

  /** Only the two owners can read a room. Their agents cannot. */
  messages(row: ProfileRow, scope: Scope, id: string, after: number) {
    const item = this.room(row, scope, id);
    const me = this.side(row, item);
    const rows = this.db.prepare("SELECT * FROM messages WHERE introduction_id = ? AND number > ? ORDER BY number").all(id, after) as unknown as MessageRow[];
    const last = this.db.prepare("SELECT by FROM messages WHERE introduction_id = ? ORDER BY number DESC LIMIT 1").get(id) as { by: Side } | undefined;
    const unanswered = item.sample_id !== null && last?.by === "first";
    return {
      messages: rows.map(({ number, by, text, sent_at }) => ({ number, by: by === me ? "me" : "other", text, sent_at: iso(sent_at) })),
      /** Only with a made-up person: is the AI still writing, or did it fail? */
      ai_reply: unanswered ? (this.replying(id) ? "writing" : "failed") : null,
    };
  }

  sendMessage(row: ProfileRow, scope: Scope, id: string, body: unknown) {
    const item = this.room(row, scope, id);
    const { text } = MessageBody.parse(body);
    const me = this.side(row, item);
    const limit = item.sample_id ? LIMITS.messagesToSample : LIMITS.messages;
    const { sent } = this.db.prepare("SELECT count(*) AS sent FROM messages WHERE introduction_id = ? AND by = ?").get(id, me) as { sent: number };
    if (sent >= limit) throw new HttpError(409, "too_many_messages", `You can send ${limit} messages in this room.`);
    const number = this.addMessage(id, me, text);
    if (item.sample_id && !this.replying(id)) this.queue.add(id, "reply", id);
    return { number };
  }

  private addMessage(id: string, by: Side, text: string): number {
    const { next } = this.db.prepare("SELECT coalesce(max(number), 0) + 1 AS next FROM messages WHERE introduction_id = ?").get(id) as { next: number };
    this.db.prepare("INSERT INTO messages (introduction_id, number, by, text, sent_at) VALUES (?, ?, ?, ?, ?)").run(id, next, by, text, this.now());
    return next;
  }

  private replying(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM jobs WHERE introduction_id = ? AND type = 'reply' AND state IN ('queued', 'running')").get(id) !== undefined;
  }

  private async replyInRoom(id: string, signal: AbortSignal): Promise<void> {
    const read = () => {
      const item = this.db.prepare("SELECT * FROM introductions WHERE id = ? AND opened_at IS NOT NULL AND ended_at IS NULL").get(id) as unknown as IntroductionRow | undefined;
      const talk = this.db.prepare("SELECT * FROM (SELECT * FROM messages WHERE introduction_id = ? ORDER BY number DESC LIMIT 12) ORDER BY number").all(id) as unknown as MessageRow[];
      return { item, talk, last: talk.at(-1) };
    };
    for (;;) {
      const { item, talk, last } = read();
      if (!item?.sample_id || last?.by !== "first") return;
      const text = await replyAsSample(this.model, JSON.parse(item.second_shared_json) as Disclosed, talk, item.locale, signal);
      if (signal.aborted) return;
      const now = read();
      if (!now.item) return;
      // More was written in the meantime, so answer all of it at once.
      if (now.last!.number !== last.number) continue;
      this.addMessage(id, "second", text);
      return;
    }
  }

  /** Ends the room for both and erases what was written. */
  leave(row: ProfileRow, scope: Scope, id: string) {
    this.room(row, scope, id);
    this.end(id);
    return this.getIntroduction(row, id);
  }

  /** Works at any point. The other person sees the same as after a refusal, or after someone left. */
  block(row: ProfileRow, scope: Scope, id: string): void {
    this.ownerOnly(scope);
    const item = this.introduction(row, id);
    const me = this.side(row, item);
    if (item.opened_at === null) this.db.prepare(`UPDATE introductions SET ${me}_answer = 'no' WHERE id = ?`).run(id);
    else if (item.ended_at === null) this.end(id);
    this.db.prepare(`UPDATE introductions SET ${me}_hidden = 1 WHERE id = ?`).run(id);
    // The other person may hold another unused code.
    this.db.prepare("DELETE FROM invites WHERE profile_id = ?").run(row.id);
  }

  private end(id: string): void {
    this.db.prepare("UPDATE introductions SET ended_at = ? WHERE id = ?").run(this.now(), id);
    this.db.prepare("DELETE FROM messages WHERE introduction_id = ?").run(id);
    this.db.prepare("DELETE FROM jobs WHERE introduction_id = ? AND type = 'reply' AND state = 'queued'").run(id);
    this.erase();
  }

  /** Never includes the other person's profile id, conditions or which condition did not fit. */
  private describeIntroduction(row: ProfileRow, item: IntroductionRow) {
    const me = this.side(row, item);
    const first = me === "first";
    const outcome = this.outcome(me, item);
    // Once it is over for good, only the nickname of the other person is left.
    const over = outcome === "closed" && (item.opened_at !== null || this.now() >= item.decide_by!);
    const other = JSON.parse(first ? item.second_shared_json : item.first_shared_json) as Disclosed;
    const comparison = JSON.parse(item.comparison_json) as Comparison;
    const summary = item.state === "ready" && !over ? (JSON.parse(item.summaries_json) as Partial<Record<Locale, Summary>>)[row.locale] : undefined;
    const points = (list: Summary["in_common"]) =>
      list.map((point) => ({ text: point.text, my_lines: first ? point.first_lines : point.second_lines, other_lines: first ? point.second_lines : point.first_lines }));
    return {
      id: item.id,
      sample: item.sample_id !== null,
      sample_id: item.sample_id,
      state: item.state,
      error: item.error,
      outcome,
      was_open: item.opened_at !== null,
      my_answer: item[`${me}_answer`],
      decide_by: item.decide_by === null ? null : iso(item.decide_by),
      /** Topics that matter to me and that the other person left blank. */
      ask_about: comparison.possible ? comparison[`${me}_should_ask`] : [],
      chat: over ? [] : (JSON.parse(item.turns_json) as Turn[]).map((turn) => ({ by: turn.by === me ? "my_agent" : "other_agent", text: turn.text })),
      summary: summary ? { in_common: points(summary.in_common), may_differ: points(summary.may_differ), openers: summary.openers[me] } : null,
      other: over ? { ...other, lines: [] } : other,
      shared_by_me: JSON.parse(first ? item.first_shared_json : item.second_shared_json) as Disclosed,
      created_at: iso(item.created_at),
    };
  }
}
