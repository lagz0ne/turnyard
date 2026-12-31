# Turnyard

You write tasks. Coding agents do them, one at a time in each thread. What needs you comes back to you.

**Step 1 of 7 is built:** the core, the API and the command line. The agent is only a script so far. Real agents, folders and containers are step 3. See [SPEC.md](SPEC.md) for all steps.

## Try it

You need [Bun](https://bun.sh) 1.5.

```sh
bun install
bun cmds/turnyard.ts serve
```

In a second terminal:

```sh
alias turnyard="bun $PWD/cmds/turnyard.ts"

turnyard send shop --wait \
  "ask Which? | red | blue; push main"
turnyard answer shop 2 --wait
turnyard answer shop yes --wait

turnyard list
turnyard why shop
turnyard help
```

- The words of a task are the script: `say`, `ask`, `push`, `wait 3s`, `fail`. Other words get one plain answer.
- `push` is not a Git push yet. It writes one line in `pushes.jsonl`.
- Stop the server when you like, also with `kill -9`. Start it again, and it goes on.

## Settings

| Name                           | What                                             | If you say nothing |
| ------------------------------ | ------------------------------------------------ | ------------------ |
| `TURNYARD_HOME`                | The folder for all data.                         | `~/.turnyard`      |
| `TURNYARD_PORT`                | The port, only on this machine.                  | 4717               |
| `TURNYARD_PLACES`              | How many agents work at once.                    | 3                  |
| `TURNYARD_URL`, `TURNYARD_KEY` | A server in another place, for the command line. | this machine       |

The server makes a key in `key`, in its folder. Each call needs it.

## What is where

- `src/thread/`: the rules of a thread. `decide` is one pure function.
- `src/stores/`: memory and SQLite. Both pass the same tests.
- `src/host/`, `src/agents/`: runs an agent for a thread.
- `src/surfaces/`: the API and the command line.
- `cmds/`: the start files. Only they name a store, an agent or a surface.
- `model/`: runs `decide` in each order of events, with proofs.
- `docs/page/`: makes the page of the spec: `bun docs/page/build.ts`.

## Checks

```sh
bun run check   # all of them
bun run test    # only the tests
```

The tests stop the whole server at each call that it makes, in three ways. They also kill the real program four times in the middle of its work.
