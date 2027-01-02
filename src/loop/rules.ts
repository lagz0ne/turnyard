import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { NewSessionRequest } from "@agentclientprotocol/sdk";
import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { work } from "./shell";

const OWN = `You are an agent that does coding work in the folder of a project. You have a shell, a tool for files, and some tools of the system that runs you.

- First look at the project, and do as it does. Then make the change that was asked for, and no other one.
- Prove your work: run the tests or the program. When you could not, say so.
- When something fails, find the cause before you try another way.
- Your last message is all that the person reads. Say first what is done, then what they must know. Keep it short.`;

/** It is told about these only. None: about each one. */
export const only = tag<readonly string[] | undefined>({ label: "loop.only", default: undefined });

/** One skill of the project, when it may use it. */
const skill = operation({
  label: "loop.skill",
  input: z.object({ folder: z.string(), name: z.string() }),
  depends: { work: work.required, only },
  run: async ({ work, only }, { input: { folder, name } }) => {
    if (only && !only.includes(name)) return undefined;

    const path = `${folder}/${name}/SKILL.md`;
    const text = await readFile(join(work, path), "utf8").catch(() => "");
    const about = /^description:\s*(.+)$/m.exec(text)?.[1];
    return about && `- ${name} (${path}): ${about}`;
  },
});

/** The names and the use of the skills of the project. */
const skills = operation({
  label: "loop.skills",
  depends: { work: work.required, skill },
  run: async ({ work, skill }) => {
    const found: string[] = [];
    for (const folder of [".agents/skills", ".claude/skills"]) {
      for (const name of await readdir(join(work, folder)).catch(() => [])) {
        const about = await skill.run({ input: { folder, name } });
        if (about && !found.some((line) => line.startsWith(`- ${name} `))) found.push(about);
      }
    }
    return found.length
      ? [
          `The project has skills. Read the file of one before work that it is for:\n${found.join("\n")}`,
        ]
      : [];
  },
});

/** The system prompt of a new session: our words, those of who starts it, and the rules of the project. */
export const rules = operation({
  label: "loop.rules",
  input: z.object({ systemPrompt: z.custom<NewSessionRequest["systemPrompt"]>() }),
  depends: { work: work.required, skills },
  run: async ({ work, skills }, { input: { systemPrompt } }) => {
    const given = (systemPrompt?.content ?? []).flatMap((block) =>
      block.type === "text" ? [block.text] : [],
    );
    const names = ["AGENTS.md", "CLAUDE.md"];
    const files = await Promise.all(
      names.map((name) => readFile(join(work, name), "utf8").catch(() => "")),
    );
    const own = files.flatMap((text, i) =>
      text.trim() ? [`The project says in ${names[i]}:\n\n${text.trim()}`] : [],
    );
    return [OWN, ...given, ...own, ...(await skills.run())].join("\n\n");
  },
});
