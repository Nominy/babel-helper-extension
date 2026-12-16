# Contracts — Babel Workflow Helper

User-facing rules this repo guarantees. Every rule names the tests that guard it; those tests are named `contract <ID>: …` and fail if the rule breaks.
Changing, weakening or deleting a rule or its contract tests needs the user's explicit approval in the conversation (see AGENTS.md).

## C-ESC-1 — Escape always pauses and returns the caret
While audio plays, Escape always pauses. The caret returns to the ghost cursor; between segments (no ghost) to the end of the segment where speech stopped, or before the first segment to the start of the next one; while lanes remount (nothing to return to) the caret stays where it is and no other row is focused.
Why: Helper 1.0.310 made a narrow fix the tested behaviour and Escape stopped pausing between segments; restored in 1.0.319 (26b624c).
Guarded by:
- `tests/ghost-cursor-lifetime.test.mjs` — `contract C-ESC-1: Escape waits for pause and restores the captured ghost after pause removes it`
- `tests/ghost-cursor-lifetime.test.mjs` — `contract C-ESC-1: Escape without a rendered ghost restores the playback segment, not a stale first-row blur`
- `tests/ghost-cursor-lifetime.test.mjs` — `contract C-ESC-1: Escape between segments pauses and returns to the end of the segment where speech stopped`
- `tests/ghost-cursor-lifetime.test.mjs` — `contract C-ESC-1: Escape before the first segment pauses and returns to the start of the next one`
- `tests/ghost-cursor-lifetime.test.mjs` — `contract C-ESC-1: Escape during the selected speaker remount pauses without focusing another row`

## C-ESC-2 — Rewinding forgets the old Escape position
After seeking back before the first segment, Escape does not jump the caret back to the position from before the seek.
Why: c255475 (Escape restored the caret to the pre-seek position).
Guarded by:
- `tests/ghost-cursor-lifetime.test.mjs` — `contract C-ESC-2: rewinding before every segment retires the pre-seek ghost target instead of restoring it on Escape`

## C-SCROLL-1 — Playback follows the spoken line in oversized segments
When a segment is taller than its transcript pane, playback follows the spoken line using word timing when available and segment progress otherwise. Reflow does not suspend follow. Manual scrolling suspends it in that pane until playback restarts. Escape leaves a restored caret in place if it is already visible in the followed segment.
Guarded by:
- `tests/row-progress-scroll.test.mjs` — `contract C-SCROLL-1: word timestamps place the spoken line; the annotation timestamps spread it without them`
- `tests/row-progress-scroll.test.mjs` — `contract C-SCROLL-1: reflow keeps following; manual scrolling yields until playback restarts`
- `tests/row-progress-scroll.test.mjs` — `contract C-SCROLL-1: restoring a visible caret after playback keeps the position playback computed`

## C-TEXT-1 — Annotation text may be a string, a number or missing; numbers read as their digits
Everywhere Helper reads segment text (Classic editor, find and replace, merge, reset to earlier version, linter, transcript replacement, timestamps, startup checks), Babel's `content: 11` reads as "11" and missing or non-text content reads as "".
Why: Babel started delivering digit-only segment text as JSON numbers; fixed in Helper 1.0.318 (1cac7f2).
Guarded by:
- `tests/classic-input-geometry.test.mjs` — `contract C-TEXT-1: Classic row whose Babel content is the number 11 reads "11" and flush writes nothing`
- `tests/compat-editor-probes.test.mjs` — `contract C-TEXT-1: find and replace: a segment whose content is the number 11 reads as text`
- `tests/compat-editor-probes.test.mjs` — `contract C-TEXT-1: reset to earlier version: numeric segment content in the current task and baseline passes`
- `tests/compat-review-probes.test.mjs` — `contract C-TEXT-1: linter state reads Babel’s numeric segment content as text`
- `tests/l0-transcript-replacement.test.mjs` — `contract C-TEXT-1: numeric Babel segment content reads as its digit text and replacement proceeds`
- `tests/l0-transcript-replacement.test.mjs` — `contract C-TEXT-1: non-string non-numeric bridge text reads as empty text instead of an invalid snapshot`
- `tests/linter-rules.test.mjs` — `contract C-TEXT-1: native review hooks read Babel’s numeric segment content as text, only under content`
- `tests/native-baseline-reset.test.mjs` — `contract C-TEXT-1: current numeric content 11 is a valid committed source and is not pending`
- `tests/native-baseline-reset.test.mjs` — `contract C-TEXT-1: baseline numeric content 11 is accepted and its region label 11 verifies`
- `tests/native-find-replace.test.mjs` — `contract C-TEXT-1: numeric content 11 is read as text 11, replaced, and recovered to the number`
- `tests/native-merge-policy.test.mjs` — `contract C-TEXT-1: menu merge request treats numeric content 11 as unchanged text 11`
- `tests/page-timestamp-playback-services.test.mjs` — `contract C-TEXT-1: numeric native content snapshots as digit text, yields to a pending draft, and splits without staleness`

## C-STARTUP-1 — A failing startup check is shown to the user
When a startup check fails, the check screen stays open and says why and what is lost, checks for a Helper update once and offers update guidance.
Why: Babel's numeric content change (1.0.318) was caught by the startup check; the user must always see such failures.
Guarded by:
- `tests/startup-gate.test.mjs` — `contract C-STARTUP-1: failures explain why and what is lost, check for updates once, and offer update guidance`

## C-STARTUP-2 — The startup check never locks the user out
Continue is always available and closes only the current editor entry; every new editor entry is checked again.
Why: 8ab1c66 / cc7105c (re-check every editor entry).
Guarded by:
- `tests/startup-gate.test.mjs` — `contract C-STARTUP-2: continue is always available and closes this entry only; every editor entry is checked again`

## C-STARTUP-3 — Missing Gold is reported, not waited on forever
Without Gold Drafting, the timestamp and denoising checks fail once the page has finished loading instead of waiting.
Why: cc7105c (startup check fails at once without Gold).
Guarded by:
- `tests/startup-gate.test.mjs` — `contract C-STARTUP-3: missing Gold Drafting fails timestamps and denoising only once the page has finished loading`

## C-DIAG-1 — Failed startup checks are reported anonymously
When a startup check finishes with failures (or the user continues past them) and Options → **Send anonymous check failures (no task data)** is on (default), Helper's background sends one report per Helper version and failing set per 24 hours to `https://reviewgen.ovh/api/helper/diagnostics`: schema, Helper and Gold versions, browser major version, and per check its internal id, status and machine reason code only — never task ids, URLs, text, audio, names or user ids. A failed send is not retried within the window; with the setting off nothing is sent.
Why: Babel's numeric segment content (1.0.318) was caught by the startup check but only the user saw it.
Guarded by:
- `tests/helper-diagnostics.test.mjs` — `contract C-DIAG-1: the report is built from an allow-list: versions, browser major, check id/status/reason codes only`
- `tests/helper-diagnostics.test.mjs` — `contract C-DIAG-1: one report per Helper version and failing set per 24 hours; a failed send is not retried in the window`
- `tests/helper-diagnostics.test.mjs` — `contract C-DIAG-1: tabs failing together send once, and a hung request is abandoned after the timeout`
- `tests/startup-gate.test.mjs` — `contract C-DIAG-1: a finished check with failures is reported once per entry as codes only, and never with the setting off`
- `tests/e2e/startup-check.spec.mjs` — `contract C-DIAG-1: a failed startup check is reported to the diagnostics endpoint; with the setting off nothing is sent`

## C-DIAG-2 — Helper's own errors are reported as a place in its code, never as text
With the same option on, an uncaught error or unhandled rejection thrown in one of Helper's own scripts is reported through the same route as check `helper-error` with a reason code made of the error's class, the script's name and the line and column (`typeerror-entry-l120-c9`). The error's message is never sent. Errors of Babel's scripts and of other extensions are not reported; with the option off, or when the option cannot be read, nothing is sent.
Why: 1.0.330 changed how every shortcut decides whether to act and shipped on unit tests alone; an error in the field reached nobody. A message can quote the transcript, a line number cannot.
Guarded by:
- `tests/runtime-errors.test.mjs` — `contract C-DIAG-2: an error in Helper’s own script is reported as its class and place, never its message`
- `tests/runtime-errors.test.mjs` — `contract C-DIAG-2: errors of Babel’s scripts and of other extensions are not reported, and nothing is sent with the setting off`

## C-KEYS-1 — Custom hotkeys persist
Hotkeys the user reassigns or disables stay that way after reload, and Reset restores the defaults.
Why: user-configurable shortcuts are a core Helper feature (README "Shortcuts").
Guarded by:
- `tests/shortcuts.test.mjs` — `contract C-KEYS-1: persisted overrides replace defaults, disable actions, and reset without losing legacy behavior`

## C-KEYS-2 — Speed hotkeys change speed only when meant
Speed shortcuts slow down / speed up playback. With the feature disabled or with unrelated modifiers, and while typing when the key would type a character (the default Shift+1 and Shift+2 do), keys are left to Babel and speed is unchanged. A speed shortcut the user moved to a key that types nothing (Alt+1, say) acts while typing too.
Why: speed keys must never eat typed characters. Shift with a digit or letter is a character; another combination is not, so nothing is lost by acting on it (owner's decision, 2026-11-20).
Guarded by:
- `tests/playback-speed-input.test.mjs` — `contract C-KEYS-2: speed shortcuts request opposite adjustments and consume handled keys`
- `tests/playback-speed-input.test.mjs` — `contract C-KEYS-2: typing, disabled features and unrelated modifiers leave speed and keyboard events untouched`

## C-LOOP-1 — Selection loop survives speed changes
A Helper speed change keeps the selection loop playing; a user seek or pause still stops it.
Why: e9ad12b (Babel's pitch-preserving rate change was taken for a user seek and cancelled the loop).
Guarded by:
- `tests/selection-loop-events.test.mjs` — `contract C-LOOP-1: a Helper speed command keeps the loop through the native pitch-preserving pause, same-position seek and resume`
- `tests/selection-loop-events.test.mjs` — `contract C-LOOP-1: a seek or pause outside a Helper speed command still cancels the loop`

## C-COMM-1 — Community Center news always shows
The Community Center shows the online feed when it is valid (fetched without credentials), otherwise the bundled feed; a broken bundled feed is reported, never shown as empty news.
Why: community feed fallback (293af21, a2f1b2e).
Guarded by:
- `tests/community-feed.test.mjs` — `contract C-COMM-1: the online feed wins when it arrives valid; the request carries no credentials`
- `tests/community-feed.test.mjs` — `contract C-COMM-1: offline, HTTP errors, invalid feeds and timeouts show the bundled feed`
- `tests/community-feed.test.mjs` — `contract C-COMM-1: a damaged bundled feed is reported, never shown as empty news`

## C-MODE-1 — The chosen editor mode sticks
Classic or Tiling, once chosen, survives browser/extension restarts and unrelated settings changes; if switching fails the user is told and Helper does not silently fall back to the native editor.
Public builds ship only Babel’s layout. They explain that Classic and Tiling are unavailable, remove stale editor registrations, and preserve the saved layout for builds that include the private capture.
Why: editor mode registration regressions (Classic/Split lost after restart).
Guarded by:
- `tests/editor-mode.test.mjs` — `contract C-MODE-1: the Tiling registration persists across restart without duplicate scripts or unnecessary updates`
- `tests/editor-mode.test.mjs` — `contract C-MODE-1: persistent Classic registration survives a worker restart and unrelated settings writes`
- `tests/editor-mode.test.mjs` — `contract C-MODE-1: registration failure is explicit and never substitutes native or retries`
- `tests/editor-mode.test.mjs` — `the public build discards stale layout registrations and refuses to activate unavailable layouts`

## C-TILE-1 — Diff View works in Tiling
In Tiling, Babel's comparison (Diff View) shows every added or deleted segment in its own speaker's pane. A comparison speaker that matches no current track stops the Tiling transcript with an error; it is never placed by time, position or label.
Why: Babel names comparison speakers `speaker-N`, not by recording ID; Tiling 1.0.323–1.0.324 failed with "Tiling segment has no current speaker track" on every comparison with an added or deleted segment.
Guarded by:
- `tests/tiling-layout.test.mjs` — `contract C-TILE-1: Tiling puts comparison ghosts in their speaker’s pane through Babel’s speaker number, never by time, order or display labels`
- `tests/tiling-layout.test.mjs` — `contract C-TILE-1: unknown or ambiguous comparison speakers and foreign turns are never guessed or silently discarded`

## C-REVIEW-1 — Helper works on Babel's review pages
On a review page where Babel shows "Read-only: edits are not saved", Helper's features run as on a task and its edits change Babel's local copy, which is never saved. A task Babel blocks (read-only without local edits) still rejects Helper's edits.
Why: Helper retired its whole session on every read-only page and refused edits Babel itself allows there; changed at the user's request (2026-11-19).
Guarded by:
- `tests/native-transcript.test.mjs` — `contract C-REVIEW-1: Babel’s review page (read-only with localEdits) keeps pending Slate text readable and takes Helper writes to its local copy`
- `tests/native-find-replace.test.mjs` — `contract C-REVIEW-1: Babel’s review page turns (read-only with localEdits) are replaced and recovered on the local copy; a read-only transition retires recovery`
- `tests/classic-current-contract.test.mjs` — `contract C-REVIEW-1: Classic rows refuse edits on a blocked read-only task and take them on Babel’s review page (localEdits)`

## C-PREFS-1 — Settings are never reset behind the user's back
Saving one preference after a failed settings read writes nothing rather than resetting everything to defaults; unset preferences stay unset instead of becoming minimum values.
Why: workflow preferences were overwritten with defaults/minimums.
Guarded by:
- `tests/workflow-defaults.test.mjs` — `contract C-PREFS-1: an update after a failed read writes nothing instead of replacing the record with defaults`
- `tests/workflow-defaults.test.mjs` — `contract C-PREFS-1: unset workflow preferences survive normalization and storage round trips without becoming minimum values`

## C-ZOOM-1 — Remember zoom keeps the latest zoom
With Remember zoom on, the waveform zoom is restored and saved against the latest stored value, including another tab's save.
Why: zoom persistence lost saves made in other tabs.
Guarded by:
- `tests/zoom-persistence.test.mjs` — `contract C-ZOOM-1: Remember zoom applies and saves against the record as stored now, including another tab’s save`

## C-IMPROV-1 — Emotion improv tasks follow their own guide
A task of Babel's emotion improv project (category `i18n-emotion`, nickname `emotion-tx-improv-<language>`, as Babel's own linter tells it) passes the startup check, and text its style guide accepts is not a Helper error: stammered phrases and sound-alike fragments, ё, and addresses written as they are. In emotion projects a converted number is written `{30} {СКАЗ: тридцать}`, and a sentence that starts with such a pair needs no capital after it. Every other project keeps the gold guide's rules.
Why: Helper 1.0.333 failed three startup checks on every emotion task and reported the improv guide's own examples as errors (2026-11-23).
Guarded by:
- `tests/babel-project.test.mjs` — `contract C-IMPROV-1: a project is improv or emotion exactly when Babel’s own linter configuration says so`
- `tests/linter-bridge.test.mjs` — `contract C-IMPROV-1: improv tasks accept raw stammers, ё and addresses without autofixing them`
- `tests/linter-bridge.test.mjs` — `contract C-IMPROV-1: a sentence that starts with {written} {СКАЗ: spoken} needs no capital after it`
- `tests/selected-number-to-skaz.test.mjs` — `contract C-IMPROV-1: the paired form puts the written text in braces of its own`
- `tests/e2e/improv-project.spec.mjs` — `contract C-IMPROV-1: an improv task passes the startup check, and text its guide accepts gets no Helper error`
- `tests/e2e/improv-project.spec.mjs` — `contract C-IMPROV-1: on an improv task a converted number is written as {written} {СКАЗ: spoken}`

## C-COMMA-1 — The comma check changes only commas, in the segment it was asked for, and Undo takes it back
With **Fix commas (AI)** on, the comma shortcut (Alt+Z) in an editable segment hands that segment's text, and nothing else, to Gold Drafting's AI broker, which sends it on the person's own OpenRouter key; nothing is sent before the shortcut, and nothing at all without a key saved in Gold Drafting. Helper writes the answer only when it differs from the sent text in commas alone (a comma between two digits is not one), and only into the same segment of the same task with its text unchanged since; the write is one step of Babel's own Undo. A refusal, a failure or an answer that changes anything else writes nothing and says so.
Why: the answer comes from a language model and is written into the transcript without a preview; Helper's own check, not the server's, decides what reaches the text. The person's key pays, by the owner's decision (2026-11-23).
Guarded by:
- `tests/punctuation.test.mjs` — `contract C-COMMA-1: an answer is accepted only when nothing but commas differs`
- `tests/e2e/comma-fix.spec.mjs` — `contract C-COMMA-1: the comma shortcut writes the corrected commas into the segment and native Undo takes them back`
- `tests/e2e/comma-fix.spec.mjs` — `contract C-COMMA-1: an answer that changes a letter leaves the segment as it was`
- `tests/e2e/comma-fix.spec.mjs` — `contract C-COMMA-1: without an OpenRouter key in Gold Drafting nothing is sent and the segment stays as it was`

## C-REVIEW-ANALYTICS-1 — Attribute L2 feedback only on a verified match
Review Analytics reads the signed-in worker’s project feedback. The bulk list’s `peerReviewActionId` refers to their L1 submission, not the L2 action. Match the detail’s completed form ID and author against L2 chunk history before displaying an attribution or grouping by reviewer. The filter, chart, submissions and L2 history use the same generated adjective–animal name for a worker across sessions. Filters and grouping use the opaque reviewer key, not the name. Analytics does not look up nicknames or expose worker IDs in its UI.
The reviewer comparison sorts by name, average, or sample size (default: largest sample first). Submissions sort by submission date, feedback date (default: newest feedback first), or reviewer name. Header clicks reverse the active sort; submission sorting applies before pagination and keeps rows without a known reviewer last when sorting by name.
Guarded by:
- `tests/review-analytics.test.mjs` — `contract C-REVIEW-ANALYTICS-1: attribution checks the form and author even when the matching L2 action is ambiguous`
- `tests/review-analytics.test.mjs` — `contract C-REVIEW-ANALYTICS-1: stable reviewer aliases do not disclose nicknames or worker IDs`

## C-WATCH-1 — The private task watcher is never in the Store package
Code under `src/private` is bundled only by a private build (`npm run build:private`, or a local development build while `.private-build` exists). A release build (`npm run build:core`) never bundles it and deletes `dist/private`; packaging refuses to run while private bundles are present. The public `manifest.json` carries none of the watcher's permissions.
Why: the task watcher is withheld from public users (2026-11-30).
Guarded by:
- `tests/task-watch.test.mjs` — `contract C-WATCH-1: packaging refuses private bundles and the public manifest asks for none of the watcher’s permissions`

## C-WATCH-2 — The task watcher alerts until seen and never looks idle when it cannot check
When Babel reports work for a watched project, the watcher raises one alert that stays on screen and repeats with sound every minute until the user clicks it, closes it, or has that project's task open. Clicking it opens the task at once, whatever else the watcher is doing. Work that goes clears its alert. A check that cannot run (no loaded dashboard tab, no answer within 25 s) or cannot be trusted (signed out, an error, an unexpected answer) is never read as "no tasks": the icon shows "!" and the log records it from the first failed check, and a notification follows on the second failed check in a row. Time in which no check ran at all is logged as a gap. Projects that are unticked, locked or at their limit are not asked about.
With a Telegram bot connected, one message is sent when tasks appear (not for a project whose task is open), when they are gone, when the "not checking" notification is raised, when checking resumes after it, and, once checking resumes, for any stretch in which nothing ran at all. A "tasks appeared" message that Telegram does not accept is sent again with each repeat of the on-screen alert until it is delivered or the work is gone; any undelivered message is shown on the watcher page.
Messages go to one person's private chat only: the chat is the user's own Telegram user ID, and group or channel IDs are refused when connecting and dropped if found in storage. The watcher only sends through the bot and never reads its updates, so a bot that already runs elsewhere is not disturbed.
Why: an alert that can be missed, or a watcher that silently stopped checking, loses tasks.
Guarded by:
- `tests/task-watch.test.mjs` — `contract C-WATCH-2: work that appears alerts once and keeps nagging until the user has seen it`
- `tests/task-watch.test.mjs` — `contract C-WATCH-2: an open task of that project needs no alert, and a project at its limit stops alerting`
- `tests/task-watch.test.mjs` — `contract C-WATCH-2: a check that cannot be trusted is never read as "no tasks"; it notifies on the second failure in a row`
- `tests/task-watch.test.mjs` — `contract C-WATCH-2: Telegram is told when tasks appear and go and when the watcher stops and resumes checking`
- `tests/task-watch.test.mjs` — `contract C-WATCH-2: Telegram alerts go to one person’s private chat, never to a group or channel`
