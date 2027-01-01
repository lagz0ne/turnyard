import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";

import { call, callWith, nameOf } from "./call";
import { changeKept, readKept, writeKept } from "./kept";

// The page that connects Slack. You make our app there with one tap, and bring two of its texts back.
// Then you write a code in Slack, so that we know which account is yours.

type Op<T, I> = Operation.Handle<T, I>;

/** The address of the page, as the browser sees it. */
export const url = tag<string>({ label: "slack.url" });
/** The page of Slack for a new app. */
export const site = tag<string>({ label: "slack.site" });

export const paperSlot = tag<Op<Response, { status: number; body: string }>>({
  label: "slack.paper",
});

/** The phone or computer with this cookie. None: nobody signed in there. */
export const knownSlot = tag<Op<Promise<unknown>, { cookie: string | null }>>({
  label: "slack.known",
});

/** How long the code works. */
const CODE = 10 * 60_000;

/** All that our app may do there. It reads a channel only where you call it. */
const SCOPES = [
  "app_mentions:read",
  "channels:history",
  "chat:write",
  "groups:history",
  "im:history",
  "reactions:write",
  "users:read",
];

const hashOf = operation({
  label: "slack.hashOf",
  input: z.string(),
  run: (_, { input }) => new Bun.CryptoHasher("sha256").update(input).digest("hex"),
});

/** The link that makes our app, with all its settings. */
const makeLink = operation({
  label: "slack.makeLink",
  depends: { url: url.required, site: site.required },
  run: ({ url, site }) => {
    const request_url = new URL("/slack/events", url).href;
    const manifest = {
      display_information: { name: "Turnyard", description: "Give work to your agents." },
      features: {
        bot_user: { display_name: "Turnyard", always_online: true },
        app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      },
      oauth_config: { scopes: { bot: SCOPES } },
      settings: {
        event_subscriptions: { request_url, bot_events: ["app_mention", "message.im"] },
        interactivity: { is_enabled: true, request_url },
      },
    };
    const query = new URLSearchParams({ new_app: "1", manifest_json: JSON.stringify(manifest) });
    return `${site}?${query.toString()}`;
  },
});

/** The first time: make the app, and bring its two texts. */
const askApp = operation({
  label: "slack.askApp",
  input: z.object({ why: z.optional(z.string()) }),
  depends: { makeLink, paper: paperSlot.required },
  run: ({ makeLink, paper }, { input: { why = "" } }) => {
    const body = `<p><b>${Bun.escapeHTML(why)}</b></p>
<p>1. <a href="${Bun.escapeHTML(makeLink.run())}" target="_blank" rel="noreferrer">Make the app in Slack</a>,
and install it to your workspace.</p>
<p>2. Copy two texts from its pages to here.</p>
<form method="post" action="/slack">
<p><label>Signing Secret, from "Basic Information"<br>
<input name="secret" type="password" autocomplete="off" required></label></p>
<p><label>Bot User OAuth Token, from "OAuth &amp; Permissions"<br>
<input name="token" type="password" autocomplete="off" placeholder="xoxb-" required></label></p>
<button>Connect</button></form>`;
    return paper.run({ input: { status: why ? 400 : 200, body } });
  },
});

/** Our app is there. Now we must know who you are in Slack. Each look at the page makes a new code. */
const askPerson = operation({
  label: "slack.askPerson",
  depends: { changeKept, hashOf, paper: paperSlot.required },
  run: async ({ changeKept, hashOf, paper }, { clock }) => {
    const code = crypto.randomUUID().slice(0, 8);
    const hash = hashOf.run({ input: code });
    const until = clock.currentTimeMillis() + CODE;
    await changeKept.run({
      input: { change: (kept) => ({ ...kept, code: { hash, until } }) },
    });

    const body = `<p>Now open Turnyard in Slack, under "Apps", and write this to it:</p>
<p><code>me ${code}</code></p>
<p>So it knows which account is yours. Only your words count there. The code works for 10 minutes.</p>
<form action="/slack"><button>I wrote it</button></form>`;
    return paper.run({ input: { status: 200, body } });
  },
});

const showAll = operation({
  label: "slack.showAll",
  input: z.object({ place: z.string(), name: z.string() }),
  depends: { paper: paperSlot.required },
  run: ({ paper }, { input: { place, name } }) => {
    const body = `<p>Slack is connected: <b>${Bun.escapeHTML(place)}</b>, and you are
<b>${Bun.escapeHTML(name)}</b> there.</p>
<p>Write a task to Turnyard there, or write <code>@Turnyard</code> and the task in a channel.</p>
<form method="post" action="/slack"><input type="hidden" name="off" value="1">
<button>Disconnect</button></form>`;
    return paper.run({ input: { status: 200, body } });
  },
});

const show = operation({
  label: "slack.show",
  depends: { readKept, askApp, askPerson, showAll },
  run: async ({ readKept, askApp, askPerson, showAll }) => {
    const { app, person } = await readKept.run();
    if (!app) return askApp.run({ input: {} });
    if (!person) return askPerson.run();
    return showAll.run({ input: { place: app.place, name: person.name } });
  },
});

const whoShape = z.object({ user_id: z.string(), team_id: z.string(), team: z.string() });

/** The two texts. Slack tells us if the token is right, and whose it is. */
const connect = operation({
  label: "slack.connect",
  input: z.object({ secret: z.string(), token: z.string() }),
  depends: { callWith, askApp, writeKept, askPerson, record: recordSlot.required },
  run: async (deps, { input: { secret, token }, signal }) => {
    const { callWith, askApp, writeKept, askPerson, record } = deps;
    const got = await callWith.run({ input: { token, method: "auth.test", fields: {} }, signal });
    if (got.kind === "no" || !secret) {
      return askApp.run({ input: { why: "Slack did not accept these. Copy them again." } });
    }

    const { user_id: bot, team_id: team, team: place } = whoShape.parse(got.body);
    const app = { token, secret, bot, team, place };
    await writeKept.run({ input: { kept: { app } } });
    const what = `Slack is connected: ${place}`;
    await record.run({ input: { fact: { kind: "rule", what } } });
    return askPerson.run();
  },
});

/** The page, and what you send with it. Only for who is signed in. */
export const door = operation({
  label: "slack.door",
  input: z.object({ request: z.instanceof(Request) }),
  depends: {
    known: knownSlot.required,
    url: url.required,
    show,
    connect,
    writeKept,
    record: recordSlot.required,
  },
  run: async (deps, { input: { request }, signal }) => {
    const { known, url, show, connect, writeKept, record } = deps;
    const who = await known.run({ input: { cookie: request.headers.get("cookie") } });
    if (who === undefined) {
      return new Response(null, { status: 303, headers: { location: new URL("/in", url).href } });
    }
    if (request.method !== "POST") return show.run();

    const sent = new URLSearchParams(await request.text());
    if (sent.has("off")) {
      await writeKept.run({ input: { kept: {} } });
      await record.run({ input: { fact: { kind: "rule", what: "Slack is off" } } });
      return show.run();
    }

    const secret = (sent.get("secret") ?? "").trim();
    return connect.run({ input: { secret, token: (sent.get("token") ?? "").trim() }, signal });
  },
});

/** "me" and the code, in a message to our app alone. Then its writer is the person. */
export const meet = operation({
  label: "slack.meet",
  input: z.object({ user: z.string(), channel: z.string(), text: z.string() }),
  depends: { readKept, hashOf, nameOf, changeKept, call, record: recordSlot.required },
  run: async (deps, { input: { user, channel, text }, clock, signal }) => {
    const { readKept, hashOf, nameOf, changeKept, call, record } = deps;
    const [, given] = /^me\s+([0-9a-f]{8})$/i.exec(text.trim()) ?? [];
    const { code } = await readKept.run();
    if (given === undefined || !code || code.until < clock.currentTimeMillis()) return false;
    if (hashOf.run({ input: given.toLowerCase() }) !== code.hash) return false;

    const name = await nameOf.run({ input: { user }, signal });
    await changeKept.run({
      input: { change: ({ app }) => ({ app, person: { id: user, name } }) },
    });
    const what = `"${name ?? user}" gives work in Slack`;
    await record.run({ input: { fact: { kind: "rule", what } } });
    const fields = { channel, text: "Now I know you. Write me a task, here or in a channel." };
    await call.run({ input: { method: "chat.postMessage", fields }, signal });
    return true;
  },
});
