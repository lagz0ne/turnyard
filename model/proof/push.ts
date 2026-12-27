// Proof: a push (or a mail, or a payment) happens at most once, also when nobody knows if it did.
// The one thing that we trust: the person looks, and says what is true. Nothing here has a limit.
const CALL = 60;

let now = 0;
let pushes = 0;

// The thread: what it wrote down about this push, and until when its call can still happen.
let note: "none" | "wanted" | "done" = "none";
let callUntil = 0;
let question = false;

// The server that makes the call, and if the push happened in that call.
let calling = false;
let did = false;

export const time = () => {
  now = now + 1;
};
/** The host asks for the push, once or ten times. The thread writes it down first, and then calls. */
export const hostAsks = () => {
  if (note !== "none") return;
  note = "wanted";
  calling = true;
  did = false;
  callUntil = now + CALL;
};
/** The other side does it, while the call can still happen. */
export const itHappens = () => {
  if (!calling || did || now >= callUntil) return;
  did = true;
  pushes = pushes + 1;
};
export const answerComes = () => {
  if (!calling || !did) return;
  calling = false;
  note = "done";
  question = false;
};
export const serverDies = () => {
  calling = false;
};
/** The thread asks the person only when the call can no longer happen. */
export const threadAsksThePerson = () => {
  if (note !== "wanted" || now < callUntil) return;
  question = true;
};
export const personAnswers = () => {
  if (!question) return;
  question = false;
  note = pushes > 0 ? "done" : "none";
};

/** The rule. */
export const atMostOnce = () => pushes <= 1;
export const doneMeansItHappened = () => note !== "done" || pushes === 1;

// Why it is so.
export const notNegative = () => pushes >= 0;
export const noNoteNoPush = () => note !== "none" || pushes === 0;
export const openCallDidNotPush = () => !calling || did || now >= callUntil || pushes === 0;
export const didMeansOne = () => !calling || !did || pushes === 1;
export const questionIsLate = () => !question || (note === "wanted" && now >= callUntil);
export const callHasANote = () => !calling || now >= callUntil || note === "wanted";
