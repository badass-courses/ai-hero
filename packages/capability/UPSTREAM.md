# Upstream

Vendored unchanged from joelhooks/rat-stack at `959f02d6`
(`959f02d64e43ad6624f3205070600fe2733f9042`). The root TypeScript base
configuration comes from the same revision. Do not patch the package here.

## Take upstream

From a clean AI Hero checkout, set RAT_STACK to a fetched rat-stack checkout
and REV to the full reviewed commit SHA. Replace the tracked tree so upstream
deletions carry through.

```sh
git -C "$RAT_STACK" rev-parse --verify "$REV^{commit}"
git rm -r packages/capability
git restore --source=HEAD --staged --worktree packages/capability/UPSTREAM.md
git -C "$RAT_STACK" archive "$REV" packages/capability tsconfig.base.json | tar -xf -
git add packages/capability tsconfig.base.json
git diff --cached --stat
pnpm install
pnpm --filter @rat-stack/capability build
pnpm --filter @rat-stack/capability test
pnpm --filter ai-hero test src/app/api/mcp src/app/api/analytics agent-discovery
```

Update both revision strings above, match workspace Effect pins, review the
lockfile and recheck the app build before committing. Keep XState 6 private
to this package. The app imports only the prebuilt projection subpaths.
