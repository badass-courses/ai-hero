# C5 signed playback pilot

The pilot plays protected Software Factories lessons under `cohort-xdy1m` through signed Mux playback IDs. It is off until `AIH_SIGNED_PLAYBACK_RESOURCES` names the cohort.

**The rule: a person who may watch never sees a dead player.** Whenever signing can't work, they get the public ID.

This is signed playback, not DRM. A copied token works until its six-hour expiry. Existing public IDs stay in place, because they are the fallback. Removing them needs a separate decision.

## How it works

**Choosing the ID.** The lesson page passes its access check, then `getSignedLessonPlayback` decides. It adds no database query: it reuses the access check and the workshop tree the page already loaded. It signs only when all of these hold; otherwise the page plays the public ID.

- The setting is on, or the viewer is the test account described under "Hand test".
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
   - **Keep the snapshot from every run,** somewhere that isn't cleaned up. After a crash, the second run's snapshot lists only the videos it did itself, and an undo needs them all.
   - If someone edits a video while it runs, it can stop with "Signed ID readback failed". Run it again with a new snapshot path.
   - To stop it, press Ctrl-C and check that it has stopped: `pgrep -af c5-signed-playback-ids` must print nothing. What it finished stays. Running it again does the rest.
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

5. Do the hand test below. The setting stays off for it: one test account gets signed playback, and nobody else.
6. Set `AIH_SIGNED_PLAYBACK_RESOURCES=cohort-xdy1m` and deploy.
7. Open a paid lesson as an entitled viewer and play it. Then watch the logs below.

After a synced or re-uploaded video, run steps 3 and 4 again. Until then the new video plays from its public ID and logs `asset_changed`.

### What each step writes, and how to undo it

| Step | Writes | Undo |
| --- | --- | --- |
| 1. Keys | **Server:** two settings.<br>**Mux:** a signing key, if you make a new one for this. | Unset the settings and deploy. If you made the key for this, delete it in Mux, at least six hours after the last pass was given out. Never delete a key that was there before. |
| 2. Dry run | Nothing. | |
| 3. Write | **Mux:** one signed playback ID on each asset that has none.<br>**Database:** `muxSignedPlaybackId` and `muxSignedPlaybackAssetId` in the `fields` of each paid video of the pilot. No lesson, user or purchase.<br>**Operator's machine:** the snapshot. | See below. Often there is no need: with both playback settings empty, nothing plays the signed IDs. |
| 4. Check | Nothing. It plays the start of every video, so Mux counts a little delivery. | |
| 5. Hand test | **Server:** one setting.<br>**Database:** what any viewer's watching writes. The test account's place in each video is saved, and a lesson whose video plays to the end gets a tick. | Unset the setting and deploy. The places and ticks belong to the test account and can stay. |
| 6. Switch on | One server setting. | "Switch off" below. |

Production, Preview and Development share one database, so step 3 shows in all of them.

**Before step 3,** look at the dry run. If `alreadySigned` or `signedForAnotherAsset` is not 0, save the two fields of those videos first, unless an earlier run's snapshot has them. The run may replace them, and its own snapshot doesn't keep the old values.

**To undo step 3,** by hand, in this order. There is no script for it.

1. Unset both playback settings and deploy. Wait six hours if the main setting was on, or two minutes if only the test account was.
2. Collect the lines of all the snapshots. In the database, for each video with a `stored` or `before_database` line:

   ```sql
   UPDATE AI_ContentResource
   SET fields = JSON_REMOVE(fields, '$.muxSignedPlaybackId', '$.muxSignedPlaybackAssetId')
   WHERE id = '<resourceId>' AND fields->>'$.muxSignedPlaybackId' = '<newSignedId>';
   ```

   The second condition leaves alone a video that has been signed again since. `0 rows` for a `before_database` line without a `stored` one means the crash came first.
3. In Mux, only for assets with a `before_mux` line in one of the snapshots: `DELETE /video/v1/assets/<assetId>/playback-ids/<newSignedId>`. The script reuses signed IDs that were there already; those have no `before_mux` line and must stay. If no line holds the new ID, the run stopped right after Mux made it: read it from the asset in Mux.
4. If you saved the two fields of some videos before step 3, put them back now, but only where the video still has the same `muxAssetId`.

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

While the setting is off and a hand test is set up, every event comes from the test account.

A healthy hour has many `minted`, some `renewed`, and almost no `fallback` or `player_error`. A run of `pass_refused` or `mint_failed` means the key is wrong; viewers are on the public ID and still watching.

## Hand test in Safari

Our tests play the video in Chromium, with hls.js and with its built-in player. Safari uses its own player, so a person has to check it against real Mux. It takes about 25 minutes on an iPhone and 20 on a Mac. The person testing needs no knowledge of our code. Setting it up and reading the result need somebody who can change server settings and read our logs.

It runs on the live site with the main setting off. `AIH_SIGNED_PLAYBACK_TEST_USER` holds one user ID, and that account gets signed playback with passes that last two minutes instead of six hours. Mux then refuses an old pass within minutes. Everybody else stays on the public ID.

### Set it up (for whoever runs the test)

1. Finish steps 1 to 4 under "Switch on".
2. Pick a test account that owns the course. Sign in with it and open `/api/auth/session`: `user.id` is its user ID.
3. Set `AIH_SIGNED_PLAYBACK_TEST_USER` to that ID and deploy. It takes one plain ID. A list, an email address or a stray space means nobody.
4. Pick **video A**: a paid lesson whose next video is shorter, and whose button under the video says "Next lesson". Not "Solution": a solution has no tick of its own in the list, so the tester would miss a wrong one. Take one of at least 25 minutes if there is one, and never less than ten: a shorter one can end in the middle of a test. The test account must never have opened the next video, and must have no tick there. Otherwise the next video starts at its saved place, and test 3 looks like a fault.
5. Pick **the place**: a point in A that is later than the whole length of the next video.
6. Open video A as the test account, but not the next video. Check that the logs show `video.signed_playback.minted` for it. Without that, the tester would be testing the public ID.
7. Signing in sends a link to the test account's email address. Agree who gets that email. If it isn't the tester, be there when they sign in, and send them the link without opening it.
8. Send the tester everything from "On an iPhone" to "What to write down", with this card filled in. The rest of this page is not for them.

   > Site: … · Email address to sign in with: … · Who gets the sign-in email: … · Video A: … · The place in video A: … · The next video: … · Send your notes to: …

9. When the notes are in, unset `AIH_SIGNED_PLAYBACK_TEST_USER` and deploy.

### On an iPhone

You are checking that a video keeps playing when it should. Behind the video is a pass that runs out, and the player has to swap it for a new one. For everybody else a pass lasts six hours. Yours lasts two minutes, so you see a swap about once a minute: the picture stops for a few seconds and goes on by itself. That is normal here.

**Get ready**

1. In Safari, open the site and sign in with the email address on your card. A sign-in link goes to the person named on your card.
2. In the email, press and hold the sign-in link, copy it, and paste it into Safari on this phone. Then tap "Continue to AI Hero". The link works once, for one hour. Don't open it in the mail app first.
3. Open video A.
4. Tap the video. If "Autoplay" in the top left corner is on, turn it off.

If the buttons on the video disappear, tap the video once and they come back. The player shows no time on a phone, so a screenshot is how you remember the place.

**If something else happens,** take a screenshot, note it and carry on like this:

- **The video stays still for more than ten seconds** while the phone is online: press play once. If that doesn't help, reload the page.
- **Full screen closes by itself:** tap the full screen button again.
- **The new video in test 3 has a tick, or doesn't start at its beginning:** stop test 3 there and go on with test 4.

**Test 1: watch for five minutes**

1. Open video A and reload the page.
2. Tap the big play button.
3. Drag the bar to the start. The page remembers your place, and the video must not end during the test.
4. Watch for two and a half minutes.
5. Tap the full screen button, the four corners in the bottom right of the video.
6. Watch for another two and a half minutes.

You should see: a stop now and then, never longer than about five seconds. Each time the video goes on by itself from the same place. Full screen stays full screen.

**Test 2: lock the phone**

1. Open video A and reload the page.
2. Tap the big play button.
3. Drag the bar to about the middle.
4. Take a screenshot while it plays.
5. Lock the phone with the side button.
6. Wait three minutes.
7. Unlock the phone.
8. If the video is paused, tap the big play button once.

You should see: within about ten seconds the video goes on from about where you locked the phone. It may have paused by itself; that is normal.

**Test 3: change video while the player is swapping its pass**

1. Open video A and reload the page.
2. Tap "Lessons" in the bottom right corner and find the next video from your card in the list. If it has a tick already, don't do this test, and write that down. Close the list.
3. Tap the big play button.
4. Drag the bar to the place on your card.
5. Let it play for five seconds.
6. Tap the big pause button.
7. Wait three minutes. The phone may lock itself; unlock it afterwards.
8. Tap the big play button.
9. At once, before the picture moves, tap the button under the video on the right. It says "Next lesson".
10. Look at where the new video is.
11. Tap the big play button.
12. After about two seconds, tap the big pause button. After more than five, the page remembers this place, and the second round can't be judged.
13. Tap "Lessons" and find the new video in the list.

You should see: the new video starts at its very beginning, and has no tick in the list.

Do test 3 twice. If the picture was already moving when you tapped in step 9, that round doesn't count.

**Test 4: lose the connection**

1. Open video A and reload the page.
2. Tap the big play button.
3. Drag the bar to the start.
4. Open Control Center and turn on airplane mode. Check that Wi-Fi is off too.
5. Go back to the video.
6. Wait three minutes. The video stops, and may show an error message.
7. Turn airplane mode off, and Wi-Fi on if you turned it off.
8. Go back to the video and touch nothing.

You should see: within about ten seconds of the phone being online, the video goes on by itself.

### On a Mac

The same account in Safari on a Mac. Before each test, reload the page, press play and drag the bar to the start.

| # | Do this | You should see |
| --- | --- | --- |
| 5 | Turn captions on and choose 1.5×. After two and a half minutes press `f` for full screen. Watch for another two and a half. | Short stops, as on the phone. Still full screen, with captions, at 1.5×. |
| 6 | Click picture-in-picture in the player and open another tab. Watch the small window for four minutes, then come back. | The small window goes on after each stop. If it closes, the video in the page must go on. |
| 7 | Turn Wi-Fi off, wait three minutes, turn it on. | It plays what it had loaded, then goes on within about ten seconds of Wi-Fi coming back. |
| 8 | Close the lid while it plays, wait three minutes, open it. | It goes on by itself, or on the first press of play. |

**With an Apple TV,** on either device: play from the start, choose the TV from the AirPlay button and watch for four minutes. The TV goes on after each stop. If AirPlay drops, the page must play from the same second.

### What to write down

First your iPhone model, and the iOS version from Settings → General → About. For the Mac, the macOS version from Apple menu → About This Mac. Then one line for each test: "as described", or:

- the number of the test and the step you were at;
- the time of day;
- what you saw instead, with a screenshot. Copy the words of any message;
- what got the video going again: nothing, a second press of play, or reloading the page.

Take the screenshot before you touch anything else. A second press of play counts as something to write down, even if all was well after it.

### Read the result (for whoever runs the test)

**Don't switch on** if an error stayed on screen while the device was online, if a video played only after reloading the page, or if the new video in test 3 started anywhere but its beginning or got a tick. A tick or a place it had before the test doesn't count: pick another pair of videos and do test 3 again.

**Ask a developer first** if a video needed a second press of play, stood still for more than ten seconds, or left full screen by itself, or if the logs show a `fallback` while the device was online. The viewer could still watch, so it isn't a no by itself. A `fallback` means the signed video failed and the public one took over.

Then look for the tests in the logs, by time of day. Tests 1 and 5 should have a `renewed` with `before_expiry` about once a minute. There should be no `fallback`, except that tests 4 and 7 may have one with `reload_failed`: the player tried the public ID while it had no connection.

**What this doesn't show:** a page left alone overnight. An iPhone may drop the page and load it again, which gives it a new pass. To see it, leave video A paused overnight after the switch-on, then press play. It doesn't hold up the switch-on.

One more check, for a developer: does Safari let a page read Mux's refusals? On a Mac, open a lesson as the test account, then Develop → Show Web Inspector → Console, and run this. Expect `403`.

```js
fetch(`https://stream.mux.com/${document.querySelector('mux-player').playbackId}.m3u8`).then((r) => console.log(r.status), () => console.log('cannot read'))
```

This decides how fast the player recovers, not whether it does. If it can read a refusal, it fetches a new pass at once. If it can't, it tries the same pass once more and then plays the public ID, after asking the server. Mux let any page read its 400 and 404 replies when we asked it on 2026-12-25; we could not ask for a real 403.

## Switch off

Unset `AIH_SIGNED_PLAYBACK_RESOURCES` and deploy. New page loads use the public ID. An open player keeps its pass, and its next renewal hands it the public ID. Switching off needs no change in Mux or the database. Taking back the signed IDs is a separate job: see "What each step writes, and how to undo it".

`AIH_SIGNED_PLAYBACK_TEST_USER` works by itself. Unset it too, or that one account stays on signed playback.

A Vercel environment change reaches running functions only through a new deployment, so this is not instant.

Keep the signing key valid in Mux for at least six hours after switching off. If it is deleted sooner, open players are refused, renew, and move to the public ID.

## Limits

- The inventory follows at most eight relation levels, through workshops, sections, lessons, exercises, solutions and videos only. Inspect unexpected shapes rather than widening the script.
- Passes are made per request and never stored in a shared cache.
- Mux Player reports the video's address to Mux Data, and the address includes the pass. We accept that: it is Mux's own system, only our team can see it, and a pass stops working after six hours.
- A lesson needs a stored public ID to play at all, signed or not. Change that before removing any public IDs.
- The snapshot holds content IDs, never customers. Keep it private and outside Git.
