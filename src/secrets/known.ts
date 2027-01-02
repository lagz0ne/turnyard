import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// The known forms of keys, from the lists of gitleaks and of the services. A password has no form, so this
// cannot see one.

const FORMS: readonly (readonly [string, RegExp])[] = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["a key of Anthropic", /\bsk-ant-[a-z0-9]+-[\w-]{20,}/],
  ["a key of OpenAI", /\bsk-(proj|svcacct|admin)-[\w-]{20,}/],
  ["a key of OpenRouter", /\bsk-or-v1-[0-9a-f]{40,}/],
  ["a token of GitHub", /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ["a token of GitLab", /\bglpat-[\w-]{20,}/],
  ["a key of AWS", /\b(AKIA|ASIA)[A-Z2-7]{16}\b/],
  ["a key of Google", /\bAIza[\w-]{35}/],
  ["a token of Slack", /\bxox[abeoprs]-[\w-]{10,}|\bxapp-\d-[\w-]{10,}/],
  ["a key of Stripe", /\b([sr]k_(live|test)|whsec)_[A-Za-z0-9]{16,}/],
  ["a token of npm", /\bnpm_[A-Za-z0-9]{36}/],
  ["a token of Hugging Face", /\bhf_[A-Za-z0-9]{30,}/],
  ["a key of SendGrid", /\bSG\.[\w-]{16,}\.[\w-]{16,}/],
  ["a token of a Telegram bot", /\b\d{8,10}:AA[\w-]{33}/],
  ["a token of Cloudflare", /\bcf(ut|at|k)_[A-Za-z0-9]{40,}/],
  ["a token that is signed (JWT)", /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ["an address with a password in it", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@$<{]{6,}@[^\s/]+/i],
];

/** What looks like a key in some words. None: nothing. */
export const looksLike = operation({
  label: "secrets.looksLike",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => FORMS.find(([, form]) => form.test(text))?.[0],
});
