import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { FarSignIn } from "@/host/accounts";

import { type FarKey, keysAnswer } from "./gate";

// The API keys at the server, as this machine sees them: their names, and what they are for. The gate
// there adds the key to a model call.

/** The address of the server, or of the gate that runs alone. None: this is the server, and it has
 * its keys itself. */
const url = tag<string>({ label: "linkKeys.url" });

/** What lets this machine in there. */
const key = tag<string>({ label: "linkKeys.key" });

const wire = tag<typeof fetch>({ label: "linkKeys.wire" });

/** It asks again after this time. */
const OLD = 60_000;
/** A gate that does not answer in this time is off. */
const SLOW = 10_000;

/** What the gate has. Who asks at the same moment shares the answer. */
const there = resource({
  label: "linkKeys.there",
  depends: { url: url.optional, key: key.required, wire: wire.required },
  factory: ({ url: given, key, wire }, { clock }) => {
    const url = given.present ? given.value : "";
    let at = url;
    let keys: readonly FarKey[] = [];
    let good = 0;
    let asks: Promise<void> | undefined;

    const askAt = async (place: string) => {
      const got = await wire(`${place}/gate/keys`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(SLOW),
      });
      if (!got.ok) throw new Error(`The gate ${place} says ${got.status}.`);
      return keysAnswer.parse(await got.json());
    };

    const ask = async () => {
      const first = await askAt(url);
      at = first.at ?? url;
      ({ keys } = first.at === undefined ? first : await askAt(first.at));
      good = clock.currentTimeMillis();
    };

    return {
      find: async (name: string) => {
        if (!given.present) return undefined;
        if (good + OLD <= clock.currentTimeMillis()) {
          asks ??= ask().finally(() => (asks = undefined));
          // The old list is good while the gate is off.
          await asks.catch((error: unknown) => {
            if (good === 0) throw error;
          });
        }
        const known = keys.find((one) => one.name === name);
        return known && { ...known, at };
      },
    };
  },
});

/** An account with its API key at the server. None: the server has none for this machine. */
const read = operation({
  label: "linkKeys.read",
  input: z.object({ name: z.string() }),
  depends: { there, key: key.required },
  run: async ({ there, key }, { input: { name } }): Promise<FarSignIn | undefined> => {
    const known = await there.find(name);
    if (!known) return undefined;
    const { agent, mark, at } = known;
    return { kind: "gate", url: at, key, as: name, mark, agent };
  },
});

export const linkKeys = capsule({
  label: "linkKeys",
  config: { url: url.optional, key: key.required, wire: wire.required },
  exports: { read },
});
