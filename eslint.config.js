import js from "@eslint/js";
import globals from "globals";
export default [
  js.configs.recommended,
  {
    ignores: [
      "node_modules/**",
      ".browsers/**",
      "playwright-report/**",
      "test-results/**",
      "coverage/**",
      ".mutation-tmp/**",
    ],
  },
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { "no-unused-vars": ["error", { caughtErrors: "none" }] },
  },
];
