import { fileURLToPath } from "node:url";

import { gates } from "@tinkered/cli/config";
import { defineConfig } from "vite-plus";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: { alias: { "@": at("src") } },
  // The tests run on Bun. Without this, half of OpenTUI would be its copy for Node.
  ssr: { resolve: { conditions: ["bun"], externalConditions: ["bun"] } },
  test: { include: ["tests/**/*.test.ts"] },
  fmt: {
    ignorePatterns: ["docs/page/**", "model/**", "!model/rules.ts", "SPEC.md"],
    embeddedLanguageFormatting: "off",
    sortImports: {
      groups: ["builtin", "external", "internal", ["parent", "sibling", "index"], "unknown"],
    },
  },
  lint: {
    // Drawings and checks of the spec, not the app.
    ignorePatterns: ["docs/page/**", "model/**"],
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import"],
    jsPlugins: [
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
      { name: "tinker", specifier: "@tinkered/cli/lint" },
    ],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      // A switch with a case for each kind is one decision.
      complexity: ["error", { max: 8, variant: "modified" }],
      "typescript/no-floating-promises": "error",
      "tinker/blank-lines": "error",
      "tinker/body-steps": "error",
      "tinker/cell-write": "warn",
      curly: ["error", "multi-line"],
      "import/no-relative-parent-imports": "error",
      "import/default": "off",
    },
    options: { typeAware: true, typeCheck: false },
    overrides: [{ files: ["src/**"], rules: gates }],
  },
});
