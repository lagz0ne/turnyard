# Turnyard

You write tasks. Coding agents do them, one at a time in each thread. What needs you comes back to you.

**Built:**

- The core, the API and the command line.
- The real Claude Code, in a container for each thread. A gate keeps your sign-in outside it, and a Git push waits for your yes.
- The page for your phone, and the same in a terminal.
- Tasks from the issues of your GitHub repositories, and from Slack.
- An agent gives parts of its work to other agents, in new threads or old ones, and gets their results.
- More than one machine, with one queue.
- Your own agent, when it speaks ACP.
- The MCP servers of other people, with your rule for each tool.
- Presets: you write in one file which roles there are, what each one may do, and how much.

See [SPEC.md](SPEC.md) for all steps.

## Install

For Linux (Intel or ARM) and a Mac with Apple silicon:

```sh
curl -fsSL https://github.com/lagz0ne/turnyard/releases/latest/download/install.sh | sh
```

It puts one file in `~/.local/bin`. Or run it from the source, with [Bun](https://bun.sh) 1.5: `bun install`, then `alias turnyard="bun $PWD/cmds/turnyard.ts"`.

## Try it

```sh
turnyard serve
```

In a second terminal:

```sh
# once: what an agent may do there
turnyard project home --preset chat

turnyard send shop --wait \
  "ask Which? | red | blue; push main"
turnyard answer shop 2 --wait
turnyard answer shop yes --wait

turnyard list
turnyard why shop
turnyard help
```

- The page is at `http://127.0.0.1:4717`. `turnyard phone laptop` gives you the link to sign in.

- The words of a task are the script: `say`, `ask`, `push`, `give`, `keep`, `wait 3s`, `fail`. `give say One | say Two` starts two threads, in a project whose preset permits it. Other words get one plain answer.
- This `push` is no Git push. It writes one line in `pushes.jsonl`.
- Stop the server when you like, also with `kill -9`. Start it again, and it goes on.

## Use Claude Code

You need Linux, Git, Docker, and an API key of Anthropic or OpenAI. Run the server as a normal user, not as root.

**1. Set it up.** This gets the original Claude Code from npm, because our file does not have it in it. It also makes the image of the containers, with Git, Node, Bun, Python and ripgrep:

```sh
turnyard setup

# only if you want Codex too
turnyard setup codex
```

**2. Sign in once.** Paste an API key from the [Claude Console](https://platform.claude.com/), or from [OpenAI](https://platform.openai.com/) for Codex. The key says which agent it is for:

```sh
turnyard login work
```

**Your own plan, with CLIProxyAPI.** [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) has the sign-in of your Claude or ChatGPT plan, and renews it. You sign in once, and both agents use it. No container gets it. We test with version 8.1.44, in `~/.cli-proxy-api/config.yaml`:

```yaml
config-version: 8
server:
  host: "127.0.0.1"
  port: 8317
  commercial-mode: true
access:
  api-keys: ["<a long key of yours>"]
routing:
  strategy: "fill-first"
  force-model-prefix: true
requests:
  passthrough-headers: true
```

```sh
cli-proxy-api -claude-login
cli-proxy-api -codex-device-login
```

It makes one file for each sign-in in `~/.cli-proxy-api`. Put a name in each one, such as `"prefix": "work"`. Then tell Turnyard the address and the name, and paste the key:

```sh
turnyard login work --as work \
  --proxy http://127.0.0.1:8317

turnyard login mine --agent codex \
  --as mine \
  --proxy http://127.0.0.1:8317
```

- Our gate writes the name before the model, as in `work/claude-opus-5-6`. So each account of ours uses one sign-in, and a container cannot choose another one. Give each sign-in its own name. If two have the same one, it moves to the second when the first is full.
- Keep `commercial-mode` on. Without it, each call that fails goes into a log file, with your words in it.
- The same way works for another proxy, such as [LiteLLM](https://docs.litellm.ai/).

**Your own plan, with no proxy.** `turnyard login work` takes the token of `claude setup-token` too. For ChatGPT, the official Codex signs in and renews. It shows an address and a code:

```sh
turnyard login mine --chatgpt
```

**The risk with a plan.** In both ways, another program sends the sign-in in place of the agent. [Anthropic's rules](https://code.claude.com/docs/en/legal-and-compliance) allow a plan only in its own programs, and it can close an account. OpenAI does not say if a gate may do this. Never share a plan with other people: [its terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) forbid that.

**3. Name your project** in `~/.turnyard/turnyard.json`:

```json
{
  "projects": {
    "home": {
      "repo": "https://github.com/you/shop",
      "accounts": ["work"]
    }
  }
}
```

**4. Say how to install the packages.** You can leave this out. With it, a new thread starts with them at once:

```json
"base": {
  "run": "bun install",
  "files": ["bun.lock"]
}
```

The server runs this once, in a container. All threads read the result, and each one writes only in its own layer. When `bun.lock` changes in the newest commit, the next new thread gets a new base.

With more than one server or machine, each one needs the base. If it took more than 30 seconds, the first one packs it, and the others unpack that in place of a new install. You set nothing for this.

**5. Start,** and select once what an agent may do in this project. A thread is in the project `home` if you do not say `--project`:

```sh
TURNYARD_AGENT=claude turnyard serve

turnyard project home --preset chat

turnyard send shop --wait \
  "Fix the slow search"

# another agent for one thread
turnyard send shop-2 --agent codex \
  "Find the slow query"
```

**A faster start.** Docker writes many small files for each start. On a slow disk, this takes seconds. With [bubblewrap](https://github.com/containers/bubblewrap), a start takes some milliseconds. It uses the same image, and the same walls:

```sh
TURNYARD_RUNNER=bwrap turnyard setup

TURNYARD_RUNNER=bwrap \
TURNYARD_AGENT=claude turnyard serve
```

- You need bubblewrap 0.11 or newer: `apt install bubblewrap` on Debian 13. `turnyard hosts --look` says if it works.
- Docker still makes the image. Its files are then in `~/.turnyard/images` once, about 1.5 GB.
- On Ubuntu, a normal user may not make such places. An administrator must allow it, with the setting `kernel.apparmor_restrict_unprivileged_userns`.
- In a project with a `base`, a thread stays with the runner that it started with. To change, branch the thread.

A thread keeps its agent. On the page, you pick the agent when you start a thread. You see only the agents that the project has an account for.

**More than one account.** Different work can use a different account. The first one that fits the agent pays, and the backup pays when it cannot:

```json
"accounts": ["work", "work-key"],
"backup": {
  "ended": "work-key",
  "full": "work-key"
}
```

```sh
# this account pays, from the next run on
turnyard use shop work-key
```

- **An account that is not in the list is never used.** So the work of one project cannot go to the account of another.
- **`ended`** counts when the provider refuses the sign-in. The same turn goes on with the backup, and the thread says it once. When you sign in again, your own account pays again.
- **`full`** counts when a plan has no room. Its backup must be an API key or a proxy, which you pay for. A second plan is refused, because the providers forbid it as a way around a limit. With no backup, the turn waits until the plan has room.
- The backup works only in the same agent.
- On the page, you change the account under the box where you write. You see this only with two or more accounts.
- After a change, the next call reads all again, with no cache. Claude Code goes on with its session. Codex starts a new one, with the words of the thread.

**A limit for an account.** Name it in `turnyard.json`, beside `projects`:

```json
"accounts": {
  "work-key": { "calls": 20 },
  "deep": { "models": ["deepseek/deepseek-v4.1-flash"] }
}
```

- So many model calls run at once, from all machines and servers together. The next ones wait in a line, and the agent sees only a slower answer. After four minutes it hears to come back later.
- **`models`:** the account pays only for these, by the names that the agent sends. A proxy can have many models, and some cost much more. The gate refuses each other one, and the agent hears why.
- **In a project with more accounts,** an agent with such a model takes the account that names it. Claude Code and Codex take the first one with no list. What you choose for a thread comes before that.
- An account on a machine that joined has its limit in the `turnyard.json` of that machine.

**Bring your own agent.** Each agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) can do tasks too. Name it in `turnyard.json`, beside `projects`. This is [OpenCode](https://opencode.ai):

```json
"agents": {
  "opencode": {
    "command": ["opencode", "acp"],
    "calls": "claude",
    "model": "anthropic/claude-opus-5-6",
    "env": {
      "OPENCODE_DISABLE_MODELS_FETCH": "1",
      "OPENCODE_CONFIG_CONTENT": {
        "autoupdate": false,
        "share": "disabled",
        "enabled_providers": ["anthropic"],
        "provider": { "anthropic": {
          "options": {
            "baseURL": "{url}/v1",
            "apiKey": "{pass}"
          } } }
      }
    }
  }
}
```

Start the server again. Then the name works like the others:

```sh
turnyard send shop-4 \
  --agent opencode "Fix the slow search"
```

- **It needs an API key or a proxy.** A Claude or ChatGPT plan pays only in Claude Code or in Codex. `calls` says which kind of model calls it makes: `claude` for those of Anthropic, `codex` for those of OpenAI.
- **The container gets only our address and a pass.** Our gate writes them in place of `{url}` and `{pass}`. Your key stays outside.
- **The skills of a role** come in place of `{skills}`, with a comma between the names. If `env` has no such place, the agent reads them as words.
- **Its program must be one file** that runs alone on Linux. If it needs other programs or libraries, put those in an image of your own, `FROM turnyard`, and name it with `image` in the project.
- It asks you, gives work to other threads, and shows its steps like the others. What you tell it while it works waits until its turn ends.
- It needs MCP over HTTP. If it has none, the thread says so.
- Each machine has its own `turnyard.json` for this. `turnyard hosts --look` says if the program is there.
- We test this with the real OpenCode and with a small agent of our own. Others can have faults that we did not see.

**Our own small agent.** `loop` is in Turnyard itself, so there is nothing to get or to install:

```sh
turnyard send shop-5 \
  --agent loop "Fix the slow search"
```

- It has a shell, a tool for files, and the tools of Turnyard. It reads `AGENTS.md`, `CLAUDE.md` and the skills of your project.
- It costs less than a large agent for a small task, because its prompt is short. It has no subagents and no web search.
- It needs an API key of Anthropic or a proxy, as each agent that you bring. `TURNYARD_LOOP_MODEL` is its model.
- **It can use a model of another maker.** DeepSeek, Kimi, Qwen and most others take calls in the form that OpenAI made. Give such a model a name in `turnyard.json`:

  ```json
  "agents": {
    "deep": {
      "agent": "loop",
      "model": "deepseek/deepseek-v4.1-flash",
      "calls": "codex",
      "context": 128000
    }
  }
  ```

  Then sign in to the one that has the model, with its address and your key, and put the account into the project:

  ```sh
  turnyard login deep --agent codex \
    --proxy https://api.router.example

  turnyard send shop-6 \
    --agent deep "Fix the slow search"
  ```

  You have this router already for Claude? Then `turnyard login deep --agent codex` alone changes what it pays for, and keeps its key.

  `context` is how many tokens the agent lets its session have. Take no more than the model can read. When a session fills 90% of it, the agent writes a summary and goes on with that. With `maxContext` in the preset, a fresh session comes before that.

- It runs on Linux. On a Mac, and when you run Turnyard from its source, it is not there.

**Files, and a time.** The agent can read what you add, and the task starts when you say:

```sh
turnyard send shop --at 02:00 \
  --file screen.png \
  "Make the page look like this"
```

- A task has at most 10 files of 32 MB each. On the page, tap the paper clip and the clock.
- An agent can also plan a task for itself, such as to look again in 30 minutes. It waits in the list of its thread, and you can change or drop it there.

**A task with a check.** Say how you know that it is done, as a command:

```sh
turnyard send shop --wait \
  --check "bun test search" \
  "Fix the slow search"
```

- **The host runs the check, not the agent.** It must fail before the work, so that it shows something. If it passes already, nobody works, and the thread says so.
- **It sees what the agent pushed.** The host fetches the repository first, so `git fetch origin` in a check has the newest commits.
- **The task is done only when it passes after the work.** If it fails, the agent gets what the check wrote, and goes on. After `maxTries` of the preset, the thread asks you.
- It runs in the folder of the thread, in a container with no account. It has 10 minutes.
- On the page, write it below the first task of a new thread. In the API, it is `check`. An agent that gives work to others can give each one its check.
- The agent can change your tests too. So look at what it changed there.

**More than one agent.** An agent can give parts of its work to other threads, when the preset of the project permits it. The preset `project-chat` does:

```sh
turnyard send shop --wait \
  "Let Codex fix the API and
  Claude Code fix the page,
  each in its own thread"
```

- **They work at the same time,** as `shop.1` and `shop.2`. With `approval: required` in the preset, you see the list first and say yes once.
- Each one has its own copy of the files, as they are at that moment. You can open it, talk to it and answer its questions.
- **When all are done, `shop` gets one task with all results,** and a Git command for the files of each one. Until then it says "waits", and `--wait` waits too.
- **It can also use the threads that are there.** An agent can list and read the threads of its project, and give them work, if its role may. So one thread can lead the others: "Look what is still open in this project, and give each part to its thread."
- "Stop all" on the page, or `turnyard stop shop --all`, stops them too. Then no result comes back.
- **It can correct one that works,** with `delivery: immediate`. The words come in at the next step of that agent.
- The preset says how many at the same time, how many in total, and how deep. Turnyard has no number of its own. When a limit is reached, the agent hears which one.

**Other tools, by MCP.** Your agents can use the MCP servers of other people, such as Linear. You name each server and each tool in `~/.turnyard/turnyard.json`, and start the server again:

```json
{
  "projects": { "home": {} },
  "servers": {
    "linear": {
      "url": "https://mcp.linear.app/mcp",
      "projects": ["home"],
      "tools": {
        "list_issues": "yes",
        "save_comment": "ask"
      }
    }
  }
}
```

Then paste the key that the other side gave you, for Linear an API key:

```sh
turnyard login linear --server
```

- **`yes`:** the agent calls the tool. **`ask`:** you see the call and say yes to each one. An agent does not see a tool that is not in the list.
- **The agent never gets the key, or the address.** It calls a tool of ours, and our server makes the call. This works the same on each machine.
- `turnyard hosts --look` says if a server answers, and names its tools when one of yours is not there. So you can find the right names.
- If the answer to a `yes` call gets lost, the agent hears that the call may have happened. After a lost `ask` call, the thread asks you.
- An agent sees the same tools for as long as the server runs.
- The server needs MCP over HTTPS, or over HTTP on this machine. Its sign-in is one key. OAuth in the browser is not there yet.

**Presets.** A preset is one file. It says which roles there are, what each one may do, and how much. What it does not say is not permitted. Five are there from the start:

- **`chat`:** you and one agent. It gives no work away.
- **`project-chat`:** you write in one thread, and it gives the work to others. They work, and it tells you what came of it.
- **`mission`:** one goal. Its agent writes the road and a command that proves the end. Other threads do the legs.
- **`master`:** one agent that [changes the screens](#change-the-screens) for you.
- **`cookout`:** a builder and a reviewer. You [write in topics with them](#work-on-topics-with-several-agents), and name the one that must act.

```sh
turnyard preset
turnyard preset show project-chat

# once for each project
turnyard project shop \
  --preset project-chat
```

- **A project has one preset, and keeps it.** Until you select one, nothing starts there. Its threads and their work belong to the roles, so a change is a move of the whole project.
- **A saved version never changes.** When you save a newer one, your projects stay on theirs.
- On the page, this is under "Presets".

To move a project to another preset, look at the plan first:

```sh
turnyard project shop \
  --preset team --plan
turnyard project shop \
  --preset team --migrate
```

- **Its threads end.** You can read them, and nobody can write there. New threads have the new preset.
- **Nothing may be open.** The plan names each thread that still works, waits or asks you something.
- **To go on with an old thread,** branch it. The new one has its files, and the new preset. For a GitHub issue, open a new issue.
- **What agents kept goes with it.** When the new preset has no bank of the same name, the plan asks where it goes: `--move lessons=decided,notes=archive`.

Your own preset starts from a copy of another one:

```sh
turnyard preset show project-chat \
  > team.yaml
turnyard preset save team.yaml
```

```yaml
name: team
start: lead
maxTries: 3
maxDepth: 2
defaults:
  role:
    agent: claude
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: 150000
    handoff: { limit: 40000, maxTotal: 10 }
roles:
  lead:
    tools: [ask, list, read, take, push]
    instructions: |
      Give each part to a worker.
      Check what it did.
    delegate:
      worker:
        threads: [new, own]
        delivery: [queued, immediate]
        approval: none
        maxParallel: 3
        maxTotal: 12
        timeout: 2h
  worker:
    tools: [list, read]
    instructions: |
      Do your part and nothing else.
```

| Field         | What                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`       | The role of a thread that you start. You can name another one with `--role`.                                                                         |
| `maxTries`    | After so many failed tries, the thread asks you.                                                                                                     |
| `maxDepth`    | How deep work can go, counted from your message.                                                                                                     |
| `defaults`    | What the roles have in common. A role that says it itself wins.                                                                                      |
| `agent`       | Who works: `claude`, `codex`, or a name from `agents` in `turnyard.json`.                                                                            |
| `files`       | `write`, or `read`: a result with changes of its own is refused.                                                                                     |
| `tools`       | `ask` you, `list` and `read` threads, `take` files, plan something for `later`, `push`, and your MCP servers by name.                                |
| `checkBefore` | `fails`: when the check of a task passes already, nobody works on it. `any`: the work starts in each case.                                           |
| `skills`      | The skills of your project that the agent is told about: names, `[any]`, or `[]` for none.                                                           |
| `maxContext`  | So many tokens can one session have. Then a fresh one goes on. `none`: only the agent's program decides.                                             |
| `handoff`     | `limit`: the characters of each half of the note for a fresh session. `maxTotal`: so many fresh sessions for one task, and then the thread asks you. |
| `threads`     | Who gets the work: a `new` one, its `own` ones, its `giver`, or `any`.                                                                               |
| `delivery`    | `queued`: its next task. `immediate`: into the task that it works on.                                                                                |
| `approval`    | `required`: you say yes each time. `none`: it goes without.                                                                                          |
| `maxParallel` | So many open tasks at the same time, for this role.                                                                                                  |
| `maxTotal`    | So many in total for each message of yours.                                                                                                          |
| `timeout`     | So long may an agent work on it: `10m`, `2h`, or `none`. Then it stops, and the giver gets what is there.                                            |

- **Nothing has a number that you do not see.** When a field is missing, the preset is not saved, and you hear which one.
- **You can always do all.** The limits are for agents. And only you can say yes.
- **The time of `timeout` runs only while an agent works.** A question to you, a wait for a free place, and work that it gave on do not count. The files are saved, and the thread goes on with its next task.
- **`skills` is no lock.** It says what the agent is told. The files of a skill stay in its folder, and a skill cannot give a tool that the role does not have.
- **A long task goes on in a fresh session.** Near `maxContext` the agent hears it, and writes down what only it knows. The fresh session gets the memory and a note: what you asked, what changed, what ran and how it ended, and the next step.
- **A preset from before 0.45.0** still works as it did. When you save the next version, add `maxContext` and `handoff`. From before 0.44.0: `checkBefore`, `skills` and `timeout` too.
- A project can be stricter: with `"push": "no"`, no role pushes there.
- To give a role its own model, name an agent for it, and write `strong` in the preset:

```json
"agents": {
  "strong": {
    "agent": "claude",
    "model": "claude-opus-5-6"
  }
}
```

**A project remembers.** Two things reach each new agent there: what you write, and what earlier agents kept.

```sh
turnyard project shop \
  --instructions rules.md
turnyard project shop
turnyard project shop --forget 3
```

- **Your instructions** come after the ones of the role. A thread keeps the version that it started with.
- **What agents keep** goes into banks, which the preset names. `project-chat` has two: `decided` and `lessons`.

```yaml
memory:
  lessons:
    scope: project
    autoRecall: true
    ttl: none
    limit: 8000
roles:
  lead:
    memory: { lessons: write }
```

| Field        | What                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------- |
| `scope`      | `project`: all roles share it. `role`: each role has its own. `thread`: for one thread alone. |
| `autoRecall` | `true`: a new agent gets it at its start. `false`: the agent must look, with `recall`.        |
| `ttl`        | So long a memory counts: `24h`, `7d`, or `none` for always.                                   |
| `limit`      | So many characters can count at the same time. Then the agent must make them shorter.         |

- **An agent corrects a memory with a newer one.** The old one does not count any more, and is still there to read.
- **Only you can forget one,** here or on the page: "Presets", then "Open" at the project. Then its words are gone.
- An agent that works on a GitHub issue or for Slack gets no memory, because other people write there.

Three larger ones, made from the public texts of other projects, are in [docs/presets](docs/presets).

Does something not work? This looks at the machine, and says what to do. It makes no model call:

```sh
turnyard hosts --look
```

| In a project | What                                                                               | If you say nothing   |
| ------------ | ---------------------------------------------------------------------------------- | -------------------- |
| `repo`       | The Git repository of its threads: an address or a path.                           | empty folders        |
| `accounts`   | Who pays: names from `turnyard login`. An agent gets the first one that fits it.   | you must name one    |
| `backup`     | Who pays when an account `ended`, or when a plan is `full`.                        | the turn waits       |
| `hosts`      | What a container can reach over HTTPS. For another port: `"localhost:5432"`.       | `registry.npmjs.org` |
| `base`       | What each new thread starts with: a command, and the files that name the packages. | only the code        |
| `machines`   | Where its threads can work. `here` is the machine of the server.                   | `["here"]`           |
| `push`       | `git push` of an agent: `ask` you, `yes` or `no`.                                  | `ask`                |
| `image`      | Its container. Start your own `FROM turnyard`, so that it has what an agent needs. | `turnyard`           |

- **Commands run without a question.** They run in the container of the thread, and the container ends with each run. The agent asks you only when it needs a decision.
- **The container has no network and no sign-in.** It has one door, our gate, and a pass that ends with the run. The gate sends its model calls on with your key, and opens the addresses in `hosts`.
- **It sees only its own thread:** its clone in `~/.turnyard/threads` and its home folder in `~/.turnyard/agents`. What it installs outside these two is gone after the run.
- An address in `hosts` can also take data out. Add only the ones that you trust.
- **`git push` waits for your yes.** You see the branch and its commits. Then our server pushes, once, with the Git sign-in of this machine. Without a push, the work stays here. An agent can add commits to a branch, but it cannot delete a branch or write over one.
- **What it knows:** the rules and the skills of the project. Claude Code reads `AGENTS.md` or `CLAUDE.md`, and `.claude/skills`. Codex reads `AGENTS.md` and `.agents/skills`.
- **What it costs:** after each run you see the tokens, and how much came from the cache.
- **A thread that gets long** goes on in a fresh session, when its role has a `maxContext`. The thread shows both moments. With `none`, and in one very long step, the agent's program makes a summary by itself. With Claude Code, send `/compact` as a task to do it now.
- **Subagents and background commands belong to the task.** You see each one start and end, and the steps of a subagent have its name in front. The task is done when they are done. What still runs ten minutes after the last words of the agent is stopped, and so is everything when the agent asks you something.
- **Codex works alone:** it has no subagents here yet, and what still runs at its last words is stopped.

## Work on topics with several agents

You and several agents write in one topic, as people do in a chat. You name one, and it starts. Agents name each other too, so they can go on without you.

```sh
turnyard project shop \
  --preset cookout

# a topic, and its first line
turnyard entity shop \
  topic "Orders come twice" \
  "@builder find out why, and fix it"

# all topics: which one needs you?
turnyard entity shop
# one, with all its lines
turnyard entity shop topic/1

# write a line, or close it
turnyard entity shop topic/1 \
  "@reviewer please look"
turnyard entity shop topic/1 \
  --transition close "Thank you"
```

On the page, this is under "Records". One that needs you is at the top of your first screen, and it reaches your phone as a message.

- **The builder ends with a line in the topic,** and names `@reviewer` when its work is ready. The reviewer answers there, and so on, until one of them closes the topic.
- **They cannot go round for ever.** After `maxTurns` turns with no word from you, the topic waits for you.
- **When nobody goes on, you hear it.** If an agent ends its work and writes nothing, its last words come into the topic.
- **Each agent still has its thread.** Tap its name in a line to see what it did, or to answer its question.

**Your own states.** "Topic" is only a name in the preset. Another preset can have tickets, with more states:

```yaml
maxTurns: 8
entities:
  ticket:
    flow:
      open: -> todo
      start: todo -> doing
      finish: doing -> done
    final: [done]
    wake:
      todo: { builder: all }
      doing: { builder: mention }
    rights:
      builder:
        [read, comment, start, finish]
roles:
  builder:
    scope: record
    maxParallel: 2
```

| Field         | What                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `flow`        | Each transition: its name, from which states, to which state. With nothing before the arrow, it creates a record. |
| `final`       | The states where the work is done.                                                                                |
| `wake`        | Who starts when a line comes. `all`: with each line. `mention`: only when the line names the role, as `@builder`. |
| `rights`      | What each role may do: `read`, `comment`, and transitions by name. You can do all.                                |
| `rules`       | `open: { maxTotal: 5 }`: agents can create so many for each message of yours. Needed when a role may create.      |
| `maxTurns`    | So many turns of agents in a row, and then the record needs you.                                                  |
| `scope`       | `project`: the role has one thread for all records. `record`: a thread and a folder for each one.                 |
| `maxParallel` | With `scope: record`: so many records at the same time.                                                           |

- This is a part of a preset. The other fields of a role are as above, and `start` can be left out: then all work begins with a record.
- To change the preset of a project, close its records first.
- A program can create and comment, with a key for `send`: see [the calls](#give-it-work-from-a-program). It cannot change a state, because that can mean that you agree.

## A plain command as the agent

Some work needs no model, such as tests or a build. Then a command is the agent:

```sh
turnyard send checks-1 \
  --agent command "bun run test"
```

- It runs in a container, in the folder of its thread, with the files that a new thread starts with. It costs no tokens and gets no account.
- **The task is done when it ends with 0.** Its words are the answer, and they grow while it runs. The last 20,000 characters stay.
- **When it ends with another number,** the thread asks you at once: try again, or skip. When its machine stops in the middle, it runs again from its start.
- `turnyard take shop-1 checks-1 "bun run test"` tests the work of another thread. An agent can give such a task to a thread too.
- It cannot push.

## Work on more than one machine

One server has the queue, the threads and the settings. Each other machine runs agents for it. It calls the server, so it needs no open port. The server needs an address over HTTPS, as for your phone below.

**1. Name the machine in the project,** in `turnyard.json` on the server, and start the server again:

```json
"machines": ["here", "desk"]
```

**2. Ask the server for a code.** It works once, in the next 10 minutes:

```sh
turnyard hosts --add desk
```

**3. On the new machine,** install Turnyard, join, and sign in an account with the same name as in the project:

```sh
turnyard setup
turnyard join https://<address> <code>
turnyard login work
turnyard host
```

- **A new thread goes to a machine that is free** and has an account for its agent. Or you name one: `turnyard send shop-3 --on desk "Fix the slow search"`.
- **A thread stays on its machine,** because its files are there. You can move it: `turnyard use shop-3 --on desk`, or the list beside its account on the page. It goes with its next run, from its last save. The agent starts a new session there and reads what was said before. What Git ignores, such as installed packages, stays behind.
- A branch starts where the files of the old thread are. The threads that an agent starts can go to each machine of the project.
- **`take` works between machines.** After each run, the files of the thread go to the server too. Git sends only what changed.
- **The new machine needs no sign-in for Git.** It gets the code from the server. A push goes out from the server, after your yes. The machine never sees the address of the repository.
- **An API key at the server works on each machine** of its project. So you can leave out `turnyard login` there. The key stays at the server: the machine sends its model calls to it, and the server adds the key.
- **A Claude or ChatGPT plan stays where you signed in.** Each machine has its own, and the server does not get them. An account of the machine itself goes before one of the server with the same name.
- **When a machine is off,** its threads wait, and `turnyard why` says so. When it is back, it goes on. If you do not want to wait, move the thread. Work after its last save stays on the old machine.
- `turnyard hosts` shows all machines. `turnyard hosts --remove desk` ends the key of one.
- Update the server first, and then the machines. The server also works with machines of the version before. Any other machine says that the versions are different, and gets no work.
- A proxy in front of the server must let large files through. Some stop at 100 MB.

## Use it in a terminal app

The app shows what the page shows, in a terminal:

```sh
turnyard app          # all threads
turnyard app shop-1   # one thread
```

| Key                | What it does                                                                      |
| ------------------ | --------------------------------------------------------------------------------- |
| Enter              | Opens a thread, sends your words, or picks an answer.                             |
| Ctrl+J             | A new line in your words.                                                         |
| Ctrl+P             | All that you can do here: stop, change a task that waits, who pays, a new thread. |
| Esc                | One step back.                                                                    |
| Page Up, Page Down | Moves through the thread.                                                         |
| Ctrl+C             | Closes the app. The agents go on.                                                 |

- What you mark with the mouse is copied, also over SSH, when your terminal allows it.
- In a wide terminal, the list stays beside the thread.
- What you wrote and did not send is there the next time.
- It uses the colors of your terminal.
- For a server in another place, set `TURNYARD_URL` and `TURNYARD_KEY`.

## Change the screens

Tell an agent what you want to see, and the page and the terminal change. Give it a project of its own:

```sh
turnyard project home --preset master

turnyard send my-screens --project home \
  "Group my threads by project"
```

You can change them too. They are one file, and each screen is a list of blocks:

```sh
turnyard screens > screens.yaml
turnyard screens --save screens.yaml

turnyard screens --undo   # one step back
turnyard screens --first  # ours again
```

```yaml
home:
  - new-task:
      place: top
  - threads:
      project: all
      states: [needs you, new, runs, waits, stopped, rests]
      group: project
      fold: []
      lines: 1
  - button:
      name: Plan my day
      project: home
      task: Look at the open threads, and say what needs me today.
  - links:
      to: [machines, presets]
```

- **The blocks:** `new-task`, `threads`, `counts`, `button`, `text`, `links`, `machines`, `accounts`. Each setting stands in the file. When one is missing, you hear which one, and nothing changes.
- **More screens:** give each a name, and link to it with `links`.
- **No screen can hide what needs you.** Warnings, a pause, and a question that no open group shows are there always. So is the link "Screens", where you take a change back.
- **Only a role with the right `screens` can change them.** You say which screens, and if you want to say yes first:

```yaml
    screens: { change: [home], approval: required }
```

- An agent that works on a GitHub issue or for Slack cannot change a screen.

## Let agents use a password or key

An agent can use a key and never see it. It gets a stand-in, which is a text that opens nothing. Turnyard puts the real one into its requests, only for the addresses that you name.

Open "Secrets" at the end of the list, or use a terminal. It asks for the text, so the text is not in the history of your shell:

```sh
turnyard secret SHOP_KEY \
  --host api.shop.example --project shop

# from another program
pass show shop | turnyard secret SHOP_KEY \
  --host api.shop.example --project shop

turnyard secrets                   # what you keep
turnyard secret SHOP_KEY --keep \
  --project shop --project lab     # same text
turnyard secret SHOP_KEY --close   # take each yes back
turnyard secret SHOP_KEY --remove
```

In the container, `$SHOP_KEY` is the stand-in. The agent uses it as the real one:

```sh
curl -H "Authorization: Bearer $SHOP_KEY" \
  https://api.shop.example/orders
```

The presets `chat`, `project-chat` and `mission` ask you the first time that a thread uses a secret. In your own preset, you say it for each role:

```yaml
    secrets: { use: [SHOP_KEY], approval: required, maxCalls: 200 }
```

- **An agent can ask for a key that is missing.** You write it into a closed field of the question, and not into the thread.
- **When you paste a key into a task,** it stops there, and you hear why. "Send it anyway" sends it, or `--anyway`.
- **It does not know each password.** It knows your secrets, and the usual forms of a key. An ordinary password that you never kept here looks like any word.
- **It works for requests over HTTP.** A database, SSH, and signed requests, as for Amazon, do not work with a stand-in.
- **When a service gives the agent a new key,** such as after a login, the agent sees that new one.
- An agent that works on a GitHub issue or for Slack gets no secret.
- A Turnyard on Postgres needs `TURNYARD_SEAL` on each server first.

## Use it from your phone

The server listens only on its own machine. So you need a way to it over HTTPS. [Tailscale](https://tailscale.com/kb/1242/tailscale-serve) gives you one that only your own devices can reach:

```sh
tailscale serve --bg 4717
```

It prints an address. Start the server with it, and make a link for your phone:

```sh
TURNYARD_PUBLIC=https://<address> \
  turnyard serve

turnyard phone "my phone"
```

Scan the picture with the camera. The link works once, in the next 10 minutes. Then the phone stays signed in for a year.

- **The list shows first what needs you,** then what is new, then the rest.
- **In a thread** you answer, send the next task, or tell the agent something now. You can change, move or drop a task that waits.
- **You see what the agent does now:** its words while it writes them, the tool that it calls, or the last words of its thinking.
- **No connection?** The page says so. What you wrote stays, and it counts once, also when you send it two times.
- **Lost the phone?** `turnyard phones` shows who is signed in, and `turnyard phones --forget <id>` signs it out.
- On a wide screen, the list stays beside the thread.
- An agent can draw in its words: a table, a picture or a file of its folder, a code change in color, a choice, and a form. What you pick or write there is its next task, and each one works once.
- Words from an agent never run as code in the page, and it loads no picture from outside.
- **It reaches you.** Tap "Tell me on this phone" in the list. Then your phone gets a message when a thread needs you, when all its work is done, or when [something is wrong](#when-something-is-wrong). A tap opens the thread. What you see on an open page sends no message.
- **On an iPhone,** first add the page to your home screen, and open it from there. Safari gives messages only to such pages.
- A message goes through Google, Apple or Mozilla, whoever made your browser. It is locked, and only your phone can read it.

## Put it on a public address

Without Tailscale you can give the page an address of your own, such as `turnyard.example.com`. Then you sign in with GitHub, and only your account gets in:

```sh
TURNYARD_PUBLIC=https://turnyard.example.com \
TURNYARD_GITHUB=<your GitHub name> \
  turnyard serve
```

Send that address to port 4717 of this machine, over HTTPS, with WebSockets. A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) or a proxy such as Caddy does this.

- **The first time,** tap "Make it on GitHub". GitHub makes a small app in your account, and sends you back. You copy no secret. The app can read nothing of yours.
- **Nobody can be faster than you.** The server takes the app only when your account made it. Later it lets in only your account, also when somebody takes your old name.
- **Start again:** delete `github.json` in `~/.turnyard`, and the app in the [settings of GitHub](https://github.com/settings/apps).
- The API is at the same address. It needs the key of the server for each call.
- Who is signed in can start agents on this machine. So turn on two-factor sign-in at GitHub.

## Give it work from a GitHub issue

You need the sign-in with GitHub from above, and a project in `turnyard.json` whose `repo` is at GitHub. Then tap "Tasks from GitHub issues" under the list. GitHub makes a second small app in your account, and asks you for its repositories. Now write a comment on an issue or a pull request:

```text
/turnyard Fix the slow search
```

Eyes on your comment say that a thread has the task. A question and the result come back as comments. You answer there, on the page or in the terminal:

```text
/answer 2
/stop
```

- **Only your own comments count.** One that you changed, or that an app wrote in your name, does not count. What other people write there goes to the agent as information.
- **Who can read the issue can read the result.** What you write to the same thread on the page stays out of the issue.
- **Such a thread sees no other one.** It reads what strangers write, so it has no `list` and no `read`. It gives work only to new threads, and they have the same limits. No other agent can give it work. A tool of another MCP server asks you at each call, also when its rule is `yes`.
- The thread is `<project>-issue-<number>`. Each issue has one, so the agent still knows the last task.
- Turnyard asks GitHub every 15 seconds. A comment from a time when it was off still counts.
- The app reads and writes issues, and not your code. Its key is in `github.json` in `~/.turnyard`.

## Give it work from Slack

Your page needs an `https` address that the world can reach, because Slack calls it. Tap "Tasks from Slack" under the list:

1. Tap the link there. It opens Slack with a new app, and all its settings are in it already. Make the app, and install it to your workspace.
2. Copy two texts from Slack to the page: the Signing Secret and the Bot User OAuth Token.
3. The page shows a code. Write it to Turnyard in Slack, as in `me 3f9a12bc`. So it knows which account is yours.

Slack can ask you to check the address of the app. Then open "App Manifest" in its settings, and tap "Verify".

Now write a task to Turnyard in Slack, or name it in a channel:

```text
@Turnyard shop: fix the slow search
```

- `shop:` is the project. With only one project, you can leave it out.
- **Eyes on your message say that the thread has the task.** No eyes after five minutes: write it again.
- Each thread in Slack is one thread here, as in `shop-slack-1798800000-000100`. Your next message in it is its next task. In a channel, name `@Turnyard` in each one.
- A question comes with buttons. You can also write `answer:` and your words. When you answer in another place, the buttons go away.
- `stop` stops the thread.
- **Only you can give work, and only you can say yes.** What others write in that thread goes to the agent as information.
- **Who can read the channel can read the result.** What you write on the page stays out of it. The agent of a thread in a channel cannot read your other threads.
- Files from Slack do not come with the task. Add them on the page.

The app reads a channel only in the threads where you name it. Its two texts are in `slack.json` in `~/.turnyard`. To end it, open the same page and tap "Disconnect".

## Give it work from a program

Your CI, a script or another tool can send tasks, and hear when they are over. Give each program its own key:

```sh
turnyard keys --add ci --may send,read
```

- `send`: it adds tasks and files, changes its tasks that wait, and stops a thread.
- `read`: it sees all threads, and can follow one.
- `answer`: it answers questions. That is a yes in your name, also to a push. Most programs do not need it.
- No key of a program can change machines, accounts, phones or keys.
- What it sends is in its name. `turnyard keys` shows all of them, and `turnyard keys --remove ci` ends one.

```sh
curl https://turnyard.example/threads/ci-481/tasks \
  -H "Authorization: Bearer $KEY" \
  -H "Idempotency-Key: ci-481" \
  -d '{"text": "Why does the build fail?"}'
```

The same `Idempotency-Key` twice is one task. So the program can send again when it got no answer.

When the words have a key or password in them, the answer is 422, with `"isKey": true` and the reason. Nothing was sent. With `"anyway": true` in the body, it goes.

**It can write in the records of a project too,** when its [preset has them](#work-on-topics-with-several-agents):

```text
GET  /projects/shop/entities
POST /projects/shop/entities
{ "entity": "topic",
  "title": "Build 481 failed",
  "text": "@builder see the log: …" }

POST …/entities/topic/3/comments
{ "text": "It passes now." }
```

**Turnyard calls your program** when a thread asks something, or when a task is over. Name the start of its address in `turnyard.json`, and start the server again:

```json
{ "webhooks": ["https://ci.example.com"] }
```

Then the thread gets the address, by the command line or by a program that may `read`:

```sh
turnyard webhooks ci-481 \
  --add https://ci.example.com/done --want end
```

```text
POST /threads/ci-481/webhooks
{ "url": "https://ci.example.com/done",
  "want": ["question", "end"],
  "after": 12 }
```

- It hears what comes after line `after`. The answer of a sent task has the newest line, in `thread.last`. So nothing is missed between the two calls. With no `after`, it starts from now.
- The answer has a secret, once. Each call is signed as [Standard Webhooks](https://www.standardwebhooks.com) says, and there is a library for most languages to check it.
- There are two kinds: `thread.question` and `task.end`.
- The calls of one thread come in order. One can come twice, and then it has the same `webhook-id`.
- When your program does not answer with a 2xx in 20 seconds, Turnyard tries again, for three days. `turnyard webhooks ci-481` shows that. The answer 410 ends it.

## Work moves between threads

After each run, the host saves the files of the thread as a Git commit of its own. Your branch and your commits do not change.

```sh
# bring the work of one thread
# into another
turnyard take shop-1 shop-2

# and give it work with it
turnyard take shop-1 shop-2 \
  "Join these and run the tests"

# try another way: a new thread that
# knows shop-1 up to its first task
turnyard branch shop-1 shop-3 \
  "Use an index" --after 1
```

- **`take` is a task.** It brings the files of the last save, not the commits. While a push waits for your yes, `take` waits for the save of that moment. If both threads changed the same place, nothing is written, and the agent of the second thread joins them.
- **A branch starts at the end of a task that is done:** with the words, the files and the Git branch of that moment. The old thread does not change.
- Files that Git ignores are not in a save. The line of the save names them.
- Threads of one project can read the saves of each other. Other projects cannot.

## Delete a thread

```sh
turnyard delete shop-1 --yes
```

On the page, it is behind the three dots at the top of a thread.

- **For good:** its words go at once. Its files and its saves go in some minutes, on each machine. A machine that is off does it when it comes back.
- **Only a thread that rests, or that you stopped.** One that still works for another thread stays.
- **Nobody gets its name again.** So a late word of it cannot make it new.
- Files that another thread still starts from stay until that thread has its own.
- What was pushed stays in your repository. A backup from before has the words, but not the files.

## Settings

| Name                                                                   | What                                                                                             | If you say nothing   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------- |
| `TURNYARD_HOME`                                                        | The folder for all data.                                                                         | `~/.turnyard`        |
| `TURNYARD_POSTGRES`                                                    | The store for the threads: `postgres://name:password@host/database`.                             | a file in the folder |
| `TURNYARD_NATS`                                                        | Carries the growing text to other servers: `nats://host:4222`.                                   | only this server     |
| `TURNYARD_SEAL`                                                        | Closes the sign-ins on disk. All servers of one database need the same one.                      | the file `seal`      |
| `TURNYARD_NAME`                                                        | The name of this server, when there are more.                                                    | `here`               |
| `TURNYARD_GATE`                                                        | The address of the gate, when it runs alone.                                                     | each server has one  |
| `TURNYARD_FILES`                                                       | Where servers share the saved work: a folder, or `s3://bucket`.                                  | only this server     |
| `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The bucket, and who you are there.                                                               | Amazon               |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`            | A collector for the traces: `http://host:4318`.                                                  | only files           |
| `TURNYARD_PORT`                                                        | The port, only on this machine.                                                                  | 4717                 |
| `TURNYARD_PUBLIC`                                                      | The address of the page, if you open it from another device.                                     | only this machine    |
| `TURNYARD_GITHUB`                                                      | The one GitHub account that can sign in to the page.                                             | only links           |
| `TURNYARD_PLACES`                                                      | How many agents work at once.                                                                    | 3                    |
| `TURNYARD_AGENT`                                                       | The agent for a thread that names none: `claude`, `codex`, `loop`, `command`, `script` or yours. | `script`             |
| `TURNYARD_CLAUDE_MODEL`                                                | The model of Claude Code.                                                                        | its own choice       |
| `TURNYARD_CODEX_MODEL`                                                 | The model of Codex.                                                                              | its own choice       |
| `TURNYARD_LOOP_MODEL`                                                  | The model of our own agent, `loop`.                                                              | `claude-opus-5-6`    |
| `TURNYARD_URL`, `TURNYARD_KEY`                                         | A server in another place, for the command line.                                                 | this machine         |

`turnyard host` uses `TURNYARD_HOME`, `TURNYARD_PLACES`, `TURNYARD_RUNNER`, the three models and the two names of the collector on its own machine. All else comes from the server.

The server reads `turnyard.json` when it starts. It makes a key in `key`, in its folder. Each call needs it.

## Postgres and NATS

The server needs neither. It keeps the threads in one file, `turnyard.db`. With Postgres, they are in a database that you can copy and restore as your other ones.

```sh
systemctl --user stop turnyard
export TURNYARD_POSTGRES=\
postgres://turnyard:…@db/turnyard
turnyard copy
```

- `turnyard copy` brings all threads, sign-ins and machines of this folder into an empty database, once. It writes all or nothing, and the folder stays as it was.
- Then start the server with the same `TURNYARD_POSTGRES`, and with `TURNYARD_NATS` if you have it.
- The folder is still needed: it has the files of the threads, the accounts and `turnyard.json`.
- NATS carries only what an agent writes now, and rings. If it is away, the server works on, and the pages read again when it is back.
- It makes its own schema, `turnyard`. Tested with Postgres 18 and NATS 2.

## A backup, and how it comes back

Make a backup of the database with its own tool, for example each night:

```sh
# With Postgres:
pg_dump -Fc "$TURNYARD_POSTGRES" > turnyard.dump
# With the one file, also while the server runs:
sqlite3 ~/.turnyard/turnyard.db \
  ".backup turnyard.bak"
```

Copy `turnyard.json`, `accounts/`, `servers/` and the saved work too.

**The seal.** Your sign-ins are closed on disk, and so are the lists of phones, machines and keys. The file `seal` in the folder opens them. Keep a copy of it in another place than the backup, such as your password manager: who has both can read the keys, and without the seal nobody can. If it is lost, remove `accounts/` and `servers/`, and sign in again.

To bring it back, stop each server, and put the backup in the place of the database. With Postgres, that is `pg_restore` into an empty one. With the one file, also remove `turnyard.db-wal` and `turnyard.db-shm`. Then, before you start a server, run this once:

```sh
turnyard restored
```

- It makes the queue, the timers and the list again from the threads.
- **What went out after the backup,** such as a push, is not in the backup. Turnyard keeps a small note of each such call outside the database, in `acts/` of the folder or with the saved work, for 30 days. If a thread does not know a call, it asks you: did it happen? So nothing is pushed twice by itself.
- **All sign in again:** each phone and each machine that joined. Each program needs a new key.
- **No work starts for 3 minutes,** because an agent from before can still run.
- For one day, the page says that the data is from a backup, and how old it is.

Do not put an old `acts/` back. It must know what happened after the backup.

## More than one server

Each server can do all the work, and if one stops, the others go on. They share the database, NATS, and a store for the saved work:

```sh
# on each server
export TURNYARD_POSTGRES=\
postgres://turnyard:…@db/turnyard
export TURNYARD_NATS=nats://nats:4222
export TURNYARD_FILES=s3://turnyard
# the words of the file `seal`
# of your first server
export TURNYARD_SEAL=…
# on the second one
export TURNYARD_NAME=two
turnyard serve
```

- `TURNYARD_FILES` is a bucket, or a folder that all of them see, such as one on NFS. Each save goes there as one file, and a save counts only then. For a bucket that is not at Amazon, set `S3_ENDPOINT`.
- **Each server is a machine too,** under its `TURNYARD_NAME`. The first one is `here`. Name them in the project: `"machines": ["here", "two"]`. A name belongs to one folder: a second server with the same name does not start.
- **Use the same `turnyard.json` on each of them,** and sign in to the accounts on each one, or let the gate run alone, as below. A Claude or ChatGPT plan stays where you signed in. Keys of `turnyard key` stay on one server too.
- Put one address before all of them, in your proxy, and set it as `TURNYARD_PUBLIC`. A page, a phone or a machine that loses its server asks that address again and gets another one.
- If a server is gone for good, move its threads: `turnyard use shop --on two`. They go on with their last save. Then remove its name: `turnyard hosts --remove here`.
- Only one of them tells your phone, reads the GitHub issues and writes to Slack. If it stops, another one does it after a minute.

**The gate alone.** The API keys can be in one place, which does nothing else. Then no server and no machine has one:

```sh
# where the keys are
export TURNYARD_POSTGRES=\
postgres://turnyard:…@db/turnyard
turnyard login work-key
turnyard gate

# on each server
export TURNYARD_GATE=\
https://gate.example.com
```

- It needs the same `turnyard.json` and the same Postgres: from there it knows your machines, and which project may use which key.
- You can start more than one, with the same keys, behind one address. `/gate/health` says that one is there. A limit of an account counts for all of them together.
- If a gate stops in the middle of an answer, the agent asks again. Nothing of the task is lost.

**An update with no stop:** put the new program on each server, and start them again one after the other. A server that stops closes its links at once, and the pages and the machines go to another one. An agent on a machine that joined works on. Then put the new program on each machine. A machine that is one version of the link behind still works. An older one gets no work, and the page and `turnyard hosts` say that it is too old. An agent on the server itself goes on when that server is back.

## When something is wrong

Turnyard looks at itself each 30 seconds. When something is wrong, you see it above the list, on the page, in `turnyard list` and in `turnyard app`. Your phone gets it once.

```text
! "desk" is off. 2 threads wait for it. Start
  Turnyard there again, or choose another
  machine for the work. (shop-1, shop-2)
```

| What is wrong                                     | When it tells you                            |
| ------------------------------------------------- | -------------------------------------------- |
| A machine is off, and a thread needs it           | nobody heard it for 3 minutes                |
| A machine has a free place, and takes no work     | after 60 seconds                             |
| Half of the runs broke                            | in the last 10 minutes, with at least 4 runs |
| The list and the queue do not hear about a change | after 60 seconds                             |

It goes away by itself when all is well again. For one thread, `turnyard why shop-1` says what it waits for.

**Stop new work** before you update a machine, or when a plan must rest:

```sh
turnyard pause                  # all new work
turnyard pause --on desk        # one machine
turnyard pause --account work   # one account
turnyard resume                 # the same words
```

- What works now goes on to its end. Tasks that you send wait in the queue.
- A thread whose account is paused waits. No other account pays in its place.
- "Machines and accounts" on the page has the same switches, and shows what works on each machine.

**How well does it go?** `turnyard numbers` shows today, and `--days 7` the last week. They are kept for 90 days.

```text
Today: 42 runs, 1 of them broke
                     half      95%
to start           0.04 s   0.31 s
first word          2.3 s    6.8 s
a save             0.09 s   0.42 s
tokens: 3.1M read, 94% from the cache,
  52K written
```

**Who was allowed what?** `turnyard records` shows today, and `--days 7` the last week:

```text
2027-01-01 16:20  yes   yes: git push
                        by you, in shop-1
2027-01-01 16:04  key   read
                        by the key "ci", 12 times
2027-01-01 09:31  rule  "ci" got a key: read
```

- **yes:** each answer to a push, or to another call to the outside.
- **key:** each use of a program key, an account or the key of an MCP server. Also a call that was refused.
- **rule:** who signed in, which machine joined, what you paused, and what changed in `turnyard.json`.
- It never has your words or a key in it. The times are in UTC.

The numbers are about all runs together. They never say which thread it was, and they never have your words.

## Traces

Where the time went in a run is in `traces/`, in the folder, for 14 days. To see it all in one place, send it to a collector of [OpenTelemetry](https://opentelemetry.io/docs/collector/) too:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=\
http://127.0.0.1:4318
```

- It has names, ids and times. It never has your words, your files or a key.
- A run goes out as a whole, when it ends. So the collector can keep the runs that you look for: all with a fault, all slow ones, and one of ten of the others. In its settings:

```yaml
processors:
  tail_sampling:
    policies:
      - name: faults
        type: status_code
        status_code:
          status_codes: [ERROR]
      - name: slow
        type: latency
        latency: { threshold_ms: 600000 }
      - name: others
        type: probabilistic
        probabilistic:
          sampling_percentage: 10
```

- No work waits for the collector. If it is away, 20,000 rows wait for it, and the files have all of them.

## What is where

- `src/thread/`: the rules of a thread. `decide` is one pure function.
- `src/stores/`: memory, SQLite, Postgres, NATS, and the folder or bucket for files. All that do the same work pass the same tests.
- `src/host/`: runs an agent for a thread: its folder, its container, and the gate.
- `src/link/`: how another machine joins, gets its work, and sends its files.
- `src/agents/`: Claude Code, Codex, the agents that speak ACP, a plain command, and the script.
- `src/loop/`: our own small agent. It speaks ACP, and runs in the container of its thread.
- `image/`: what an agent finds in its container.
- `src/page/`: the page: what it shows, and what it can do.
- `src/parts/`: the choice and the form that an agent can draw, and their text for a place that cannot.
- `src/term/`: the terminal app. It uses the parts of the page, and draws them with [OpenTUI](https://opentui.com).
- `src/alarms/`: looks if something is wrong, and tells you. `src/numbers/`: how well all runs go together.
- `src/surfaces/`: the API, the command line, the messages to phones, the tasks from GitHub issues and Slack, and the sign-in of phones and with GitHub.
- `cmds/`: the start files. Only they name an agent or a surface. `src/stores/open.ts` picks the stores.
- `model/`: runs `decide` in each order of events, with proofs.
- `docs/page/`: makes the page of the spec: `bun docs/page/build.ts`.

## Checks

```sh
bun run check   # all of them
bun run test    # only the tests

# the program file, in a real browser
bun run build && bun run browser
```

The tests stop the whole server at each call that it makes, in three ways. They also kill the real program in the middle of its work. The real Claude Code, Codex and OpenCode run in them too, with a model that plays a script, so they cost nothing and need no account. They need Docker and the image. `RUNNER=bwrap bun run test` runs the agents with bubblewrap.

**A changed prompt** runs first on twelve fixed tasks: does the agent ask only when it must, follow the rules of the project, push only when you say so, and so on.

```sh
# a model plays a script: it costs nothing,
# and tests only the judges
bun run prompt agent=loop

# a real model, with your accounts
bun run prompt agent=claude \
  from=$HOME/.turnyard account=work
```

Run it with the old program and with the new one, and compare. With a real model it costs as much as twelve small tasks. Nothing leaves the computer: a push waits for a yes that nobody gives.

## Licence

There is none. You can read the code. All rights stay with its author.
