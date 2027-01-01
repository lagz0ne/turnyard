import { PassThrough } from "node:stream";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { paste } from "@/surfaces/paste";

// A secret that you paste must not show on the screen.

test.each([
  [true, "Paste your key. You will not see it.\n"],
  [false, ""],
])("it takes a key, and never shows it (keyboard: %s)", async (keyboard, shown) => {
  const from = new PassThrough();
  const to = new PassThrough({ encoding: "utf8" });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paste],
  }).ready;

  const got = scope.run(paste.take, { input: { what: "your key", from, to, keyboard } });
  from.end("false-key\n");
  expect((await got).trim()).toBe("false-key");
  expect(to.read() ?? "").toBe(shown);
  await scope.close();
});
