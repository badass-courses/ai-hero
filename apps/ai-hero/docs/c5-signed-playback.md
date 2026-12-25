# C5 signed playback pilot

The pilot plays protected Software Factories lessons under `cohort-xdy1m` through signed Mux playback IDs. It is off until `AIH_SIGNED_PLAYBACK_RESOURCES` names the cohort.

**The rule: a person who may watch never sees a dead player.** Whenever signing can't work, they get the public ID.

This is signed playback, not DRM. A copied token works until its six-hour expiry. Existing public IDs stay in place, because they are the fallback. Removing them needs a separate decision.

## How it works

**Choosing the ID.** The lesson page passes its access check, then `getSignedLessonPlayback` decides. It adds no database query: it reuses the access check and the workshop tree the page already loaded. It signs only when all of these hold; otherwise the page plays the public ID.

- The setting is on.
- The video has a `muxSignedPlaybackId`. Only the script below writes one, and only for lessons in the pilot.
- The lesson is not free or public in its workshop.
- `muxSignedPlaybackAssetId` equals the video's current `muxAssetId`.
- The signing key is configured and works.

**Replaced videos.** A signed ID belongs to one Mux asset. Course sync, the upload pipeline, the resources API and the editors all keep fields they don't know, so a replaced video keeps its old signed ID. The asset comparison makes that leftover harmless: the new video plays from its public ID until the script runs again.

**Renewal.** A pass lasts six hours. The open player asks `lessonPlayback.renew` for a new one, naming the lesson by its URL. The server runs the same access check and lesson lookup as the page.

- It renews ten minutes before expiry, when a sleeping tab or connection comes back, and when Mux refuses the pass.
- It holds the new pass. Giving Mux Player a new pass reloads the video, so that happens only after a refusal, or in the last 20 seconds of a pass while the video is playing or being moved. The video carries on from the same second, in fullscreen, at the same speed and volume and with the same captions. Expect a short pause while it reloads.
- Two failures within five minutes, in renewing or in Mux taking the pass, switch that viewing to the public ID.
- If the server says the viewer may no longer watch, the video pauses and the page reloads its data, so it shows what the lesson page shows.

The code is `signed-pass-keeper.ts` (when to do what), `use-signed-playback.ts` (events) and `lesson-playback-renewal.ts` (server).

## Switch on

The operator supplies every credential through the secret runner and works from `apps/ai-hero`.

1. Deploy the code with `AIH_SIGNED_PLAYBACK_RESOURCES` unset. Nothing selects signed playback.
2. Dry run. It needs only `DATABASE_URL`, makes no Mux requests and writes nothing:

   ```sh
   pnpm exec tsx scripts/c5-signed-playback-ids.ts
   ```

   It prints video resource IDs, asset IDs and counts for the cohort. Free and public lessons and deleted content are left out. `signedForAnotherAsset` counts leftovers from replaced videos. Review the list before writing.

3. Write. Add `MUX_ACCESS_TOKEN_ID` and `MUX_SECRET_KEY` (Mux Video read and write, System read), plus the `MUX_SIGNING_KEY_ID` and `MUX_SIGNING_KEY_PRIVATE` (base64 PEM) that the server will use:

   ```sh
   pnpm exec tsx scripts/c5-signed-playback-ids.ts --allow-write --snapshot /private/operator-chosen/c5-playback.jsonl
   ```

   - It stops before creating anything if the key ID is not in that Mux account.
   - It stops before the first database write unless Mux plays a signed ID with a pass from this key and refuses it without one. This catches a private key that doesn't match its ID. One signed ID may already exist on Mux by then; the next run reuses it.
   - It creates the snapshot with mode `0600` and won't overwrite one. It records its intent before each Mux create and the new ID before each database write, so a rerun recovers from a crash at any point. Use a new snapshot path each time, and never run two writers.
   - It reuses signed IDs already on the asset, skips videos already done, and replaces leftovers. It writes `muxSignedPlaybackId` and `muxSignedPlaybackAssetId` together, only while the video still has the asset it read, then reads both back. Public IDs are never changed, and nothing is deleted from Mux.

4. Check. It needs the same variables, and read-only database access is enough:

   ```sh
   pnpm exec tsx scripts/c5-signed-playback-ids.ts --check
   ```

   It takes up to five signed videos spread across the cohort. Each must play with a pass and be refused without one. It prints counts only and exits non-zero on any failure.

5. Set `MUX_SIGNING_KEY_ID` and `MUX_SIGNING_KEY_PRIVATE` on the server, then `AIH_SIGNED_PLAYBACK_RESOURCES=cohort-xdy1m`, and deploy.
6. Open a paid lesson as an entitled viewer and play it. Then watch the logs below.

After a synced or re-uploaded video, run steps 3 and 4 again. Until then the new video plays from its public ID and logs `asset_changed`.

## Watch it

Each event carries the video `resourceId` and nothing about the viewer. They are in the Axiom `vercel` dataset.

| Event | Meaning |
| --- | --- |
| `video.signed_playback.minted` | A pass was made, for a page or a renewal. |
| `video.signed_playback.renewed` | An open player got a new pass. `reason`: `before_expiry`, `after_sleep`, `player_error`. |
| `video.signed_playback.renewal_refused` | The page would no longer play it. `reason`: `no_access`, `no_lesson`, `no_video`. Has `lessonId` instead of `resourceId`. |
| `video.signed_playback.fallback` | The public ID was used. From the server: `asset_changed`, `missing_keys`, `mint_failed`, `scope_lookup_failed`. From the browser (`source: player`): `renewal_failed`, `pass_refused`. |
| `video.signed_playback.player_error` | A signed video hit an error, recovered or not. `code` is the media error, `muxCode` is Mux's, `status` is the HTTP status or 0. |

Count them per hour:

```kusto
['vercel']
| where ['vercel.projectName'] == 'ai-hero' and message contains 'video.signed_playback.'
| extend p = parse_json(tostring(message))
| summarize count() by bin(_time, 1h), tostring(p.event), tostring(p.reason)
```

A healthy hour has many `minted`, some `renewed`, and almost no `fallback` or `player_error`. A run of `pass_refused` or `mint_failed` means the key is wrong; viewers are on the public ID and still watching.

## Switch off

Unset `AIH_SIGNED_PLAYBACK_RESOURCES` and deploy. New page loads use the public ID. An open player keeps its pass, and its next renewal hands it the public ID. Nothing in Mux or the database needs undoing.

A Vercel environment change reaches running functions only through a new deployment, so this is not instant.

Keep the signing key valid in Mux for at least six hours after switching off. If it is deleted sooner, open players are refused, renew, and move to the public ID.

## Limits

- The inventory follows at most eight relation levels, through workshops, sections, lessons, exercises, solutions and videos only. Inspect unexpected shapes rather than widening the script.
- Passes are made per request and never stored in a shared cache.
- The snapshot holds content IDs, never customers. Keep it private and outside Git.
