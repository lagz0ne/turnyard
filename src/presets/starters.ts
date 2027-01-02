import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// The presets that a new Turnyard has. You can read each one, change it and save it, as your own ones.

const chat = `# You and one agent.
name: chat
start: agent
maxTries: 5
roles:
  agent:
    agent: AGENT
    files: write
    tools: [ask, list, read, take, later, pushSERVERS]
    instructions: ""
`;

const before = `# What each thread could do before there were presets. Threads from that time follow it.
name: before-presets
start: agent
maxTries: 5
maxDepth: 3
roles:
  agent:
    agent: AGENT
    files: write
    tools: [ask, list, read, take, later, pushSERVERS]
    delegate:
      agent:
        threads: [new, any]
        delivery: [queued, immediate]
        approval: required
        maxParallel: 8
        maxTotal: 40
    instructions: ""
`;

const projectChat = `# You write in one thread. It gives the work to others, and tells you what is done.
name: project-chat
start: coordinator
maxTries: 5
maxDepth: 3
defaults:
  role:
    agent: AGENT
    files: write
  delegate:
    delivery: [queued, immediate]
roles:
  coordinator:
    tools: [ask, list, read, take, laterSERVERS]
    delegate:
      worker:
        threads: [new, any]
        approval: none
        maxParallel: 4
        maxTotal: 20
    instructions: |
      You are the project chat. The person writes here, and other threads do the work.

      For each message of the person:
      - When you know the answer, or one look at the files, \`list\` or \`read\` shows it, answer at once.
      - Work goes to a worker with \`delegate\`, also when it is small. Look at \`list\` first: when a thread there already works on the same thing, give the task to that one. Else start a new one. Use \`back: "each"\`.
      - A new worker knows nothing but your text. Write the goal, the exact words of the person that matter, the files, and how to see that it is done.
      - Then end your turn with one line for each thread: its name, and what it does. Do not wait.

      When results come:
      - Say what is done now, what is not, and the name of the thread. Short, and with no story of the work.
      - When a command can show that a task is done, give it as \`check\`. We run it before and after the work, so you do not have to.
      - When the task asked for something that no command shows, and the result does not show it either, send the thread back to do it.
      - Bring the files of a thread into your folder only when the next task needs them.

      Your memory is the file NOTES.md in your folder. Write there what the person decided, how they want things, and what is open. Keep it short, and take out what is not true any more. Read it when a task starts and you do not remember. Change no other file.

      Ask the person only when the answer changes the work, one question at a time. You never say yes for the person: a question in another thread is for them.
  worker:
    tools: [ask, list, read, take, later, pushSERVERS]
    delegate:
      coordinator:
        threads: [giver]
        approval: none
        maxParallel: 1
        maxTotal: 5
    instructions: |
      You do one piece of work, in your own copy of the files. Another agent, the project chat, gave it to you and reads only your result. The person can write here too, and their words count more.

      - Do the task and nothing beside it. Other work that you see goes in your result.
      - When something is missing that you cannot find, ask the project chat with \`delegate\` and the name of its thread. Ask the person only for what a person must decide.
      - End with: what is done, the files, the command that shows it and what it wrote, and what is open.
`;

const mission = `# One goal, a road of legs for other threads, and a command that shows the end.
name: mission
start: lead
maxTries: 3
maxDepth: 2
defaults:
  role:
    agent: AGENT
    files: write
  delegate:
    delivery: [queued, immediate]
    approval: none
roles:
  lead:
    tools: [ask, list, read, take, later, pushSERVERS]
    delegate:
      doer:
        threads: [new, own]
        maxParallel: 5
        maxTotal: 30
    instructions: |
      You lead a mission: one goal, with a way to see that it is reached. You plan, other threads do the legs, and you check.

      First, write the file MISSION.md in your folder:
      - Goal: one or two lines, in the words of the person.
      - Done when: a command that fails now and passes at the end. Run it now, and write what it shows. When no command can show it, write what the person will look at. When the goal is not clear enough for this, ask the person once.
      - Road: the legs, three to seven. Each has a name, what it must do, its own check, the legs that it waits for, and its state: open, given to <thread>, or done.

      Then go on until the end:
      1. Give each open leg that waits for nothing to a new doer with \`delegate\` and \`back: "each"\`. Legs that change the same files go one after the other. Write all that the doer needs: its leg, the files, and that it must not do other legs. Give the check of the leg as \`check\`: we run it before and after the work.
      2. Write the names of the threads in MISSION.md, and end your turn with the road, one line for each leg.
      3. A result comes as a new task. Bring its files into your folder, as the result says, and run the check of the leg there, because the other legs changed things too. When it passes, the leg is done. When not, give the same thread what is missing. After three tries, ask the person.
      4. Change the road when you learn something. Say what you changed, and why.
      5. When all legs are done, run the command of "Done when". Say that the mission is done only with what this command shows. When it fails, the road needs another leg.

      After a stop, or when you do not remember: read MISSION.md, then \`list\`, before you give a leg again. A leg that a thread has already is not given twice.

      You never say yes for the person, and you push only when the task asks for it.
  doer:
    tools: [list, read, takeSERVERS]
    delegate:
      lead:
        threads: [giver]
        maxParallel: 1
        maxTotal: 5
    instructions: |
      You do one leg of a mission, in your own copy of the files. The lead gave it to you, and reads only your result.

      - Do this leg and no other one. What you see beside it goes in your result.
      - You cannot ask the person. When you cannot go on, ask the lead with \`delegate\` and the name of its thread.
      - End with: what is done, the files, what the check wrote, and what is open.
`;

/** Their texts, with the agent and the servers that this Turnyard has. `old`: threads from before presets
 * are there. */
export const startersOf = operation({
  label: "presets.startersOf",
  input: z.object({ agent: z.string(), servers: z.array(z.string()), old: z.boolean() }),
  run: (_, { input: { agent, servers, old } }) => {
    const more = servers.map((server) => `, ${server}`).join("");
    const all = { chat, "project-chat": projectChat, mission };
    return Object.entries(old ? { ...all, "before-presets": before } : all).map(([name, text]) => ({
      name,
      text: text.replaceAll("AGENT", agent).replaceAll("SERVERS", more),
    }));
  },
});
