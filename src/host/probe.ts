import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Fact } from "@/thread/crew";
import { LOOK } from "@/thread/numbers";

import type { Coder, SignIn } from "./accounts";

// The look at this machine: what works, and what you must do for the rest. It makes no model call,
// so it costs nothing, and it starts nothing of a project.

type Ask<I> = Operation.Handle<Promise<string>, I>;

const name = tag<string>({ label: "probe.name" });

/** Each answers what is there, or it fails and says what to do. */
const dockerSlot = tag<Ask<void>>({ label: "probe.docker" });

const bwrapSlot = tag<Ask<void>>({ label: "probe.bwrap" });

/** The one that runs the agents. Docker also makes the image, so it is always in the look. */
const runner = tag<"docker" | "bwrap">({ label: "probe.runner" });
const imageSlot = tag<Ask<{ image: string }>>({ label: "probe.image" });
const claudeSlot = tag<Ask<void>>({ label: "probe.claude" });
const codexSlot = tag<Ask<void>>({ label: "probe.codex" });

/** The agents that you bring, and the file of one. */
const guestsSlot = tag<Operation.Handle<Promise<readonly { name: string }[]>, void>>({
  label: "probe.guests",
});

const guestSlot = tag<Operation.Handle<Promise<{ file: string }>, { name: string }>>({
  label: "probe.guest",
});

const signInSlot = tag<Operation.Handle<Promise<SignIn>, { name: string }>>({
  label: "probe.signIn",
});

/** The agents that these accounts work in. */
const worksSlot = tag<Operation.Handle<Promise<readonly Coder[]>, { names: string[] }>>({
  label: "probe.works",
});

const needsSlot = tag<Operation.Handle<{ images: string[]; accounts: string[] }, void>>({
  label: "probe.needs",
});

/** The MCP servers of other people, and the look at one. Only the server of all machines has them. */
const serversSlot = tag<Operation.Handle<readonly string[], void>>({ label: "probe.servers" });
const serverSlot = tag<Ask<{ name: string }>>({ label: "probe.server" });

/** Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "probe.wire" });

const lookedSlot = tag<
  Operation.Handle<Promise<void>, { host: string; facts: Fact[]; press: number }>
>({ label: "probe.looked" });

const pressedSlot = tag<
  Operation.Handle<
    Promise<number>,
    { host: string; after: number; most: number; until: AbortSignal }
  >
>({ label: "probe.pressed" });

/** A part that does not answer in this time does not work. */
const SLOW = 10_000;

const kinds = {
  key: "an API key",
  plan: "the token of a plan",
  chatgpt: "a ChatGPT plan",
  gate: "an API key at the server",
};

const lookAccount = operation({
  label: "probe.lookAccount",
  input: z.object({ account: z.string() }),
  depends: { signIn: signInSlot.required, wire: wire.required },
  run: async ({ signIn, wire }, { input: { account }, signal }) => {
    const known = await signIn.run({ input: { name: account } });
    if (known.kind !== "proxy") return kinds[known.kind];

    // Each answer is good: it is there. The key does not go out for this.
    const got = await wire(known.url, { redirect: "manual", signal }).catch(() => undefined);
    await got?.body?.cancel();
    if (!got) throw new Error(`Its proxy ${known.url} does not answer.`);
    return `the proxy ${known.url}`;
  },
});

type Part =
  | { readonly kind: "docker" | "bwrap" | Coder }
  | { readonly kind: "image" | "account" | "agent" | "server"; readonly name: string };

const askPart = operation({
  label: "probe.askPart",
  input: z.object({ part: z.custom<Part>() }),
  depends: {
    docker: dockerSlot.required,
    bwrap: bwrapSlot.required,
    image: imageSlot.required,
    claude: claudeSlot.required,
    codex: codexSlot.required,
    guest: guestSlot.required,
    server: serverSlot.optional,
    lookAccount,
  },
  run: async (deps, { input: { part }, signal }) => {
    switch (part.kind) {
      case "docker":
        return deps.docker.run({ signal });
      case "bwrap":
        return deps.bwrap.run({ signal });
      case "claude":
        return deps.claude.run({ signal });
      case "codex":
        return deps.codex.run({ signal });
      case "agent":
        return (await deps.guest.run({ input: { name: part.name }, signal })).file;
      case "server":
        if (!deps.server.present) return "";
        return deps.server.value.run({ input: { name: part.name }, signal });
      case "image":
        return deps.image.run({ input: { image: part.name }, signal });
      case "account":
        return deps.lookAccount.run({ input: { account: part.name }, signal });
    }
  },
});

const titles = { docker: "Docker", bwrap: "bubblewrap", claude: "Claude Code", codex: "Codex" };

/** One line of the look. */
const factOf = operation({
  label: "probe.factOf",
  input: z.object({ part: z.custom<Part>() }),
  depends: { askPart },
  run: async ({ askPart }, { input: { part }, clock, signal }): Promise<Fact> => {
    const name = "name" in part ? `${part.kind} ${part.name}` : titles[part.kind];
    const over = new AbortController();
    const until = AbortSignal.any([over.signal, signal]);
    const late = clock.sleep(SLOW, until).then(
      () => undefined,
      () => undefined,
    );

    // `settle`: a part that is missing is an answer, not a fault of this server.
    const asked = askPart.settle({ input: { part }, signal: until });
    const got = await Promise.race([asked, late]);
    over.abort();

    if (got?.status === "success") return { name, ok: true, text: got.value };
    if (got?.status !== "failed") return { name, ok: false, text: "It does not answer." };
    const { error } = got;
    return { name, ok: false, text: error instanceof Error ? error.message : "It failed." };
  },
});

const look = operation({
  label: "probe.look",
  depends: {
    runner: runner.required,
    needs: needsSlot.required,
    works: worksSlot.required,
    guests: guestsSlot.required,
    servers: serversSlot.optional,
    factOf,
  },
  run: async ({ runner, needs, works, guests, servers, factOf }): Promise<Fact[]> => {
    const { images, accounts } = needs.run();
    const theirs = servers.present ? servers.value.run() : [];
    const fit = await works.run({ input: { names: accounts } });
    // With no sign-in at all, you still see what is here for the usual agent.
    const agents: readonly Coder[] = fit.length ? fit : ["claude"];
    const mine = await guests.run();

    const parts: Part[] = [
      { kind: "docker" },
      ...(runner === "bwrap" ? [{ kind: runner }] : []),
      ...agents.map((kind) => ({ kind })),
      ...mine.map(({ name }) => ({ kind: "agent", name }) as const),
      ...images.map((name) => ({ kind: "image", name }) as const),
      ...accounts.map((name) => ({ kind: "account", name }) as const),
      ...theirs.map((name) => ({ kind: "server", name }) as const),
    ];
    return Promise.all(parts.map((part) => factOf.run({ input: { part } })));
  },
});

export const probe = capsule({
  label: "probe",
  config: {
    name: name.required,
    docker: dockerSlot.required,
    bwrap: bwrapSlot.required,
    runner: runner.required,
    image: imageSlot.required,
    claude: claudeSlot.required,
    codex: codexSlot.required,
    /** The agents that you bring. */
    guests: guestsSlot.required,
    guest: guestSlot.required,
    /** The MCP servers of other people. */
    servers: serversSlot.optional,
    server: serverSlot.optional,
    /** The agents that an account works in. */
    works: worksSlot.required,
    /** The sign-in of an account. */
    signIn: signInSlot.required,
    /** The images and accounts of all projects. */
    needs: needsSlot.required,
    wire: wire.required,
    // The two calls to the server.
    looked: lookedSlot.required,
    pressed: pressedSlot.required,
  },
  hooks: {
    async start({ config, next, settle, closing, clock, log, defer }) {
      await next();
      const looks = { role: "worker", explain: "Looks at this machine" } as const;
      const { name: host } = config;

      const work = async () => {
        let after = 0;
        while (!closing.aborted) {
          const got = await settle(look, {}, looks);
          const facts = got.status === "success" ? got.value : [];
          await settle(config.looked, { input: { host, facts, press: after } }, looks);

          const input = { host, after, most: LOOK, until: closing };
          const heard = await settle(config.pressed, { input }, looks);
          if (heard.status === "success") after = heard.value;
          else {
            log.warn("probe: the server does not answer");
            await clock.sleep(1000, closing).catch(() => undefined);
          }
        }
      };

      const working = work();
      defer(async () => {
        await working;
      });
    },
  },
});
