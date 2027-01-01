// All limits, with the names of part 15 of the spec. Times are in milliseconds.

const SECOND = 1000;

/** How often a host says that it is still there. */
export const BEAT = 15 * SECOND;
/** How long a thread lends itself to one host. */
export const LEASE = 180 * SECOND;
/** A host stops its agent this much earlier than the lease ends. */
export const EARLY = 10 * SECOND;
/** A call to the outside happens in this time, or never. */
export const EFFECT = 60 * SECOND;
/** Waiting tasks in one thread. */
export const WAITING = 50;
/** A thread remembers so many works for others after their end came back. */
export const KNOWN = 8;
/** Threads that a thread started, and that are not done. */
export const CHILDREN = 8;
/** A thread of a thread of a thread starts no more. */
export const DEPTH = 3;
/** A result has room for this many letters in the thread that waits for it. */
export const RESULT = 8000;
/** After this many failed tries, the thread asks. */
export const TRIES = 5;
/** The check of a task gets this time. */
export const CHECK = 10 * 60 * SECOND;
/** The wait after the first failed try. It doubles each time. */
export const RETRY = 10 * SECOND;
/** The machine of the server. A thread from before machines had names is there. */
export const HERE = "here";
/** Text that grows comes as a whole again after this time, for a page that missed a piece. */
export const WHOLE = 5 * SECOND;
/** A host asks for work again after this time, and then it says what it can do. */
export const ASK = 20 * SECOND;

/** A host gets so many threads at the most with one question. */
export const TAKES = 8;
/** Places on a host, if the start file does not say another number. */
export const PLACES = 3;
/** How often the server looks for work that got lost between the stores, and that no machine has. */
export const REPAIR = 5 * SECOND;
/** The same for the threads that a machine works on. */
export const REPAIR_ALL = 60 * SECOND;
/** How often a host looks at itself. */
export const LOOK = 30 * 60 * SECOND;
/** How often a host reads the programs of its agents, so that they stay in memory. */
export const WARM = 60 * SECOND;
/** A press waits this long for the hosts. */
export const LOOKED = 15 * SECOND;
/** A `take` waits this long for the save of a run that just ended. */
export const SAVED = 30 * SECOND;
/** How long traces are kept, in days. */
export const TRACE_DAYS = 14;
