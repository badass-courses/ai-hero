# AGENTS.md, ai-hero

## Release policy

There is no deploy or merge freeze around email sends. Let reviewed PRs merge through Kodiak or the repo's normal merge path when their required checks pass. Deploy and verify each change without waiting for a send or its proof to finish. A failed review, check, or deployment readback blocks the affected change, not unrelated work. Keep separate production write and customer-send approvals in force.

## Tests

**Vitest inner loop (5.1+).** In `packages/learner-agent`, run `pnpm exec vitest run --changed` for uncommitted changes, `pnpm exec vitest run --changed origin/main` for branch changes, or `pnpm exec vitest run --since-last-run` for tests whose recorded dependencies changed plus last run's failures. Vitest keeps the record under `node_modules/.vite/vitest/`. The app still uses Vitest 1.6.0. Run the full suite before committing or shipping. Never add these flags to CI, hooks or the gate.

## Stripe and commerce testing

Never test payments on a Vercel preview, and use only `sk_test_` or `rk_test_` keys. The full rules live in `apps/ai-hero/AGENTS.md`.
