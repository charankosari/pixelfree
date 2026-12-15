# @pixelfree/server

## 0.2.0

### Minor Changes

- [`f5fad49`](https://github.com/charankosari/pixelfree/commit/f5fad49eed189d20871863440821a7cfca3bac5c) Thanks [@charankosari](https://github.com/charankosari)! - New in the dashboard and its API:
  
  - **Delete a user's data**: one button, or `POST /dashboard/api/erase`. Removes their visits and exact taps, also from cold storage. Daily totals stay.
  - **Funnel**: pick pages and events as steps, see how many users reach each one and where the others stop.
  - **Performance**: app start, network calls, slow frames and errors, from users who share diagnostics.
  - **CSV downloads** of days, pages, items and buttons.
  
  Fixed: "User flow" and the view of a single page failed to load for a page where visits start.

## 0.1.2

### Patch Changes

- [`f055962`](https://github.com/charankosari/pixelfree/commit/f05596254a66077392d30919da88cd12ce418806) Thanks [@charankosari](https://github.com/charankosari)! - Fixes found by testing the published 0.1.1 packages from npm:
  
  - `@pixelfree/server`: the installed server crashed on start (`npx pixelfree-server`) because the protocol schema was not in the package. It is now bundled.
  - `@pixelfree/react-native` / `@pixelfree/core`: TypeScript projects using the React Native or Expo tsconfig (`customConditions: ["react-native"]`) no longer get type errors from inside the SDK; types always come from the compiled `.d.ts`.
  - `@pixelfree/react-native`: reports its real version in every batch (`sdk.version`), kept in sync automatically from now on.
  - `@pixelfree/server`: `package.json` is exported.

## 0.1.1

### Patch Changes

- [`b9f7131`](https://github.com/charankosari/pixelfree/commit/b9f71317f21f99c69c1f83bda30518349f6eac6c) Thanks [@charankosari](https://github.com/charankosari)! - First public release on npm: CommonJS + ES module builds with types, package exports map, npm provenance.
