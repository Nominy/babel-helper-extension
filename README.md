# Babel Audio Workflow Helper

## Install and build

Requires Node.js 22.14+ and the shared platform at `../shared/babel-extension-platform`. Initialize the parent checkout with `git submodule update --init --recursive`; for a standalone checkout, clone `https://github.com/Nominy/babel-extension-platform.git` to that sibling path.

From this directory:

```sh
npm --prefix ../shared/babel-extension-platform ci
npm ci
npm run build
```

Load `babel-helper-extension/` unpacked in `chrome://extensions`. Run `npm run build` whenever you want to rebuild that same folder, then reload the extension and refresh the Babel dashboard tab. Nothing watches or rebuilds automatically.

`build` preserves the version. Use `npm run version:patch` explicitly when preparing a new release. The manifest includes the official public identity key so the unpacked Helper can connect to Gold's broker.

Public builds and GitHub release downloads use Babel’s layout only. Classic and Tiling are available in the Chrome Web Store build and in local builds with the private Classic capture installed. The build log reports which flavor it selected; restart `build:watch` if you add or remove the capture.

`npm run build:private` builds that folder with the features under `src/private` (the task watcher), which are withheld from the Store package. They are a separate service-worker bundle with its own manifest in `dist/private`, and the extension is named "… (private)" in `chrome://extensions`; right-click the Helper icon → **Task watcher** opens its page. An empty `.private-build` file in this directory (ignored by Git) makes every `npm run build` here a private build. `npm run build:core` and packaging are always public: a release build deletes `dist/private`, and `build:zip` refuses to package it.

`npm run build` emits development source maps and incrementally synchronizes the owned unpacked directory, copying changed files and deleting stale outputs. `npm run build:watch` watches bundles and editor assets but does not synchronize that directory; run `npm run sync:unpacked` after a watch rebuild before reloading it. `npm run build:core` builds release bundles without source maps and removes maps left by development builds. Packaging invokes `build:core` without updating the unpacked installation. Classic editor generation is cached by capture contents, generator source and TypeScript version; cached generated files and assets are checked against their integrity record, and byte-identical outputs are not rewritten. Generation-cache records live in `node_modules/.cache/babel-helper-build/`; removing them forces regeneration when the capture is available.

## Startup check

**Check before each task** is on by default. On a transcription task, and on a review
page edited as a local copy ("Read-only: edits are not saved"),
Babel's own loading screen stays up from the start of task loading until Babel's
task and audio, Helper's feature checks, Gold Drafting timestamps and ZipEnhancer
denoising are ready, then goes by itself; Babel stays mounted underneath and takes
no input. Under Babel's animation Helper shows the one thing loading now, a thin
bar for the whole task, and a tip with its category (Совет, История, Факт, Юмор)
that changes every 8 seconds. Waiting for denoising starts ZipEnhancer
automatically with Gold's configured processing choice; Remote processing uploads
the Original audio. **Continue now** is always available. Babel may already have
claimed the task and started its clock.

The loading screen is Babel's component, not a Helper window. Babel's editor module
imports its loader as a module with one export, a zero-prop component rendering
`div.flex.h-screen.w-full.items-center.justify-center` around the animated
`/babel-branding/animated-main-waveform.gif` (modules `93907` → `1457` in the captured
`tests/fixtures/native-factories.json`); the page component returns it while permissions, queues and the task
claim load, then renders the workbench. `src/content/native-loading-screen.ts`
(MAIN world) recognizes that module by this shape among the editor's imports,
renders the same component with a caption below it, and renders it again in a fixed
layer after the workbench while the gate holds the task, with the workbench `inert`.
The startup gate (isolated world) decides everything: it publishes
`{ holding, stage, percent, tips }` as JSON in `<html data-babel-helper-loading>`
and announces changes with `babel-helper:loading-change`
(`src/core/loading-screen.ts`); **Continue now** answers with
`babel-helper:loading-continue`. Tips are published from page start, so Babel's own
loading shows them on any editor route. The **Loading screen** startup check fails
when no editor import has that shape; the task is then not covered while it loads.
Tips are Russian lines, one each, in four categories (contract `babel-loading-tips-v1`).
The review backend serves the current set at
`https://reviewgen.ovh/community/loading-tips.json`; it is edited in Template Lab
("Loading tips"). The loading screen is up before anything can be fetched, so a page
shows the set an earlier page stored in `chrome.storage.local`
(`babel-helper:loading-tips`), or the bundled `src/community/loading-tips.json` when
nothing is stored, and never swaps sets mid-screen. When the stored set is older than
six hours the content script fetches the current one (8 s timeout, no credentials, no
user data) and stores it for the next page; offline, blocked or invalid answers leave
the stored set in place. Lines that are not one known category and one line of text
are dropped one by one (`src/core/loading-tips.ts`,
`src/content/loading-tips-source.ts`). `{action.id}` is replaced by the user's
binding; a line naming a disabled or unknown action is left out.
`node scripts/sync-community-feed.mjs` copies the feed and the built-in tips from
review-backend, their single source, into the bundled copies.

Tips are not drawn at random each time: a page opens with the lines this browser has
not shown yet, shuffled, and only then the ones it has (`orderLoadingTips`). The
loading screen (MAIN world) reports a tip once it has been up for 2.5 s in a visible
tab, by writing its text to `<html data-babel-helper-loading-tip-shown>` and
dispatching `babel-helper:loading-tip-shown`; a tip that flashed by as loading ended
stays unseen. The content script remembers it in `chrome.storage.local`
(`babel-helper:loading-tips-seen`, `{ seen: [id] }`, the id being a hash of the
category and the wording before key bindings, so an edited line is new and a rebound
key is not). When the last unseen line has been shown the round is over: only that
line stays remembered, so every line comes round again in a new order and the next
page does not open with the one just read. The order of a page is drawn once, from
what was stored when it opened; what it shows is stored at once but never reorders
it. Two Babel tabs open at the same time each write the whole record, so the later
write wins.

The feature checks always run, on every task, even with the startup check off or on
a page Babel blocks editing on (read-only without a local copy); then nothing is held
and a dialog appears only if a check fails. A review URL does not say whether the page
is blocked, so it is covered from the start, waits for timestamps and denoising only
once Babel's session shows a local copy, and is released at once when the session
shows a blocked page.
The failure dialog is Helper's own modal in an isolated shadow root and does not
depend on Babel's loader.
Each registered feature declares its checks next to its registration
(`compat` in `src/features/registry.ts`; specs in `src/core/compat/`, probes in
`src/content/compat/`). A new feature must declare checks or say why it needs none.
Checks resolve Babel's internals with the same code the features use, so after a
pass Helper shows no runtime "stopped working" messages; a failure that still slips
through is recorded for **Copy diagnostics** and shown when the next task starts.

A failed step shows what failed and what stops working. Helper then asks
Chrome for an update: an available update offers **Update Helper** (then reload the
page); otherwise the installed Helper and Gold versions are shown with guidance that
a Babel change is the likely cause. **Continue anyway** proceeds at the user's
discretion for this visit; every entry to the editor runs the check again. **Copy diagnostics** copies
versions and check results only, never transcript or audio content.
Options → **Startup check** controls holding the task and the timestamp/denoising waits.

When the check finishes with failures (or the user continues past them), Helper's background
posts an anonymous report to `https://reviewgen.ovh/api/helper/diagnostics`
(`babel-helper-diagnostics-v1`, `src/core/helper-diagnostics.ts`): Helper and Gold versions,
Chrome's major version and, per failed check, its internal id, status and machine reason code
(`gold-missing`, a thrown code such as `baseline-current-source-invalid`, else `check-failed`).
Task ids, URLs, transcript text, audio and check wording are never sent. The same failures are
sent at most once per Helper version per 24 hours, with a 5-second timeout and no retries.
The background sends from Helper's extension origin, so no extra host permission is needed;
the server answers CORS for it. Options → **Send anonymous check failures (no task data)**
(on by default) turns reporting off.

The same option and route carry Helper's own uncaught errors (`src/core/runtime-errors.ts`,
`src/content/runtime-error-reports.ts`): check `helper-error`, reason
`<error class>-<script>-l<line>-c<column>`, for example `typeerror-entry-l120-c9`. The message
is never sent. Chrome delivers an uncaught error and an unhandled rejection only to listeners
of the world it was thrown in, with the script's `chrome-extension://` URL as the file name,
and a MAIN-world listener also hears Babel's own errors (measured in Chromium 153). So the
content script listens in its world, `native-performance-entry.js` (in the manifest for every
dashboard page) listens in MAIN for all of Helper's MAIN-world scripts and hands codes over on
`<html data-babel-helper-runtime-errors>` and the `babel-helper:runtime-error` window event,
and both keep only errors whose file is the extension's. A rejection counts when its top stack
frame is Helper's. Each distinct code is reported once per page load, five per page at most,
and the background's 24-hour window applies. `dist/` is not minified, so a code is one place
in `dist/content/<script>.js` of the version that reported it: check out `v<version>`, run
`npm run build:core`, open the file at that line. Not covered: errors in scripts Helper adds
with a `<script>` tag (the linter and editor bridges); whether Chrome reveals their file name
to a page listener has not been measured.

Gold Drafting 0.3.10+ publishes its version and the current task's timestamp status
on `<html>` (`data-babel-gold-drafting-version`, `data-babel-gold-l0-timing`) and
reposts completed timing on request; older Gold versions are reported as missing.

## Community Center

On Babel's Projects page (`/projects`) Helper adds a **Babel Helper Community Center**
card next to Babel's own **Getting started** card. The card is built from that card's
classes and goes into Babel's projects list (`[data-training-target="projects-list"]`),
after Babel's own info cards; a body `MutationObserver` re-inserts it when Babel
re-renders the list. Without the list nothing is shown. Options → **Community Center
card** hides it. The code loads only on the Projects page
(`dist/content/community-center.js`, a web-accessible module like `lazy-session.js`).

The card opens a modal pop-up in its own shadow root (shared
`@nominy/babel-extension-frontend` components): Tab stays inside, Esc closes it and
focus returns to the card. Sections: **Home** (latest updates, featured video),
**Extensions** (the lineup, installed or not, Chrome Web Store link), **Health**,
**Settings**, **Guides** (Руководства), **Skills** (Навыки), **Blog**, and **Wiki & rules**
when the feed has links.

- **Feed**: `https://reviewgen.ovh/community/feed.json` (`babel-community-feed-v1`),
  fetched from the content script with a 5 s timeout; on any failure the bundled
  `src/community/feed.json` is shown, validated the same way. Invalid items are
  dropped one by one (`src/community/feed.ts`).
- **Lineup**: Helper itself; Gold Drafting from `data-babel-gold-drafting-version`/
  `-extension-id` plus a `ping`; Review Helper and Review Grader from their
  `data-babel-review-helper-*`/`data-babel-review-grader-*` attributes, Review Helper
  also with a `ping` (`chrome.runtime.sendMessage(id, { type: 'babel-review-helper:hub',
  version: 1, operation })`, sent directly from the content script).
- **Gold**: the existing `babel-gold-drafting:ai-broker` channel, one-shot messages
  `communityStatus` (servers, volunteer counts, model readiness), `settingsSchema`,
  `settingsUpdate`, `openOptions`.
- **Settings**: Helper, Gold and Review Helper share one schema shape
  (`src/community/settings-schema.ts`). Helper's own fields (layout, startup check,
  every registered feature, highlighted words, automatic denoising) are applied through
  `normalizeExtensionSettings` and saved to the same `settings` record as Options;
  secrets are never shown. **Open full settings** opens each extension's options page
  (Helper's through its background, `babel-helper:open-options`).
- **Health**: every finished startup check (and a check that could not run) is kept in
  `chrome.storage.local` under `babel-helper:community-health`
  (`{ at, reviewActionId, helperVersion, checks }`); Health shows the latest with its
  time. Feature checks need an open task, so the results are from the last task opened.
- **Guides** (`src/community/guides-view.ts`): a step-by-step Gold Drafting model setup
  (open Options, This PC, Download models, Test with sample, Save; This PC vs Remote GPU and
  the volunteer network — CTC timing, LLM-only draft text; updating models after a Gold
  update; troubleshooting WebGPU/shader-f16, GPU memory, `Invalid e2e decode record`, failed
  downloads and tests) and a Helper workflow guide. Gold's block shows its live model state
  from `communityStatus` (`models.status` includes `outdated` when an older release is
  installed; `release`, `downloadBytes`, `installedRelease`) with the next step. Helper's keys
  are the user's bindings (`{shortcut.id}` placeholders, as in quests) and each practised
  feature links to its skill. Health's Gold card (**Как настроить модели** when models are
  missing, outdated or untested), Settings and Skills open the guides.
- **Skills**: game-like quests practised on a real task with Helper's real features
  (catalog in `src/community/skills.ts`). **Начать** stores the active quest; on a task
  page a small draggable guide (`src/content/quest-guide.ts`, `src/ui/quest-guide.ts`)
  shows the step while Helper's session is attached and the startup check is closed. It
  never takes focus or listens to keys. Quests for switched-off features say so and can
  turn them on. Feed `demos` whose `feature` matches a skill appear under it as **Как это
  работает**; the others stay listed below. Whether a task tab is open comes from the
  background (`babel-helper:task-tab-open`, `chrome.tabs.query` over the dashboard host
  permission).
  - Every step reads live state (`src/community/quest-runner.ts`): focus and selection,
    playback, the task's rows (`refreshEditorSnapshot`), the page (cut preview, Hotkeys
    dialog, minimap) and, for find-and-replace, which rows the enabled rules would change.
    The instruction follows that state (Esc says what it will do now: start or pause), and a
    blocker says what has to happen first, with a one-click fix where possible
    (**Выйти из текста** for keys that type in text; **Добавить учебное правило** adds an
    enabled `word → WORD` rule, id prefix `babel-helper-quest-practice-`, removed when the
    quest ends).
  - Features emit skill events (`src/core/skill-events.ts`) only after an action
    succeeded, with the facts of any task change (`change.before` rows as they were,
    `change.created` ids), gathered only while a guide listens. `skill:noop` says why a key
    did nothing (speed limit, nothing to trim or fix, no matching rule, no ghost target for
    Esc), and the guide shows it.
  - Undo steps check the task, not keys: done when every changed row is back and no created
    row remains, by any route (Ctrl+Z, Babel's toolbar **Undo**, **Undo last run**), with
    the rows still to return shown. Ctrl+Z in a native row first undoes that row's own
    typing, so in text the guide points to the toolbar button. An extra undo that also
    reverts other rows is reported, with **Redo** as the way back. A change made in another
    task must be undone there. Destructive actions (baseline reset, delete, submit) have no
    quests.
  - Progress: `chrome.storage.local` `babel-helper:quests`
    (`{ activeQuestId, stepIndex, completed: { [questId]: isoDate }, xp, memo }`; `memo`
    keeps the active quest's facts so a reload resumes), validated against the catalog on
    every read; XP counts on the first completion only, a quest finished with a skipped
    practice step is not learned, and **Сбросить прогресс** clears it. A memo over 64 KiB
    or unreadable is stored as `{ memoLost: true }`: an undo step then can't compare the
    task, so it never completes by itself and asks the user to undo and skip the step.

## Transcript interface: Native, Classic or Tiling

Open **Babel Helper Settings → Editor → Layout** and choose **Babel (default)**
(the current Babel interface), **Classic table** (the September 5 table and
textarea layout), or **Tiling (arrange speakers)** (one pane per speaker track,
using Classic editing controls).
Wait for Settings to confirm that the mode is ready, finish or save pending work,
then refresh the dashboard yourself. A mode change never switches or reloads an
open editor. Login and project pages are unchanged. Saved or imported **Split**,
**Split (horizontal)** and **Split (vertical)** settings become Tiling.

Tiling keeps Babel's current task controller, audio, saving, validation and backend;
it is a layout of the same Classic row runtime, not a separate editor fork. It
supports any number of speaker tracks; panes are identified by Babel's native
track (processed recording) ID, never by position or label.

- Each speaker has independently scrolling rows of full-width text. A row is one line:
  the text, then the linter mark and the row actions. Babel's timestamp columns (ID,
  speaker, start, end) are not shown: Tiling passes the captured row Babel's own
  `hideTimestamps` option, so the speaker select and the time fields are not in
  Tiling (they remain in Classic and in Babel's layout). Comparison ghost rows always
  render four leading cells; the stylesheet keeps their ++/-- mark and hides the
  speaker, start and end.
- Panes have no title bar. The speaker is told by colour: each pane carries Babel's
  track colour (`colors.progress` of `trackColorsMap[trackId] ?? track.colors`) as
  `--babel-tiling-speaker`. Only its hue is used: every row that is neither hovered
  nor active is washed with 5% of `oklch(0.9 0.2 hue)`, because a plain share of the
  track colour reads grey. Under the website theme the wash sits on the themed surface
  and a row stamped with a lane slot takes that slot's colour. The **Classic editor**
  startup check fails when a pane has no colour.
- Babel's toolbar (track select, transport, undo, errors, Save, Submit) is shown in
  Babel's Diff View row above the waveform whenever Babel renders that row, which
  gives its height to the transcript. In tasks without that row it stays above the
  transcript. While Diff View is on, the toolbar is hidden; in practice and
  assessment ("Show answer") it stays, because their next step is a toolbar button.
  How (`src/content/tiling-toolbar.ts`): Babel's panel (module 23859) returns a card
  whose first child is a column of `[toolbar, transcript, …dialogs]`. The toolbar element is
  portalled into a node Helper owns (`[data-babel-tiling-toolbar]`), and that node is
  put into a slot appended to the root of Babel's Diff View row component (recognised
  by its `onToggleDiffMode`, `availableReviewActions` and `assessmentPhase` props; it
  has no hooks and is called directly) or back into the panel. The component Helper
  renders in that row's place takes Babel's props unchanged: Extended Diff View finds
  the row's fiber by those props (`native-transcription-diff.ts`). The toolbar is never
  remounted, so buttons added to it (appearance, reset, enhancement, Gold) stay. A
  panel or row of another shape is left as Babel rendered it and the **Classic
  editor** startup check reports the toolbar that did not move. The annotation diff
  row is not used.
- Default arrangement: up to three speakers side by side in one row, four in a
  2×2 grid, more in rows of ⌈√N⌉ panes.
- Every boundary between panes has a divider: drag it, or focus it and use
  **Left/Right** (side-by-side panes) or **Up/Down** (stacked panes). **Shift**
  makes arrow-key adjustments larger, **Home/End** selects the minimum/maximum
  size, and **Enter** or double-click makes all panes of that group equal.
  Dividers use a high-contrast line and turn blue on hover or keyboard focus.
- Drag the slim strip at the top of a pane onto another pane: dropping near its left, right, top or
  bottom edge docks the speaker on that side; dropping in its center swaps the two
  speakers. The drop target is highlighted while dragging; **Escape** cancels.
- The arrangement and sizes are remembered per speaker count on this
  browser/site (speakers in Babel's track order); an unreadable saved layout uses
  the default arrangement.
- Text alignment: only when exactly two panes are side by side is the left pane's
  transcript text right-aligned toward the divider. Every other arrangement, and
  solo view, keep the project's normal text alignment; text direction, timestamps
  and controls are unchanged.
- Use Babel's existing transcript track dropdown to choose one speaker for the full
  transcript area; **All Tracks** restores the arrangement and each pane's
  position. No extra visibility toolbar is added. Tiled and solo views retain
  their own scroll positions. Hidden rows and their input state remain mounted.
- **Ctrl+I** (**Rotate speakers between tiling panes**) moves every speaker one
  pane forward in arrangement order; the last speaker moves to the first pane.
  Pane sizes stay in place; each speaker retains their editor, focus, selection and
  scroll position. With two speakers this swaps them. Remap or disable it in the
  shortcut editor. Key repeats, active composition and keys inside dialogs cannot
  trigger it.
- Existing hotkeys are unchanged. The dropdown does not mute audio.
  **Alt+1 … Alt+9** (speaker workflows, Speaker 1…9; a speaker absent from the task
  does nothing) collapse/mute every other waveform and solo that speaker's
  transcript pane. Switching reveals the current ghost caret in that lane, or its
  latest preceding segment during a gap, without seeking playback or resetting to
  the first row. **Alt+Backquote** restores all lanes and all panes.
- **Right Shift+Left/Right** moves between rows of the current speaker.
  **Tab** switches the cursor only between currently visible lanes; it never changes
  which speakers are displayed. Explicit issue jumps can still reveal and scroll
  the target pane; passive playback never reveals it.
- Playback follow and manual-scroll suppression are independent per pane.
  A pending composition blocks visibility/workflow changes, docking and rotation
  until it finishes.

Editing, native Save/Undo/Redo, lint actions, autocomplete, readonly checks and
speaker colors remain shared with Classic. Comparison (Diff View) ghosts, including
deleted turns, stay in their speaker's pane. Babel's comparison names each speaker
`speaker-N` in `speakerDiffs[].processedRecordingId`, and its ghost rows carry that
key: N is the `speaker` number of a `transcriptionChunkProcessedRecordings` entry,
not a recording ID. Tiling resolves the pane through that number, never by time,
position or label; a ghost whose speaker names no current track stops the Tiling
transcript with an error. The extended diff view places its waveform marks by the
same rule (`babelComparisonTracks`): each comparison speaker resolves to a
recording, and a mark is drawn only on the lane the MAIN waveform responder names
as that recording. A lane not yet named shows no speaker's marks, and a comparison
speaker without a recording stops the extended diff with a reported failure.

## Current Babel editor

Helper targets the turn/Slate editor captured on 2026-11-25 (module `23859`), not the archived
table editor. Both `/transcription/...` and `/projects/:projectId/work` activate the
same native-state checks; a project ID never substitutes for a review-action ID.
Babel's 2026-11-25 build renumbered every webpack module, renamed default exports (`Z` → `A`),
moved to React 19 and an arrow-function/`!=` minifier target. Helper locates the editor and its
imports by structure, so only source-text contracts followed: the playback hotkeys (including the
ArrowLeft/ArrowRight seek) now register through an imported bubbling `window` keydown hook, whose
source the **Arrow keys** check reads through the render lease (`importSource`); the warning
acknowledgement callback inlines its reason choice.
The later workbench (module `7791`) stores `assertedWarningInstances` alongside
`assertedWarnings`. Helper’s startup check recognizes that native write; the bulk
shortcut still passes the explicit reason and waits for the native annotation commit.
That workbench destructures comparison-toolbar props in the function signature.
On in-page task transitions, the diff switch can appear before the new editor's
toolbar props are readable. The startup check waits on native commits for that
task instead of treating the intermediate state as a broken toolbar.
Babel redirects between the two shapes server-side with `noredirect=1` (work to
transcription on 2026-11-06; transcription to work on 2026-11-09, observed at the
daily task limit), so the URL difference alone does not establish an editor A/B test.
That editor has no consensus low-confidence words: the transcript and rows carry no
`machineWords`, `lowConfidence` or `lowConfidenceWords`, there is no `onKeepWord` /
`acknowledgeWord`, and merging no longer writes `metadata.lowConfidenceResolved`.
A row's timed words come from `useMemo(..., [content, start, end, vocabulary])`,
spread across the turn in proportion to token length. Emotion tasks add
`<<emotion>> … <</emotion>>` tags (`vocabulary.emotion`, `tagOptions.emotion`); on
those tasks the transcript stays read-only until `getTtsScriptContext` has loaded.
Transcript operations use native model callbacks and an explicit
editor control for raw text, selections and geometry; they do not create hidden
textareas or replace Slate DOM. Native Ctrl/Meta+A updates the model and browser
selection together. Accepted focus/selection operations remain authoritative until
the DOM catches up; passive selection events cannot replace them with an
initialization caret.
Arrow-key suppression runs after Slate handles caret movement, blocking only
Babel's outer seek handler.
Pointer and programmatic turn changes blur the connected native editor before
activating another turn, so its native blur handler can commit pending text before
the old Slate instance unmounts.
Native per-turn Slate history survives editor remounts independently of the global
annotation Undo stack. Helper replacements in an active Slate editor use its
genuine `withNewBatch` boundary, so Undo does not consume older typing. Missing
verified history authority rejects the replacement before changing text or selection.
The native `beforeinput` handler keeps a stable identity while invoking the latest
committed controller. Unrelated row commits therefore do not detach the focused
Slate editor's DOM mapping during input or blur.
Track bindings use the current `muted` / `onToggleMute` native props; recording IDs
remain the authority for lane-specific mute, collapse and vertical-scale commands.
The height slider sits beside the speaker-label column inside the native
`.flex.self-stretch` header. A higher `.flex.h-full` container can hold every speaker
and must not identify a slider's owner.
The 2026-11-20 editor's panel no longer takes row elements: it has no `regionRowRefs` prop
and finds the active row by `[data-annotation-id]` in its scroll container. Classic and Tiling
rows therefore hand their `<tr>` to nothing; playback follow stays Helper's scroll policy.
A turn's speaker control is Babel's Select: a `button#speaker-<annotation id>[role="combobox"]`
trigger showing the label, with no `<select>` and no recording id in the DOM. A turn's
recording comes from the annotation (`readBabelTurnIdentity`), which is how the theme stamps
the native speaker column. Babel's tooltips, toasts (`toast.error(…)`) and tRPC hooks
(`useQuery(procedure, input, options)`, `useMutation(procedure, options)`) come from imported modules.


Gold L0 segmentation replacement sends one guarded MAIN-world batch: flush pending
input once, invoke the native delete/create history commands synchronously, then
verify the final committed annotation identities and content. Each command retains
its exact history receipt, including failures, so rollback cannot undo a later user
edit or touch a different task. Returned request-ID/annotation-ID mappings retain
the request's order. Complete ID-bound edits do not scan isolated-world DOM rows.

Classic and Tiling delegate to the current native handlers; they do not require the
removed `onClearLowConfidence` callback or any confidence props. Typing and replacement
preserve annotation metadata. Split forwards the original source text to native
history, and across-gap merge retains native text joining and one-step Undo.
Row visuals do not rebuild solely because playback changes the native handlers
object; input operations still resolve the latest committed owner.

Error-categorization workbenches (`projectCategory === 'error-categorization'`)
retain Babel's entire native transcript panel even when Classic or Tiling is saved.
The category comes from the current workbench props, not its URL/name or read-only
status. That panel owns the Human/Machine `textOverrideFor` highlights used by
error labeling. The gate precedes custom transcript/scroll/input mounting and is
reevaluated with the current React context; it never changes the saved editor
preference or disables custom layouts for ordinary read-only reviews.

Real-audio error tasks use `focusSegmentId`, matched to `playerBar.props.diff.segmentId`
and the current annotation's recording ID, to focus that native panel on one segment.
Comparison wrappers must preserve `playerBar.props.diff` at the workbench boundary;
the pending preview uses ten words per side. Once Gold publishes a jointly aligned
window, only that window is rendered and the original highlight is rebased within
it. Original annotations and raw text remain authoritative and unchanged.
Other waveform refs stay mounted at zero visible height: removing them prevents
Babel's all-track readiness gate from completing. Once every native decoder is
ready, Helper solos the target through native mute callbacks. Teardown restores only
still-owned mute changes on the same native diff/audio, never a new task or a later
manual mute choice.

Gold Drafting uses a proportional position only for the first bounded ASR sample.
DP matches Human, Machine and timestamped ASR; a missed sample can continue from
confirmed word boundaries, with at most three ten-second windows. Cached provider
results are reused. The final text/audio window is the smallest trustworthy
container plus up to three available ASR words on each side. Ambiguous evidence
remains an explicit error, never interpolated timing. Helper seeks/replays from
that padded window's start and
loops exactly its interval. The viewport centers the window with visual padding
only; it does not add audio to the loop or model input.
While aligned, native WaveSurfer auto-centering is disabled so loop wraps cannot
push the container off-screen; ordinary auto-scroll remains enabled. Teardown
restores only live waves whose exact options object/value is still owned by this
scope, preserving later native option updates and the current zoom.
Readiness commits must precede Babel's initial seek; scrolling follows the native
next-frame zoom commit, not playback updates. Releasing the adapter retains the
native questionnaire and its answers. Other project categories keep their layout.

Wave active-region queries are recognized from a scoped AST and retain native
half-open intervals and the final eligible endpoint. Recognition is cached by
callback identity, not repeated on playback. Native active-region styling keeps
its current previous-ID/delta behavior rather than an obsolete Helper override.

Focused PageUp/PageDown move the caret by a transcript viewport; Shift extends
the native selection. Paging and Escape restoration scroll only that viewport.
The document, sidebar and waveforms retain their original sizing and horizontal
scrolling; Helper does not clip or paint-contain the document or editor shells.

**Turn off click-to-play** is enabled by default. It suppresses the
incidental seek performed by native turn selection (`onSelect`), without changing
native edit activation/deactivation (`onActivate`/`onDeactivate`). Explicit playback,
timeline navigation and Alt-click word seeking remain available.
Disabling the feature restores the current native selection behavior: it seeks
when the playhead is outside the selected turn, rather than unconditionally
rewinding whenever its text editor is reactivated. Changes apply without reloading.

**Tag menu keyboard** is enabled by default. In the native style
tag dropdown opened by selecting words, Up/Down cycles options and Enter applies
the highlighted tag through Babel's native editor. The selection and native undo
are preserved; Escape, mouse selection and ordinary search input stay native.
Up/Down keeps the highlighted option visible by scrolling only the dropdown,
including wrap-around and native keyboard-opened tag menus. Already-visible
options do not jump; the transcript, page and waveform scroll positions stay
unchanged. Rapid keys share one post-key frame, with no background polling.

Classic and Tiling layouts anchor tag suggestions to the measured caret or
the center of the visible selected text, including wrapped and right-aligned
text. The shared panel follows scrolling, pane swaps and layout changes, flips
above the text when needed, and fits the actual menu inside the visual viewport.
It closes when its editor or selection leaves view. Textarea and rich-text
editors retain their native suggestions, insertion, selection and Undo ownership.


Native WaveSurfer notifications drive playback tracking; there is no independent
row/cursor polling loop. Clock-only updates are coalesced to 66ms using incoming
events, while play, pause, seek and source changes are immediate. Each cursor frame
shares one fresh row/time collection across active-lane and off-lane lookup.
Empty gaps are normal results, not reasons to rebuild the cache or retry searches.
Playback clocks remain live; concurrent explicit command reads share only their
in-flight request. Recording metadata does not trigger full transcript snapshots.
Hidden tabs and owned source switches suspend drawing until native visibility or
ready notifications, without a watchdog timer.

The native active-region query is recognized with Acorn and lexical binding
analysis, not source-fragment or global method-count matching. Only the owned
region filter and half-open/last-eligible-end searches may use the interval
index; shadowed bindings, changed endpoints and escaping arrays are rejected.
Inspection is cached by callback identity. Playback ticks do not parse ASTs or
rewrite the native callback, and unrelated native lookups retain their behavior.

Speaker filtering is a presentation change, not a playback-source replacement.
Its committed lane reuses the latest native subscription clock and same-row
offset floor immediately, including gaps and row remounts; an absent projection
does not select the first row. Task or audio-source changes retire that snapshot.

Classic/Tiling row subtrees depend on row-visible state, not the native handler
collection recreated on segment transitions. Navigation, edits and registered
input ownership resolve handlers through the latest committed row owner; caching
the old transcript context would invalidate otherwise healthy native inputs.

Listening uses actual media-clock progress bounded by elapsed playback time.
Repeated stationary clock readings retain that interval's elapsed allowance
until the clock advances, so delayed/quantized callbacks do not discard listening.
Seek, mute, rate and source boundaries reset the allowance; elapsed time alone
cannot create listening credit.

Native commits and navigation events drive task/permission admission, enhancement
ownership, diff refresh and mutation verification. The shared commit hook preserves
the actual React root value and restores only its own property descriptor.
Unsupported hooks stop the affected automation with a visible error; they never
switch to polling or timed bootstrap retries. Explicit operation deadlines report
failure, and mutations are not automatically replayed after missing responses.
UI elapsed-time ticks and input debounces are not native-state polling.

Native zoom synchronization waits for the affected lane's actual decoded-ready
event instead of calling `zoom()` on unloaded audio. The latest native zoom intent
wins; subscriptions and method ownership are released on destruction or teardown.

The magnifier follows live native region boundaries during a drag rather than
waiting for committed annotation timestamps. Final timestamps and undo still use
the native release/commit workflow.

Custom-linter diagnostics bind to the committed annotation/lint-state owner,
without depending on incidental controller memo storage. Issue cards reconcile
after native lint updates; native issue order, exact occurrence objects, and disabled
rules are preserved. Repeated signal prompts remain separately actionable even
when their annotation, reason and severity match.
Initial lint publication waits for native commit/session notifications rather than
retrying on a timer; an unsupported mounted lint owner is reported visibly.
Highlight observation runs only while a transcript row is hovered. Publishing
already-merged diagnostics does not run the same rules again; ordinary playback
DOM updates outside a hovered row do not schedule document-wide highlight passes.
The tag punctuation matchers distinguish a word-leading `...слово` after a tag
from punctuation ending the preceding text. Diagnostics and autofix share this
boundary check so the following word's ellipsis stays outside the tag. Segment
starts with an ellipsis accept either letter case without case-changing autofix.

Readonly status comes from the current native task, not `displayFeedback` or
`readOnly` URL flags, and follows Babel's own turn rule: `readOnly && !localEdits`.
Babel's review pages set `readOnly` on the workbench, panel, transcript and turns
together with `localEdits` ("Read-only: edits are not saved"): their turns,
segments and Undo change a local copy that is never saved. Such a page is
editable, so every Helper feature, editing commands included, runs there as on a
task, and Classic and Tiling show Babel's notice above the rows. Babel's own
review-page UI stays narrower: no row menu, Save or Submit, a disabled speaker
select and time fields, and regions locked in Diff View; Helper's commands use the
native handlers and are not limited to that UI. Tasks Babel blocks (read-only
without `localEdits`: an assessment's read-only phase, a workbench without the
editing feature, a TTS transcript still loading its script) reject Helper editing
operations and run no session features. A review page with a local copy is held by
the startup check like a task, timestamps and denoising included; its feature checks
still cover only the linter, comparison and appearance.
Gold Drafting reads the same shared-runtime rule. Writable feedback routes and
empty transcripts remain supported. Task navigation, live feature toggles and
speaker filtering retain their own lifecycle boundaries.
Guarded transcript mutations and rollback bind the complete row snapshot, pending
local text and exact native undo-command identity. An undo/redo fork at the same
history depth cannot authorize an old replacement receipt.
Segment creation commits pending transcript text before taking its native history
receipt. In Classic, externally changed model text (merge/Undo/Redo) synchronizes
in the guarded layout commit, not a passive effect. Otherwise stale textarea text
can look like a competing draft, abort Alt+C before focus, or overwrite merged
text when the destination is focused. Conflicting local drafts remain protected.
Alt+C processes all visible lanes before choosing one final focus destination.
A successfully created or extended segment takes precedence over an unchanged
segment covering the caret on another lane. Focus and its timeline target are
applied once, with the current task and row identity rechecked after mutations;
covered-only actions retain their existing-segment focus behavior.

Feedback draft restoration shares one native hydration gate with Review Helper:
disabling Helper's setting releases Helper's ownership, not an independently
enabled Review Helper protection.

## Performance and listening coverage

Playback uses indexed region/word lookup, transition-only region styling, shared
viewport calculations, and cached per-turn word/lint inputs. Transcript rows stay
mounted and searchable: `content-visibility: auto` skips offscreen layout/painting
without replacing Slate editors, browser Find text, selection, or native Undo.
Focused rows synchronously release containment through `:focus-within`, keeping
native editing and caret layout unrestricted. This is rendering containment,
not JavaScript row virtualization.
The port retains the native transcript component, copy handling, local-history
cache, editing state, CJK-space highlighting and draft-tag issue suppression.
It reuses upstream word memoization instead of wrapping it again. Rate-aware
bounded playback and its listener/timer cleanup remain native; timeline patches
use the current viewport parameter order.

Native, Classic and Tiling layouts automatically preserve natural pitch at
the selected playback speed on both tracks, including dropdown and hotkey changes.
Current Babel playback supplies its own WebAudio/SoundTouch media; Helper retains
that native backend rather than injecting HTML audio over it. Speed commands wait
for the committed native speed and both players' actual rates, because the native
toolbar discards the asynchronous SoundTouch result. Pitch preservation does not
alter encoded source bytes or source-time coordinates. Source replacement waits
for both waveform decoding and the native media's playable source before restoring
position, rate, volume and mute. Queued media events retain Babel's play-all/pause-all guard.
Each SoundTouch node Babel connects for another speed is tuned for speech
(SoundStretch's `-speech` 40 ms sequence, 15 ms seek window, 8 ms overlap, full
overlap search) instead of the automatic 90-125 ms music sequences that make
speech echo and warble. This also cuts the processor's delay from about 100-130 ms
to 30-60 ms, and the shared streaming clock gets the matching latency table so the
playhead and pause position stay on the audio.
Babel's streaming player now publishes its duration through `loadedmetadata`.
Helper leaves that native event alone and supplies only the still-missing `seeked`
completion, so WaveSurfer does not report every later clock update as a seek.
Escape pauses Babel's shared streaming clock at the position you heard
and saw (its playing position trails the scheduled audio by the output latency),
so the playhead never jumps ahead and back and resuming never skips forward.

Listening coverage follows real native media advancement, bounded by monotonic
elapsed time at the selected speed. Delayed callbacks and quantized clocks retain
their elapsed budget without granting stationary or paused time. Unready,
buffering, seeking and inaudible
media earns no credit. Explicit seek, pause,
mute, speed, source and loop boundaries prevent skipped or inaudible intervals
from becoming credit. Native speaker obligations, 100ms bins and final-half-second
coverage semantics remain intact; the native store and submission gate remain
authoritative. Missing coverage is maintained incrementally. UI notifications are
coalesced to 200ms, and native task-scoped storage checkpoints to two seconds during
playback, with pause/task/page-lifecycle/submission flushes. Native cross-tab merges
remain authoritative. A browser/process crash can still lose the uncheckpointed
interval; this does not bypass listening checks.
The observer follows native `setMediaElement()` handoffs from the initial decoder
to Babel's streaming PCM player. Shared-clock seek, pause, speed and loop boundaries
sample/reset every speaker together. Streaming readiness uses the actual audio
context and stalled state, not HTML `readyState` or whole-file completion; audible
partial streams count normally. Old media listeners and owned descriptors are
released at handoff, and PCM selection changes reset the listening baseline.

The feature checks (`dist/content/self-test-bridge.js`, MAIN world) only read the
live task: native session, transcript and playback bindings, Helper's render-hook
statuses and the listening observer's status (`Symbol.for('babel-helper/native-coverage')`).
Its audio checks construct private instances from the live streaming classes
(WaveSurfer from a live wave; media, shared clock and PCM from its streaming
player; the listening store from the coverage prop) on a silent virtual
AudioContext, then run Helper's real PCM switch, shared-clock transport and
listening observer on them. The private store gets a non-task review ID and
in-memory storage; native `load()` is never called because it migrates and
prunes the page's real listening storage.

The minimap mounts alongside the timeline zoom control in the native toolbar.
Minimap viewport movement reads geometry only; waveform/annotation/style changes
invalidate content separately. Hidden lane candidates remain discoverable on
visibility-only restoration. The magnifier reuses its decoded source and overlay
nodes, rendering only for source/zoom/height/theme changes; a retired source is
released before the next drag event acquires current ownership.

Native-session publications own mount admission instead of duplicate global
observers, including an initial MAIN bridge bootstrap before the editor mounts.
Waveform theming uses verified registry recording IDs rather than DOM/Fiber graph
crawling. Shipped linter rules reuse unchanged per-row work with explicit
cross-row/settings/task invalidation; external rules remain uncached because their
dependencies are not declared. Hover observation is scoped to the row and tooltip
content, with shallow portal-mount observation.

## Automatic ZipEnhancer audio

**Denoise audio** (ZipEnhancer) requires matching Gold Drafting, not Review Grader. A run starts from the toolbar's **Generate** button, or automatically once both native speaker tracks load when Options → **Denoise settings** → **Denoise automatically** is on or the startup check waits for denoising (the default). Gold enhances the tracks according to its Options → **ZipEnhancer processing**: **Automatic (prefer local GPU)** or **Remote inference (official first, then swarm)**. Remote works even on WebGPU-capable hardware; Automatic also uses remote processing when local capabilities are unavailable. Save in Gold and reload the task. On a remote cache miss, both Original WAVs leave the device for the configured coordinator and executing service/worker; only use services and workers you trust with the audio. Disable **Denoise audio** to prevent uploads. No CPU fallback, OpenRouter key or C-denoise/ASR bundle is required. A verified cache hit performs neither inference nor upload, independent of this preference.

Every new pair defaults to **90% Enhanced / 10% Original** once the native audio switch completes. Use the slider to go to 100% Enhanced without a confirmation, adjust the blend, or switch to byte-exact Original.

The toolbar has one **Enhanced → Original** strength slider with **10-percentage-point detents**. Left is 100% Enhanced; right is byte-exact Original; intermediate positions linearly mix the retained recordings. Dragging only previews the snapped value; release commits one latest selection. Keyboard arrows move one detent, Home/End choose endpoints, and a 200ms release debounce prevents repeated reloads. Keyboard interaction cannot trigger Babel row navigation or seek. Cancelled gestures, task changes, disable, and teardown discard pending selections. The committed blend owns waveforms, playback, audio-boundary tools and Gold/Helper L0 capture. Transport, regions, transcript and selection survive paired reloads; choosing Original before enhancement finishes prevents a late result from overriding it.

Changing strength never reruns the model. Endpoints reuse exact retained WAV bytes; intermediate output is mono PCM16 at the Original sample rate/frame count, with no gain normalization or extra gate. Original and Enhanced stay retained; only one committed mixed pair is kept in memory (plus temporary preparation/rollback resources), and mixed variants are not written to the persistent one-pair model cache. More Original brings back suppressed speech **and** noise/echo; the model changes phase, so linear blending can also cancel some components. Strength is a listening/recognition tradeoff, not a retuned neural model.

Intermediate mixing and decoded-PCM WAV serialization run in a session-owned
packaged worker before playback is paused for native source replacement. Superseded
preparation is canceled; worker output buffers transfer back without a byte clone.
Original/Enhanced endpoint data remains available for synchronous capture and
restoration, while the worker holds no additional persistent endpoint-byte cache.
Worker startup or processing failures are reported rather than falling back to
main-thread DSP.

Disabling waits for both native players to restore Original before releasing the
bridge or allowing reactivation. Capture stays unavailable during that transition,
even after the toolbar disappears. A failed restoration retains its error and
Original resources for an explicit retry; elapsed time is not a successful
disposal acknowledgement, and an old owner cannot clear its successor's state.
Transport changes made during decoding remain authoritative: completing a switch
does not replay old mute, seek, rate, scroll or selection values. Babel's streaming
players share one native clock and have immutable source URLs: clearing `src`
releases the player, removes its clock membership and aborts its PCM download.
Helper therefore prepares both selected PCM channels before pausing, commits them
to the completed native streams together, and redraws through `load()` with the
unchanged URL and independent waveform peaks. Native clock, SoundTouch, gain,
mute and pan ownership stay intact; pausing either shared-clock lane during
preparation prevents an unwanted restart. A failed redraw restores the prior pair.
Partial downloads, active range writers and changed source ownership reject the
switch before PCM mutation. Native range requests for retained WAVs receive byte
ranges (`206`) rather than an unrelated whole-file response.

Legacy HTML/WebAudio players retain their source-readiness handling. Raw seeks,
including zero, survive the metadata-empty interval rather than being clamped
into a restart; new play/pause and bounded-play intent remain authoritative.

ZipEnhancer sits in the transcript action toolbar alongside the theme button and
Gold Drafting magic wand, not in the waveform zoom controls.

The single-row control is **36px high**, matching the theme button, with a stable 360px footprint, fixed percentage/status slots and a thin in-place progress bar. Idle, model preparation, native switching, ready and long errors do not reflow the toolbar or editor. The details button (**Generate** when idle or after an error, **…** while a request is pending, otherwise **i**) opens complete status, errors, the overall percentage with the current speaker, and elapsed time in a scrollable native popover outside layout. The bar is one bar for the whole run: completed GPU windows of each speaker in turn fill the first 90% (Gold's measured warm pair run versus a cache-hit reload puts transfer and the native switch at about a tenth), and it holds through transfer and switching until the run completes. It never moves back within a run, stays indeterminate until the first window (queue, upload, cache lookup and model loading have no counts), and never uses elapsed-time estimates. A strength commits only after both native players finish loading; sequential lane decodes keep Babel's cross-lane zoom callbacks away from empty buffers.

Native region-created/editing registration remains enabled during source changes. Current annotation membership, region metadata, and selection are reconciled after native rebuilding, so prior splits/text edits are not replaced by a stale ready callback. Verified editing paths include **Alt-drag → S** cuts with text preserved once, native Ctrl/Meta-click splitting, text editing, and region resizing after automatic enhancement and both source switches.

Gold's extension-local IndexedDB retains **one completed recording pair**, not a history. Both original source byte hashes, stable recording IDs, and the model graph hash identify it. A different pair/model replaces the entry; only both complete, verified enhanced WAVs can commit together. Cache hits skip model initialization and inference and show **Using saved audio**. Corrupt/evicted entries become fresh misses. Storage/quota failures are visible cache warnings while valid enhanced audio remains usable. No API keys, transcript text, labels, or duplicate original audio are stored in this cache. Real refresh reuse for the tested minute-long pair took about 1.6 seconds; full browser and offscreen-worker restart reuse were also verified.

Every nonzero strength has a stable model/source/mix identity; timing and draft caches cannot reuse another strength's recognition result. Original keeps its existing canonical identity. Committed selection—not a held thumb preview or open confirmation—owns capture and replacement guards. Stale task results cannot commit, and a failed second lane restores the prior full or mixed pair. Disabling the feature restores Original.


## Word-timed ghost cursor

With Gold's current-task word timing available, the ghost cursor and Alt-click seeking use absolute word timestamps. Helper resolves visible speaker labels through Gold's task-scoped recording metadata, so UUID-named timing tracks work without access to page-world React internals. Stale or ambiguous mappings are not used. The cursor falls back to proportional positioning when no usable current-task timing or matching word anchors exist.

Alt-click works on Diff View text too, in Babel's layout and in Classic/Tiling. There a turn shows its words compared with another version instead of its editor, so no caret is placed. Babel's own layout plays from an estimated word time on Alt+mousedown (module 23859); Classic's Diff View, built from the September 5 editor, has no such handler. When the word has a timestamp, Helper takes the whole gesture and seeks to it; without one, Babel's estimate runs where it exists. Which word was pressed is read in the page world (`src/content/native-diff-text.ts`): the word list is the component with `wordDiffs` props (one child element per word), the diff text above it has `diffInfo` and the turn's `content`, and the other version's status comes from its `otherSideStatus` or the transcript's `diffOtherSide`. The word's position in the text follows Babel's own rule (`src/core/diff-text-offsets.ts`, ported, not redesigned: NFKC graphemes mapped back to raw positions, whole-word search from the previous word's end, the other version's words placed where the previous word ended). Checked against Babel's function on 20,000 random inputs with no difference.

Without word timing, rewinds reset the proportional cursor's lower bound on the
same reaction-compensated clock used during forward playback. Lane toggles and
Escape restoration share that bound instead of retaining a later word after seek.
Each real blur captures the current native caret as its new baseline, including
selections made by native commands without input or pointer events.
Classic text focus, Tab lane switches, Escape restoration and playback follow
share one sticky-header-aware row center. This avoids a vertical jump when
switching between paused editing and playback. Rows taller than the viewport
reveal the requested caret instead; near-start visibility and bottom clamping
remain intact. Only the transcript scrolls, and revealing a ghost destination
does not focus its textarea.

While playing through a row taller than the viewport, the transcript keeps the
spoken line centered between the row's edges: word timestamps place it when word
timing covers the row, otherwise the segment's start/end timestamps spread playback
over its text. Every playback sample measures afresh, so text size, pane size, page
zoom and scaled ancestors take effect on the next sample. Programmatic writes from
either execution world announce themselves on the scrollport, and scrolling that
arrives with a changed scroll or viewport height is reflow; neither suspends follow.
Wheel, touch, scrollbar and keyboard scrolling suspend it until playback restarts.
Pausing with Escape keeps that position: a restored caret already in view inside the
row playback positioned does not scroll the transcript.

Escape captures the displayed ghost before pausing. If no ghost has rendered yet,
it resolves the selected visible lane against the current playback clock instead
of restoring an old blur or the first transcript row. Escape always pauses: between
segments the caret returns to the end of the latest segment that started before the
clock (where speech stopped), before the first one to the start of the next segment of
that lane; while the selected lane is still remounting it pauses and leaves focus alone.

Owned strength changes briefly hide/freeze the same ghost cursor instead of treating the native players' temporary pause as a real stop. Stale playback reads cannot stop a newly committed cursor. Same-task row remounts and equal-shaped native speaker filters resolve current DOM rows. A settled real pause, task navigation, or teardown disposes the cursor; the ghost never resumes transport itself.

Word timing retains Original and one latest nonzero-strength timing set for the current task/recording identity. Exact-strength pins take precedence for playback. When only one strength has been timed, the ghost and word-click seeking can project its absolute word clocks onto another blend of the bridge-verified same-clock pair. `pairedVariantKey` binds timing to the full Enhanced model/source pair; intermediate ASR identities remain distinct, and projected playback pins never populate another strength's ASR cache. Replaced pairs, task changes, missing clock proof, and teardown cannot borrow stale timing. Verified in the reconstructed native editor: held drag/keys leave audio unchanged, each release commits once, all mixed PCM samples match the blend formula, real Gold capture hashes match the selected mix, exact endpoint bytes remain intact, S splitting preserves text once after mixed loading, and the timed ghost/Escape caret survive 100% → 65% → Original → 25% → Original without republishing timing.

**Alt+Shift+S** checks existing current-task word clocks before contacting the timing broker. Verified same-clock pair timestamps can guide text allocation at another strength while silence detection continues to use the selected waveform. If timing arrives during pending broker admission, it is consumed immediately and that admission is cancelled; task/source changes end the wait. Verified in the native editor with genuine deployed timestamps at 50% strength: timing preparation took about 2ms, no broker connection was made, and the full trim/merge/timestamp-based text allocation completed. Missing or foreign-task timestamps do not bypass provider/ownership checks.

Long tasks (**Alt+Shift+S**, trim all, **Alt+C**, L0 segment transcription) show one toast bar for the whole operation: its title carries the overall percentage, its second line the current sub-step. The bar never moves back within an operation, holds while a sub-step has no counts (waiting for timestamps, backend transcription heartbeats), and reaches 100% only on completion; a failed transcription shows a full danger-toned bar.

## Native merge and replacement rules

**Merge across gaps** is enabled by default. Babel currently disables merging
same-speaker neighbors when their gap exceeds two seconds, even for intermediate
turns. Helper removes only that gap restriction in native menus and merge
commands. First/last boundaries, speaker identity, locked segments, readonly
tasks, pending-text checks and stale-task protection remain enforced. A merge
uses Babel's annotation writer and history, preserving other speakers and native
Undo. Disabling the feature restores the original gap restriction.
Transactions resolve the unique directional merge command directly from the
current native controller's owned dependencies, never from a retained panel
callback. Panel/keyboard closures can outlive both React render slots. Keyboard
entrypoints retain their native role but dispatch through the current controller.
Ambiguous commands, foreign history, stale annotation arrays and raw setters are
rejected. Confidence resolution is native annotation metadata inside the same
Undo command; gap merges preserve unresolved words from either source row.

Click Helper's **Chrome toolbar icon** to open **Replace text**. Settings
remain available through Chrome's extension options and the popup's **Settings**
link. No separate in-editor button, replacement shortcut or FAR installation is
needed. The **Replace text** feature is enabled by default.

**Add rule**, **Edit**, **Delete**, enable/disable and **Up/Down** manage an ordered
list saved in extension-local storage. Rules support literal or regex matching,
case sensitivity and Unicode whole-word matching. An empty replacement deletes
matches. Regex replacements support `$0`/`$&`, numbered/named captures and `$$`;
dollar signs in literal replacements remain literal.

**Run** applies one enabled rule; **Run all** applies all enabled rules in saved
order to native transcript content across every speaker, including hidden turns.
Raw tags are intentionally replaceable, so rules such as `[стук]` → `[смех]` work.
The focused native edit is committed through Babel's normal blur handler before
mutation; pending text or an active composition cannot be overwritten.

Each run uses one native annotation/history command and remains natively undoable.
**Undo last run** survives popup close/reopen and restores that run's original
text only while its affected output and transcript structure still match.
Intervening affected edits, task changes and native Undo invalidate recovery;
unrelated edits are preserved. Recovery is itself one undoable native command.
No-op runs do not add history or discard valid recovery.

Rules run only on explicit user commands, never automatically. The popup binds
the active tab and native task session; failures are shown without retries,
polling, generic DOM synchronization or guessing another native writer.

## Configurable shortcuts

Open the extension settings and select **Shortcuts** to open its dedicated submenu. Helper action shortcuts retain their original defaults until changed. Record a replacement, add an alternative, clear an action to disable its shortcut, or restore individual/all defaults. Changes save automatically and apply to open dashboard sessions; shortcut help and appearance hints use the saved bindings.

Recording prompts and results appear inside the action's row; the active recording button becomes **Cancel recording**. The recorder supports right-Shift combinations. Escape and Tab can be assigned; cancel with that inline button or by tapping and releasing a modifier alone.

Every shortcut belongs to one **context** (`context` on each entry of `SHORTCUT_ACTIONS`, `src/core/shortcuts.ts`); each row of the editor says where it acts. The contexts:

- **lookup**: a key pressed inside the word lookup panel. Exclusive: only the panel's own four actions (use the suggestion, next, previous, close) act there, and they are rebindable like any other.
- **text**: the caret is in a text field of a task page, a segment's text first of all (move text, convert a number, look a word up). The text owns the keys that type a character: with the caret there, no shortcut of another context acts on a character key pressed without Ctrl, Alt or Meta (`typesCharacter`). That is a property of the key, not of the action: Delete current segment on its default **D** is left to the text, and rebound to **Alt+D** it acts there too; any shortcut moved to a bare letter stops eating that letter. Playback speed has two default keys each for this reason: **Shift+2** / **Shift+1** type `@` and `!` and are left to the text, **Alt+,** / **Alt+.** type nothing and change the speed while typing. The speed lesson of the skills guide blocks on "leave the text" only for a user whose speed keys all type a character (`leftToText`).
- **preview**: an editable task with a timeline selection on screen. It sits inside **session**: a key bound in both goes to the timeline selection while it is there (Escape cancels the selection before it pauses and leaves the editor).
- **session**: a task that is open for editing.
- **task**: a task page, also one Babel shows read-only (moving between segments, the ghost cursor's lane).
- **page**: any dashboard page (Website Appearance).

A dialog and the audio-strength control are no context: no shortcut acts on a key pressed there. One place resolves this per key press (`situation` in `src/features/editor-input.ts`: the surface the event came from, whether the session is interactive, whether a timeline selection exists, and, only when asked, whether the caret is in text). A new surface with its own keys is a new context there, not an entry in someone else's selector list.

A feature registers a shortcut with `onShortcut(helper, hooks, input, id, run, options)` (`src/core/shortcut-hooks.ts`) and writes only what the action does. The registration reads the rest from the action table: the user's key for it and its context; it checks the feature's settings, leaves a character key to the text, and takes the key from Babel and the page when `run` did the action. `run` returning false leaves the key alone. The document's keydown pass is entered only inside an editable session and outside foreign surfaces, which covers session, task and page; the capture pass (`capture: true`, for keys Babel would otherwise take first) sees every key press of the page, so there the context is checked per shortcut. Shortcuts run in the order they were registered, after the timeline's own hooks.

Three key handlers are not table shortcuts and stay plain hooks: the timeline's (`handleCutPreviewKeydown`: its five `timeline.*` and four `preview.*` actions together with what a visible selection swallows — Delete, Alt combinations, and its own keys while a cut is being committed; it applies the same character-key rule itself), a digit typed over a selection (Number to SKAZ), and the suppression of Babel's arrow-key seek.

The editor warns about two shortcuts on one key only when one press can mean both (`shortcutClash`): the same context, or two contexts with no set order between them (the page against a task, a read-only-capable key against an editing one). A timeline-selection shortcut sharing a key with an editing shortcut is reported as taking the key while the selection is open, not as a conflict; the lookup panel's keys clash with nothing outside it; a text shortcut and an outside shortcut on the same character key never meet, since in text the key is the text shortcut's and outside text it is the other's.

These settings cover Helper keyboard actions, not native Babel/browser shortcuts, ordinary text editing, or mouse gestures. Browser/OS-reserved combinations may never reach the page. Auto-insert still defaults to `Alt+C`, now handled by the same configurable page input path rather than a separately reserved Chrome command.

Timeline previews own **S** (smart text allocation) and **Shift+S** (native text
duplication) only outside text editing. Creating or grabbing an Alt-drag preview
focuses that preview without scrolling; clicking back into turn text keeps `s`
and `S` as ordinary typing, even while a preview is visible.
The preview's native recording owns every split, boundary trim and covered-turn
deletion. Overlapping turns on the other lane remain unchanged, regardless of the
selected text row. A replaced/disconnected host or changed audio source rejects
the command with an explicit preview error instead of guessing another target.

Light manual check: Alt-drag a valid interval inside a writable turn, press S,
and confirm the resulting turn times and text. Undo the existing boundary-trim
steps, then the split; text allocation belongs to that one native split command.
Repeat with Shift+S to check native text duplication. With a preview visible, click
into turn text and type `sS`; neither key should commit the preview. A stale
preview after task/audio-source changes must not edit the new task.

## е/ё spelling linter

Added in **1.0.275**. **Custom linter → Rules → Unnecessary ё** is enabled by default. It reports the native error **“ё written in a word without meaning changes. Use е instead.”** and highlights affected words.

Use **Alt + F** to fix the current segment or **Alt + Shift + F** to fix all segments (or your configured replacements). The fix changes non-exception `ё`/`Ё` to `е`/`Е`; it never inserts `ё`. Disabling the rule disables both its errors and its autofix. Detection alone does not rewrite text.

The bundled 4,762-form exception set preserves words such as `всё`, `всём`, `берёт`, `берёте`, and `нём`, including capitalization and decomposed Unicode spellings. Whole dictionary compounds and protected components of hyphenated words are preserved. Generic tags and their payloads remain unchanged; speech inside paired style tags is checked.

Since **1.0.276**, capitalized words are conservatively treated as proper-noun candidates: their `ё` is neither reported nor replaced, including all-caps and capitalized components of hyphenated words. This capitalization heuristic also preserves sentence-initial ordinary words; lowercase non-exceptions are still fixed.

This is entirely a Helper feature, with no backend dependency. Gold drafting has separate model-prompt guidance only. The exception set conservatively includes all extracted candidates from OpenCorpora revision `417150` (January 2022); it is dictionary-bounded, not a guarantee of complete Russian coverage. Source attribution, checksum, and the [CC BY-SA 3.0 data license](https://creativecommons.org/licenses/by-sa/3.0/) are retained in `src/features/custom-linter/linter/data/yo-exceptions.json` and the bundled bridge.

## Emotion transcription punctuation

When the current page URL contains `emotion` (case-insensitive), the curly-tag punctuation rule preserves punctuation between a braced source and its following `{СКАЗ: ...}` or `{SKAZ: ...}` annotation: `{1}, {СКАЗ: одной}` and `{*2 дня*}. {СКАЗ: два дня}`. The source group must not contain a colon. Both error detection and autofix use this exception; ordinary annotation tags retain their existing punctuation rules.

Detection reads the current URL on each check, including after navigation between projects. This is a URL-substring heuristic, not a project metadata lookup; any occurrence of `emotion` in the URL enables it.

## Emotion and improv projects

Babel's workbench receives the project it lints with as the `lintingProject` prop (`nickname`, `language`, `category`, `productKind`, `transcriptionVariant`; for a practice project, the project it graduates to). `src/core/babel-project.ts` applies Babel's own tests to it: an **emotion** project has category `i18n-emotion`, product `transcription` and no variant; it is **improv** when its nickname is `emotion-tx-improv-<language>` (`emotion-tx-improv-ru`). Isolated features ask MAIN for the kind through the `project` editor-control operation (`readNativeProjectKind`); the linter reads the prop once per pass.

On every emotion task Babel hides timestamps and locks segments (`hideTimestamps`, `lockSegments`), so its layout has no transcript speaker filter, no lane headings and, for a task's only segment, no row menu. The startup check skips **Speaker shortcuts** and **Segment shortcuts** there, and **Bigger waveform scale** takes the only lane of a one-track task for its only track.

Emotion projects write a pronunciation as `{written} {СКАЗ: spoken}` (Babel's `pairsWithWritten` curly tag). **Convert selected number to words** and a digit typed over a selection write that form there (`{30} {СКАЗ: тридцать}`; after a digit the caret stays inside the braces). In any project, a sentence or segment that starts with such a pair has nothing to capitalize: the capitalization rules and their fixes stop at the written group (`Да. {14} {СКАЗ: четырнадцать} человек`).

On an improv task the linter follows that project's guide where it contradicts the gold one:

- **Normalized stutters** and **Unnecessary ё** are off, including their autofixes, whatever Options says. Babel's own stutter checks still run.
- Helper leaves periods inside addresses such as `sample.example` and `contact@example.com` alone. It doesn't report a missing space in `слово.слово` either.

Tag names come from Babel's `tagOptions` in every project, so tag autocomplete already offers the improv taxonomy.

## Stutter prefix validation

Since **1.0.276**, **Normalized stutters** requires contiguous, case-insensitive prefixes of the completed word, not arbitrary internal substrings. `к- никто` is an error; `ни- никто`, `ник- никто`, and `Ни- ник- никто` are valid. Existing fragment-chain length checks still apply. Invalid fragments are highlighted but not automatically rewritten because their intended speech cannot be inferred safely.

## Comma check (AI)

**Fix commas (AI)** (on by default; **Alt + Z** with the caret in a segment, rebindable under **Shortcuts → Fix commas in current segment (AI)**) sends that one segment's text through Gold Drafting's AI broker (operation `punctuateText`) to the review backend (`POST /api/broker/punctuate-text`) on the OpenRouter key saved in Gold Drafting, and writes the answer back through Babel's editor, so Babel's Undo reverts it. Helper itself makes no request and stores nothing for it. The backend's model only moves commas; its README ("Comma check") has what the model was measured to do and where a comma is placed around tags and `{written} {СКАЗ: …}` pairs.

Helper checks the answer itself before writing (`onlyCommasDiffer`, `src/core/punctuation.ts`): apart from commas and the spacing around them the two texts must be identical, and a comma between two digits is part of a number. The answer is written only into the segment and task it was asked for, and only if the segment's text has not changed meanwhile; one check runs at a time. Every outcome is a notice in the corner (`Commas: 3 added, 0 removed.`, `Commas are already right.`, or why nothing was written). The caret keeps its place among the letters.

The check does not hear the recording and knows nothing of the task but that segment's text. It needs Gold Drafting with the `punctuateText` operation, an OpenRouter key saved there, Gold's Helper-AI provider not set to Gemini Nano, and the backend route deployed. Without Gold the notice is `The comma check needs Gold Drafting. Install it, or reload the page.`; Gold's own refusals (no key, Gemini Nano, a key OpenRouter rejects) are shown as Gold words them.

## Accept all linter warnings

Press **Alt + Shift + A** on an editable transcription task to acknowledge current ordinary linter warnings, including offscreen segments. The action uses native history-backed callbacks and observes their commits; it does not depend on issue cards being visible in every row. Errors, signal questions, already-accepted warnings, transcript text and native selection are preserved. It does not explicitly save or submit, never toggles an accepted warning off, and stops if task, root, route, permissions or source identity changes.

Change or disable the binding under **Shortcuts → Accept all linter warnings**. The action belongs to **Segment shortcuts** and does not require Review Helper.

## Audio boundary threshold

By default, `Alt+R`, `Alt+Shift+R`, and the final trim after `Alt+C` use the same silence threshold as `Alt+Shift+S`. Inward and outward trimming share that threshold and retain decoded-audio precision when available. Coarse speech-island scanning, boundary padding, and outward scan steps are unchanged.

## Hide play buttons

Off by default. In every editor mode it hides Babel's toolbar transport with CSS only: the jump back, play/pause all and jump forward buttons, and the divider after them. Babel renders these as neighbouring siblings, labelled `Jump back N seconds`, `Play all tracks`/`Pause all tracks` and `Jump forward N seconds` (N is 5 or 10 by project); the selectors are `BABEL_PLAY_CONTROLS_SELECTORS` and the **Play buttons** startup check requires each to match. The buttons stay in the page, because Helper places its own toolbar buttons beside Babel's play button. The error panel's own jump buttons are not next to a play-all button and stay visible.

## Appeal helper («Разбор проверки L2»)

On a feedback page with Diff View on, the comparison controls get a **Разбор проверки** button. Its panel lists the reviewer's changes; the transcriber ticks the ones they dispute (or Alt+clicks a row), each ticked change gets a style-guide point and a one-line wording, and **Открыть заполненную форму** opens Babel's Google Form with the answers in it. Helper sends nothing to Google: the person reviews the form and presses Отправить.

- **Changes** come from Babel's own comparison (`transcriptions.getTranscriptionDiff`, read through the diff bridge): per segment mapping a text change or a segmentation change, and per segment pair a timestamp shift of 20 ms or more (`src/core/appeal.ts`). The transcriber's version is the lower review level.
- **IDs** are Babel's ID column: transcription annotations with a recording and both bounds, sorted by start time, numbered from 1 (as Babel's editor, module 23859, numbers them). Helper computes them because Tiling does not show the column. A change whose segment is not on the page is named by its time.
- **WER** is Babel's own `diffResult.overallWordErrorRate` (its "Word Diff"). The form accepts a task from 2 %; below that the button is disabled.
- **Guide points** are the numbered headings of the project's style guide. Babel serves Library documents as markdown: `project.listProjectDocuments({ projectId })` lists them and `project.getProjectDocument({ projectId, documentId })` returns `body.content`. The guide is the one markdown document whose name or label matches `style guide` / `Гайд проекта` (`src/core/guide-library.ts`, `src/core/guide-points.ts`); headings look like `#### 2.7.7 Единицы измерения` and `### **2.9 …**`. The parsed points are kept in `chrome.storage.local` per project and document version.
- **Suggestions** (point and wording) come from the review backend, `POST https://reviewgen.ovh/api/helper/appeal/suggest`, which runs on the backend's own model key with a daily limit per install. Only ticked changes are sent (old and new text of the segment, the kind of change, the guide's point numbers and titles), with a random install id that exists only for that limit. The checkbox in the panel turns suggestions off; point and wording can always be typed. A point is shown only when the guide has it.
- **The form** is "Разбор проверки L2" from Library → Гугл-формы обратной связи, opened by Google's own prefill link (`usp=pp_url`). Its field ids are in `appealFormUrl` (as of 2026-11-20: WER question `429012551`, task ID `276418039`, comment `499255013`, e-mail `211820237`); if Babel replaces the form, the link opens it empty and the ids must be updated. The task ID is the page's `reviewActionId`, the value Babel's **Copy Support ID** copies. The e-mail is prefilled from Babel's page data when present and stays editable. A link over 6000 characters carries no comment: the comment is copied to the clipboard instead. When the signed-in Google account has an older unsent draft of the form, Google asks which version to keep; **Продолжить** keeps the filled one.
- Picks, points and wordings are kept per task in `chrome.storage.local` (the newest twenty tasks). Picked rows are marked on the page.
- The **Appeal helper** startup check (feedback pages only) reads the project, the rows, the WER field and the style guide with the same code. A project whose Library has no style guide skips it; the panel then works without points.

## Faulty task («Брак в задании»)

In Classic and Tiling, a row's three-dot menu has **Брак в задании…**. It asks for the cause (three presets from the project's rules, or free text) and the review level, and marks the task. The task is still worked through; the mark is a small card in the bottom-left corner. Once the worker is on any other dashboard page, the card offers **Открыть форму**: Babel's "Брак в задании" Google Form with the level, the cause, the task ID and "задание проверено: Да." filled in. Helper sends nothing to Google.

- **The menu item.** Helper's Classic/Tiling rows render the captured row menu (`nj` in `classic-editor.generated.ts`, a hook-less component). The classic runtime gives the captured code a JSX runtime that renders that component through one taking the same props and appending the item to the menu's content (`createRowMenuJsx`, `src/classic/runtime.ts`). Babel's own layout is not touched: its menu is Babel's live component, which the merge policy and the row shortcuts read by its items, so the item is not offered there.
- **What a mark holds:** the task (`reviewActionId`, the value **Copy Support ID** copies), Babel's review level (the workbench's `reviewActionLevel`, a whole number: 1 for L1, 2 for L2), the row's ID in Babel's numbering, its speaker and start, and the cause. The page's world sends it to the extension's as a JSON `babel-helper:fault-request` event; marks live in `chrome.storage.local` (`babel-helper:fault-report`) so they survive the task being submitted.
- **The form** is opened by Google's prefill link; field ids are in `faultFormUrl` (as of 2026-11-20: level `273116006`, cause `289213621`, ID `1943736684`, confirmation `1634785409`). The form's e-mail checkbox cannot be prefilled. Helper cannot see whether a task was submitted, so the card says to open the form once the task is done; **Готово** or **Снять отметку** removes the mark.
- The **Faulty task** startup check (Classic and Tiling) requires the review level and numberable rows.

## Word lookup («Справка»)

Select a word or short name in a segment (one to six words, up to 80 characters; with nothing selected, the word at the caret) and press the **Look up selected word** shortcut (Alt+Q by default). The transcript card's left column opens with what to write in its place; **Enter** puts the highlighted suggestion in place of the selection and closes the panel, **Tab** or the arrows move to another suggestion, **Esc** closes it and gives the selection back. Nothing is sent until the shortcut is pressed or a word is typed into the panel's own field.

- **Where it sits.** Babel's transcript card is a flex row of the transcript column and Babel's side panel ("Before you submit", or its collapsed strip): `[data-transcript-scroll]` → its wrapper → the column → the card (`findTranscriptCard`, `src/site/transcript-card.ts`). Helper's panel is that row's first child, in its own shadow root: a 36 px strip labelled **Справка** while collapsed, a 256 px column while open, mirroring Babel's panel; the transcript column gives up the width. Babel builds the card after the page event and rebuilds it per task, so the panel is put back whenever the card changes. The **Word lookup** startup check requires the card to be found.
- **Where it goes.** `POST https://reviewgen.ovh/api/helper/lookup` on the review backend, which answers as a stream of events (`spelling`, `names`, `rules`, `replacement`, `answer`, `error`, `done`; `src/core/lookup.ts`). The backend asks Yandex Speller and Wikipedia, searches the project rules it reads from the rules wiki, and runs one streamed model pass on its own key with a daily limit per install. The request carries the selection, the sentence around it and a random install id that exists only for that limit.
- **Suggestions** (`lookupSuggestions`): the model's `replacement` first (it has seen the rules and the sentence, and answers in the form the selection had), then Speller's corrections that differ from it. The model's place is shown from the start, so the first choice never changes while a key is on its way: Enter pressed before it arrives waits for it and applies it then. If the model fails, Speller's first correction leads and nothing is applied by itself.
- **What is replaced.** The shortcut handler (`src/features/lookup-input.ts`) reads the row's editor once through `EditorControl` and hands over the text and the range: the selection without the punctuation and spaces at its edges (`lookupRange`), which stay in the text. The replacement is one `EditorControl.replaceValue` (Babel's own text operation in every layout, so Ctrl+Z undoes it) and happens only if the segment's text is still what it was at the key press; otherwise the panel says so and changes nothing. Complete answers are kept in memory for the page (60 entries).
- The strip opens the panel by hand with its text field focused; a word typed there is looked up with Enter and its suggestions are copied instead of written. **Грамота.ру ↗** opens Gramota's search in a new tab; Gramota answers only real browsers (403 to servers) and throttles after a few quick requests, so it is not one of the automatic sources.

## Checks

```sh
npm run typecheck
npm test
npm run test:e2e:native
```

The browser command requires the [shared browser setup](../shared/babel-extension-platform/README.md#browser-checks).

User-facing rules and the `contract` tests that guard them are listed in [CONTRACTS.md](CONTRACTS.md).

### Local-only data

- `src/classic/classic-editor.generated.ts` and all of `assets/classic/` are ignored, including the stylesheet, fonts and integrity record. Authorized developers can copy them from `Nominy/babel-helper-classic` to the same paths. Capture-dependent tests skip when the files are absent.
- `tests/fixtures/native-factories.json` and `tests/fixtures/native-factories.manifest.json` are a developer-provided native editor capture and its checksums. Unit tests that exercise the captured implementation skip without both files.
- `tests/fixtures/native-warning-toggle-2026-11-25.txt` is an older native warning callback. Only the compatibility test for that revision skips without it.
- The shared platform's `packages/babel-extension-e2e/fixtures/recreation/app/src/recovered/generated/` holds the local recreation capture. Browser checks and the recovered-query integration case skip without it.

## Package and publish

```sh
npm run version:patch                 # bump the committed release version
npm run build:zip                     # rebuild and package the current version
npm run build:zip -- --no-build       # package existing dist/ without rebuilding
```

Output: `.artifacts/babel-helper-extension-<version>.zip`. `BABEL_EXTENSION_ZIP_DIR` overrides the output directory; `BABEL_EXTENSION_ZIP_PATH` overrides the full path. Relative paths resolve from this directory.

Commit the release version in `manifest.json`, `package.json`, and `package-lock.json`; `npm run version:patch` bumps them without building. CI does not bump versions. The version must exceed the store's published and submitted versions.

Push to `main` creates a GitHub prerelease `v<version>`. To publish, manually run `.github/workflows/deploy-babel-helper-extension.yml` on that commit with `version=<version>` and `confirm=PUBLISH <version>`. The tag must still be a prerelease pointing at the selected commit. `publish_type` defaults to `DEFAULT_PUBLISH`: Google still reviews the update, then publishes it automatically on approval. Select `STAGED_PUBLISH` only when manual publication is intentional. `replace_pending_submission` cancels a pending review and remains off by default. A successful submission promotes the GitHub prerelease; it does not mean the Store update is already live.

The public pre-release ZIP is checked for Classic files and captured code before upload. The manual Store job fetches the capture from `Nominy/babel-helper-classic` over SSH using the read-only `BABEL_HELPER_CLASSIC_SSH_KEY` in the `chrome-web-store` environment. That job requires the capture and sends its ZIP only to the Chrome Web Store. Promotion leaves the original public ZIP attached.

Required Actions secrets: `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`, `CWS_PUBLISHER_ID`, `CWS_EXTENSION_ID`. Optional short-lived fallback: `CWS_ACCESS_TOKEN`.

For local publishing, first build and package with the private capture, then copy `.env.cws.example` to ignored `.env.cws.local` and fill the credentials. Seed repository secrets with `node scripts/setup-github-secrets.mjs OWNER/REPO`; publish locally with `npm run publish:cws`.
