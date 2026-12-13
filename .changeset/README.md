# Changesets

Every PR that changes a published npm package (`@pixelfree/core`, `@pixelfree/react-native`,
`@pixelfree/server`) should include a changeset:

```bash
pnpm changeset
```

Pick the packages, the bump (patch / minor / major) and write one line for the changelog.
On `main`, the Release workflow opens a "Version Packages" PR; merging it publishes to npm.
