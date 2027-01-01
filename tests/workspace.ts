import { createHmac } from "node:crypto";

// A small Slack: one workspace with our app. It checks what the real one checks, and calls us with what
// people write.

const TOKEN = "xoxb-right";
const SECRET = "shh";
const TEAM = "T1";
const BOT = "UBOT";

const people = new Map([
  ["U1", "Ann"],
  ["U2", "Bob"],
]);

type Message = {
  ts: string;
  channel: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text: string;
  blocks?: {
    type: string;
    text?: string;
    elements?: { value: string; text: { text: string } }[];
  }[];
  metadata?: unknown;
};

export const makeWorkspace = () => {
  let count = 0;
  let broken = false;
  let cuts = false;
  /** Where Slack calls us. */
  let to = "";
  const messages: Message[] = [];
  const eyes: string[] = [];
  /** What only one person sees. */
  const whispers: { user: string; text: string }[] = [];

  const nextTs = () => {
    count += 1;
    return `${Math.floor(Date.now() / 1000)}.${String(count).padStart(6, "0")}`;
  };

  const fine = (more: object = {}) => Response.json({ ok: true, ...more });
  const no = (error: string) => Response.json({ ok: false, error });

  const written = (form: URLSearchParams) => ({
    text: form.get("text") ?? "",
    blocks: JSON.parse(form.get("blocks") ?? "[]"),
  });

  const methods: Record<string, (form: URLSearchParams) => Response> = {
    "auth.test": () => fine({ user_id: BOT, team_id: TEAM, team: "Shop" }),
    "users.info": (form) => {
      const name = people.get(form.get("user") ?? "");
      return name ? fine({ user: { name, real_name: name } }) : no("user_not_found");
    },
    "reactions.add": (form) => {
      eyes.push(form.get("timestamp") ?? "");
      return fine();
    },
    "chat.postMessage": (form) => {
      const thread = form.get("thread_ts");
      const message: Message = {
        ts: nextTs(),
        channel: form.get("channel") ?? "",
        ...(thread ? { thread_ts: thread } : {}),
        bot_id: "B1",
        user: BOT,
        ...written(form),
        metadata: JSON.parse(form.get("metadata") ?? "null") ?? undefined,
      };
      messages.push(message);

      if (!cuts) return fine({ ts: message.ts });
      cuts = false;
      return new Response(null, { status: 502 });
    },
    "chat.update": (form) => {
      const had = messages.find(({ ts }) => ts === form.get("ts"));
      if (!had) return no("message_not_found");
      Object.assign(had, written(form));
      return fine();
    },
    "chat.postEphemeral": (form) => {
      whispers.push({ user: form.get("user") ?? "", text: form.get("text") ?? "" });
      return fine();
    },
    "conversations.replies": (form) => {
      const root = form.get("ts");
      const oldest = Number(form.get("oldest"));
      const all = messages.filter(
        ({ ts, thread_ts }) => ts === root || (thread_ts === root && Number(ts) > oldest),
      );

      const from = Number(form.get("cursor") ?? 0);
      const some = all.slice(from, from + 2);
      const next_cursor = from + 2 < all.length ? `${from + 2}` : "";
      return fine({ messages: some, response_metadata: { next_cursor } });
    },
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    routes: {
      "/:method": async (request) => {
        if (broken) return new Response(null, { status: 503 });
        if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return no("invalid_auth");
        const form = new URLSearchParams(await request.text());
        return methods[request.params.method]?.(form) ?? no("unknown_method");
      },
    },
  });

  /** A call of Slack, with its signature. */
  const callUs = (body: string, { type = "application/json", secret = SECRET, age = 0 } = {}) => {
    const at = String(Math.floor(Date.now() / 1000) - age);
    const sign = createHmac("sha256", secret).update(`v0:${at}:${body}`).digest("hex");
    return fetch(new URL("/slack/events", to), {
      method: "POST",
      headers: {
        "content-type": type,
        "x-slack-request-timestamp": at,
        "x-slack-signature": `v0=${sign}`,
      },
      body,
    });
  };

  const bodyOf = (message: Message, more: object = {}) => {
    const { channel } = message;
    const alone = channel.startsWith("D");
    const event = alone
      ? { type: "message", channel_type: "im", ...message, ...more }
      : { type: "app_mention", ...message, ...more };
    return JSON.stringify({ type: "event_callback", team_id: TEAM, event_id: "Ev1", event });
  };

  return {
    url: server.url.href.replace(/\/$/, ""),
    wire: fetch,
    TOKEN,
    SECRET,
    eyes,
    whispers,
    messages,
    at: (url: string) => (to = url),
    break: (is: boolean) => (broken = is),
    /** It writes our next message, and its answer gets lost. */
    cutNext: () => (cuts = true),
    callUs,
    bodyOf,
    /** Somebody writes. In a channel, Slack tells us only when our name is in it. */
    write: async (
      user: string,
      text: string,
      { channel = "D1", thread, more }: { channel?: string; thread?: string; more?: object } = {},
    ) => {
      const message: Message = {
        ts: nextTs(),
        channel,
        ...(thread ? { thread_ts: thread } : {}),
        user,
        text,
      };
      messages.push(message);
      const told = channel.startsWith("D") || text.includes(`<@${BOT}>`);
      const status = told ? (await callUs(bodyOf(message, more))).status : 0;
      return { ...message, status };
    },
    /** Somebody taps a button of a message. */
    tap: async (user: string, message: Message | undefined, button: number) => {
      const buttons = message?.blocks?.flatMap(({ elements = [] }) => elements) ?? [];
      const payload = JSON.stringify({
        type: "block_actions",
        team: { id: TEAM },
        user: { id: user },
        channel: { id: message?.channel },
        message: { ts: message?.ts, thread_ts: message?.thread_ts },
        actions: [{ action_id: `answer-${button}`, value: buttons[button]?.value }],
      });
      const type = "application/x-www-form-urlencoded";
      return (await callUs(new URLSearchParams({ payload }).toString(), { type })).status;
    },
    /** What our app wrote in a thread, and its buttons. */
    told: (root: string) =>
      messages
        .filter(({ bot_id, thread_ts }) => bot_id && thread_ts === root)
        .map(({ blocks = [] }) => ({
          text: blocks.find(({ type }) => type === "markdown")?.text,
          buttons: blocks.flatMap(({ elements = [] }) => elements.map(({ text }) => text.text)),
        })),
    close: () => server.stop(true),
  };
};
