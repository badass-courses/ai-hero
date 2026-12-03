# AGENTS.md, ai-hero

## LAUNCH MODE: AI Coding Crash Course campaign, 2026-08-07 to 2026-08-25

An active launch campaign is in flight. Every agent session in this repo (claude, codex, pi) works launch-aware until the August 25 post-launch review removes this block.

- Source of truth: `.brain/projects/ai-coding-crash-course-launch/ai-coding-crash-course-launch-brief.svx` in the aihero-support repo (`/Users/joel/Code/badass-courses/aihero-support`).
- Doors open August 17. Intro price $199 until August 24. Pricing, offer, and coupon configuration changes need explicit operator approval and a live readback.
- Kit sequence `2625552` (AI Hero Shadow Newsletter) is deliberately paused for the campaign. Do not reactivate it, and do not treat its 400 subscribe errors as an outage or a bug to fix. The entry function `ai-hero-skills-newsletter-path-entry-v2` tags affected signups with Kit tag `22309615` (`aih-shadow-newsletter-backfill`) for a post-campaign backfill.
- Deploys to main reach a live launch funnel doing roughly 700 signups per day. Keep changes small, verified, and reversible. Any new failure class in Inngest, checkout, or signup paths escalates immediately; the known learner-flow shadow-newsletter deferral does not.
- Agent-authored commits and pushes go through shitrat tooling as `shitratgit[bot]`.

Remove this block at the August 25 review, see `review-shadow-newsletter-after-campaign.svx` in the same Brain project.

## Release policy

There is no deploy or merge freeze around email sends. Let reviewed PRs merge through Kodiak or the repo's normal merge path when their required checks pass. Deploy and verify each change without waiting for a send or its proof to finish. A failed review, check, or deployment readback blocks the affected change, not unrelated work. Keep separate production write and customer-send approvals in force.

## Tests

**Vitest inner loop (5.1+).** In `packages/learner-agent`, run `pnpm exec vitest run --changed` for uncommitted changes, `pnpm exec vitest run --changed origin/main` for branch changes, or `pnpm exec vitest run --since-last-run` for tests whose recorded dependencies changed plus last run's failures. Vitest keeps the record under `node_modules/.vite/vitest/`. The app still uses Vitest 1.6.0. Run the full suite before committing or shipping. Never add these flags to CI, hooks or the gate.

## Stripe and commerce testing

Never test payments on a Vercel preview, and use only `sk_test_` or `rk_test_` keys. The full rules live in `apps/ai-hero/AGENTS.md`.
