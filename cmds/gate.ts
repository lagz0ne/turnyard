import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { run, serve } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import packages from "root/bun.lock" with { type: "text" };
import { z } from "zod/mini";

import { codexPlan } from "@/agents/codex/plan";
import { codexProgram } from "@/agents/codex/program";
import { npm } from "@/agents/npm";
import { accounts } from "@/host/accounts";
import { models } from "@/host/models";
import { projects, settingsShape } from "@/host/projects";
import { linkGate } from "@/link/gate";
import { joins } from "@/link/joins";
import { records } from "@/records";
import { openStores } from "@/stores/open";

import { envShape, SOURCE } from "./env";

// `turnyard gate`: only the gate. It has the API keys, and the servers and the machines have none. It
// reads the same Postgres to know the machines, and the gates count the limits of each account there.

await run(async ({ env, stdout, signal }) => {
  const {
    TURNYARD_HOME: home,
    TURNYARD_PORT: port,
    TURNYARD_POSTGRES: postgresUrl,
    TURNYARD_NAME: name,
    TURNYARD_SEAL: sealWord,
    ANTHROPIC_BASE_URL: anthropic,
    OPENAI_BASE_URL: openai,
    CHATGPT_BASE_URL: chatgpt,
  } = envShape.parse(env);
  if (!postgresUrl) {
    throw new Error(
      "`turnyard gate` needs the TURNYARD_POSTGRES of your servers: it has the machines.",
    );
  }

  await mkdir(home, { recursive: true, mode: 0o700 });
  const wrote = await readFile(join(home, "turnyard.json"), "utf8");
  const settings = settingsShape.safeParse(JSON.parse(wrote));
  if (!settings.success) throw new Error(`turnyard.json: ${z.prettifyError(settings.error)}`);

  const s3 = { endpoint: undefined, region: undefined, accessKeyId: "", secretAccessKey: "" };
  const { store, book, seal, stores } = await createScope({ signal }).run(openStores, {
    input: { home, postgres: postgresUrl, s3, seal: sealWord },
    signal,
  });
  const work = projects({ all: settings.data.projects });
  const parts = npm({ lock: packages, wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const program = codexProgram({ dir: join(home, "codex"), source: SOURCE, ...from });
  const plans = codexPlan({ program: program.load, env });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: seal.close,
    open: seal.open,
    enter: plans.enter,
    pass: plans.pass,
  });
  const diary = records({ book });
  const crew = joins({ book, url: `http://127.0.0.1:${port}`, own: name, record: diary.write });
  const sends = models({
    providers: { claude: anthropic, codex: openai, chatgpt },
    wire: fetch,
    signIn: signIns.read,
    accounts: settings.data.accounts,
    limits: store.limits,
  });
  const way = linkGate({
    known: crew.known,
    projects: work.list,
    signIn: signIns.read,
    send: sends.send,
  });
  const door = serve({
    port,
    // Only this computer. The others come in through your own proxy.
    hostname: "127.0.0.1",
    handlers: [way],
    pages: {},
    paths: ["/gate/*"],
    stdout,
  });
  return createScope({
    signal,
    capsules: [door, ...stores, work, parts, program, plans, signIns, diary, crew, sends, way],
  });
});
