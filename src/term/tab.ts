import { capsule, resource, tag } from "@tinkered/core";

import { groups } from "@/page/hand";

// What the tab of your terminal says while you look at another one.

/** What the terminal can say about all threads, in its tab. */
const news = resource({
  label: "tab.news",
  config: {},
  depends: () => ({ all: groups({}) }),
  factory: ({ all }) => {
    const first = (name: string) => all.get()?.find((group) => group.name === name)?.rows;
    const needs = first("needs you");
    if (needs) {
      const message = needs[0]?.ask ?? "";
      const title = `(${needs.length}) Turnyard`;
      return { title, message, state: "blocked", kind: "question" } as const;
    }

    const [runs] = first("runs") ?? [];
    const now = { title: "Turnyard", message: runs?.title ?? "" };
    return { ...now, state: runs ? "working" : "idle" } as const;
  },
});

export type News = {
  readonly title: string;
  readonly message: string;
  readonly state: "blocked" | "working" | "idle";
  readonly kind?: "question";
};

const tell = tag<(now: News) => void>({ label: "tab.tell" });

/** Tells the terminal each time that it changes. */
const held = resource({
  label: "tab.held",
  depends: { now: news({}), tell: tell.required },
  factory: ({ now, tell }, { defer }) => {
    tell(now.get());
    defer(now.watch(() => tell(now.get())));
    return true;
  },
});

export const tab = capsule({
  label: "tab",
  config: { tell: tell.required },
  exports: { held },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(held, { role: "worker", explain: "Tells the terminal what needs you" });
      return done;
    },
  },
});
