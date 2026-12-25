# Task list

## 2026-12-25 — repairs from the review (live since 2026-12-25 16:40)
- ✅ 0. Checks for all points: type check clean, lint of the source without errors, 479 tests passed (1 skipped), build fine, simulated two-player rooms, changed screens looked at (1280 and 320 px, light and dark, Default and Orca). Not tried: two real browsers against the live server, a real phone, the Spreadsheet disguise
- ✅ 1. Old default password value removed from this file, the plan and the auth rules test (git history not rewritten)
- ✅ 2. Local test server never hands out .mcp.json: tried with a dummy file, 5 address forms, all refused (403)
- ✅ 3. Home: title 860 px webp and logo 128 px instead of 1.1 and 1.6 MB pictures; compared side by side
- ✅ 4. A ranked game reopened in a new tab or after a refresh still counts: own moves kept in localStorage per game and member (ratingCheck tests)
- ✅ 5. Late result: the host's final clock is sent, so both reports agree (tests)
- ✅ 6. A new login is taken over between games, never during one (roomEngine.identity tests)
- ✅ 7. Slow reconnects to the host are no longer cut off after 2 s (simulation: 0.9 to 7 s connections all come back)
- ✅ 8. Time without your own internet does not count towards claiming a win (tests + simulation: the offline side can no longer claim, the online side still can)
- ✅ 9. Seat tickets: time limit, stop at a final refusal, notice during the game, more tries at the end (tests + simulation; the simulation found that the late tries did not ask for a missing own ticket again, fixed)
- ✅ 10. Owner decision: leaving a ranked game is a loss from the 9th stone on; lobby and every leave dialog say so (tests, simulation, also old against new version, and screens)
- ✅ 11. Owner decision: at 60 points gained in a day between two players, no gain and no loss for both: submit-match + migration 20261225000100 (tests; SQL tried in a throwaway local database). Migration applied to Supabase and submit-match v9 deployed on 2026-12-25
- ✅ 12. A failed profile read no longer shows a new player with 1200 points; it is asked again until it works (tests)
- ✅ 13. History: a game older than the server's page is no longer called unconfirmed; 50 instead of 20 online games (tests)
- ❌ 14. Not done: "I am here" sign to the server for a host whose browser is gone (second step of review problem 2)
- ✅ 15. Second review: with 9 or more stones on a ranked board, nobody can kick, clear the seat or become a viewer while the other player is away; the win is claimed instead (tests drive the real room actions, simulation with refresh and lost connection)
- ✅ 16. Second review: texts and both README files say what leaving means while the other player is away; after two minutes leaving claims the win (tests, simulation, screens at 320 px)
- ✅ 17. Second review: a database error is no longer a final refusal of a seat ticket; seat-ticket answers 500 and the client asks again (tests). seat-ticket v4 deployed on 2026-12-25
- ✅ 18. Second review: when the profile cannot be loaded, a refresh goes back into the room after 10 seconds with the login alone, without showing 1200 points (tests, simulation, tried in the browser against a dummy server)
- ✅ 19. Second review: asked again unless the player was told that leaving is a loss; a second tab keeps the key to return to the seat; unused text removed (tests)
- ✅ 20. Second review: a player's own internet is also checked during the count-in, and no win can be claimed, by button or by leaving, before a fresh check has answered (tests)
- ❌ 21. Open: a friend returning on another device cannot take the seat back while the old copy holds it
- ❌ 22. Open: a host who only watches can remove an away player from a ranked game
- ❌ 23. Open: leaving after the other player has been away for two minutes always claims the win; there is no way to leave without claiming

## 2026-12-23 — bigger message reactions
- ✅ 1. Make the reaction in message bigger: emoji 14px box -> 22px tall (wide ones like Party were only 7px tall), pill and react button 20 -> 28px, count 10 -> 13px, thumb 11 -> 16px; short bubbles widen to fit the pill, so it is no longer cut off. Default and Orca style, light and dark, 320px and 1440px, match chat and chat room checked in a local browser with guests. tsc, build, vitest 423 passed (1 skipped), no new oxlint warnings. Committed on branch cntt-atino/bigger-message-reactions; not pushed, not deployed (waiting for the owner)

## 2026-12-19 — unrated online games: backfill + root cause
- ✅ 1. Manual backfill of the 18/12 30x30 game, Thích Đếm Tiền beat hduxn_g.204 (owner-approved): gomoku_matches row 58b76a43-5bb9-442b-bd2a-9bb3e769c0db (ts 2026-12-18 10:00 UTC, seat_log.manual_backfill=true, no game_id), +23 / -23 with the server formula. Thích Đếm Tiền 1003 -> 1026 (wins 12->13, streak -7 -> 1); hduxn_g.204 1179 -> 1156 (losses 2->3, streak -2 -> -3). Applied to Supabase in one transaction; game 7wwa2r88a1550ivh and all other rows untouched
- ⚠️ 2. Root cause of the missing seat ticket: not proven (no service worker / stale bundle). Closed the likely gap instead, see point 3
- ✅ 3. Login changed under a room (another tab / expired session / sign-out): no seat ticket is requested for the wrong account, the player gets a warning and a clear 'Not rated' note, and between games a member re-announces its profile with the resume token. tsc, vitest 423 passed (9 new). Commit and deploy: see git log

## 2026-12-19 — match history card: WIN vs hduxn_g.204, 30x30, 0 ELO
- ✅ 1. Root cause: the card is a device-only copy of an online game (history writes it with delta 0, always). The server has no row, claim or seat ticket for that game; hduxn_g.204 has no seat ticket since 14/12, so submit-match could not rate it. No ELO was lost by a bug in the rating math. Fix: such cards (and server rows recorded unrated) now show "No rating" instead of "0 ELO". tsc, vitest 414 passed. Commit e0b75a4 pushed to origin main; Vercel git deploy live (bundle index-BMmYF9Fj.js contains the change); deploy_vercel.ps1 not run (no token in worktree)
- ⚠️ 2. Backfill of ELO: nothing written to the database; waiting for the owner's decision

## 2026-12-14 — remove undo from play-with-bot, commit, push, deploy
- ✅ 1. Play-with-bot mode: undo removed (button, Ctrl+Z, spreadsheet toolbar/menu/help, take-back setting during a bot game, paired-phone call, bot-only code and text). Online rooms keep take-back. tsc, build, vitest 414 passed (1 skipped), oxlint no new warnings; checked in a local preview build
- ✅ 2. b8f7678 pushed to origin main; Vercel git deploy dpl_77zuxLB75iaBBbryeXxGWbh2b7JN READY, https://caro-app-tau.vercel.app (bundle index-Cl9a7xhd.js). Live check as guest: bot replied, no take-back button, Ctrl+Z does nothing; a private room still shows Take back. No migrations or env changes

## 2026-12-11 — 0-Elo games vs Thích Đếm Tiến
- ✅ 1. Use Supabase MCP to give the 0-Elo (unrated) games real Elo, same math: 6 `pair_gain_cap` games (Trẻ người Nonstop beat Thích Đếm Tiền; 1 on 12-09, 5 on 12-11) re-rated by replaying the pair's games in order (K=32, no double-down): +14/+10/+10/+10/+10/+9. Users: Trẻ người Nonstop 1241→1304, W 26, streak 3; Thích Đếm Tiền 1181→1118, L 21, streak −3. Applied to live Supabase (data only, no migration). Clipped +8 game (3vk1ylz3oex9d25w) left as is. Cap rule itself unchanged, so new games will be capped again
- ✅ 2. Rename Thích Đếm Tiền → Thích Giai Múi: gomoku_users.display_name, all 30 match rows + 30 claims, 1 practice row, auth full_name. Login username `thichdemtien` kept. Applied to live Supabase; verified 0 rows left with the old name

## 2026-12-04 — commit, push, deploy (reactions follow-up)
- ✅ 1. Commit and push: 29d2ed6 (with dbfb643, 10d2387) pushed to origin main on voanhduy1710/Caro-app using the voanhduy1710 gh account (cntt-atino has no access)
- ✅ 2. Deploy to Vercel: deploy_vercel.ps1 READY, aliased https://caro-app-tau.vercel.app; live bundle index-ChwN0q3R.js has the new reaction code

## 2026-12-04 — reactions follow-up
- ✅ 1. Allow multiple reactions (per person, per message): each person can give several kinds; picking a kind again takes only that one back (CHAT_REACT now carries on/off; old single-reaction data still read). Engine test added, vitest 414 passed, tsc/build OK; browser-checked (guest gave Love + Party + Thumbs up, host saw all). Committed 29d2ed6, pushed, deployed
- ✅ 2. React button always the thumbs-up icon: no longer swaps to your own gif (that caused the doubled gif next to the chip); kinds you gave are ringed in the bar. Browser-checked. Committed 29d2ed6, pushed, deployed

## 2026-12-04 — commit, push, deploy
- ✅ 1. Commit and push all changes, including dist (un-ignore it): committed dbfb643 on main (dist un-ignored, 249 dist files added; build + vitest 413 passed). First push failed (403 as cntt-atino); pushed later with the voanhduy1710 account
- ✅ 2. Deploy to Vercel with deploy_vercel.ps1: deployed, READY at https://caro-app-tau.vercel.app (dpl_HHMqzLxS7XdPfPMves3ifhjvjfPW)

## 2026-12-04 — reaction gifs + Orca check
- ✅ 1. Use gifs 8 10 17 20 24 35 42 59 as the reactions: bar now has these 8 (Love struck, Tongue out, Worried, Crying, Rolling on the floor, Rolling eyes, Party, Thumbs up); one click on the thumb still = Thumbs up (59); bar slightly smaller and kept inside narrow chat columns. vitest 413 passed, tsc/build OK. Not committed yet
- ✅ 2. Check the Orca style works: browser-checked in Orca dark, private game room host↔guest: 8-gif bar opens and stays inside the chat panel, reaction relayed (guest saw "Party: Guest 2298"); host on Lobby got red dot + count on the room tab in titlebar and sidebar, and the favicon dot. Not tried: Orca light, phone layout

## 2026-12-04 — unread dot + message reactions
- ✅ 1. Red dot in the tab when there are unseen messages (main mode and Just Chatting): browser-tab favicon gets a red dot for peer chat lines that arrived while the tab was hidden/unfocused (or, in Orca, on another surface); clears on return; off under the sheet disguise. Orca titlebar/sidebar/mobile session tab also shows a red dot next to the unread count. Browser-checked (Just Chatting, Default style). Not committed yet
- ✅ 2. React to messages like Zalo, using the existing emote gifs: thumb button on bubble corner (click = like, hover/tap = bar of like/love/haha/wow/sad/angry = 59/8/21/13/20/14.gif); chip with top 3 + count, names on hover; one reaction per member, click again to remove. New CHAT_REACT intent/host message, host keeps it on the backlog for late joiners; game rooms + Just Chatting, both styles (not in bot practice or sheet comments). 4 new engine tests, vitest 413 passed, tsc/build OK, browser-checked host↔guest. Not committed yet

## 2026-11-26 — was test account @zzverify_ui_1126 deleted?
- ✅ 1. Check prod for @zzverify_ui_1126 and other zzverify/test leftovers; delete if left: already deleted by the security-apply run (uid c1224416…, browser-check account; its cleanup removed seats, gomoku_users and auth user). Checked on prod by SQL: 0 rows in auth.users, auth.identities, gomoku_users, gomoku_matches, gomoku_practice_matches, gomoku_game_seats, gomoku_match_claims, storage.objects; no zzverify* anywhere; remaining 5 auth users are all real (created 2026-09-16 to 11-17); counts 5 users / 94 matches / 346 seats as before. Nothing deleted now, no real ratings touched

## 2026-11-26 — apply Supabase security changes to production
- ✅ 1. Check which migrations prod has; apply only missing 20261118000100-400: prod had everything up to pair_channel_rls, none of the 4; applied all 4 (one transaction each, recorded in schema_migrations). Applied to Supabase. ⚠️ Old drift left as is: prod records practice_matches as 20261016080327 and pair_channel_rls as 20261111033153 while the files are 20261016090000 / 20261111000000, so `supabase db push` would wrongly list those two as pending; do not db push until the files are renamed
- ✅ 2. Dry-run first; note current state for rollback: all 4 migrations + 10 role tests run in one transaction forced to roll back on prod (all passed, nothing left behind). Before-state of grants/policies/constraints/functions saved; rollback SQL is in each migration header; old edge function bundles (seat-ticket v2, submit-match v7) downloaded; code rollback = deploy the functions from 5d621ea
- ✅ 3. Verify hide-emails does not break sign-in / profile save: client upserts use ignoreDuplicates (INSERT ... ON CONFLICT DO NOTHING) and INSERT on email stays granted, so no client change needed; checked in dry-run, by API and in the browser (signup upsert 201, profile PATCH 200)
- ✅ 4. Apply migrations, deploy edge functions: seat-ticket v3 + submit-match v8 deployed (verify_jwt off as before; only built-in secrets needed)
- ✅ 5. Verify on prod: API e2e with 2 throwaway accounts (sign-up/in, email hidden from anon (401), profile save, bad photo_url refused, email update refused, seat tickets + seat_mismatch, game_too_short 422, claim pending, loser submit recorded ±16, duplicate); browser: sign-up + sign-in, profile save, Just Chatting room join (2/8) + message host↔guest, /api/turn 200 (signed-in + guest); function logs show only the test calls, no errors. All test accounts and rows deleted (5 users / 94 matches / 346 seats as before). Not tried: a real two-browser rated game, seat_taken with a third account
- ✅ 6. Commit without attribution, push to main, remove worktree

## 2026-11-25 — merge chore/review-fixes-orca-style into main
- ✅ 1. Merge branch `chore/review-fixes-orca-style` into main (real merge, keep PR #1): PR #2 merged as 49314dd (merge 20d91d5), pushed to origin; Vercel prod auto-deploy Ready, league-of-caro.vercel.app serves it; only conflict `Task list.md` (both lists kept, newest first); PR #1 chat-room fix kept; vitest 409 passed, lint 0 errors, build OK. Client works with the unapplied migrations/edge functions (old responses handled, no new columns read). ⚠️ Supabase migrations 20261118000100-400 + edge functions seat-ticket/submit-match still NOT applied/deployed; security fixes not live server-side until then

## 2026-11-25 — Just Chatting idle kick
- ✅ 1. Remove the "away too long" idle kick from Just Chatting: chat rooms no longer flag a stale resume as "seat given up" (engine + client); game rooms unchanged; 5-hour disconnect cleanup kept. Tests 329 passed, lint/build ok. PR open, not merged / not deployed

## 2026-11-18 — delete review, commit, push, deploy
- ✅ 1. Delete the code review: `CODE_REVIEW.md` removed, references fixed
- ✅ 2. Commit and push everything: branch `chore/review-fixes-orca-style` (d38a0b2, f9ef772, 13362d3) pushed to origin; tsc clean, vitest 407 passed; not merged to main
- ✅ 3. Deploy to Vercel with `deploy_vercel.ps1`: deployed, READY at https://caro-app-tau.vercel.app (dpl_F2i1QGbzXASxGgk6VbghRyG5cvv1). ⚠️ Supabase migrations + edge functions still NOT applied

## 2026-11-18 — Orca as an app style, not a board
- ✅ 1. Remove the Orca board option: gone from the board list; PR 5's code grid now shows only inside the Orca style (in place of graph paper). tsc clean, vitest 402 passed; not committed
- ✅ 2. Add a Style section in Settings: Default / Orca (`src/features/theme/uiStyle.ts`, stamped before first paint). Not committed
- ✅ 3. Orca style = UI exactly like PR 5 (shell, sidebar, titlebar, mobile, every restyled screen), without PR's multi-room tabs; Default (today's look) stays the default for new visitors
- ✅ Opus 5.5 subagent (orca A, shell) — scoped Orca CSS (`src/styles/orca/`) + Geist, primitives + cn, shared useUiTheme (Orca dark default), Orca shell (titlebar tabs, Orca|GGS pill, sidebar, mobile bars, right-pane slot), lobby `*.orca.tsx`, AppView switches layout without remounting the Board (browser-checked); Leaderboard/History/Settings tabs still open today's modals (phase C); tsc clean, vitest 407 passed, oxlint no new warnings, build OK; not committed
- ✅ Opus 5.5 subagent (orca B, match) — PR 5 match stage in Orca (248px match sidebar, chat column, phone strips + 80dvh chat sheet), seat cards, action rail, chat, board overlays/code-grid cells, coin/RPS dialogs, Sheets "Orca IDE" return (Orca only); Board never remounts (browser-checked 1440/390/320, light+dark, GGS, Ctrl+Q, 1v1v1); tsc/vitest 407/oxlint/build clean; online-room chat + minigames not tried in a browser; not committed
- ⚠️ Opus 5.5 subagent (orca C, rooms + dialogs) — Orca looks for waiting room, roster, chat room, room prompts, tease toast, sign-in, profile (today's password form), opponent, history/leaderboard/rank guide/settings (dialogs + embedded workspace pages), pairing; Default unchanged; tsc clean, vitest 407 passed, oxlint no new warnings, build OK; browser-checked Orca dark/light desktop+phone and Default; ⚠️ pair-mobile/QR/remote phone not tried (need sign-in); not committed
- ✅ Claude (main) — all 3 phases in; own checks: tsc clean, vitest 407 passed, build OK, no new lint warnings; browser /bot Orca 1440 dark: stones survive Orca↔GGS↔Orca, no console errors; fixed board losing its centre after switching to Spreadsheet and back (both styles). Not tried by me: coin toss / RPS in a two-browser Orca room, pairing screens (need sign-in). Not committed

## 2026-11-18 — new values for `.env` + `.mcp.json`
- ⚠️ 1. Update `.env` + `.mcp.json`, links for new values: Supabase URL + anon key checked against live project, already current (no change). Vercel token, Cloudflare TURN token, Supabase access token, Stitch key must be made by owner in their dashboards (links given)
- ✅ 2. Owner deleted all old keys → remove Stitch MCP from `.mcp.json`: done, JSON valid, servers left: supabase-mcp-server, vercel. File gitignored, nothing to commit

## 2026-11-18 — fix the open review items
- ✅ 8. Owner rotated the leaked keys: every token in `.env` / `.mcp.json` now differs from the leaked copy (checked by comparison, values not shown); Supabase URL + anon key unchanged (public by design)
- ✅ 2. `gomoku_users` emails readable with the anon key → fix: migration `20261118000100` (column grants). File only, NOT applied to Supabase
- ✅ 3. submit-match Elo farming: points 1–4 implemented (both tickets on every rated row, first-writer tickets, 10 games/day per pair, +60 Elo/day per opponent, min 9 moves / 20 s with both reports compared); sign-up gate rejected. Migration `20261118000400` + `submit-match` NOT applied / deployed; client sends moveCount + durationMs; not committed
- ✅ 4. Fix the six medium security items, room takeover by uid, and the 17 open bugs (incl. "3/2 players"): all fixed, see the round-2 commit. Migrations + edge functions are files only (NOT applied / deployed); vitest 402 passed; not committed
- ✅ 5. Explain the `.env` + `.mcp.json` in pushed history point (answered in chat)
- ⚠️ 6. Delete `.env` + `.mcp.json` from git history: origin (voanhduy1710) already holds no ref with them (redesign branch gone, no tags/PRs). Local `backup-remote-sept18` + old `redesign/antigravity-ui` rewritten without the two files (59 / 53 commits kept), stale cnttatino ref dropped. ❌ `cnttatino-spec/Caro-app` not reachable from either gh account (private) — owner must delete the `redesign/antigravity-ui` branch there. Nothing pushed
- ✅ 7. Say which keys are in the old `.env` / `.mcp.json` and whether they are still live (names only, answered in chat)
- ✅ Claude (main) — subagents done; client wired (rated body moveCount/durationMs, new result codes, TURN auth header + TTL); browser-checked keyboard play, dialog focus, Back button on /bot
- ⚠️ Opus 5.5 subagent (backend) — emails hidden (column grants), profile CHECKs + update grant, seat-ticket first-writer-wins, submit-match: names from DB, both tickets for every rated insert, min 9 moves/20 s, 10 games + 60 Elo per pair/day (also in finaliser), api/turn session/origin check + TTL 1 h/30 min + rate limit, .env out of uploads; 4 migrations 20261118000100-400; tsc clean, vitest 400 passed; needs client wiring (moveCount/durationMs, turn Bearer + refetch, new codes); files only: NOT applied to Supabase, NOT deployed, not committed
- ✅ Opus 5.5 subagent (room2) — items 1–9 done and verified (token-only reclaim, 60 s viewer grace + absent viewers yield their place, malformed kick removes member and token, duplicate chat ids rejected + id in REJECTED, full-state timestamp for countdowns/hostNow, T in 3-player score key, restored room keeps isPublic/mode, lobby {n}/{total}); item 10 (react purity) skipped as not clean; tsc clean, oxlint no new warnings; not committed; vitest 371 passed
- ✅ Opus 5.5 subagent (app) — practice sync re-runs, rated queue per uid, history modal uid/stale-safe, no fake Blitz timer, Back guard removed on exit, keyboard cell moves (focus-visible, not LMAO), dialog focus trap in useModalChrome + lightbox + emote picker, scripts on service-role key (clear_data --yes + project), inspect_gomoku.js git rm; tsc/oxlint/build clean; not committed; vitest 376 passed

## 2026-11-17 — code review + clean-up; Orca style from PR 5
- ✅ 1. Thorough code review of the project (read task list + commit history first): report was in `CODE_REVIEW.md` (deleted 2026-11-18). Not committed
- ✅ 2. Clean up dead code: 5 files, 8 assets, 2 deps, ~45 dead / over-exported symbols, unused CSS + i18n keys. knip now lists only entry points. Not committed
- ✅ 3. Refactoring points; unify constants: theme lists, `src/shared/constants.ts`, piece colours, room TTLs / limits unified. ⚠️ big file splits (Board, AppView, AuthContextProvider, OnlineRoomView) only listed in the review, not done
- ✅ 4. Some UI clean-up: board centring, minigame / error text in i18n (EN + VI), accessibility one-liners, unused CSS. Checked in a browser on `/bot` only
- ✅ 5. PR 5 NOT merged. Orca style added as a new board theme (Laser grid kept). Checked in a browser, light + dark. Not committed
- ✅ Bugs fixed on the way : 7 room engine bugs with 19 new tests, bot stone after game over, AI worker crash hang, chat IME send, auth listener deadlock risk (⚠️ not tried with a real sign-in). tsc clean, vitest 346 passed, build OK
- ⚠️ Open, need owner decision : 10 security items (secrets in pushed history, emails readable by anon key, Elo farming via submit-match …) and 16 bugs. Nothing changed for these
- ✅ Opus subagent (room) — all 13 room/webrtc items done (seat T, hidden RPS pick, opening reset, coin caller, 3p rematch, rejoin name, 3p lobby, 5h TTLs, board sizes/limits, signed/isRecord, tick/ping consts, claim/discard helpers, dead v1 keys + rematch.expiresAt); 19 tests added; tsc clean; lobby "{n}/2 players" text left for main; not committed; vitest 346 passed

## 2026-11-13 — push to GitHub, pull PR 5
- ⚠️ 1. Push project to GH: `main` already equals `origin/main` (voanhduy1710/Caro-app), nothing to push. Local-only branches (feat/mobile-pairing, feat/mobile-pairing-core, pr-3, pr-4) and untracked AGENTS.md / CLAUDE.md / Task list.md not pushed; waiting for user
- ❌ 2. Pull PR https://github.com/cnttatino-spec/Caro-app/pull/5 to local: blocked, repo "not found" for both gh accounts (voanhduy1710, cntt-atino). Not pulled

Rebuilt on 2026-11-11 from git history (all branches) plus Claude and Codex chat history for this repo. Dates are local
time (UTC+7). Before 2026-10-03 there is no chat history, so those entries list commits only.

## 2026-11-11 — mobile pairing (QR remote for a game)
- ✅ 1. Design + plan: phone scans a QR shown during a game, then plays as the same player in that same game. Pairing only works when the account, the QR and the game all match. Covers bot, practice and online rooms, chat synced too. Built as a web app + PWA, no APK. Docs: `docs/superpowers/specs/2026-11-11-mobile-pairing-design.md` and `docs/superpowers/plans/2026-11-11-mobile-pairing.md` (both untracked in the main checkout; committed as e233e6b)
- ✅ 2. Write 2 Sonnet tasks to an md file for ChatGPT / Codex: `PAIRING_HANDOFF_TASKS.md` (untracked)
- ✅ 3. Task 1 pair link codec (c836376) + Task 2 host session secret rotation (f1aec5c), done by Codex on `feat/mobile-pairing-core`; reviewed and merged into `feat/mobile-pairing` (a0e8641)
- ✅ 4. Tasks 3–5: pair protocol, realtime channel + RLS migration (79b92bd), RoomApi snapshot / remote proxy (107267f), practice mirror (bd10f0f)
- ✅ 5. Task 8: PWA manifest + icons (671ba70)
- ⚠️ 6. Task 6, desktop pair-mobile modal + host sync (ca24ddb), and Task 7, phone scanner + mirrored remote game (355a671): committed on `feat/mobile-pairing` but not listed as reviewed in `.tasks/mobile-pairing.md` yet
- ❌ 7. Task 9: end-to-end test, apply the pairing migration to a Supabase branch. Not done
- ❌ 8. Merge `feat/mobile-pairing` to main / deploy: not done (not asked yet)

## 2026-11-11 — task list rule
- ✅ 1. Add the DNTT-Atino style task list rule to this project: `CLAUDE.md` (Task list section + git / deploy rules) and `AGENTS.md` (Codex points to it). Not committed
- ✅ 2. Build this `Task list.md` from commit + Claude + Codex history

## 2026-11-10 — spreadsheet border; Just chatting = game chat
- ✅ 1. Spreadsheet board: black border on the board edge, then changed to 1px; normal cells outside the border fixed (c03ba14)
- ✅ 2. Supabase check: joy00 vs bot history (30 matches, all losses). Info only
- ✅ 3. Just chatting uses the same chat as gameplay (reply, sound, buzz, emoji, Seen), with the code fully shared through `useGameChat` (24a3183). Marked done by owner 2026-11-11

## 2026-11-09 — sheet chat fixes; bot hint
- ✅ 1. Sheet board chat auto-scrolls to the bottom like the normal chat (4fac46b)
- ✅ 2. Reply button moved outside the bubble and shown on hover, rectangular shape, rounded corners back to original size; profile picture reverted to the letter circle (4fac46b)
- ✅ 3. Bot hint button for `smurf_account` only: suggests a move with a yellow border that goes away after any move, using the same engine as the practice bot (915b40a)
- ✅ 4. Change the hint icon from lightbulb to robot (marked done by owner 2026-11-11; code at `GameActionRail.tsx:163` still showed `Lightbulb` then)
- ✅ 5. "Nothing happens when I click" the hint button (marked done by owner 2026-11-11)

## 2026-11-04
- ✅ 1. Vietnamese README `READMEVN.md` (0ae162a)

## 2026-11-03 — 1v1v1 pings + forced defense (Codex)
- ✅ 1. Ctrl+right-click puts a ping (red !) that every player sees, with a wave animation repeating every 7s until a stone covers it or it is cleared. One ping per player at a time. Right-click on it clears it; "Clear simulations" clears it too (bbdc188)
- ✅ 2. Forced defense rule in 1v1v1 (4 in a row wins): X X · X / X · X X → must block the gap; · X X X · → must block an end. Forced cells get a yellow border (bbdc188)
- ✅ 3. Ping colour matches the player's stone colour (3acefb6). Pushed and deployed to Vercel
- ✅ 4. Ping sound `public/ping-sound.mp3` with a 5s cooldown (7b0e197). Pushed and deployed
- ✅ 5. Push to `cnttatino-spec/Caro-app` (remote `cnttatino` added, 7b0e197)
- ✅ 6. 1v1v1 takebacks follow the settings; one opponent's approval is enough (5019ac7). Pushed to both remotes, deployed, 173 tests
- ✅ 7. Rule from the user: from now on, push only when asked

## 2026-10-27 / 28 — /bot page
- ✅ 1. Play vs Bot gets its own `/bot` route + "Let bot play first" button under the bot avatar (fe36a8c, committed 10-28)

## 2026-10-26 — Supabase checks
- ✅ 1. Joy00 / Yugi Muto vs bot results. Info only

## 2026-10-22 — questions only
- ✅ 1. Q&A: P2P chat is not saved; Supabase Realtime as a socket server; Telegram / Zalo / Lark bot options; cost of saving every message. No code

## 2026-10-21 — chat Seen, Just chatting, language
- ✅ 1. Seen / not seen on chat messages, between players at the table only (f260f78)
- ✅ 2. Public rooms empty state: plain text "Currently no rooms exist" instead of the create buttons (f260f78)
- ✅ 3. Settings → Vietnamese / English language switch (f260f78)
- ✅ 4. Play-the-bot box: smaller image + "Just chatting" button, which opens a chat-only room (f260f78)
- ✅ 5. Chat UI changed to the pasted format (f260f78)
- ✅ 6. Merge everything to main and push (fast-forward to f260f78, 125 tests)

## 2026-10-19 / 21 — bot vs crossing-twos setup
- ✅ 1. "Bot is weak against the 2+2 setup": tested over 12 games and it already blocks the key corner, so no code change. Marked done by owner 2026-11-11
- ✅ 2. Supabase: is there vs-bot data besides monsieurfish? Add 25 losses for joy00 within the last 2 hours (done, live DB)

## 2026-10-16 — bot fixes, Elo min 1, bot history in Supabase
- ✅ 1. Bot stops playing after the user loses 7 times: fixed by resetting `isAiThinking` on undo (0e7e9cd)
- ✅ 2. Bot thought bubbles after a game ("I'll win next time" / "EZ" …), shown as 4 bubbles (83db53f)
- ✅ 3. Old rank-badge test in LeaderboardModal updated for 12 ranks, 110/110 tests
- ✅ 4. Elo change is at least 1 (0df5c42). Migration applied + `submit-match` v7 deployed via the Supabase MCP
- ✅ 5. Store vs-bot history in Supabase + sync old local history on site open (1c6e67e). Migration applied to live. Checked for monsieurfish / joy

## 2026-10-15 — board size + bot strength
- ✅ 1. Questions on 19x19 / 22x22 / 30x30 for the bot. Answered
- ✅ 2. Bot board to 19x19 (47998ff)
- ✅ 3. Bot does not block the square / strong-point setups: VCT search added (47998ff)
- ✅ 4. Avatar overflows the player panel (47998ff, MatchHeader). Not checked in a browser

## 2026-10-13 — rejoin, move numbers, loss streak
- ✅ 1. Unlimited rejoins after leaving a seat (35edc98)
- ✅ 2. Move-order numbers on simulated moves, as a plain superscript number (9cb5723)
- ✅ 3. "What's my winning move as X". Answered
- ✅ 4. Loss streak with `public/lose.gif`, moved slightly lower (7d4850f). Migration + `submit-match` v6 deployed, backfilled

## 2026-10-12 — new ranks
- ✅ 1. Plastic + Cardboard ranks below Stone, linked to badges, GPT image prompt given (0a129ff, ad35490). Pushed to `voanhduy1710/Caro-app`

## 2026-10-03 — strong bot
- ✅ 1. Stronger but light bot, frontend only: VCF solver + iterative deepening, zobrist board, shape table, 15x15 bot board (1fce67a … 81b5c3a). Pushed to main
- ✅ 2. Double down side bet with a 5-move expiry (3fe5f3f, 6e7b406, be05ef2); host session backup recovery (fa08bf7)

## 2026-09-10 → 2026-10-07 — commits only (no chat history)
- ✅ 09-10 / 11: Antigravity / arcade redesign, match screen rebuild, settings dialog, avatars from Riot Data Dragon, auth + submit-match security fixes, privacy fix (no emails), room engine v2 + headless room tests, rated-result resend
- ✅ 09-16 / 18: Supabase avatar bucket, LMAO corner mode, 1v1v1 three-player mode, chat sounds / GIFs, algebraic coords, coin flip / RPS turn decider
- ✅ 09-19 / 23: secrets out of git, modular refactor, 4-in-a-row for 3 players, Supabase Auth, README, disconnect-win claim + reconnect fixes, Vercel env sync
- ✅ 09-24 / 10-02: per-player clocks, bell, ranks, Cloudflare TURN relay, ELO rank badges, logo v2, host kick, chat replies, rank guide
- ✅ 10-05 / 07: casual / ranked rooms, move count, rematch + ghost-move fixes, Yahoo emoticons, Google Sheets boss-key disguise with comments, Ctrl+Q, buzz
