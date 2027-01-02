import { type Operation, type Resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line, Thread } from "@/thread/shapes";

// The places that the server keeps things in. The start file fills each one, and they need not be
// the same program. The rules are in `src/thread`: a store only keeps rows.
//
// The threads are the truth. The queue, the timers and the list are made from them, so they can
// lose a thing, or have it twice: the relay tells them again.

export type Commit = {
  readonly thread: Thread;
  readonly lines: readonly Line[];
  /** The other stores must hear about this step. */
  readonly tell: boolean;
  /** It has work, or a question. */
  readonly busy: boolean;
  /** A task that is new. */
  readonly task?: string | undefined;
  /** All lines and tasks from before go. */
  readonly wipe?: boolean | undefined;
};

export type Post = { readonly id: string; readonly rev: number };

export type Threads = {
  readonly load: (id: string) => Promise<Thread | undefined>;
  /** The thread had this task at some time. */
  readonly has: (at: { id: string; task: string }) => Promise<boolean>;
  /** All of it, or nothing. False: someone was first, so load it again. */
  readonly commit: (change: Commit) => Promise<boolean>;
  readonly read: (at: { id: string; after: number; most: number }) => Promise<readonly Line[]>;
  /** Threads with a step that the other stores did not hear about. */
  readonly outbox: (most: number) => Promise<readonly Post[]>;
  /** They heard about this step, and about each one before it. */
  readonly sent: (post: Post) => Promise<void>;
  /** The busy threads: all of them, or the ones that no machine has now. */
  readonly busy: (which: "all" | "free") => Promise<readonly string[]>;
};

/** Threads that want a host. A thread is in it once. It can lose one. */
export type Queue = {
  readonly push: (item: { thread: string; since: number; lane: string }) => Promise<void>;
  /** Takes out the thread that waits longest in one of these lanes. Only one taker gets it. */
  readonly take: (lanes: readonly string[]) => Promise<string | undefined>;
};

/** One time for each thread, to look at it again. It can lose one, and it can be late. */
export type Timers = {
  /** With no time, the thread needs none. */
  readonly set: (alarm: { thread: string; at?: number }) => Promise<void>;
  /** Takes out the threads whose time has come. */
  readonly due: (now: number) => Promise<readonly string[]>;
  /** The next time of all. */
  readonly next: () => Promise<number | undefined>;
};

/** A word for whoever listens now. It is a hint, or text that still grows. Nobody keeps it. */
export type Live = {
  readonly say: (topic: string, word: string) => Promise<void>;
  /** An empty word is only a ring: look again. After a gap, each one who listens gets one. The answer
   * ends it. */
  readonly hear: (topic: string, hear: (word: string) => void) => () => void;
};

export type Place = { readonly who: string; readonly until: number };

/** Places with a name, such as the ones on a host. One that nobody keeps is free after a time. */
export type Limits = {
  /** Takes a place, or keeps the one that `who` has. False: all are taken. */
  readonly take: (at: Place & { name: string; most: number }) => Promise<boolean>;
  readonly give: (at: { name: string; who: string }) => Promise<void>;
  readonly who: (name: string) => Promise<readonly Place[]>;
};

export const rowShape = z.object({
  id: z.string(),
  rev: z.number(),
  title: z.string(),
  project: z.string(),
  agent: z.string(),
  /** Its role in its preset. None: it is from before presets. */
  role: z._default(z.string(), ""),
  /** How many times its project had moved to another preset when it started. */
  epoch: z._default(z.number(), 0),
  state: z.enum(["needs you", "runs", "waits", "stopped", "rests", "gone"]),
  /** When it changed. */
  at: z.number(),
});

export type Row = z.infer<typeof rowShape>;

/** A copy of what a list shows of each thread. */
export type List = {
  /** An older step never replaces a newer one. One that is gone stays, but nobody finds it. */
  readonly put: (row: Row) => Promise<void>;
  readonly find: (what: {
    project?: string | undefined;
    id?: string | undefined;
  }) => Promise<readonly Row[]>;
  /** The ones that you deleted. */
  readonly gone: () => Promise<readonly Row[]>;
};

/** Small papers with a name: who is signed in, which machines joined, our apps at GitHub. */
export type Book = {
  readonly read: (name: string) => Promise<string | undefined>;
  /** `was` is what you read, or nothing for a new one. False: someone was first, so read it again. */
  readonly write: (paper: {
    name: string;
    was: string | undefined;
    text: string;
  }) => Promise<boolean>;
};

/** Files that each server can read: the saved work. One that is there never changes. */
export type Objects = {
  /** Brings a file there, all of it or nothing. The same name twice is the same file. */
  readonly put: (object: { name: string; file: string }) => Promise<void>;
  readonly get: (object: { name: string; file: string }) => Promise<void>;
  /** The names that start with these words. */
  readonly list: (start: string) => Promise<readonly string[]>;
  /** It is there, or it is gone already. */
  readonly drop: (name: string) => Promise<void>;
};

/** Rows of one table, as JSON objects: what a copy to another store carries. */
export type Load = {
  readonly table: "threads" | "lines" | "tasks" | "wanted" | "timers" | "list" | "papers";
  readonly rows: readonly Readonly<Record<string, unknown>>[];
};

/** After a backup came back: the queue, the timers, the list and the places are empty, and each thread
 * is news. It answers the time of the newest line. */
export const againSlot = tag<Operation.Handle<Promise<number | undefined>, void>>({
  label: "stores.again",
});

export const threadsSlot = tag<Resource.Handle<Threads>>({ label: "stores.threads" });
export const queueSlot = tag<Resource.Handle<Queue>>({ label: "stores.queue" });
export const timersSlot = tag<Resource.Handle<Timers>>({ label: "stores.timers" });
export const liveSlot = tag<Resource.Handle<Live>>({ label: "stores.live" });
export const limitsSlot = tag<Resource.Handle<Limits>>({ label: "stores.limits" });
export const listSlot = tag<Resource.Handle<List>>({ label: "stores.list" });
export const objectsSlot = tag<Resource.Handle<Objects>>({ label: "stores.objects" });
export const bookSlot = tag<Resource.Handle<Book>>({ label: "stores.book" });
