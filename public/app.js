import { messages } from "./i18n.js";

// --- small helpers ---

/** Builds elements directly, so nothing a person or model wrote is ever treated as HTML. */
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  if (props && "value" in props && tag === "select") node.value = props.value;
  return node;
}

let lang = navigator.language?.startsWith("ko") ? "ko" : "en";
try {
  const saved = localStorage.getItem("lang");
  if (saved === "ko" || saved === "en") lang = saved;
} catch { /* Storage may be turned off. */ }
const t = () => messages[lang];
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);
const moment = (iso) => new Intl.DateTimeFormat(lang, { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const day = (iso) => new Intl.DateTimeFormat(lang, { dateStyle: "long" }).format(new Date(iso));
const say = (text) => { document.getElementById("live").textContent = text; };

// --- state ---

const match = /^\/me\/(prf_[a-f0-9]{32})$/.exec(location.pathname);
let access = match && location.hash.length > 1 ? { id: match[1], token: location.hash.slice(1) } : null;
let lost = Boolean(match && !access);
let profile = null;
let edit = null; // the owner's unsaved decisions
let view = "people"; // profile, people, or the id of an introduction
let samples = null;
let invite = null;
let busy = false;
let error = null;
let notice = null;
let fresh = false; // registered just now
let talk = null; // the open room: { id, messages, ai_reply }
const typed = { nickname: "", looking_for: "friends_first", lines: "", code: "", message: "" };

class ApiError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function request(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: { ...(access && { authorization: `Bearer ${access.token}` }), ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network");
  }
  if (response.status === 204) return null;
  const reply = await response.json().catch(() => null);
  if (response.ok) return reply;
  const code = reply?.error?.code ?? "other";
  if (code === "profile_not_found" || code === "token_required") lost = true;
  throw new ApiError(code);
}
const call = (method, path, body) => request(method, `/v1/profiles/${access.id}${path}`, body);

const current = () => profile?.introductions.find((item) => item.id === view) ?? null;

function startEdit() {
  edit = {
    revision: profile.revision, nickname: profile.nickname, looking_for: profile.looking_for, adult: false,
    facts: { ...profile.facts }, musts: Object.fromEntries(Object.entries(profile.musts).map(([key, list]) => [key, [...list]])),
    lines: profile.lines.map((line) => ({ ...line, key: ++count })),
  };
}

async function refresh() {
  profile = await call("GET", "");
  if (view !== "profile" && view !== "people" && !current()) view = "people";
  if (!profile.confirmed) view = "profile";
  if (!edit) startEdit();
  if (current()?.outcome === "open") await readRoom();
  else talk = null;
}

async function readRoom() {
  const { id } = current();
  if (talk?.id !== id) talk = { id, messages: [], ai_reply: null };
  const news = await call("GET", `/introductions/${id}/messages?after=${talk.messages.at(-1)?.number ?? 0}`);
  talk.messages.push(...news.messages);
  talk.ai_reply = news.ai_reply;
  return news.messages.length;
}

/** Runs one action at a time, then shows the new state or what went wrong. */
async function act(work) {
  if (busy) return;
  busy = true;
  error = notice = null;
  document.querySelectorAll("button").forEach((button) => { button.disabled = true; });
  say(t().working);
  const before = view;
  const isOpen = () => current()?.outcome === "open";
  const wasOpen = isOpen();
  try {
    await work();
    if (access) await refresh();
  } catch (problem) {
    if (!(problem instanceof ApiError)) console.error(problem);
    error = problem.code ?? "other";
    if (error === "profile_changed") edit = null;
    if (access && !lost) await refresh().catch(() => {});
  }
  busy = false;
  say("");
  render();
  if (error) document.getElementById("problem")?.focus();
  // A new chat room and the note after deleting are above the button that was pressed.
  else if (view !== before || !access || (!wasOpen && isOpen())) toTop();
  watch();
}

function go(next) {
  view = next;
  error = notice = null;
  invite = null;
  if (next === "profile") startEdit();
  render();
  toTop();
  watch();
  if (current()?.outcome === "open") look();
}
function toTop() {
  scrollTo(0, 0);
  document.getElementById("title")?.focus({ preventScroll: true });
}

// --- keeping up with what happens elsewhere ---

let timer;
let touched = Date.now();
for (const kind of ["pointerdown", "keydown", "visibilitychange"]) {
  document.addEventListener(kind, () => {
    const slept = Date.now() - touched > 600_000;
    touched = Date.now();
    if (slept || kind === "visibilitychange") watch();
  });
}

/** Asks for news often only while something is happening, and not at all once nobody is here. */
function watch() {
  clearTimeout(timer);
  if (!access || lost || !profile || view === "profile") return;
  const item = current();
  const lively = item && (item.state === "talking" || item.outcome === "open");
  const listed = view === "people" && profile.introductions.some((one) => one.state === "talking");
  timer = setTimeout(async () => {
    if (!busy && !document.hidden && Date.now() - touched < 600_000) await look();
    if (Date.now() - touched < 600_000) watch();
  }, lively ? 2000 : listed ? 4000 : 15_000);
}

async function look() {
  const seen = () => JSON.stringify([profile, talk?.ai_reply]);
  const before = seen();
  const room = current()?.outcome === "open" ? view : null;
  try {
    if (room) {
      const first = talk?.id !== room;
      const added = await readRoom();
      if (busy || view !== room) return;
      if (first || added || seen() !== before) drawTalk();
      return;
    }
    await refresh();
  } catch {
    // The room may have been closed by the other person.
    if (!room) return;
    await refresh().catch(() => {});
  }
  if (!busy && seen() !== before) render();
}

// --- pieces ---

let count = 0;
const button = (text, onclick, kind = "plain", more = {}) => h("button", { type: "button", class: kind, onclick, disabled: busy, ...more }, text);
const heading = (text) => h("h1", { id: "title", tabindex: "-1" }, text);
const field = (id, label, hint, control) => h("div", {}, h("label", { for: id }, label, hint && h("span", { class: "hint", id: `${id}-hint` }, hint)), control);
const pick = (name, type, options, isOn, change, label) => options.map(([value, text]) =>
  h("label", {}, h("input", { type, name, value, id: `${name}-${value}`, checked: isOn(value), onchange: (event) => change(value, event.target.checked), "aria-label": label && `${text}, ${label}` }), h("span", {}, text)));
const goals = (name, value, change) => h("fieldset", {}, h("legend", {}, t().start.looking_for), h("div", { class: "choices" }, pick(name, "radio", Object.entries(t().looking_for), (key) => key === value, change)));

async function copy(text, event) {
  try {
    await navigator.clipboard.writeText(text);
    say(t().copied);
    event.target.textContent = t().copied;
  } catch { /* The text is on the screen and can be selected. */ }
}

function ask({ title, body, action }, work) {
  const box = h("dialog", { "aria-labelledby": "ask-title", onclose: () => box.remove() },
    h("div", { class: "stack" }, h("h2", { id: "ask-title" }, title), h("p", {}, body),
      h("div", { class: "row" }, button(action, () => { box.close(); act(work); }, "act"), button(t().close, () => box.close()))));
  document.body.append(box);
  box.showModal();
}

/** The two sides and the lines that sit on them. */
const board = (...strips) => h("div", { class: "board" }, h("div", { class: "sides", "aria-hidden": "true" }, h("span", {}, t().board.mine), h("span", {}, t().board.theirs)), strips);
const sides = (name, number, value, change) => h("div", { class: "choices", role: "radiogroup", "aria-label": fill(t().board.who, { n: number }) },
  pick(name, "radio", [["private", t().board.keep], ["public", t().board.show]], (key) => key === value, change));

// --- screens ---

const demo = { a: "public", b: "private", c: "public" };

function landing() {
  const text = t().landing;
  const create = (event) => {
    event.preventDefault();
    act(async () => {
      const lines = typed.lines.split("\n").map((line) => line.trim()).filter(Boolean);
      if (!lines.length || lines.length > 12) throw new ApiError("invalid_input");
      const made = await request("POST", "/v1/profiles", { nickname: typed.nickname, looking_for: typed.looking_for, lines, locale: lang });
      const token = made.owner_url.split("#")[1];
      history.replaceState(null, "", `/me/${made.id}#${token}`);
      access = { id: made.id, token };
      fresh = true;
      view = "profile";
    });
  };
  return [
    h("section", { class: "stack hero" }, heading(text.title), h("p", { class: "lead" }, text.lead), h("p", {}, text.demo),
      board(Object.entries(text.lines).map(([key, line], index) =>
        h("div", { class: "strip" }, h("p", {}, line), sides(`demo-${key}`, index + 1, demo[key], (value) => { demo[key] = value; })))),
    ),
    h("section", { class: "group" }, h("h2", {}, text.how), h("ol", { class: "steps" }, Object.values(text.steps).map((step) => h("li", {}, h("span", {}, step)))), h("p", { class: "note" }, text.notice)),
    h("section", { class: "group" }, h("h2", {}, text.agent), h("p", { class: "read" }, text.agent_body),
      h("div", { class: "row" }, h("code", { class: "address" }, `${location.origin}/mcp`), button(t().copy, (event) => copy(`${location.origin}/mcp`, event))),
      h("p", {}, h("a", { href: "/llms.txt" }, text.agent_guide)), h("p", { class: "quiet" }, text.or)),
    h("section", { class: "group" }, h("h2", {}, t().start.title),
      problem(),
      h("form", { class: "read", onsubmit: create },
        field("nickname", t().start.nickname, t().start.nickname_hint, h("input", { type: "text", id: "nickname", required: true, maxlength: 24, autocomplete: "off", value: typed.nickname, "aria-describedby": "nickname-hint", oninput: (event) => { typed.nickname = event.target.value; } })),
        goals("goal", typed.looking_for, (value) => { typed.looking_for = value; }),
        field("lines", t().start.lines, t().start.lines_hint, h("textarea", { id: "lines", rows: 6, required: true, "aria-describedby": "lines-hint", oninput: (event) => { typed.lines = event.target.value; } }, typed.lines)),
        h("div", {}, h("button", { class: "act", disabled: busy }, t().start.submit)))),
  ];
}

const problem = () => error && h("p", { id: "problem", tabindex: "-1", role: "alert" }, t().errors[error] ?? t().errors.other);

function profileScreen() {
  const text = t().board;
  const save = (event) => {
    event.preventDefault();
    act(async () => {
      if (edit.lines.some((line) => line.visibility === "draft")) throw new ApiError("undecided");
      if (!edit.lines.some((line) => line.visibility === "public")) throw new ApiError("none_public");
      if (!edit.adult) throw new ApiError("adult");
      const musts = Object.fromEntries(Object.entries(edit.musts).filter(([topic, list]) => list.length > 0 && list.length < Object.keys(t().conditions.options[topic]).length));
      await call("POST", "/confirm", {
        revision: edit.revision, adult: true, nickname: edit.nickname, looking_for: edit.looking_for, facts: edit.facts, musts,
        lines: edit.lines.map((line) => ({ text: line.text, visibility: line.visibility })),
      });
      edit = null;
      view = "people";
      notice = t().confirm.saved;
    });
  };
  const strip = (line, index) => h("div", { class: "strip" },
    h("p", { class: "undecided" }, text.undecided),
    h("textarea", { id: `line-${line.key}`, rows: 1, maxlength: 200, "aria-label": fill(text.line, { n: index + 1 }), oninput: (event) => { line.text = event.target.value; } }, line.text),
    h("div", { class: "controls" }, sides(`who-${line.key}`, index + 1, line.visibility, (value) => { line.visibility = value; }),
      button(text.remove, () => { edit.lines = edit.lines.filter((other) => other !== line); render(); document.getElementById("add-line").focus(); }, "text", { "aria-label": `${fill(text.line, { n: index + 1 })} ${text.remove}` })));
  const topic = (key) => {
    const words = t().conditions;
    const options = Object.entries(words.options[key]);
    return h("fieldset", { class: "topic" }, h("legend", {}, words.topics[key]),
      field(`fact-${key}`, words.me, null, h("select", { id: `fact-${key}`, value: edit.facts[key] ?? "", onchange: (event) => { edit.facts[key] = event.target.value || null; } }, h("option", { value: "" }, words.blank), options.map(([value, label]) => h("option", { value }, label)))),
      h("fieldset", {}, h("legend", {}, words.other, h("span", { class: "hint" }, words.other_hint)),
        h("div", { class: "choices" }, pick(`must-${key}`, "checkbox", options, (value) => edit.musts[key]?.includes(value), (value, on) => {
          const rest = (edit.musts[key] ?? []).filter((other) => other !== value);
          edit.musts[key] = on ? [...rest, value] : rest;
        }))));
  };
  return [
    h("section", { class: "stack" }, heading(text.title), h("p", { class: "lead" }, text.intro), problem(),
      fresh && h("div", { class: "note warn stack" }, h("h3", {}, t().address.title), h("p", {}, t().address.body), h("div", {}, button(t().address.copy, (event) => copy(location.href, event)))),
      profile.confirmed && h("p", { class: "note" }, t().confirm.again)),
    h("form", { onsubmit: save },
      h("div", { class: "stack" }, board(edit.lines.map(strip)),
        edit.lines.length < 12 && h("div", {}, button(text.add, () => {
          const line = { text: "", visibility: "draft", key: ++count };
          edit.lines.push(line);
          render();
          document.getElementById(`line-${line.key}`).focus();
        }, "plain", { id: "add-line" }))),
      h("div", { class: "group read" }, h("h2", {}, text.basics),
        field("nickname", t().start.nickname, t().start.nickname_hint, h("input", { type: "text", id: "nickname", required: true, maxlength: 24, autocomplete: "off", value: edit.nickname, "aria-describedby": "nickname-hint", oninput: (event) => { edit.nickname = event.target.value; } })),
        goals("goal", edit.looking_for, (value) => { edit.looking_for = value; })),
      h("details", { class: "group", id: "conditions" }, h("summary", {}, t().conditions.title), h("p", { class: "read" }, t().conditions.intro), h("div", {}, Object.keys(t().conditions.topics).map(topic))),
      h("div", { class: "group" }, h("label", { class: "tick" }, h("input", { type: "checkbox", id: "adult", checked: edit.adult, onchange: (event) => { edit.adult = event.target.checked; } }), h("span", {}, t().confirm.adult)),
        h("div", {}, h("button", { class: "act", disabled: busy }, t().confirm.submit)))),
    h("section", { class: "group" }, h("p", {}, fill(t().remove.auto, { date: day(profile.expires_at) })), h("div", {}, button(t().remove.action, remove))),
  ];
}

const remove = () => ask(t().remove, async () => {
  await call("DELETE", "");
  access = profile = edit = talk = null;
  history.replaceState(null, "", "/");
  notice = t().remove.done;
});

const status = (item) => item.state !== "ready" ? item.state
  : item.outcome === "deciding" ? (item.my_answer === "yes" ? "waiting" : "deciding")
  : item.outcome === "closed" && item.was_open ? "ended" : item.outcome;

function peopleScreen() {
  const text = t().people;
  const left = profile.introductions_left;
  const met = (id) => profile.introductions.some((item) => item.sample_id === id);
  const open = async (work) => act(async () => { view = (await work()).id; });
  return [
    h("section", { class: "stack" }, heading(text.title), notice && h("p", { class: "note", role: "status" }, notice), problem(),
      h("p", {}, left > 0 ? fill(text.left, { n: left }) : text.none_left)),
    h("section", { class: "stack" }, h("h2", {}, text.mine),
      profile.introductions.length === 0 ? h("p", { class: "quiet" }, text.empty)
        : h("ul", { class: "list" }, profile.introductions.map((item) => h("li", { class: "split" },
            h("div", {}, h("h3", {}, item.other.nickname), h("p", { class: "quiet" }, t().status[status(item)])),
            button(text.open, () => go(item.id), "plain", { "aria-label": `${item.other.nickname} ${text.open}` }))))),
    left > 0 && [
      h("section", { class: "group two" },
        h("div", { class: "stack" }, h("h2", {}, text.invite), h("p", {}, text.invite_body),
          invite ? h("div", { class: "note stack" }, h("p", { class: "code", "aria-label": text.code }, invite.code), h("p", { class: "small" }, fill(text.code_note, { date: moment(invite.expires_at) })), h("div", {}, button(t().copy, (event) => copy(invite.code, event))))
            : h("div", {}, button(text.make, () => act(async () => { invite = await call("POST", "/invites"); })))),
        h("form", { onsubmit: (event) => { event.preventDefault(); open(async () => { const made = await call("POST", "/invites/accept", { code: typed.code }); typed.code = ""; return made; }); } },
          h("h2", {}, text.enter),
          field("code", text.enter_label, null, h("input", { type: "text", id: "code", required: true, maxlength: 40, autocomplete: "off", autocapitalize: "characters", spellcheck: "false", value: typed.code, oninput: (event) => { typed.code = event.target.value; } })),
          h("div", {}, h("button", { class: "plain", disabled: busy }, text.enter_submit)))),
      h("section", { class: "group" }, h("h2", {}, text.samples), h("p", {}, text.samples_body),
        h("ul", { class: "people" }, (samples ?? []).filter((one) => !met(one.id)).map((one) => h("li", {}, h("h3", {}, one.nickname), h("p", { class: "quiet" }, t().looking_for[one.looking_for]),
          h("p", {}, one.lines[0].text), h("p", {}, one.lines[1].text),
          button(text.meet, () => open(() => call("POST", "/introductions", { sample_id: one.id })), "plain", { "aria-label": `${one.nickname} ${text.meet}` }))))),
    ],
  ];
}

function introScreen(item) {
  const text = t().intro;
  const now = status(item);
  const until = item.decide_by && moment(item.decide_by);
  const answer = (value) => () => act(() => call("POST", `/introductions/${item.id}/answer`, { answer: value }));
  const source = (lines, numbers) => numbers.map((number) => h("p", {}, lines.find((line) => line.number === number)?.text));
  const points = (title, list) => h("section", { class: "stack" }, h("h2", {}, title),
    list.length === 0 ? h("p", { class: "quiet" }, text.none) : h("ul", { class: "points" }, list.map((point) => h("li", { class: "point" }, h("p", {}, point.text),
      h("div", { class: "source" }, h("div", {}, h("span", {}, text.my_line), source(item.shared_by_me.lines, point.my_lines)), h("div", {}, h("span", {}, text.other_line), source(item.other.lines, point.other_lines)))))));
  const chat = h("ol", { class: "talk" }, item.chat.map((turn) => h("li", { class: turn.by === "my_agent" ? "me" : null }, h("span", { class: "who" }, text[turn.by]), turn.text)));
  const messages = { talking: text.talking, failed: item.error === "model_daily_limit" ? text.failed_limit : text.failed, not_possible: text.not_possible, closed: text.closed, ended: text.ended };
  const passed = item.outcome === "closed" && item.my_answer === "no" && item.summary;
  return [
    h("section", { class: "stack" }, h("div", {}, button(t().back, () => go("people"), "text")), heading(item.other.nickname), item.sample && h("p", { class: "quiet" }, text.made_up),
      problem(), !passed && messages[now] && h("p", { class: "note", role: "status" }, messages[now]),
      item.state === "failed" && h("div", {}, button(text.retry, () => act(() => call("POST", `/introductions/${item.id}/restart`)), "act"))),
    item.outcome === "open" && roomSection(item),
    item.state === "talking" && item.chat.length > 0 && h("section", { class: "stack" }, h("h2", {}, text.chat), chat),
    item.summary && [
      points(text.in_common, item.summary.in_common), points(text.may_differ, item.summary.may_differ),
      item.ask_about.length > 0 && h("section", { class: "stack" }, h("h2", {}, text.ask), h("p", {}, item.ask_about.map((topic) => t().conditions.topics[topic]).join(", ")), h("p", { class: "quiet" }, text.ask_body)),
      h("section", { class: "stack" }, h("h2", {}, text.openers), h("ul", { class: "list read" }, item.summary.openers.map((line) => h("li", {}, line))), h("p", { class: "small quiet read" }, text.ai_note)),
    ],
    item.outcome === "deciding" && h("section", { class: "group" }, h("h2", {}, text.decide), item.my_answer === "yes"
      ? [h("p", { class: "note" }, fill(text.waiting, { date: until })), h("div", {}, button(text.change_no, answer("no")))]
      : [h("p", { class: "read" }, fill(text.decide_body, { date: until })), h("div", { class: "row" }, button(text.yes, answer("yes"), "act"), button(text.no, answer("no")))]),
    passed && h("section", { class: "group" }, h("p", { class: "note" }, fill(text.said_no, { date: until })), h("div", {}, button(text.change_yes, answer("yes")))),
    item.state !== "talking" && item.chat.length > 0 && h("details", { class: "group", id: "agents" }, h("summary", {}, text.chat), chat),
    h("details", { class: "group", id: "delivered" }, h("summary", {}, text.delivered), h("p", { class: "read" }, text.delivered_body),
      h("div", { class: "stack" }, h("p", {}, h("strong", {}, item.shared_by_me.nickname), `, ${t().looking_for[item.shared_by_me.looking_for]}`), h("ul", { class: "list" }, item.shared_by_me.lines.map((line) => h("li", {}, line.text))))),
    h("section", { class: "group" }, h("div", { class: "row" },
      item.outcome === "open" && button(t().room.leave, () => ask({ title: t().room.leave_title, body: t().room.leave_body, action: t().room.leave }, () => call("POST", `/introductions/${item.id}/leave`))),
      button(t().block.action, () => ask(t().block, async () => { await call("POST", `/introductions/${item.id}/block`); view = "people"; })))),
  ];
}

function roomSection(item) {
  const text = t().room;
  const send = (event) => {
    event.preventDefault();
    if (!typed.message.trim()) return;
    act(async () => {
      await call("POST", `/introductions/${item.id}/messages`, { text: typed.message });
      typed.message = "";
    }).then(() => { if (!error) document.getElementById("message")?.focus({ preventScroll: true }); });
  };
  return h("section", { class: "stack" }, h("h2", {}, text.title), h("p", { class: item.sample ? "note warn" : "note" }, item.sample ? text.sample : text.human),
    h("div", { class: "scroll", id: "scroll", tabindex: "0", role: "log", "aria-label": text.title }, talkList(item)),
    h("form", { class: "compose", onsubmit: send },
      field("message", text.label, null, h("input", { type: "text", id: "message", maxlength: 500, autocomplete: "off", value: typed.message, oninput: (event) => { typed.message = event.target.value; } })),
      h("button", { class: "act", disabled: busy }, text.send)));
}

function talkList(item) {
  const text = t().room;
  if (talk?.id !== item.id) return [h("p", { class: "quiet" }, t().working)];
  const list = talk;
  return [
    list.messages.length === 0 ? h("p", { class: "quiet" }, text.empty)
      : h("ol", { class: "talk" }, list.messages.map((one) => h("li", { class: one.by === "me" ? "me" : null }, h("span", { class: "who" }, one.by === "me" ? text.me : item.other.nickname), one.text))),
    list.ai_reply && h("p", { class: "quiet" }, list.ai_reply === "writing" ? text.writing : text.no_answer),
  ];
}

/** Redraws only the messages, so a half-written reply is left alone. */
function drawTalk() {
  const box = document.getElementById("scroll");
  if (!box) return;
  box.replaceChildren(...talkList(current()).flat().filter(Boolean));
  box.scrollTop = box.scrollHeight;
}

function privacyScreen() {
  const text = t().privacy;
  const part = (title, items) => h("section", { class: "stack read" }, h("h2", {}, title), h("ul", { class: "list" }, Object.values(items).map((item) => h("li", {}, item))));
  return [h("section", { class: "stack" }, heading(text.title), h("p", { class: "lead" }, text.intro)), part(text.store, text.store_items), part(text.send, text.send_items), part(text.know, text.know_items)];
}

const lostScreen = () => h("section", { class: "stack" }, heading(t().lost.title), h("p", { class: "lead" }, t().lost.body), h("p", {}, h("a", { href: "/" }, t().lost.home)));

function render() {
  document.documentElement.lang = lang;
  const { id: focused, selectionStart: caret } = document.activeElement ?? {};
  const open = new Set([...document.querySelectorAll("details[open]")].map((node) => node.id));
  const item = current();
  const inside = access && !lost && profile;
  const screen = location.pathname === "/privacy" ? privacyScreen() : lost ? lostScreen() : !access ? landing() : !profile ? h("p", { role: "status" }, error ? t().errors[error] ?? t().errors.other : t().working)
    : view === "profile" ? profileScreen() : item ? introScreen(item) : peopleScreen();
  document.title = inside && item ? `${item.other.nickname} | ${t().brand}` : t().brand;
  document.getElementById("app").replaceChildren(
    h("header", { class: "top" }, h("a", { class: "brand", href: access && !lost ? `${location.pathname}${location.hash}` : "/", onclick: (event) => { if (inside && profile.confirmed) { event.preventDefault(); go("people"); } } }, t().brand),
      inside && profile.confirmed && h("nav", { class: "tabs" }, [["profile", t().nav.profile], ["people", t().nav.people]].map(([key, text]) => h("button", { type: "button", onclick: () => go(key), "aria-current": (key === "profile") === (view === "profile") ? "page" : null }, text))),
      h("div", { class: "langs", role: "group", "aria-label": t().langs }, [["ko", "한국어"], ["en", "English"]].map(([key, text]) => h("button", { type: "button", id: `lang-${key}`, lang: key, "aria-pressed": String(lang === key), onclick: () => setLang(key) }, text)))),
    h("main", {}, !access && notice && h("p", { class: "note", role: "status" }, notice), [screen].flat(Infinity).filter(Boolean)),
    h("footer", {}, h("span", { class: "quiet" }, "Fly.io Hack-mas 2026"), h("a", { href: "/privacy", target: access ? "_blank" : null, rel: "noopener" }, t().privacy.link)),
  );
  for (const id of open) document.getElementById(id)?.setAttribute("open", "");
  const again = focused && document.getElementById(focused);
  if (again) {
    again.focus({ preventScroll: true });
    if (typeof caret === "number") again.setSelectionRange(caret, caret);
  }
  const box = document.getElementById("scroll");
  if (box) box.scrollTop = box.scrollHeight;
}

async function setLang(next) {
  lang = next;
  try {
    localStorage.setItem("lang", next);
  } catch { /* Only remembered until the page is closed. */ }
  render();
  await loadSamples();
}

async function loadSamples() {
  samples = await request("GET", `/v1/samples?locale=${lang}`).catch(() => samples);
  if (view === "people" && access) render();
}

render();
if (access && !lost && location.pathname !== "/privacy") {
  try {
    await refresh();
  } catch (problem) {
    error = problem.code ?? "other";
  }
  render();
  watch();
  await loadSamples();
} else if (!access) loadSamples();
