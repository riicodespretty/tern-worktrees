import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...(ultracite.ignorePatterns ?? []),
    "styles/**",
    "types/**",
    "CHANGELOG.md",
    "test/fixtures/contract/**",
  ],
});
