# Working on Turnyard

Read [SPEC.md](SPEC.md) first. Section 3 has ten rules. If a change breaks one, stop and ask.

- It runs on Tinker (`@tinkered/core`, `@tinkered/bun`). Its rules ship as skills in the packages:
  `bunx --no-install --package @tanstack/intent intent list`, then `intent load <package>#<skill>`.
- Build only the step that is next in section 16. Section 17 says what not to build.
- Words of a person never go into a trace or a log.

## The rules of a thread

`src/thread/decide.ts` is pure: a thread, what is said to it, and the time. It reads nothing else.
After you change it, run `bun run model`. A new rule needs a case there that fails without it.

## After you edit

1. `bun run check:types`: `bun check`, 0.2 seconds. Not plain `bun check`: that runs all checks.
2. `bun run check:style`: format and lint.
3. `bun run check:plain`: `tinker check`. After you change an operation or a test, add `--write`,
   read the diff of `tinker.graph` and `tinker.effects`, and commit them.
4. `bun run model`: about 90 seconds.
5. After you change our words to an agent (`src/agents/words.ts`, `src/presets/starters.ts`, `src/loop/rules.ts`, a tool):
   `bun run prompt`, and ask before you run it with a real account.

- A new call to a store or to the outside goes through `tests/world.ts`, so the tests can cut it.
- A test scope lists `exits` first. Only the stories with a cut leave it out.
- No cast but `as const`, no `!`, no `any`.
- Do not delete a test or an assert to make a check pass.
