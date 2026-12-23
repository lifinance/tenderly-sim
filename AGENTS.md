# tenderly-sim

`@lifi/tenderlysim`, a public npm library that simulates LI.FI quotes and transactions through the Tenderly
API. It fetches transaction details, runs simulations and builds state overrides (fake token balances and
approvals, native balance) so a quote can be simulated for any sender.

## Layout

- `src/index.ts`: public entry point, re-exports `src/tenderly`.
- `src/tenderly/`: the library. `tenderly.simulate.ts` (`simulate`, `getStateOverwrites`),
  `tenderly.api.ts` (`getTransactionDetails`), `tenderly.overwrites.ts` (storage-slot overrides),
  `tenderly.config.ts` (`TenderlyConfig`, API base URL, supported chain list), `tenderly.types*.ts`.
- `src/http/`, `src/logger/`, `src/common/`: fetch wrapper, pino logger, `LifiError`.
- `src/demo.ts`: live example (`bun run demo`), excluded from the package.
- `build/`: compiled output (git-ignored), the only folder published to npm.

Inside `src/`, import sibling modules as `@tenderlysim/<folder>` (path alias in `tsconfig.base.json`).
Bun resolves the aliases in tests and the bundle. Keep public declarations free of these aliases.

## Commands

Bun 1.5.0 (pinned in `packageManager`); Node 26+ for npm consumers.

```bash
bun install --frozen-lockfile
bun run build                 # TSRS declarations, Bun CommonJS bundle
bun test                      # all tests
bun run test:unit             # *.unit.spec.ts
bun run test:int              # *.int.spec.ts (HTTP is mocked)
bun run lint                  # type-aware; bun run lint:fix to fix
bun run format:check          # bun fmt to fix
bun run check:types           # TSRS 7.1.0 --noEmit
bun run check:circular-deps   # Bun lint: import/no-cycle
```

CI also exercises the packed library on Node. The temporary `bun check` comparison through
December 25, 2026 UTC does not gate merges. `semantic-pr.yml` checks the PR title.

## Env

None. The library reads no environment variables: callers pass a `TenderlyConfig` (`accessKey`, `user`,
`project`) to `simulate` and `getTransactionDetails`. Never commit a real access key, including in
`src/demo.ts`.

## Conventions

- Conventional commits, enforced by commitlint in the husky `commit-msg` hook. The `pre-commit` hook runs
  `bun test`.
- Bun fmt (`.oxfmtrc.json`): no semicolons, single quotes, ES5 trailing commas, 80 columns.
- Releases: `bun run release` runs commit-and-tag-version, which bumps `package.json`, updates `CHANGELOG.md` and
  creates the tag; `bun run release:beta` does the same without touching `CHANGELOG.md`. Pushing a `vX.Y.Z` tag (or `-alpha.N` / `-beta.N`) runs
  `.github/workflows/publish.yaml`, which creates the GitHub release and publishes to npm.
- Supported chains live in `TENDERLY_CHAINS` in `tenderly.config.ts`, in the order of the Tenderly docs.

## Ownership

API Expansion squad, reviewer Daniela (`@melianessa`).
Review requests: request the reviewer above on the PR.
