// Proof: two agents never work on one thread.
// `a` and `b` are any two hosts of all hosts. "Another host" is each other one. Nothing here has a limit:
// not the time, not the number of leases, not the lost, late or double answers, not the dead hosts.
const LEASE = 180;

let now = 0;

// The thread: the number of the last lease, until when, and if its host said "stopped".
let lease = 0;
let until = 0;
let free = true;

// Host a: its lease, how long it may work, when it sent its last beat, and the time in the last "go on".
let aLease = 0;
let aUntil = 0;
let aSent = 0;
let aAnswer = 0;
let aStopped = true;

let bLease = 0;
let bUntil = 0;
let bSent = 0;
let bAnswer = 0;
let bStopped = true;

export const time = () => {
  now = now + 1;
};

/** The thread gives a lease only if the last one is over: "stopped", or its time ended. */
export const aTakes = () => {
  if (!free && now < until) return;
  lease = lease + 1;
  until = now + LEASE;
  free = false;
  aLease = lease;
  aUntil = now + LEASE;
  aSent = now;
  aAnswer = 0;
  aStopped = false;
};
export const bTakes = () => {
  if (!free && now < until) return;
  lease = lease + 1;
  until = now + LEASE;
  free = false;
  bLease = lease;
  bUntil = now + LEASE;
  bSent = now;
  bAnswer = 0;
  bStopped = false;
};
export const anotherHostTakes = () => {
  if (!free && now < until) return;
  lease = lease + 1;
  until = now + LEASE;
  free = false;
};

export const aSendsBeat = () => {
  aSent = now;
};
export const bSendsBeat = () => {
  bSent = now;
};
/** The beat can come late, and more than once. The answer counts from the moment of the send. */
export const threadTakesBeatOfA = () => {
  if (free || aLease !== lease) return;
  until = now + LEASE;
  aAnswer = aSent + LEASE;
};
export const threadTakesBeatOfB = () => {
  if (free || bLease !== lease) return;
  until = now + LEASE;
  bAnswer = bSent + LEASE;
};
/** The answer can come late, more than once, or never. A stop is final. */
export const aHears = () => {
  if (aAnswer <= aUntil) return;
  aUntil = aAnswer;
  aStopped = false;
};
export const bHears = () => {
  if (bStopped || bAnswer <= bUntil) return;
  bUntil = bAnswer;
};
/** For any reason: a question, the end of the turn, a stop, a "no" of the thread. */
export const aStops = () => {
  aStopped = true;
};
export const bStops = () => {
  bStopped = true;
};
/** Only a host that stopped says so. */
export const threadHearsStoppedOfA = () => {
  if (!aStopped || aLease !== lease) return;
  free = true;
};
export const threadHearsStoppedOfB = () => {
  if (!bStopped || bLease !== lease) return;
  free = true;
};

/** The rule. An agent works while its host did not stop it and has time. */
export const oneAgent = () => aStopped || bStopped || now >= aUntil || now >= bUntil;

// Why it is so.
export const leasesDiffer = () => aLease !== bLease || (aStopped && bStopped);
export const noLeaseFromTheFuture = () => aLease <= lease && bLease <= lease;
export const noBeatFromTheFuture = () => aSent <= now && bSent <= now;
export const aInsideItsLease = () => aStopped || aLease !== lease || (!free && aUntil <= until && aAnswer <= until);
export const bInsideItsLease = () => bStopped || bLease !== lease || (!free && bUntil <= until && bAnswer <= until);
export const aOldIsOver = () => aStopped || aLease === lease || (aUntil <= now && aAnswer <= now);
export const bOldIsOver = () => bStopped || bLease === lease || (bUntil <= now && bAnswer <= now);
export const clockIsPositive = () => now >= 0;
export const leaseIsShort = () => until <= now + LEASE;
