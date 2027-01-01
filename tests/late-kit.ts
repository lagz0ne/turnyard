import { capsule, operation, tag, type Operation } from "@tinkered/core";

import type { Kit } from "@/agents/claude/kit";

// The real Claude Code, but our words reach it late: a busy machine does this.

const loadSlot = tag<Operation.Handle<Promise<Kit>, void>>({ label: "lateKit.load" });
const by = tag<number>({ label: "lateKit.by", default: 0 });

const late = async function* <T>(words: AsyncIterable<T>, ms: number) {
  for await (const word of words) {
    await Bun.sleep(ms);
    yield word;
  }
};

const load = operation({
  label: "lateKit.load",
  depends: { inner: loadSlot.required, by },
  run: async ({ inner, by }): Promise<Kit> => {
    const kit = await inner.run();
    if (by === 0) return kit;

    return {
      ...kit,
      query: ({ prompt, options }) =>
        kit.query({ options, prompt: typeof prompt === "string" ? prompt : late(prompt, by) }),
    };
  },
});

export const lateKit = capsule({
  label: "lateKit",
  config: { load: loadSlot.required, by },
  exports: { load },
});
