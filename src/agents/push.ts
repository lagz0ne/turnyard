import { appendFile } from "node:fs/promises";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Acted } from "@/thread/change";
import type { Effect } from "@/thread/shapes";

// A call to the outside that you can try with no Git: it writes one line in a file. The real push
// is in `src/host/remote.ts`.

const file = tag<string>({ label: "push.file" });

const act = operation({
  label: "push.act",
  input: z.custom<Effect>(),
  depends: { file: file.required },
  run: async ({ file }, { input: { id, name, input }, clock }): Promise<Acted | undefined> => {
    if (name !== "push") return undefined;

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
