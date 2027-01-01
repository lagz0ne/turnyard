# The model

- `protocol.ts`: the life of a task, from send to result, as one pure function. The page of the spec draws from it.
- `check.ts`: our own checker. `bun check.ts <cuts> [a rule to take away] [stops]`.
  `bun check.ts 1` tries 86,350 states in about 2 seconds.
- `task.tla.ts`: the same function for [tla-ts](https://tla-ts.com) 0.0.30: `tla task.tla.ts -noTE -workers 2`.
  One cut and one stop take about 20 minutes.
- `rules.ts`: the real rules of a thread, with a cut or a stop at each step. `bun run model` runs it, and the next one.
- `children.ts`: threads that start other threads. It runs the real rules, also with letters that come twice.
- `proof/`: proofs with no limit on time or cuts, for three small models.
  - `owner.ts`: never two agents on one thread.
  - `push.ts`: never two pushes for one task.
  - `follow.ts`: a surface that is told misses no line.
  - Run one with `tla tlapm proof/owner.ts`. It needs Z3.
  - The last step, `Spec => []...`, also needs LS4. Without LS4 it stays open, and the command ends with 3.
- `proof/off/`: the same proofs with one rule less. In each of them, one more step fails.
