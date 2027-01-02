import { z } from "zod/mini";

import { recordAnswerShape, recordAskShape } from "@/entities/shapes";
import { packShape } from "@/host/pack-store";
import { projectShape } from "@/host/projects";
import { offerShape } from "@/mediator/shapes";
import { sumsShape } from "@/numbers/shape";
import { recalledShape, recallShape } from "@/presets/shapes";
import { wishedShape, wishShape } from "@/screens/shapes";
import { mineShape } from "@/secrets/shapes";
import { rowShape } from "@/stores/slots";
import { factShape } from "@/thread/crew";
import { goneShape } from "@/thread/gone";
import { askShape } from "@/thread/harness";
import { grownShape } from "@/thread/hint";
import { laterShape, lineShape, savedShape, threadShape, wordShape } from "@/thread/shapes";

// What a machine and its server say to each other, as JSON over HTTPS. The machine asks, always.
// The server never calls it, so the machine needs no open port.

/** Both sides must speak the same one. It goes up when an old machine would not understand. */
export const VERSION = "12";

export const VERSION_HEADER = "x-turnyard-link";

/** What came back for a request with a secret: `got` of the service, or `ask` of ours. */
export const SENT = "x-turnyard-sent";

/** The server answers a call that waits after this time at the latest. A machine waits longer for
 * it, so an answer is lost only when the network is. */
export const LONG = 15_000;

export const joinAnswer = z.object({ name: z.string(), key: z.string() });

const inThread = { thread: z.string() };

/** What each call says. */
export const asks = {
  /** `seen`: the settings that it has. */
  next: z.extend(askShape, { seen: z.optional(z.string()) }),
  wait: z.object({ ...inThread, rev: z.number() }),
  read: z.object({ ...inThread, after: z.number(), most: z.optional(z.number()) }),
  says: z.object({
    ...inThread,
    says: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("beat"), lease: z.number() }),
      z.object({
        kind: z.literal("write"),
        lease: z.number(),
        n: z.number(),
        word: wordShape,
      }),
      z.object({
        kind: z.literal("stopped"),
        lease: z.number(),
        saved: z.optional(savedShape),
      }),
    ]),
  }),
  /** `took`: so long the piece before this one was on its way. */
  grow: z.object({ all: z.array(grownShape), took: z.optional(z.number()) }),
  looked: z.object({ facts: z.array(factShape), press: z.number() }),
  counted: z.object({ sums: sumsShape }),
  pressed: z.object({ after: z.number() }),
  state: z.object(inThread),
  find: z.object({ project: z.string() }),
  words: z.object(inThread),
  offer: z.object({ project: z.string() }),
  gone: z.object({}),
  later: laterShape,
  recall: z.object({ ...inThread, ask: recallShape }),
  entity: z.object({ ...inThread, ask: recordAskShape }),
  screen: z.object({ ...inThread, wish: wishShape }),
  secrets: z.object(inThread),
  use: z.object({
    project: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    ask: z.optional(z.boolean()),
  }),
};

export type Call = keyof typeof asks;

/** The projects of this machine. The code comes from the server too, so `repo` says only that there
 * is one: its address, which can have a password in it, stays on the server. */
export const settingsShape = z.record(z.string(), projectShape);

export const nextAnswer = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("settings"),
    seen: z.string(),
    projects: settingsShape,
    /** The accounts that you paused. */
    paused: z._default(z.array(z.string()), []),
  }),
  /** None, when nobody waits. */
  z.object({ kind: z.literal("threads"), threads: z.array(threadShape) }),
]);

/** Why it cannot be. None: the task is there. */
export const laterAnswer = z.object({ why: z.optional(z.string()) });

export const recallAnswer = recalledShape;

export const entityAnswer = recordAnswerShape;

export const screenAnswer = wishedShape;

/** What its agent may know of the secrets. */
export const secretsAnswer = z.object({ secrets: z.array(mineShape) });

/** The secret that needs your yes first. */
export const askedAnswer = z.object({
  kind: z.literal("ask"),
  name: z.string(),
  hosts: z.array(z.string()),
});

export const threadAnswer = z.object({ thread: z.optional(threadShape) });

export const linesAnswer = z.object({ lines: z.array(lineShape) });

export const findAnswer = z.object({ rows: z.array(rowShape) });

/** What the preset of a thread says to its agent. */
export const wordsAnswer = z.object({ text: z.string() });

export const offerAnswer = z.object({ tools: z.array(offerShape) });

/** The threads that you deleted, for the files that this machine has of them. */
export const goneAnswer = goneShape;

export const packAnswer = z.object({ pack: z.optional(packShape) });

export const pressedAnswer = z.object({ press: z.number() });

export const doneAnswer = z.object({});

/** Why a call got nothing. */
export const noAnswer = z.object({ why: z.string() });

export const saysAnswer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("step"), thread: threadShape }),
  z.object({ kind: z.literal("same"), thread: threadShape }),
  z.object({ kind: z.literal("no"), why: z.string(), thread: z.optional(threadShape) }),
]);
