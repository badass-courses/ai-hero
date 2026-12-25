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

**What is in the pass.** Once an ID needs a pass, Mux ignores limits in the URL, so they are claims in the pass: 540p to 2160p, Mux's backup streams (`redundant_streams`), and the lesson's chosen poster frame. A viewer who allows 480p on their profile needs a different pass, so each page and renewal carries both and the player picks.

**Renewal.** A pass lasts six hours. The open player asks `lessonPlayback.renew` for a new one, naming the lesson by its URL. The server runs the same access check and lesson lookup as the page.

- It renews ten minutes before expiry, when a sleeping tab or connection comes back, and when Mux refuses the pass.
- It holds the new pass. Giving Mux Player a new pass reloads the video, so that happens only after a refusal, or in the last 20 seconds of a pass while the video is playing or being moved. The video carries on from the same second, in fullscreen, at the same speed and volume and with the same captions. Expect a short pause while it reloads.
- A renewal that gets no answer is tried again, slower each time, while the pass still works.

**A video that stops.** That means an error, or a reload that shows nothing for 30 seconds. The player loads the same pass once more after a second. After that it asks the server before every try, and the answer decides:

| The server says | The player |
| --- | --- |
| No, twice in a row | Stops, and the page shows what the lesson page shows. It never uses the public ID. If the page then plays the video after all, so does the player. |
| Yes | Loads the new pass. If two passes in a row have failed, it loads the public ID. |
| Nothing, or an error, twice in a row | Loads the public ID. Once is enough if two passes have already failed. After a "no" it stops instead. |

The public ID is treated the same way: when it fails, the player asks again and goes back to a pass if it gets one. Tries are 1, 2, 4, 8 seconds apart and so on, up to ten minutes. After the first two waits an error shows, and a paused video is left alone until someone presses play. Pressing play, coming back to the tab or getting the connection back tries at once.

The place and speed are kept throughout. A move or a speed the viewer picks while the video reloads wins over the remembered one.

**"Don't know" is not "no".** Auth.js reports a viewer as signed out when their session can't be read. So before the server refuses a renewal, it reads the session itself, and fails rather than refuse if it can't be sure. The browser doesn't act on one refusal either. While the pass works, the video plays on and the player asks again every minute. Only when the pass has stopped working, and the server has said no twice in a row, does the video stop.

The code is `signed-pass-keeper.ts` (when to do what), `use-signed-playback.ts` (events), `lesson-playback-renewal.ts` (server) and `confirmed-session.ts` (the session check).

## Switch on

The operator supplies every credential through the secret runner and works from `apps/ai-hero`.

1. Set `MUX_SIGNING_KEY_ID` and `MUX_SIGNING_KEY_PRIVATE` (base64 PEM) on the server and deploy, with `AIH_SIGNED_PLAYBACK_RESOURCES` unset. Nothing selects signed playback. The keys go first so that step 4 can test the ones the server really has.
2. Dry run. It needs only `DATABASE_URL`, makes no Mux requests and writes nothing:

   ```sh
   pnpm exec tsx scripts/c5-signed-playback-ids.ts
   ```

   It prints video resource IDs, asset IDs and counts for the cohort. Free and public lessons and deleted content are left out. `signedForAnotherAsset` counts leftovers from replaced videos. Review the list before writing.

3. Write. Add `MUX_ACCESS_TOKEN_ID` and `MUX_SECRET_KEY` (Mux Video read and write, System read), plus the same `MUX_SIGNING_KEY_ID` and `MUX_SIGNING_KEY_PRIVATE` as the server:

   ```sh
   pnpm exec tsx scripts/c5-signed-playback-ids.ts --allow-write --snapshot /private/operator-chosen/c5-playback.jsonl
   ```

   - It stops before creating anything if the key ID is not in that Mux account.
   - It stops before the first database write unless Mux plays a signed ID with a pass from this key and refuses it without one. This catches a private key that doesn't match its ID. One signed ID may already exist on Mux by then; the next run reuses it.
   - It creates the snapshot with mode `0600` and won't overwrite one. It records its intent before each Mux create and the new ID before each database write, so a rerun recovers from a crash at any point. Use a new snapshot path each time, and never run two writers.
   - It asks Mux about every video, including ones that look done. It reuses signed IDs already on the asset, and replaces leftovers and any stored ID that Mux says belongs to another video. It writes `muxSignedPlaybackId` and `muxSignedPlaybackAssetId` together, only while the video is still exactly what it read, then reads both back. Public IDs are never changed, and nothing is deleted from Mux.

4. Check. It needs the same variables, and read-only database access is enough:

   ```sh
   pnpm exec tsx scripts/c5-signed-playback-ids.ts --check
   ```

   It checks every video, not a sample, and exits non-zero if any of them fails. It prints the resource ID and the reason for each failure:

   | Reason | Meaning |
   | --- | --- |
   | `not_signed` | No signed ID, or one from an asset the video no longer uses. Run step 3. |
   | `another_videos_id` | Mux says the signed ID isn't on this video's asset. Learners would see the wrong lesson. Run step 3. |
   | `another_videos_public_id` | Mux says the public ID isn't on this video's asset. The fallback would show the wrong lesson. Fix the video's `muxPlaybackId`; the script never changes it. |
   | `no_play_with_operator_pass` | Mux wouldn't play it with a pass from your key. |
   | `no_play_with_server_pass` | Mux wouldn't play it with a pass from the live server's key. |
   | `no_480p_…`, `no_poster_…`, `no_storyboard_…` | It plays, but Mux refused the 480p, poster or hover-preview pass from that key. |
   | `plays_without_pass` | The ID isn't protected. |
   | `public_id_dead` | The fallback doesn't play, so a signing problem would stop this video. |
   | `mux_unreachable` | Mux didn't answer, so nothing is known about this video. Run the check again. |

   "Play" means what a player does: the playlist, one quality's playlist and the first piece of video.

   It gets the live server's passes from `POST /api/signed-playback/check` on `https://www.aihero.dev`. Use `--server https://…` for another deployment. That route answers only a question signed with the same Mux key, less than five minutes old, so it gives nothing to anyone who couldn't already make a pass. A 401 means the server has no key, or a different one.

5. Do the hand test below on a deployment with the setting on.
6. Set `AIH_SIGNED_PLAYBACK_RESOURCES=cohort-xdy1m` and deploy.
7. Open a paid lesson as an entitled viewer and play it. Then watch the logs below.

After a synced or re-uploaded video, run steps 3 and 4 again. Until then the new video plays from its public ID and logs `asset_changed`.

## Watch it

Events from the server carry the video `resourceId`. Events from the browser carry its Mux `assetId`; the dry run lists both. Neither says anything about the viewer, and the browser's route takes only Mux-shaped IDs, fixed words and numbers. They are in the Axiom `vercel` dataset.

| Event | Meaning |
| --- | --- |
| `video.signed_playback.minted` | A pass was made, for a page or a renewal. |
| `video.signed_playback.renewed` | An open player got a new pass. `reason`: `before_expiry`, `after_sleep`, `player_error`. |
| `video.signed_playback.renewal_refused` | The page would no longer play it. `reason`: `no_access`, `no_lesson`, `no_video`. Has `lessonId` instead of `resourceId`. |
| `video.signed_playback.fallback` | The public ID was used. From the server: `asset_changed`, `missing_keys`, `mint_failed`, `scope_lookup_failed`. From the browser (`source: player`): `renewal_failed`, `pass_refused`, `reload_failed`. |
| `video.signed_playback.player_error` | A signed video hit an error, recovered or not. `code` is the media error, `muxCode` is Mux's, `status` is the HTTP status or 0. The same error is sent once until the video plays again. |

Count them per hour:

```kusto
['vercel']
| where ['vercel.projectName'] == 'ai-hero' and message contains 'video.signed_playback.'
| extend p = parse_json(tostring(message))
| summarize count() by bin(_time, 1h), tostring(p.event), tostring(p.reason)
```

A healthy hour has many `minted`, some `renewed`, and almost no `fallback` or `player_error`. A run of `pass_refused` or `mint_failed` means the key is wrong; viewers are on the public ID and still watching.

## Hand test in Safari

Our tests play the video in Chromium, with hls.js and with its built-in player. Safari uses its own player, so a person has to check it against real Mux, on a deployment with the setting on. Use an account that owns the course, and a paid lesson of at least ten minutes.

**A pass change, without waiting six hours.** The player goes by the device's clock. Move that clock seven hours ahead and the player believes its pass has run out, so it fetches and loads a new one, as it would after six hours. Before each test, put the clock back to automatic and load the lesson again. Leave it on automatic when you finish.

- Mac: System Settings → General → Date & Time. Turn off "Set time and date automatically" and set the time seven hours ahead.
- iPhone: Settings → General → Date & Time. Turn off "Set Automatically" and set the time seven hours ahead.

In the table, "carries on" means: a pause of a few seconds at most, then the same second of the video, playing by itself, with no error box. Write down any case where you had to press play.

| # | Where | Do this | You should see |
| --- | --- | --- | --- |
| 1 | Mac | Play to about 1:00. Set the clock ahead while it plays. Open another tab, then come back. | It carries on by itself. |
| 2 | Mac | Play, turn captions on and choose 1.5×. Set the clock ahead, go back to Safari, press `f` for fullscreen, then press the right arrow key. | Still fullscreen, with captions, at 1.5×. |
| 3 | Mac | Play to about 1:00. Click picture-in-picture in the player. Set the clock ahead, switch tab and back. | The small window carries on. If it closes, the video in the page must carry on. |
| 4 | Mac | Play to about 1:00. Choose an Apple TV from the AirPlay button. Set the clock ahead, switch tab and back. | The TV carries on. If AirPlay drops, the page must play from the same second. |
| 5 | Mac | Leave the clock on automatic. Play. Close the lid while it plays and leave it for more than six hours. Open it. | It carries on by itself, or on the first press of play. |
| 6 | Mac | Play. Turn Wi-Fi off, set the clock ahead, wait a minute, turn Wi-Fi on. | It plays what it had loaded, then carries on within about ten seconds of Wi-Fi coming back. |
| 7 | iPhone | Play to about 1:00. Pause. Set the clock ahead in Settings, return to Safari and press play. | It carries on from the same second. |
| 8 | iPhone | Play, and go fullscreen. Swipe home, set the clock ahead, return and press play if it is paused. | Still fullscreen, or back in the page, at the same second. |
| 9 | iPhone | Play, swipe home so it goes to picture-in-picture, set the clock ahead, return to Safari. | It carries on, in the small window or the page. |
| 10 | iPhone | Play to an Apple TV over AirPlay. Set the clock ahead and return to Safari. | The TV carries on. If AirPlay drops, the page plays from the same second. |
| 11 | iPhone | Leave the clock on automatic. Play to about 1:00 and lock the phone. Leave it for more than six hours. Unlock and press play. | It carries on from the same second. |
| 12 | Mac | Open a lesson, then Develop → Show Web Inspector → Console. Run the line below the table. | `403`. "cannot read" means Safari hides Mux's refusals. |

```js
fetch(`https://stream.mux.com/${document.querySelector('mux-player').playbackId}.m3u8`).then((r) => console.log(r.status), () => console.log('cannot read'))
```

Test 12 decides how fast the player recovers, not whether it does. If it can read a refusal, it fetches a new pass at once. If it can't, it tries the same pass once more and then plays the public ID, after asking the server. Mux let any page read its 400 and 404 replies when we asked it on 2026-12-25; we could not ask for a real 403.

Afterwards, look for the tests in the logs. Tests 1 to 11 should each have a `renewed` with `after_sleep`, and no `fallback`. Any error box that stays, or any video that plays only after reloading the page, means don't switch on.

## Switch off

Unset `AIH_SIGNED_PLAYBACK_RESOURCES` and deploy. New page loads use the public ID. An open player keeps its pass, and its next renewal hands it the public ID. Nothing in Mux or the database needs undoing.

A Vercel environment change reaches running functions only through a new deployment, so this is not instant.

Keep the signing key valid in Mux for at least six hours after switching off. If it is deleted sooner, open players are refused, renew, and move to the public ID.

## Limits

- The inventory follows at most eight relation levels, through workshops, sections, lessons, exercises, solutions and videos only. Inspect unexpected shapes rather than widening the script.
- Passes are made per request and never stored in a shared cache.
- Mux Player reports the video's address to Mux Data, and the address includes the pass. We accept that: it is Mux's own system, only our team can see it, and a pass stops working after six hours.
- A lesson needs a stored public ID to play at all, signed or not. Change that before removing any public IDs.
- The snapshot holds content IDs, never customers. Keep it private and outside Git.
