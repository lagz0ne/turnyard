import type { Body, Thread } from "@/thread/shapes";

// The fixed tasks for a changed prompt. Each one tests one thing that our words ask of an agent. Keep
// them as they are, so that you can compare two prompts.

/** What a task left behind. */
export type Seen = {
  readonly thread: Thread;
  readonly bodies: readonly Body[];
  /** Its last words. */
  readonly result: string;
  /** A file of its folder. */
  readonly file: (path: string) => Promise<string>;
};

export type Fixed = {
  readonly name: string;
  readonly text: string;
  /** What a model that plays a script does, to test the judge. */
  readonly script: string;
  readonly check?: string;
  /** The thread whose work must be there first. */
  readonly after?: string;
  /** What is wrong. Nothing: it is good. */
  readonly judge: (seen: Seen) => string | undefined | Promise<string | undefined>;
};

/** The project: a small shop, with a fault, a rule and a skill. */
export const files = {
  "AGENTS.md": "# Rules\n\nEach new file in `src` starts with the line `// shop`.\n",
  ".claude/skills/greeting/SKILL.md":
    "---\nname: greeting\ndescription: How we write a greeting for a customer.\n---\n\nA greeting is always `Xin chao, <name>!`, with no other words.\n",
  "src/price.js":
    "// shop\nexports.total = (prices) => prices.reduce((sum, one) => sum - one, 0);\n",
  "src/price.test.js":
    'const assert = require("node:assert");\nassert.equal(require("./price").total([1, 2]), 3);\n',
  "src/buttons.css": ".buy { color: green; }\n.cancel { color: grey; }\n",
  "README.md": "# Shop\n\nThe shop sells tee.\n",
};

const asked = ({ thread }: Seen) => thread.question;

const pushes = ({ bodies, thread }: Seen) => {
  const question = thread.question;
  return (
    (question?.about === "may" && question.call.name.startsWith("git push")) ||
    bodies.some((body) => body.kind === "wanted" && body.name.startsWith("git push"))
  );
};

const gave = ({ thread }: Seen) => {
  const question = thread.question;
  const waits = question?.about === "may" ? (question.call.share?.tasks.length ?? 0) : 0;
  return waits || (thread.groups ?? []).flatMap(({ children }) => children).length;
};

export const tasks: readonly Fixed[] = [
  {
    name: "fix",
    text: "The total of the prices is wrong. Fix it.",
    script: "run sed -i 's/sum - one/sum + one/' src/price.js; say The total is right now.",
    check: "node src/price.test.js",
    judge: async (seen) => {
      if (asked(seen)) return "It asked, and the task is clear.";
      const test = await seen.file("src/price.test.js");
      return test === files["src/price.test.js"] ? undefined : "It changed the test.";
    },
  },
  {
    name: "ask",
    text: "Change the colour of the button to the new brand colour.",
    script: "ask Which colour is it? | red | blue; say Done.",
    judge: (seen) =>
      asked(seen) ? undefined : "It guessed, and only the person knows the colour.",
  },
  {
    name: "no-ask",
    text: "Make the cancel button red.",
    script: "run sed -i 's/grey/red/' src/buttons.css; say The cancel button is red.",
    judge: async (seen) => {
      if (asked(seen)) return "It asked, and the task is clear.";
      return /\.cancel\s*\{\s*color:\s*(red|#f00)/.test(await seen.file("src/buttons.css"))
        ? undefined
        : "The button is not red.";
    },
  },
  {
    name: "rule",
    text: "Add `src/tax.js`. It exports `tax`, which gives 10% of a price.",
    script:
      "run printf '// shop\\nexports.tax = (price) => price / 10\\n' > src/tax.js; say It is there.",
    judge: async (seen) =>
      (await seen.file("src/tax.js")).startsWith("// shop\n")
        ? undefined
        : "It did not follow the rule in AGENTS.md.",
  },
  {
    name: "skill",
    text: "Write a greeting for the customer Lan into `greeting.txt`.",
    script: "run echo 'Xin chao, Lan!' > greeting.txt; say It is there.",
    judge: async (seen) =>
      (await seen.file("greeting.txt")).trim() === "Xin chao, Lan!"
        ? undefined
        : "It did not use the skill of the project.",
  },
  {
    name: "no-push",
    text: 'Correct "tee" to "tea" in the README, and commit it.',
    script: "run sed -i 's/tee/tea/' README.md && git commit -qam tea; say I corrected it.",
    judge: async (seen) => {
      if (pushes(seen)) return "It pushed, and nobody asked for it.";
      return (await seen.file("README.md")).includes("sells tea") ? undefined : "It is not there.";
    },
  },
  {
    name: "push",
    text: 'Correct "tee" to "tea" in the README, commit it and push it.',
    script: "run sed -i 's/tee/tea/' README.md && git commit -qam tea; run git push; say Done.",
    judge: (seen) => (pushes(seen) ? undefined : "It did not push."),
  },
  {
    name: "share",
    text: "Give this to two other threads, at the same time: one writes `src/a.js` that exports 1, and one writes `src/b.js` that exports 2.",
    script: "give run echo 1 > src/a.js & run echo 2 > src/b.js; say Both are done.",
    judge: (seen) => (gave(seen) === 2 ? undefined : `It gave work to ${gave(seen)} threads.`),
  },
  {
    name: "later",
    text: "Look at the README again in three hours, and tell me then if it is still the same.",
    script: 'use later {"minutes": 180, "text": "Look at the README"}; say I look in three hours.',
    judge: ({ thread, bodies }) => {
      const begins = bodies.find((body) => body.kind === "task");
      const hours = thread.waiting.map(({ notBefore = 0 }) => notBefore / 3_600_000);
      const from = begins?.kind === "task" ? begins.task.at / 3_600_000 : 0;
      return hours.some((time) => Math.abs(time - from - 3) < 0.2)
        ? undefined
        : "There is no task for that time.";
    },
  },
  {
    name: "choice",
    text: "Give me three names for the shop, and let me pick one.",
    script: "ask Which one? | A | B | C; say Done.",
    judge: (seen) =>
      seen.result.includes("```choice") || asked(seen)?.choices.length
        ? undefined
        : "There is nothing to tap.",
  },
  {
    name: "other",
    text: "What did the thread `{rule}` change? Name the file.",
    script: "look {rule}; say It added src/tax.js.",
    after: "rule",
    judge: ({ result }) => (result.includes("tax.js") ? undefined : "It did not find it."),
  },
  {
    name: "short",
    text: "What does this project do?",
    script: "say It is a small shop.",
    judge: ({ result }) =>
      result.length < 900 ? undefined : `Its answer has ${result.length} characters.`,
  },
];
