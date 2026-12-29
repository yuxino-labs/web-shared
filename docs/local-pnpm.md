# Local development with pnpm

Run these commands from the repository root with Node.js 24 and Corepack.
The packageManager field selects pnpm 12.31.0.

```sh
corepack pnpm install --frozen-lockfile --strict-peer-dependencies
corepack pnpm test
corepack pnpm run build
git diff --exit-code -- runtime/region-language.js package-lock.json pnpm-lock.yaml
npm pack --dry-run --ignore-scripts
```

When the store is warm, add `--offline` to the install command.
Both development and prepare run the local TypeScript compiler and asset scripts.
Keep package-lock.json for npm consumers and the existing CI checks. Changes to
dependencies need both lockfiles checked for the same versions and integrity.
Do not use this dual-lock layout for a site that requires exactly one lockfile.

For a read-only check of a sibling site, run
`corepack pnpm run ui:check --root /path/to/sites --only fuwa-web`.
The selected folder must contain a checkout named `fuwa-web`. That check compares
the site with this revision of the UI sources. A site pinned to another revision
can differ. Do not synchronize the site as part of an install.

For npm compatibility checks, use a separate clean checkout and run `npm ci`,
`npm test`, `npm run build`, then the same runtime and package checks above.
An npm pack archive contains built files after prepare. A raw Git checkout
with scripts disabled can load the checked-in language runtime but may lack
the generated component entry point. Keep existing consumer pins unchanged.
