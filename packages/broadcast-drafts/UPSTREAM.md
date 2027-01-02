# Upstream

Copied from `joelhooks/rat-stack` at `b3c8b5de61f682f28c2851881b8f4c935e8735e7`. The README, both TypeScript configs and all of `src/` (including conformance) are unchanged.

The local manifest uses this workspace's Effect 4.2.0 and TypeScript 7.0.2, exposes the compiled declarations, and builds with TypeScript. The upstream test directory, formal specification and test-only tooling are not vendored. The application runs the upstream conformance suite against two MySQL pools in `apps/ai-hero/src/lib/broadcasts/drafts.mysql.test.ts`.

## Update

Use a reviewed main revision. From the repository root, replace the copied files, including any upstream deletions. Review changes to the upstream manifest before updating the local one.

```sh
git -C "$RAT_STACK" archive "$REV" packages/broadcast-drafts/src packages/broadcast-drafts/README.md packages/broadcast-drafts/tsconfig.json packages/broadcast-drafts/tsconfig.build.json | tar -xf -
```

Compare the resulting tree to that revision before recording a new digest. From `packages/broadcast-drafts`, run `node verify-upstream.mjs --print > upstream.sha256` and update the revision above. The build verifies paths and bytes in `src/` and the README against this digest. Do not patch the copy here.
