import type { Handler } from "@tinkered/bun";
import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { isAlone, serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { bookSlot, limitsSlot, liveSlot, type Row } from "@/stores/slots";
import { ROWS } from "@/thread/hint";

import { api, wire } from "./call";
import { door, knownSlot, meet, paperSlot, site, url } from "./doors";
import { eventShape, hear, projects, sendSlot, tapped, tapShape, tellSlot } from "./inbox";
import { type Kept, type Place, readKept, readPlaces } from "./kept";
import { readSlot, stateSlot, tellPlace } from "./outbox";

// Tasks from Slack. You write to our app, or call it in a channel, and the result comes back in the
// same thread there. Slack calls us, and waits only 3 seconds: when we say yes, the task is in.

/** We look again after this, and after a fault we wait longer. */
const pace = tag<number>({ label: "slack.pace", default: 30_000 });
const AGAIN = 60_000;

/** A call of Slack is at most this old, in seconds. So nobody can send an old one again. */
const OLD = 5 * 60;

/** Is this call from Slack? */
const isSigned = operation({
  label: "slack.isSigned",
  input: z.object({
    secret: z.string(),
    body: z.string(),
    at: z.nullable(z.string()),
    sign: z.nullable(z.string()),
  }),
  run: (_, { input: { secret, body, at, sign }, clock }) => {
    const age = Math.abs(clock.currentTimeMillis() / 1000 - Number(at));
    if (!at || !sign || !(age <= OLD)) return false;

    const own = new Bun.CryptoHasher("sha256", secret).update(`v0:${at}:${body}`).digest("hex");
    const [one, other] = [Buffer.from(`v0=${own}`), Buffer.from(sign)];
    return one.length === other.length && crypto.timingSafeEqual(one, other);
  },
});

const askedShape = z.object({ type: z.literal("url_verification"), challenge: z.string() });

const calledShape = z.object({
  type: z.literal("event_callback"),
  team_id: z.string(),
  event: eventShape,
});

/** Is it for us? Others, such as one that somebody changed, say nothing to us. */
const reaches = operation({
  label: "slack.reaches",
  input: calledShape.shape.event,
  run: (_, { input: { type, subtype, channel_type } }) => {
    if (subtype !== undefined && subtype !== "file_share") return undefined;
    if (type === "app_mention") return "channel";
    return type === "message" && channel_type === "im" ? "alone" : undefined;
  },
});

const take = operation({
  label: "slack.take",
  input: z.object({ called: calledShape, kept: z.custom<Kept>() }),
  depends: { reaches, meet, hear },
  run: async ({ reaches, meet, hear }, { input: { called, kept }, signal }) => {
    const { event, team_id } = called;
    const how = reaches.run({ input: event });
    if (team_id !== kept.app?.team || how === undefined) return;

    const { user, channel, text } = event;
    if (how === "alone" && (await meet.run({ input: { user, channel, text }, signal }))) return;
    await hear.run({ input: { event, kept }, signal });
  },
});

/** What we do with a call that is from Slack. What we do not know, we leave: else it comes again. */
const obey = operation({
  label: "slack.obeyCall",
  input: z.object({ said: z.unknown(), kept: z.custom<Kept>() }),
  depends: { take, tapped },
  run: async ({ take, tapped }, { input: { said, kept }, signal }) => {
    const called = calledShape.safeParse(said);
    if (called.success) await take.run({ input: { called: called.data, kept }, signal });

    const tap = tapShape.safeParse(said);
    if (!tap.success || tap.data.team.id !== kept.app?.team) return;
    await tapped.run({ input: { tap: tap.data }, signal });
  },
});

/** Slack asks this when you make the app, and then we do not know its secret yet. */
const challengeIn = operation({
  label: "slack.challengeIn",
  input: z.unknown(),
  run: (_, { input }) => askedShape.safeParse(input).data?.challenge,
});

/** One call of Slack. */
const answer = operation({
  label: "slack.answerCall",
  input: z.object({ request: z.instanceof(Request) }),
  depends: { readKept, isSigned, challengeIn, obey },
  run: async ({ readKept, isSigned, challengeIn, obey }, { input: { request }, signal }) => {
    const { headers } = request;
    const body = await request.text();
    // A tap comes as a form, and a message as JSON.
    const text = body.startsWith("payload=") ? new URLSearchParams(body).get("payload") : body;
    const said: unknown = JSON.parse(text ?? "");

    const kept = await readKept.run();
    const challenge = challengeIn.run({ input: said });
    if (!kept.app) return new Response(challenge, { status: challenge === undefined ? 403 : 200 });

    const at = headers.get("x-slack-request-timestamp");
    const sign = headers.get("x-slack-signature");
    const { secret } = kept.app;
    if (!isSigned.run({ input: { secret, body, at, sign } })) {
      return new Response(null, { status: 403 });
    }
    await obey.run({ input: { said, kept }, signal });
    return new Response(challenge);
  },
});

const findSlot = tag<Operation.Handle<Promise<readonly Row[]>, { project?: string | undefined }>>({
  label: "slack.find",
});

/** The newest step of each thread that we told. So we do not read a thread again for nothing. */
const looked = resource({ label: "slack.looked", factory: () => new Map<string, number>() });

/** When each thread gets its next try. */
const turns = resource({ label: "slack.turns", factory: () => new Map<string, number>() });

/** What is new in one thread, when there is something and it is time. */
const tellOne = operation({
  label: "slack.tellOne",
  input: z.object({ thread: z.string(), rev: z.number(), place: z.custom<Place>() }),
  depends: { looked, turns, tellPlace },
  run: async ({ looked, turns, tellPlace }, { input, clock, log, signal }) => {
    const { thread, rev, place } = input;
    const now = clock.currentTimeMillis();
    if (rev <= (looked.get(thread) ?? -1) || (turns.get(thread) ?? 0) > now) return;

    const got = await tellPlace.settle({ input: { thread, place }, signal });
    if (got.status === "success") {
      looked.set(thread, rev);
      return;
    }
    log.warn("slack: a thread did not get its message", { thread });
    turns.set(thread, now + AGAIN);
  },
});

/** What is new, for all threads in Slack. */
const round = operation({
  label: "slack.round",
  depends: { readKept, isAlone, readPlaces, find: findSlot.required, tellOne },
  run: async ({ readKept, isAlone, readPlaces, find, tellOne }, { signal }) => {
    const { app } = await readKept.run();
    if (!app || !(await isAlone.run({ input: { work: "slack" } }))) return;

    const places = await readPlaces.run();
    for (const { id: thread, rev } of await find.run({ input: {} })) {
      const place = places[thread];
      if (place) await tellOne.run({ input: { thread, rev, place }, signal });
    }
  },
});

export const slack = capsule({
  label: "slack",
  config: {
    book: bookSlot.required,
    url: url.required,
    site: site.required,
    api: api.required,
    wire: wire.required,
    paper: paperSlot.required,
    record: recordSlot.required,
    known: knownSlot.required,
    projects: projects.required,
    find: findSlot.required,
    send: sendSlot.required,
    tell: tellSlot.required,
    state: stateSlot.required,
    read: readSlot.required,
    live: liveSlot.required,
    limits: limitsSlot.required,
    /** The name of this server: only one of them writes to Slack. Each one hears it. */
    server: serverName.required,
    pace,
  },
  hooks: {
    async start({ next, run, settle, closing, log, defer, config }): Promise<Handler> {
      await next();
      const works = { role: "worker", explain: "Writes to Slack" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;

      const telling = async () => {
        const bell = await run(openBell, { input: { topic: ROWS } }, rings);
        while (!closing.aborted) {
          const got = await settle(round, { signal: closing }, works);
          if (got.status !== "success" && !closing.aborted) log.warn("slack: a round broke");
          await bell.wait(config.pace, closing);
        }
        bell.end();
      };
      const loop = telling();
      defer(async () => {
        await loop;
      });

      return {
        maxBody: 512 * 1024,
        fetch: async (request, scope) => {
          const { pathname } = new URL(request.url);
          const { signal } = request;
          if (pathname === "/slack") return scope.run(door, { input: { request }, signal });
          if (pathname !== "/slack/events") return undefined;
          if (request.method !== "POST") return undefined;

          const got = await scope.settle(answer, { input: { request }, signal });
          if (got.status === "success") return got.value;
          // Slack sends it again, three times in all.
          log.warn("slack: a call did not work");
          return new Response(null, { status: 500 });
        },
      };
    },
  },
});
