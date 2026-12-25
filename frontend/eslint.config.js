import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// `npm run lint`: what TypeScript can't see, such as an effect that misses a dependency or a hook in an `if`.
export default tseslint.config(
  { ignores: ["dist/", "src/api/types.ts"] }, // types.ts is generated from ../contracts/openapi.json
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // `const { offset: _, ...hole } = opening` is how the code leaves a field out.
    rules: { "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }] },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    // The plugin's other rules prepare code for the React Compiler, which this app doesn't use.
    rules: { "react-hooks/rules-of-hooks": "error", "react-hooks/exhaustive-deps": "error" },
  },
  {
    files: ["e2e/**", "test/**", "scripts/**", "*.config.*"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
