import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { liveSlot } from "@/stores/slots";

import { BEAT, LEASE } from "./numbers";

// What each machine last said about itself. Nobody keeps it: it says it again soon. A machine talks to
// one server, and that one tells the others. A server that just started asks them.

/** An agent that a machine can run for a project, with the accounts that can pay for it there. */
export const offerShape = z.object({
  project: z.string(),
  agent: z.string(),
  accounts: z.array(z.string()),
});

export type Offer = z.infer<typeof offerShape>;

export const factShape = z.object({
  name: z.string(),
  ok: z.boolean(),
  /** What is there, or what to do. */
  text: z.string(),
});

export type Fact = z.infer<typeof factShape>;

const wordShape = z.discriminatedUnion("kind", [
  /** A machine is there. */
  z.object({
    kind: z.literal("host"),
    host: z.string(),
    places: z.number(),
    offers: z.array(offerShape),
  }),
  /** It looked at itself. `press` is the last press that it heard. */
  z.object({
    kind: z.literal("look"),
    host: z.string(),
    at: z.number(),
    facts: z.array(factShape),
    press: z.number(),
  }),
  /** You want it to look. */
  z.object({ kind: z.literal("press"), host: z.string(), press: z.number() }),
  /** Its Turnyard is too old for the server. */
  z.object({ kind: z.literal("old"), host: z.string() }),
  /** Another server wants to hear all of it. */
  z.object({ kind: z.literal("ask") }),
]);

type Word = z.infer<typeof wordShape>;

type Host = {
  readonly places: number;
  readonly offers: readonly Offer[];
  readonly heard: number;
  /** When this server told the others. None: it heard it from one of them. */
  readonly told?: number | undefined;
};

type Look = { readonly at: number; readonly facts: readonly Fact[]; readonly press: number };

export const crew = resource({
  label: "harness.crew",
  factory: () => ({
    hosts: new Map<string, Host>(),
    looks: new Map<string, Look>(),
    presses: new Map<string, number>(),
    /** When a machine last came with a Turnyard that is too old. */
    olds: new Map<string, number>(),
  }),
});

/** It rings when a machine is new here, when it looked at itself, and when it must look. */
export const TOPIC = "looks";

const CREW = "crew";

const tell = operation({
  label: "harness.tellCrew",
  input: z.object({ word: z.custom<Word>() }),
  depends: { live: liveSlot.required },
  run: ({ live }, { input: { word } }) => live.say(CREW, JSON.stringify(word)),
});

/** A machine says what it can do. */
export const heardHost = operation({
  label: "harness.heardHost",
  input: z.object({ host: z.string(), places: z.number(), offers: z.array(offerShape) }),
  depends: { crew, tell, live: liveSlot.required },
  run: async ({ crew: { hosts }, tell, live }, { input: { host, places, offers }, clock }) => {
    const now = clock.currentTimeMillis();
    const was = hosts.get(host);

    const same =
      was?.told !== undefined &&
      was.told + BEAT > now &&
      JSON.stringify([was.places, was.offers]) === JSON.stringify([places, offers]);
    hosts.set(host, { places, offers, heard: now, told: same ? was.told : now });
    if (!same) await tell.run({ input: { word: { kind: "host", host, places, offers } } });
    if (!was) await live.say(TOPIC, "");
  },
});

/** A machine is still there. */
export const heardOf = operation({
  label: "harness.heardOf",
  input: z.object({ host: z.string() }),
  depends: { crew, heardHost },
  run: async ({ crew: { hosts }, heardHost }, { input: { host } }) => {
    const known = hosts.get(host);
    if (!known) return;
    await heardHost.run({ input: { host, places: known.places, offers: [...known.offers] } });
  },
});

/** A machine came, and its Turnyard is too old. The server cannot understand more of it. */
export const heardOld = operation({
  label: "harness.heardOld",
  input: z.object({ host: z.string() }),
  depends: { crew, tell, live: liveSlot.required },
  run: async ({ crew: { olds }, tell, live }, { input: { host }, clock }) => {
    const now = clock.currentTimeMillis();
    const was = olds.get(host);
    if (was !== undefined && was + BEAT > now) return;

    olds.set(host, now);
    await tell.run({ input: { word: { kind: "old", host } } });
    await live.say(TOPIC, "");
  },
});

export const heardLook = operation({
  label: "harness.heardLook",
  input: z.object({ host: z.string(), facts: z.array(factShape), press: z.number() }),
  depends: { crew, tell, live: liveSlot.required },
  run: async ({ crew: { looks }, tell, live }, { input: { host, facts, press }, clock }) => {
    const look = { at: clock.currentTimeMillis(), facts, press };
    looks.set(host, look);
    await tell.run({ input: { word: { kind: "look", host, ...look } } });
    await live.say(TOPIC, "");
  },
});

/** Each of these machines must look now. It answers the number of this press for each. */
export const pressAll = operation({
  label: "harness.pressAll",
  input: z.object({ hosts: z.array(z.string()) }),
  depends: { crew, tell, live: liveSlot.required },
  run: async ({ crew: { presses }, tell, live }, { input: { hosts } }) => {
    const all = hosts.map((host) => ({ host, press: (presses.get(host) ?? 0) + 1 }));
    for (const { host, press } of all) {
      presses.set(host, press);
      await tell.run({ input: { word: { kind: "press", host, press } } });
    }
    await live.say(TOPIC, "");
    return all;
  },
});

/** Tells what this server itself heard from its machines. */
const tellAll = operation({
  label: "harness.tellAllCrew",
  depends: { crew, tell },
  run: async ({ crew: { hosts, looks }, tell }, { clock }) => {
    const now = clock.currentTimeMillis();
    for (const [host, { places, offers, heard, told }] of hosts) {
      if (told === undefined || heard + LEASE <= now) continue;

      await tell.run({ input: { word: { kind: "host", host, places, offers: [...offers] } } });
      const look = looks.get(host);
      if (look) {
        const facts = [...look.facts];
        await tell.run({ input: { word: { kind: "look", host, ...look, facts } } });
      }
    }
  },
});

/** Another server heard something. */
const learn = operation({
  label: "harness.learnCrew",
  input: z.object({ word: z.custom<Exclude<Word, { kind: "ask" }>>() }),
  depends: { crew },
  run: ({ crew: { hosts, looks, presses, olds } }, { input: { word }, clock }) => {
    const { host } = word;
    switch (word.kind) {
      case "host": {
        const { places, offers } = word;
        const told = hosts.get(host)?.told;
        hosts.set(host, { places, offers, heard: clock.currentTimeMillis(), told });
        return;
      }
      case "look": {
        const { at, facts, press } = word;
        if ((looks.get(host)?.at ?? 0) <= at) looks.set(host, { at, facts, press });
        return;
      }
      case "old":
        olds.set(host, clock.currentTimeMillis());
        return;
      case "press":
        presses.set(host, Math.max(presses.get(host) ?? 0, word.press));
    }
  },
});

/** Hears the other servers, while this one runs. */
export const ear = resource({
  label: "harness.crewEar",
  depends: { live: liveSlot.required, learn, tell, tellAll },
  factory: async ({ live, learn, tell, tellAll }, { defer }) => {
    const ask = () => tell.settle({ input: { word: { kind: "ask" } } });
    defer(
      live.hear(CREW, (text) => {
        // Some words got lost.
        if (!text) return void ask();

        const word = wordShape.parse(JSON.parse(text));
        if (word.kind === "ask") void tellAll.settle();
        else learn.run({ input: { word } });
      }),
    );
    await ask();
    return true;
  },
});
