---
"@pixelfree/core": patch
"@pixelfree/react-native": patch
"@pixelfree/server": patch
---

Fixes found by testing the published 0.1.1 packages from npm:

- `@pixelfree/server`: the installed server crashed on start (`npx pixelfree-server`) because the protocol schema was not in the package. It is now bundled.
- `@pixelfree/react-native` / `@pixelfree/core`: TypeScript projects using the React Native or Expo tsconfig (`customConditions: ["react-native"]`) no longer get type errors from inside the SDK; types always come from the compiled `.d.ts`.
- `@pixelfree/react-native`: reports its real version in every batch (`sdk.version`), kept in sync automatically from now on.
- `@pixelfree/server`: `package.json` is exported.
