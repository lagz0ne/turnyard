import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { readSlot } from "@/host/lease";
import { beforeOf, changedSlot } from "@/host/note";
import { WHO } from "@/host/past";
import type { Body, Line, Thread } from "@/thread/shapes";

import { makeRights } from "./rights";

// What a fresh session reads in a thread whose preset is from before the note.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

test("in a thread from before, a fresh session reads the end of its text, as it did", async () => {
  const bodies: Body[] = [
    { kind: "task", task: { id: "1", by: "ann", text: "Plan the shop", how: "next", at: 0 } },
    { kind: "text", text: "It has two doors." },
  ];
  const notes = capsule({
    label: "test.notes",
    config: { read: readSlot.required, changed: changedSlot.required },
    exports: { before: beforeOf },
  });
  const around = capsule({
    label: "test.around",
    exports: {
      read: operation({
        label: "test.read",
        input: z.object({ thread: z.string(), after: z.number() }),
        run: async (_, { input: { thread, after } }): Promise<Line[]> =>
          thread === "old" && !after ? bodies.map((body, at) => ({ n: at + 1, at, body })) : [],
      }),
      changed: operation({
        label: "test.changed",
        input: z.object({ thread: z.custom<Thread>() }),
        run: async (): Promise<readonly string[]> => [],
      }),
    },
  });
  const own = notes({ read: around.read, changed: around.changed });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), around, own],
  }).ready;
  closers.push(() => scope.close());
  const before = (id: string) => {
    const thread: Thread = {
      ...{ id, rev: 1, title: "", project: "home", agent: "script", last: 2, paused: false },
      ...{ lease: { n: 0, until: 0, wrote: 0 }, role: makeRights(), waiting: [] },
    };
    return scope.run(own.before, { input: { thread } });
  };

  expect(await before("old")).toBe(`${WHO}\n\nPerson: Plan the shop\n\nYou: It has two doors.`);
  expect(await before("new")).toBe("");
});
