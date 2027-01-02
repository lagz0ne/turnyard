import { capsule, data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { api, type Said, type SecretsView } from "./contract";

// Your secrets, as you see them on a phone. The page never gets a text back, and keeps none: it goes from
// the closed field to the server.

/** None: the server did not say it yet. */
const view = data<SecretsView | null>({ label: "chest.view", initial: null });

const see = operation({
  label: "chest.see",
  depends: { view: view.controller, call: api["secret.list"] },
  run: async ({ view, call }) => view.set(await call.run({ input: {} })),
});

/** The addresses in a field: one behind the other, or each in its own line. */
const addresses = operation({
  label: "chest.addresses",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => [...new Set(text.split(/[\s,]+/).filter(Boolean))],
});

const given = {
  name: z.string(),
  text: z.string(),
  hosts: z.string(),
  projects: z.array(z.string()),
};

/** What you wrote in the form. An empty closed field keeps the text that the server has. */
const save = operation({
  label: "chest.save",
  input: z.object(given),
  depends: { call: api["secret.save"], addresses, see },
  run: async ({ call, addresses, see }, { input }): Promise<Said> => {
    const hosts = addresses.run({ input: { text: input.hosts } });
    const got = await call.run({ input: { ...input, text: input.text || undefined, hosts } });
    if (got.kind === "done") await see.run();
    return got;
  },
});

const remove = operation({
  label: "chest.remove",
  input: api["secret.remove"].input,
  depends: { call: api["secret.remove"], see },
  run: async ({ call, see }, { input }): Promise<Said> => {
    const got = await call.run({ input });
    await see.run();
    return got;
  },
});

/** Each yes for it is over. */
const close = operation({
  label: "chest.close",
  input: api["secret.close"].input,
  depends: { call: api["secret.close"], see },
  run: async ({ call, see }, { input }): Promise<Said> => {
    const got = await call.run({ input });
    await see.run();
    return got;
  },
});

/** You give an agent the secret that it asked for. One with this name stays where it is already. When the
 * server has it, your yes goes too. */
const give = operation({
  label: "chest.give",
  input: z.object({
    ...given,
    thread: z.string(),
    question: z.string(),
  }),
  depends: { all: api["secret.list"], save, tell: api["thread.tell"] },
  run: async (deps, { input: { thread, question, ...secret } }): Promise<Said> => {
    const { all, save, tell } = deps;
    const { secrets } = await all.run({ input: {} });
    const old = secrets.find(({ name }) => name === secret.name);

    const hosts = [secret.hosts, ...(old?.hosts ?? [])].join(" ");
    const projects = [...new Set([...secret.projects, ...(old?.projects ?? [])])];
    const got = await save.run({ input: { ...secret, hosts, projects } });
    if (got.kind === "no") return got;

    const tap = { kind: "answer", question, value: "yes" } as const;
    return tell.run({ input: { thread, tap } });
  },
});

export const chest = capsule({
  label: "chest",
  exports: { view, see, save, remove, close, give },
});
