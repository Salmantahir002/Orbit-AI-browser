# Changelog

## Orbit 2.5.4

### Assistant sidebar theme & refraction isolation

- **Home screen gradient match.** Replaced the flat `#000` assistant panel background with a pure CSS gradient matching the home screen (`#101513` base, soft emerald glow from the bottom-left seam, and subtle top glass sheen) — still with zero periodic screenshot capture.
- **Fixed main window bleed in composer glass.** Added `clip-path: inset(0)` on `.assistant-panel` so it forms a true Backdrop Root, preventing `LiquidGlass` refraction along the composer's left edge from sampling and warping the adjacent webpage when scrolling.

## Orbit 2.5.3

### Backend startup resilience & lighter assistant panel

- **Cold-boot startup resilience.** Raised the local backend `/health` timeout from 15 s to 60 s for slower Windows startups (such as antivirus scanning bundled runtime files and model weights), and added one automatic restart if the backend exits unexpectedly mid-session.
- **Reliable startup syncing & request retries.** Electron main now keeps retrying `/health` until the backend responds and re-runs provider sync whenever a spawned backend becomes healthy (including after an auto-restart). `backendApiClient` also retries refused startup connections for up to 60 s (honoring `AbortSignal`) and shows a clearer user-facing error if the local service cannot be reached.
- **Flat black assistant panel.** Removed periodic page backdrop capture (`captureBackdrop` IPC, preload bridge, types, and `usePageBackdrop`) so nothing is captured on a timer while chatting, and switched the assistant panel to a flat black background.
- **UI layout polish.** Fixed flex shrinking and alignment on tab close buttons and prompt composer controls.
- **Architecture docs.** Updated `ARCHITECTURE.md` to reflect the removed backdrop capture.

## Orbit 2.5.2

### Redesigned agent cursor & reload shortcut fixes

- **Redesigned agent cursor and animations.** Replaced the plain agent pointer with a glossy charcoal navigation cursor featuring spring-driven movement, soft motion trails, subtle idle floating, click press and ripple effects, and scroll/typing feedback.
- **Persistent cursor position.** The agent cursor now saves and restores its last position across same-origin page loads (falling back to the viewport center) instead of jumping to the top-left corner, and avoids stalling actions on slow or frozen pages with bounded animation waits.
- **Reload shortcut fix (`Ctrl+R` / `Ctrl+Shift+R`).** Intercepted `Ctrl+R` and `Ctrl+Shift+R` (and `Cmd+R` / `Cmd+Shift+R`) in `BrowserUIController` so they reload or hard-reload the active tab instead of triggering Electron's default menu shortcut and resetting the browser back to the **Get Started** screen.
- **Architecture docs.** Updated `ARCHITECTURE.md` to reflect the current Orbit browser features and version details.

## Orbit 2.5.1

### Google Antigravity: browser OAuth & multi-tier model discovery

- **No CLI required.** Replaced the `agy` CLI bridge with direct browser OAuth (PKCE on `http://localhost:51121/oauth-callback`) and Google Cloud Code API calls, storing OAuth credentials encrypted in Electron's `safeStorage`.
- **Multi-tier model fetching fixes.**
  - Updated the Cloud Code `User-Agent` and `Client-Metadata` headers and prioritized Antigravity's `daily-cloudcode-pa.googleapis.com` endpoint before falling back to `cloudcode-pa.googleapis.com` or sandbox hosts.
  - Refreshes stale/cross-host `project_id` values via `loadCodeAssist` and supports `allowedTiers` + async `onboardUser` long-running operation polling across Free, AI Pro, AI Ultra, Standard, and Legacy tiers.
  - Fixed `parseAntigravityModels` to handle object- and array-shaped `agentModelSorts`, named `MODEL_*` placeholders, `tieredModelIds` / `defaultAgentModelId` fallbacks, and distinct thinking-level suffixes (`Low`, `Medium`, `High`, `Extra`) so models like Gemini 4 Hydrogen are not collapsed or dropped.
- **Tier persistence & UI.** Awaited Antigravity credential/plan synchronization in Electron main so the detected plan displays immediately in **Settings → AI Providers** after **Fetch Models** or **Test Connection**.

## Orbit 2.5.0

Orbit 2.5 lets you use an AI subscription you already pay for (Claude Pro/Max, Google
Antigravity or ChatGPT) instead of an API key. All three sit behind the same
prompt-injection check as every other provider: a chat prompt is classified before any
provider sees it.

### New: subscription providers

Open **Settings → AI Providers** and pick one of the new "(subscription)" entries.

- **Claude Code (subscription).** Uses your Claude Pro or Max plan through the Claude Code
  CLI installed on your computer. Settings opens the official `claude auth login` for you.
  Orbit stores no token: every request is made by the official CLI with your own login.
  It runs without tools and without your Claude Code settings, so it behaves like a plain
  model. The model list matches Claude Code's own `/model` picker.
- **Google Antigravity (subscription).** Uses your Google Antigravity plan through the
  official Antigravity CLI (`agy`). Settings opens the official `agy login`, shows the
  signed-in account, and lists the models your plan offers (`agy models`).
- **OpenAI Codex (subscription).** Uses your ChatGPT Free, Plus or Pro plan through the
  OpenAI sign-in page. The model picker shows a live **usage panel** with how much of
  your 5-hour, weekly or monthly allowance is left, and when each one resets.

All three work in **Chat** and in **Agent Mode**. Sign-in and plan-limit problems show a
plain message: Agent Mode stops when you need to sign in again, and backs off when your
plan's limit is reached.

### Google Antigravity: the official CLI only

Earlier builds connected to Antigravity with their own Google sign-in, which is against
Google's terms. 2.5.0 removes that completely. Orbit now only runs the official `agy`
program, never asks for, reads or stores a Google token, and keeps all traffic inside
Google's own CLI.

Responses through Antigravity now match other providers:

- Each request runs as a tool-less assistant that carries Orbit's own instructions,
  instead of Antigravity's built-in coding agent. Answers follow Kimo's style and the
  agent planner's JSON format, and use about 600 prompt tokens instead of 15,000+.
- The model has no shell, file or browser tools, so a webpage it reads cannot make it act
  on your computer.
- Agent Mode sends the whole page to the model. Before, long pages were cut to fit the
  Windows command-line limit.
- Conversations the CLI would save for each request (about 0.5 MB each) are deleted
  afterwards.
- Attached text files are no longer sent twice.
- A model your account no longer offers now asks you to press **Fetch Models** again.

### Changes

- The prompt box blocks image attachments for Antigravity, because its CLI accepts text
  only. Text files and documents still work.
- Claude Code and Antigravity send earlier chat turns to the model in the same way.
- Provider icons for the new providers in Settings and the model picker.

### Known limits

- Claude Code and Antigravity need their CLI installed and signed in on the same
  computer. Orbit links to the installers when one is missing.
- Antigravity cannot receive images.
- Antigravity support was tested with `agy` 1.5.30. A later CLI update could change how
  headless requests work. If that happens, Orbit shows the CLI's error message and
  does not give a wrong answer.

## Orbit 2.0.0

- Agent Mode plans, checks and finishes tasks more reliably (task brief, self-check before
  "done"), page fullscreen, UI polish.
- The Scan button is now "Orbit Scan".
- The Kimo mascot stops animating when off screen.
