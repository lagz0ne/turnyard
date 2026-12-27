// The life of a task, checked by tla-ts. The rules are the code in protocol.ts: the page draws its
// pictures from the same functions. Here each kind of step is one action, and tla-ts tries all of them,
// in each order, from each state.
import { ended, holds, type Kind, next, small, start, type State } from "./protocol.ts";

const CUTS = 1;
const STOPS = 1;

let s: State = start([["line", "ask", "push", "close"], ["line", "close"]], CUTS, STOPS);

type Which = 0 | 1 | 2;
const go = (kind: Kind, cut: boolean, which: Which) => {
  const step = next(s).filter((x) => x.kind === kind && (x.cut !== "") === cut)[which];
  if (step) s = small(step.next);
};

// What the parts do.
export const send = () => go("send", false, 0);
export const look = () => go("look", false, 0);
export const take = () => go("take", false, 0);
export const write = (host: 0 | 1) => go("write", false, host);
export const beat = (host: 0 | 1) => go("beat", false, host);
export const stopped = (host: 0 | 1) => go("stopped", false, host);
export const callOutside = () => go("call", false, 0);
export const askPerson = () => go("question", false, 0);
export const answer = () => go("answer", false, 0);
export const read = (which: Which) => go("read", false, which);
export const databaseBack = () => go("back", false, 0);
export const lateCopy = () => go("late", false, 0);
export const time = () => go("time", false, 0);
/** The person stops the turn. */
export const stop = () => go("stop", false, 0);

// What can go wrong.
export const answerLost = (kind: "send" | "take") => go(kind, true, 0);
export const lineCut = (which: 0 | 1 | 2 | 3) => { const step = next(s).filter((x) => x.kind === "write" && x.cut !== "")[which]; if (step) s = small(step.next); };
export const dies = (which: Which) => go("dies", true, which);
export const queueFails = () => go("queue", true, 0);
export const databaseAway = () => go("away", true, 0);

// What must be true in each state.
export const oneAgent = () => holds.oneAgent(s);
export const sentIsKept = () => holds.sentIsKept(s);
export const noTaskTwice = () => holds.noTaskTwice(s);
export const noLineTwice = () => holds.noLineTwice(s);
export const pushAtMostOnce = () => holds.pushAtMostOnce(s);
export const doneMeansPushed = () => holds.doneMeansPushed(s);
export const inOrder = () => holds.inOrder(s);
/** No state is a dead end: something can still happen until all is over. */
export const neverStuck = () => ended(s) || next(s).some((x) => x.cut === "" && x.kind !== "stop");
