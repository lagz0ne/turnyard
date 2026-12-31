import { appendFile } from "node:fs/promises";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Acted } from "@/thread/change";
import type { Effect } from "@/thread/shapes";

// A call to the outside that you can try with no Git: it writes one line in a file. The real push
// comes with the real agents.

const file = tag<string>({ label: "push.file" });

const act = operation({
  label: "push.act",
  input: z.custom<Effect>(),
  depends: { file: file.required },
  run: async ({ file }, { input: { id, name, input }, clock }): Promise<Acted> => {
    if (name !== "push") return { end: "failed", text: `It cannot "${name}".` };

    const at = new Date(clock.currentTimeMillis()).toISOString();
    await appendFile(file, `${JSON.stringify({ at, id, input })}\n`);
    return { end: "done", text: `Pushed ${input}.` };
  },
});

export const push = capsule({
  label: "push",
  config: { file: file.required },
  exports: { act },
});
