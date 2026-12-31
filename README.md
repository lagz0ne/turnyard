# Turnyard

You write tasks. Coding agents do them, one at a time in each thread. What needs you comes back to you.

**Built:** the core, the API and the command line (step 1), and the first part of step 2: the real Claude Code, with a folder for each thread. Containers, saves, branches and the gate come next. See [SPEC.md](SPEC.md) for all steps.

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

## Use Claude Code

Make a token that is good for one year. It needs a Claude plan:

```sh
claude setup-token
```

Save it in a file that only you can read. The token does not go into your shell history this way:

```sh
mkdir -p ~/.turnyard
read -rs T   # paste, then Enter
(umask 077; printf %s "$T" > ~/.turnyard/claude-token)
unset T
```

Start the server with a repository:

```sh
TURNYARD_AGENT=claude \
TURNYARD_REPO=https://github.com/you/shop \
  bun cmds/turnyard.ts serve
```

- Each thread gets its own clone in `~/.turnyard/threads`. The agent can write there, and nowhere else. Its work stays there: nothing goes to your repository.
- **Each command asks you first:** `yes`, `yes to all` (until this task is done), or any other words, which count as a "no" that the agent hears. While it waits for you, no program runs.
- A `yes` counts for one command. If the server dies in the middle of it, you are asked again.
- **A command runs with your rights on this machine,** and it can read the token. The containers will end this. Until then, say `yes` only to what you would run yourself.
- It keeps its sessions in `~/.turnyard/claude`, apart from yours.
- It has no subagents, skills or MCP servers yet.

## Settings

| Name                           | What                                                     | If you say nothing |
| ------------------------------ | -------------------------------------------------------- | ------------------ |
| `TURNYARD_HOME`                | The folder for all data.                                 | `~/.turnyard`      |
| `TURNYARD_PORT`                | The port, only on this machine.                          | 4717               |
| `TURNYARD_PLACES`              | How many agents work at once.                            | 3                  |
| `TURNYARD_AGENT`               | `claude` or `script`, for a thread that names no agent.  | `script`           |
| `TURNYARD_REPO`                | The Git repository of the threads: an address or a path. | empty folders      |
| `TURNYARD_CLAUDE_MODEL`        | The model of Claude Code.                                | its own choice     |
| `TURNYARD_URL`, `TURNYARD_KEY` | A server in another place, for the command line.         | this machine       |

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

The tests stop the whole server at each call that it makes, in three ways. They also kill the real program in the middle of its work. The real Claude Code runs in them too, with a model that plays a script, so they cost nothing and need no account.
