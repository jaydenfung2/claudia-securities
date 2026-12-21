import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: [".e2e-artifacts", "dist", "node_modules", "docs", ".wrangler", "desktop/.bundle", "desktop/src-tauri/target", "desktop/src-tauri/gen"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  // Doc 07 rule 2: no colour literals outside shared/theme/.
  {
    files: ["**/*.{ts,tsx}"],
    ignores: ["shared/theme/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/#[0-9a-fA-F]{3,8}\\b|rgba?\\(|hsla?\\(/]",
          message: "Colours come from shared/theme tokens only (doc 07).",
        },
        {
          selector: "TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b|rgba?\\(|hsla?\\(/]",
          message: "Colours come from shared/theme tokens only (doc 07).",
        },
      ],
    },
  },
);
