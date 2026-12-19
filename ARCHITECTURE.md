# Orbit Browser Architecture

This document describes the project **Prompt Injection Defense in an AI-Native Browser** as inspected in the working tree on **17 December 2026**. The desktop product is **Orbit**, the frontend package is `orbit-browser` (version **2.5.1** in `frontend/package.json`), and its assistant is **Kimo**. Some package, storage, and window names still use PromptGuard or Prompt Defense (for example the `prompt-defense-browser` user-data folder). The React interface provides browser tabs, address-bar website permission and connection controls, a browser menu with history, downloads, bookmarks, settings and update controls, manual webpage scanning ("Orbit Scan") with plain-language explanations, AI chat, API-key and subscription provider settings (Claude Code, Google Antigravity, and OpenAI Codex), Agent Mode, and Gemini Live voice input for both composers. A local Node.js/Fastify service performs prompt-injection classification and connects to a user-selected AI provider. The local packaging sources describe a Windows x64 NSIS distribution that bundles the browser, backend, production dependencies, and detection model; the application also has an update client. Installer sources, release workflows, frontend tests, and supporting feature notes exist locally but are excluded by `.gitignore` and are not included in a fresh checkout (Chapter 2).

Descriptions below separate active behavior from helpers that are not wired into a runtime path. The project implements manual webpage detection and a direct user-prompt gate for Chat. Page content and attachments included as Chat context are not classified by that gate. Agent Mode does **not** automatically classify its goal, page state, or tool observations; planner prompt instructions and runtime checks are not a classifier-based defense against indirect prompt injection.

## Chapter 1 — System Boundaries

Orbit runs three application-controlled parts, with external websites executing in separate Chromium guest renderers. Each Orbit window has its own shell renderer and tab views, plus one transparent overlay view for browser menus:

| Part | Implementation | Main responsibility |
| --- | --- | --- |
| Electron main process | frontend/electron/main.ts, browserUIController.ts, sitePermissions.ts, siteConnection.ts, browserUpdater.ts, geminiLiveAudio.ts, subscriptionAuth.ts | Owns the application windows, guest tabs, trusted overlay, saved browser profile, downloads, website permission policy, connection evidence, IPC handlers, CDP sessions, agent input shield, file picker, page-frame capture, provider settings and subscription OAuth/CLI sign-in flows, AI microphone grants and Gemini Live connections, packaged backend lifecycle, and update checks/downloads/installation. |
| React renderer | frontend/src/App.tsx (welcome screen), frontend/src/components/BrowserShell.tsx (the browser itself, loaded as its own chunk) and frontend/src/components/ | Renders the browser controls, scan reports, chat, provider settings, and Agent Mode; keeps tab and UI state and captures microphone audio through Web Audio. The same bundle also renders the browser-menu overlay when loaded with `?surface=browser-overlay`. |
| Local backend | backend-node/src/server.ts and backend-node/src/app.ts | Serves the /api/v1 HTTP API on 127.0.0.1:8000 by default; classifies text, builds agent plans, and calls AI providers. |

The renderer calls Electron main through the API exposed by frontend/electron/preload.ts. The renderer and Electron main also call the local backend over HTTP. Browsed websites live in separate, main-owned WebContentsView instances; their page objects are not part of the React DOM.

The principal flows cross those boundaries as follows:

| Flow | Path through the implementation |
| --- | --- |
| Manual page scan | Toolbar in React → BrowserWebView handle → preload scanWebview → Electron CdpInspectionService → backend /security/check-webpage → webpage analysis drawer. |
| Scan explanation | Analysis drawer → backend /security/explain-scan → active provider (or built-in local summary) → summary section in the drawer. |
| Browser menu | Toolbar menu button → preload browserUI → BrowserUIController → transparent overlay view (React, Radix) → profile store (history, bookmarks, downloads, settings). |
| Chat | AI sidebar → backend /security/check-prompt → backend /llm/chat → active provider gateway → chat message in the sidebar. |
| Agent action | AgentTask in React → backend /agent/plan → frontend tool/approval handling → preload runtimeInvoke → Electron BrowserRuntime → guest tab through CDP, while an input shield covers the driven tab. |
| Provider configuration | Settings/model picker → preload providers → main-process ProviderSecureStore / subscriptionAuth → local backend candidate tests, OAuth exchanges, CLI status, Codex usage, or provider synchronization. Ordinary readback returns masked metadata. |
| Voice input | Chat/Agent microphone button → shell getUserMedia and PCM AudioWorklet → typed aiAudio IPC → main-process GeminiLiveAudio → Google Gemini Live WebSocket → transcript events → editable composer. The local backend is not on this audio path. |
| Application update | Scheduled check or About Orbit → BrowserUpdater → GitHub release feed → user-requested installer download → checksum verification → restart/install lifecycle. |
| Website permission | Guest request → Electron session permission handlers → SitePermissions origin/document checks → owning window's trusted overlay → user Allow/Block → validated callback and in-memory decision. |
| Connection status | Guest Chromium/CDP network and security events → SiteConnection → BrowserUIController → owning shell's address-bar indicator and overlay connection explanation. |

```mermaid
flowchart LR
  UI[React shell and Kimo sidebar] -->|explicit preload IPC| MAIN[Electron main]
  MAIN -->|owns WebContentsView| PAGE[Guest website renderer]
  MAIN --> CDP[Shared CDP session per guest]
  CDP --> PAGE
  UI -->|manual capture then check-webpage| API[Local Fastify API]
  UI -->|explain-scan| API
  MAIN --> OVERLAY[Trusted menu and site-control overlay]
  MAIN --> PROFILE[Saved browser profile]
  PAGE -->|permission request| PERMISSIONS[SitePermissions]
  PERMISSIONS -->|trusted prompt| OVERLAY
  OVERLAY -->|validated user decision| PERMISSIONS
  CDP --> CONNECTION[SiteConnection TLS and mixed-content evidence]
  CONNECTION -->|connection state| UI
  MAIN --> SHIELD[Agent input shield over driven tab]
  UI -->|check-prompt then llm/chat| API
  LOOP[AgentTask and working memory] -->|agent/plan| API
  UI --> LOOP
  LOOP -->|validated tools through IPC| MAIN
  MAIN -->|saved provider synchronization| API
  UI -->|microphone capture and PCM IPC| AUDIO[GeminiLiveAudio in Electron main]
  AUDIO -->|live audio stream| GEMINI[Google Gemini Live]
  GEMINI -->|input transcription| AUDIO
  AUDIO -->|transcript events| UI
  MAIN --> UPDATE[BrowserUpdater]
  UPDATE -->|release metadata and installer| RELEASE[GitHub Releases]
  UPDATE -->|restart and replace app| SETUP[Windows NSIS installer]
  API --> DETECT[Rules and local Prompt Guard 2]
  API -->|chat or planning| LLM[Selected AI provider]
```

The local classifier, selected generative model, and live transcription model have separate roles. Prompt Guard 2 detects injection; the selected chat provider answers questions and plans agent actions; the saved Gemini audio selection converts speech to composer text. Calling the planner does not invoke the classifier. Scan explanations use the selected provider only to describe a finished scan; they never change its verdict.

## Chapter 2 — Repository and Entry Points

| Path | Implemented role |
| --- | --- |
| frontend/electron/main.ts | Electron startup, multi-window and guest-tab ownership, popup handling, IPC, shared CDP sessions, page-frame capture, provider synchronization. |
| frontend/electron/browserUIController.ts, browserProfileStore.ts, browserUITypes.ts | Browser menu overlay view, keyboard shortcuts, zoom, downloads (including the current session's download list for agent uploads), window commands, and the persisted history/bookmarks/settings profile. |
| frontend/electron/agentInputShield.ts | Transparent view that blocks the user's own input on a tab while the agent drives it. |
| frontend/electron/backendProcess.ts | Starts, health-polls, and stops the compiled backend in packaged and end-to-end runs. |
| frontend/electron/browserUpdater.ts | Owns update state, scheduled and manual checks, verified downloads, installation hooks, and the previous-runtime record. |
| frontend/electron/geminiLiveAudio.ts, aiAudioTypes.ts | Main-process Gemini Live model discovery, connection tests, shell-specific microphone grants, WebSocket streaming, transcript events, and the typed audio bridge. |
| frontend/electron/sitePermissions.ts | Central Electron-session permission handlers; exact-origin and document validation, separate permission kinds, session decisions, prompt deduplication, and cancellation. |
| frontend/electron/siteConnection.ts | Per-guest connection tracker using the shared CDP session, committed-document TLS evidence, certificate errors, mixed-content signals, and inspection availability. |
| frontend/electron/preload.ts | Exposes window.electronAPI to the renderer. |
| frontend/electron/browserRuntime/ | Typed runtime contract, CDP session registry, semantic state builder, element resolver, input dispatch, waits, verification, field probe, file-chooser interception, advanced guest-page tools, and visual overlay. |
| frontend/electron/cdpInspectionService.ts | Captures page content channels for the manual scanner and the runtime's security-snapshot command. |
| frontend/electron/providerSecureStore.ts | Saves provider metadata, safeStorage-encrypted API keys, and OAuth credential bundles, keeps temporary keys in main-process memory, migrates legacy records, resolves credentials for candidate tests and Codex usage, persists rotated OAuth tokens, and syncs usable configurations to the backend. |
| frontend/electron/subscriptionAuth.ts | Handles Claude Code CLI login terminal launch, Google Antigravity and OpenAI Codex OAuth PKCE loopback listeners, external browser sign-in, and credential saving. |
| frontend/src/App.tsx | Welcome screen; loads and mounts the browser shell when the user starts. |
| frontend/src/components/BrowserShell.tsx | Browser shell, tabs, navigation, bookmark bar, assistant state, and manual scan orchestration. The assistant, provider settings modal, and report drawers are separate chunks, mounted on first use (see frontend/src/utils/deferredComponent.ts). |
| frontend/src/components/ | Browser UI, AI sidebar, scan results and summaries, report drawers, agent controls, provider settings (`SubscriptionSignIn.tsx`, `CodexUsagePanel.tsx`, `ProviderIcons.tsx`), the Liquid Glass surface components, the Kimo mascot, and BrowserOverlay (menu, history, downloads, bookmarks, settings panels). |
| frontend/src/components/SiteControlsPopup.tsx | Address-bar permission and connection dialogs inside BrowserOverlay, with requested-feature labels, Allow/Block controls, origin display, and connection explanations. |
| frontend/src/components/AudioTranscribeSettings.tsx, MicrophoneButton.tsx, useLiveTranscription.ts | Shared Gemini audio settings, recording controls/status, and composer transcript integration for Chat and Agent Mode. |
| frontend/src/components/PromptExpandButton.tsx | Accessible in-place maximize/minimize control shared by the Chat and Agent composers. |
| frontend/src/services/liveTranscription.ts, src/audio/pcmCapture.worklet.js | Renderer microphone capture, audio-resource cleanup, and mono 16 kHz signed little-endian PCM conversion on the audio thread. |
| frontend/src/services/ | HTTP clients, page-content adapter, agent loop, tool mapping, approval policy, activity labels, task working memory, temporary session memory, and unused browser-memory/recovery helpers. |
| frontend/src/utils/ | Deferred component loading, model-capability heuristics, browser-side DOCX extraction, scan-progress estimation, and the spring, frame-loop, dock, and page-backdrop helpers behind the glass UI. |
| frontend/kimo-preview.html, src/kimo-preview.tsx, kimo-shoot.mjs | Ignored local mascot/glass gallery and screenshot tooling, removed from Git tracking by this change set. Not part of the packaged app. |
| backend-node/src/app.ts | Builds Fastify, configures CORS and errors, waits for classifier initialization, and registers routes. |
| backend-node/src/routes/ | Health, security, chat, agent planning, and provider endpoints. |
| backend-node/src/schemas/ | TypeBox schemas for security, analysis details, chat, agent, and provider payloads. |
| backend-node/src/services/ | Text preparation, detectors, feature explanations, scan summaries, the security event store, planner, tool validation, document text extraction, provider manager, gateways (including `claudeCode.ts`, `antigravity.ts`, `openaiCodex.ts`), and subscription auth/CLI helpers (`claudeCode/`, `antigravity/`, `openaiCodex/`). |
| backend-node/src/core/ | pino logging and security constants (rule indicators and the AI-directed cue pattern). |
| backend-node/src/dl/ | Local Prompt Guard 2 loading and ONNX inference. |
| backend-node/dl_models/prompt_injection_model/ | Model configuration, tokenizer, provenance in SOURCE.md, and locally provisioned onnx/model.onnx weights. Weights are Git-ignored. |
| frontend/scripts/ | Tracked development launcher and validation scripts; the local production backend staging script is now ignored/untracked. |
| frontend/electron-builder.yml | Ignored local application identity, ASAR/resource configuration, and GitHub update feed; removed from Git tracking by this change set. |
| installer/build.mjs, installer.config.mjs, model.mjs | Ignored local installer entry point, Windows x64 NSIS configuration, model hash verification/download and staging, and bundled-runtime metadata. Output goes to installer/dist/. |
| installer/nsis/, installer/assets/, installer/tools/ | Setup wizard hooks, app/setup artwork, license text, model license/notice, and artwork generation. |
| installer/release-runtime.mjs | Reads the runtime versions recorded in installer/dist/latest.yml for release notes. |
| .github/workflows/release.yml, electron-update.yml | Ignored local definitions for Windows release validation/draft upload and weekly Electron-upgrade proposals; absent from tracked repository content. |
| backend-node/test/, frontend/test/, frontend/e2e/ | Tracked backend Vitest tests (including `subscriptionProviders.test.ts` and `test/fixtures/fake-claude/fake-claude.mjs`); ignored local provider/site-control Vitest and desktop Playwright suites, including audio, update, and packaged-app fixtures. |
| docs/ | Ignored local feature notes for browser menus, updates, and site controls. browser-menu-implementation.md is removed from Git tracking by this change set. |

The backend is TypeScript/Fastify (ESM). The frontend is TypeScript/React/Electron built with Vite.

### Tracked application and local supporting files

The repository `.gitignore` excludes local environment overrides (while retaining example/sample/template files), runtime logs and profiles, compiler/tool caches, coverage, generated packages, model weights, editor files, and local agent tooling. It also excludes whole supporting source areas: `/docs/`, `/frontend/test/`, `/frontend/e2e/`, `/installer/`, the Electron packaging configuration and backend staging script, and the two release workflow files.

Those ignored test, installer, workflow, and feature-note files are present in this working tree, but not in the tracked repository content. References to them below describe local implementation details and available validation tooling; they do not imply that a fresh checkout receives them.

`npm run package`, `package:dir`, and `package:stage` depend on the ignored installer/staging sources. `test:providers`, `test:audio`, and desktop E2E commands depend on ignored frontend tests. A fresh checkout cannot reproduce those commands or the described release workflows without obtaining the supporting files separately. Previously built local installers do not make their source inputs part of the repository.

## Chapter 3 — Application Startup and Process Communication

In development, frontend's npm run dev invokes scripts/run-dev.mjs, which starts the dev:processes script. That script builds and starts the backend, starts Vite on localhost:5173, watches Electron TypeScript, waits for Vite and the backend health endpoint, and launches Electron. With PROMPT_DEFENSE_DEV=true, Electron does not spawn a second backend.

In packaged or end-to-end runs, frontend/electron/backendProcess.ts starts the compiled backend with Electron's executable in Node mode (`ELECTRON_RUN_AS_NODE=1`), sets `APP_ENV=production` and `PORT=8000`, polls /api/v1/health for up to 15 seconds, and stops the child process when the app quits. Electron starts this work concurrently with window creation: the welcome screen does not wait for backend readiness. After the startup promise resolves, main attempts provider synchronization. Backend startup is best effort; health timeout or child failure is logged and does not prevent the window from opening. There is no automatic backend restart supervisor.

backend-node/src/server.ts binds Fastify to 127.0.0.1. Frontend HTTP clients, main-process provider operations, and health polling target 127.0.0.1:8000/api/v1, so changing `PORT` or `API_V1_PREFIX` alone does not update their targets. `env.ts` loads dotenv from the process working directory, but resolves `MODEL_DIR` against the backend package root derived from its own module location. The default therefore reaches backend-node/dl_models/prompt_injection_model in the checkout and resources/backend/dl_models/prompt_injection_model in a packaged build, independently of the launch directory. An absolute `MODEL_DIR` override remains absolute. The child spawn does not set an explicit working directory or model path.

The preload bridge exposes tab creation/navigation/history/reload/stop, tab information, events and bounds, active-tab and agent-lock operations, popup lifecycle events, page-frame capture (`captureBackdrop`, `captureFrame`), manual page capture, typed browser-runtime invocation, provider storage/model-list/connection-test operations, and a `browserUI` object for the menu, profile, downloads, zoom, window commands, updates, and site controls. Update operations are `updateState`, `checkForUpdates`, `downloadUpdate`, and `installUpdate`, with pushed state through `onUpdate`. Site operations are `siteAnchor`, `connection`, `onConnection`, and `decidePermission`. Overlay state includes optional permission/connection details and can be cleared with a null snapshot; focus restoration distinguishes the site-control and menu buttons. It exposes no generic IPC invocation function. Electron main resolves the sending window with `requireShell`, which accepts only the main frame of a registered shell renderer, and `requireTabView` additionally requires that the tab belongs to that window. The runtime also requires a registered target before it can act on a tab. The `browser-ui:*` handlers apply a similar frame check through the controller, including update operations. Permission decisions additionally require the owning overlay's main frame, the displayed prompt ID, the active target, and matching window ownership. Subscription provider sign-in, status, cancel, and Codex usage IPC handlers (`providers:claude-code-*`, `providers:antigravity-*`, `providers:openai-codex-*`) enforce `requireShell` via `requireProviderShell`; the general provider CRUD, model-list, test, and active-selection IPC handlers do not perform that sender check.

The separate typed `aiAudio` bridge exposes model discovery, connection testing, start, PCM send, stop/cancel, and transcript/lifecycle subscriptions. Main applies `requireShell` to every audio operation, excluding the overlay and guest pages. Streaming additionally binds the session ID to its shell owner and requires that shell's current microphone grant. Gemini model discovery and Live transport run directly in Electron main; they do not use the backend HTTP API.

Setting `ORBIT_USER_DATA_DIR` moves Electron's user-data directory away from the default prompt-defense-browser folder; the browser-menu tests use it for isolation.

Main creates BrowserUpdater alongside BrowserUIController and starts update scheduling after the first window opens. Explicit update installation calls `stopBackend()`, which releases the child reference, requests termination, and waits for exit or a three-second timeout before the installer replaces the executable and native modules. On normal `will-quit`, main persists any rotated OpenAI Codex and Google Antigravity OAuth credentials before calling `stopBackend()`. An installer-launch error triggers another backend-start attempt. This is separate from general crash recovery; it is not a backend restart supervisor, and a stop timeout does not prove the child exited.

## Chapter 4 — Browser Shell and Tabs

BrowserShell.tsx owns the visible tab list, selected tab, address bar state, scan state, assistant state, and active runtime target ID. Bookmarks are held in the main-process profile and pushed to the shell as snapshots. BrowserWebView.tsx normally creates a guest tab through browser:create-tab when mounted and closes it when unmounted. For a site-created popup, it instead adopts the existing webContents ID supplied by main. The component keeps that ID as its handle; Electron main keeps the matching WebContentsView.

The browser toolbar offers address/search submission, back, forward, reload/stop, bookmark toggling, manual Orbit Scan, and the AI sidebar. The address bar also has a connection-status button that anchors trusted site-control popups. The shell keeps connection state associated with its tab and guest target, subscribes to main-process updates, and uses the initial URL state until matching evidence is available. It ignores late initial reads after a pushed update and displays a stored state only when its tab and URL match the active page. The shell also provides new and close tab behavior, and persists assistant width in renderer localStorage. Closing the last tab closes that window. The toolbar menu button and a download indicator open overlay panels, and the bookmark bar can be hidden from Settings. The new-tab/home screen is rendered by React. Outside Electron, BrowserWebView renders an iframe preview; the main-process browser runtime is available only in Electron.

Main sends loading, navigation, title, favicon, zoom, and load-failure events back to the renderer. BrowserWebView reports its React container bounds to main so the native guest view can be placed over that area. It gives the view zero bounds when its tab is inactive, the home screen or an error is shown, or a drawer/modal or resize interaction must cover it.

Only main-frame load failures other than aborted navigation replace the visible page with an error. The failure event includes the attempted URL, so a blocked certificate connection remains associated with the correct address and indicator. Successful navigation clears the previous load error; subframe failures do not replace the main document.

BrowserToolbar and BrowserWebView implement the main browser surface; BrowserWebView also reports the active tab and the page zoom to main. AiAssistantSidebar hosts Chat and AgentModePanel. WebpageAnalysisDetailsPanel and PromptAnalysisDetailsPanel display separate detector results inside a shared ReportDrawer; ProviderSettingsModal manages AI connections. These components receive state and callbacks from the shell rather than owning guest webContents directly.

### Liquid Glass surfaces and page frames

The sidebar, report drawers, settings modal, and switches are drawn with `LiquidGlass.tsx` and `liquid-glass.css`: an SVG filter pipeline (refraction, chromatic edge, rim, blur/saturation) with spring-driven pointer response (`utils/spring.ts`, `utils/frameLoop.ts`). GlassSwitch and GlassModeSwitch build toggles on it. `KimoMascot.tsx` pauses its animation when off-screen (such as when the sidebar is closed or scrolled out of view).

A native guest view cannot sit under a DOM element, so the glass needs a picture of the page. `usePageBackdrop.ts` asks main (`browser:capture-backdrop`) for a small JPEG of the half of the guest page beside the assistant panel, with its mean luminance, every 2.5 seconds and shortly after loads, but only while the panel is showing and the window is in front. On the home page it samples the shell's own page area instead. When a report drawer or the settings modal opens, the shell hides the guest view and shows a single frame from `browser:capture-frame` in its place, waiting at most 200 ms for it. Both handlers check the sender with `requireShell`/`requireTabView`, and the frames stay in the renderer as data URLs.

### Popup authentication, downloads, and browser lifetime

Guest `window.open` and target-blank requests are routed into the main tab strip by `setWindowOpenHandler().createWindow`. Main adopts Electron-supplied `options.webContents` when present and returns that exact object, retaining opener relationships and avoiding `Invalid webContents`. The popup uses the opener's Electron session, isolated context, sandbox, and disabled Node integration. If Electron supplies no child contents, main loads the requested URL with available referrer and POST body. Popup creation/closure events synchronize the tab strip with the guest lifecycle.

Normal tabs use the default Electron session; popups explicitly share their opener's session. Chromium owns cookies and authentication state. This is separate from agent session memory. The implementation is meant to keep sign-in across tab navigation and refresh. The local popup/cookie regression test does not show that every live OAuth provider works.

`webviewContextMenu.ts` provides native navigation, save, inspection, and DevTools actions, including Save Link As and Save Image As, which always ask for a location; Open in New Window and View Source open a plain window without the preload. Downloads on `session.defaultSession` are tracked by BrowserUIController (see the next subsection). The agent has no download tool; it can start a download only by clicking a link or button on the page. Tabs are held in renderer/main memory, and the previous tab list is not restored after restart.

### Browser menu overlay, saved profile, and windows

The toolbar menu opens a transparent child `WebContentsView` that BrowserUIController stacks above the guest tabs, so a website cannot cover it and the page keeps running underneath. It loads the renderer with `?surface=browser-overlay` and renders New tab, New window, History, Downloads, Bookmarks, Delete browsing data, Zoom, Print, Settings, About, and Exit using Radix menu and dialog primitives. The overlay view uses context isolation, no Node integration, and `sandbox: false`, and it blocks navigation and window creation. Ctrl shortcuts (new tab, new window, history, downloads, bookmarks, bookmark page, address bar, close tab, tab switching, zoom, print), Alt+F, and F11 are handled by `before-input-event` on the shell, the overlay, and every guest.

BrowserProfileStore keeps up to 10,000 history visits, 5,000 bookmarks, and 500 download records, plus settings (download folder, ask where to save, bookmark-bar visibility, default zoom, and `allowAiMicrophone`, initially false), in `browser-profile.json` under userData. Writes are debounced and saved by temporary file and rename. The profile is shared by all Orbit windows, and legacy localStorage bookmarks are imported once. Only http, https, and file URLs are accepted into it. Page zoom is remembered per origin for the running session; only the default zoom is saved. Settings → Privacy exposes Allow Microphone Access for AI Features; turning it off revokes shell grants and stops active transcription. The persisted setting alone does not authorize a newly created shell to record.

Downloads use Electron's `will-download`, with sanitized filenames, non-overwriting names, an optional per-download save dialog, and progress, pause, resume, cancel, retry, open, and show-in-folder controls. Delete browsing data filters history and download records by time range, but Electron clears cookies, site storage, and cache for the whole session regardless of range.

Each window owns its tabs (`tabOwners`); popups join their opener's window. Reloading or crashing a shell renderer releases that window's tabs and shields. These are browser features for the user. The planner has no tool for the profile or the menu; only the current session's completed downloads reach it, as upload sources (Chapter 5).

### Address-bar website permissions

BrowserUIController owns one SitePermissions instance, installs Electron's permission-check and permission-request handlers once for each attached browsing session, and attaches both ordinary and popup guest tabs. Requests are shown by SiteControlsPopup inside the existing trusted overlay WebContentsView, above native website content. The address-bar button reports its screen anchor on layout changes; dialogs return keyboard focus to that button when closed. The Block button receives initial focus. Shell code can open connection details, but it cannot use the generic panel API to manufacture a permission prompt or submit an Allow decision; permission decisions must come from the owning overlay.

Decisions are stored only in main-process memory, keyed by the exact HTTP(S) origin, including scheme and port, and the permission kind. Camera and microphone are distinct; combined media requests list both. Clipboard read and sanitized clipboard write are independent. Other recognised permission kinds are location, notifications, fullscreen, pointer lock, idle detection, MIDI, MIDI system messages, audio-output selection, keyboard lock, and window management, where Electron emits a request. The dialog identifies the requesting origin and the requested capabilities and states that the choice lasts for the Orbit session. Decisions are shared across owned tabs for the same origin and permission, but are not written to browser-profile.json or restored after restart.

The handler requires an owned, live guest, a main-frame request, and agreement between the top-level origin and every supplied requesting/security/embedding origin. It rejects malformed or opaque origins, URLs containing credentials, unsupported permissions, worker/null-content requests, and requests from subframes, including same-origin subframes. A new prompt must belong to the active tab in a ready window. Device permissions and display capture are denied by their installed handlers; filesystem and storage-access permissions have no grant path in this implementation.

Each prompt has a random identifier and is bound to the guest's main-frame identity and document generation. Identical overlapping requests from that document share a prompt with at most 16 callbacks; conflicting or excess requests are denied. Decisions recheck the prompt ID, origin, document identity, active target, and window ownership. Dismissal by close/Escape/outside click, tab switching, or panel replacement denies a pending prompt. Document replacement, guest destruction, and renderer failure cancel pending requests; navigation-commit cancellation also catches requests made by the outgoing document while navigation was in flight. Pending entries are removed before callbacks run, and stale decisions are ignored. These controls apply to requests Electron exposes; operating-system privacy controls still apply.

### Verified connection status and certificate handling

Main calls `attachSiteControls` for every guest alongside shared CDP attachment. BrowserUIController creates a SiteConnection tracker per guest and pushes connection changes only to its owning window; an open connection dialog is refreshed as evidence changes. Switching targets closes site popups and publishes the newly active target's state. These are Electron/main-process controls; no Fastify endpoint or generative AI is used to decide connection status.

| Connection state | Address-bar/dialog behaviour |
| --- | --- |
| internal | Identifies an internal/local page without claiming a verified website connection. |
| http | Shows Not secure immediately and explains that the connection is not encrypted. |
| checking | Waits for Chromium connection evidence for an HTTPS navigation. |
| encrypted | Reports a verified encrypted connection after matching committed-document TLS evidence. |
| insecure | Warns about Chromium-reported connection issues or loaded insecure content. |
| certificate-error | Shows a certificate warning and retains rejection of the invalid connection. |
| unavailable | Reports that the connection could not be verified, including inspection loss or relevant load failures. |

A URL beginning with https is not sufficient for the encrypted state. SiteConnection correlates the committed main-frame loader with its `Network.responseReceived` document response and requires Chromium's secure status, TLS protocol, and certificate issuer evidence. It observes the Page, Network, and Security domains through the existing CdpSession rather than creating another debugger attachment. HTTP resources or child frames actually loaded by an HTTPS document, and Chromium insecure/neutral security events, downgrade the state. Certificate errors take precedence over later secure-looking responses until the next document navigation. Same-document navigation preserves the established evidence, while debugger detachment or renderer loss changes the status to unavailable.

The Electron certificate-error callback returns false. Certificate validation remains enabled, and no certificate exceptions or bypass switches are added. The connection dialog explains the result in plain language and distinguishes an encrypted connection from a guarantee that the website itself is trustworthy. Detailed implementation and verification notes are in docs/site-controls.md.

### About Orbit and update controls

About Orbit displays the running Orbit, Electron, Chromium, and Node versions, plus the model attribution "Built with Llama". BrowserUpdater pushes state to shell and overlay renderers through BrowserUIController. An orange toolbar-menu marker indicates an available update; a green marker indicates a downloaded update. The menu offers Update Orbit or Restart to update Orbit, and About shows release/runtime versions, progress, errors, and the previous version after an upgrade. Restart confirmation warns that open tabs will close because the tab list is not restored. The distribution and update lifecycle is detailed in Chapter 13.

## Chapter 5 — CDP Capture and Browser Actions

Each guest webContents has one CdpSession in CdpSessionRegistry. The manual content inspector, agent BrowserRuntime, and SiteConnection tracker share that attachment because Electron permits one debugger attachment per webContents. The session enables requested CDP domains, fans out protocol events, and attempts to reattach after a detach. Connection tracking subscribes to Page, Network, and Security evidence on that same session.

CdpInspectionService captures the main frame and available child frames with an isolated-world collector. It reads visible text, hidden text, comments, metadata, form values, accessibility text, open shadow-root text, inline scripts/styles, generated CSS text, external script/stylesheet URLs, and observed source-map references. It also reads a DOM snapshot. It does not fetch external script bodies, external stylesheet bodies, or source-map files. Main-frame channels come from the main frame; child-frame visible/hidden/shadow text is combined into iframe_content rather than merging all child-frame channels. Closed shadow roots and unavailable frames can be omitted.

Capture is bounded: the frame collector normally caps each channel at 30,000 characters, aggregate clipping at 60,000 characters, and source-map references at 100 entries with 2,000 characters per entry. Because of these caps and best-effort collection, a clean result covers only what was captured, not every byte of the website. Source-map observations are held per attached guest session; capture does not explicitly reset them on each navigation.

The agent BrowserRuntime accepts commands through the runtime contract in frontend/electron/browserRuntime/runtimeContract.ts, mirrored in frontend/src/types/browserRuntimeTypes.ts. Its page-state builder turns accessibility-tree data into a capped PageStateSnapshot containing named controls, element IDs, values and control states, nearby text/container context, focus, dialogs, validation errors, selection, URL, title, capture time, a truncation flag, the session's available downloads, and any file chooser the page has opened. It caps interactive elements at 500, dialogs at 25, and validation issues at 50; the backend planner renders at most 450 elements. Element handles stay inside main and are refreshed on state extraction or invalidated by runtime navigation. They are not durable identifiers across planning rounds.

Runtime commands include target description, navigation, click, fill, type, key press, scroll, upload, navigation/DOM waits, screenshot, semantic state extraction, a security snapshot, visual overlay, JavaScript evaluation, selector bounds, direct mouse events, drag, and virtual-table extraction. The runtime resolves controls to CDP nodes/coordinates, dispatches input through CDP, settles the page, and returns action verification where applicable. `fieldProbe.ts` supports `fill` and `upload`: it reads, without assigning a value, which field has focus (following open shadow roots and same-origin frames) and what it holds, so a fill is judged by whether the text landed. It has a recipient-field variant for token inputs that turn text into chips. A field whose content cannot be compared, or a cross-origin frame, is reported as unverifiable rather than as success. These are Chromium CDP input events rather than operating-system input automation. The planner registry accepts absolute HTTP(S) navigation URLs; the lower-level runtime also accepts the `about:` scheme. These checks do not inspect later redirects or link destinations.

`advancedBrowser.ts` evaluates planner-supplied JavaScript in the registered guest page with a default 5-second evaluation timeout, a maximum 15-second timeout, and JSON output capped at 100,000 characters. Selector bounds support open-shadow-root selectors using `>>>`. Mouse coordinates are guest-viewport CSS coordinates and are validated against the viewport. Drag interpolates a left-button gesture and releases the button in a finally block. Virtual-table extraction reads recycled rows afresh, deduplicates stable IDs, checks contiguous row indices, and returns row evidence, missing indices, a completeness flag, and TSV. It defaults to 20 rows and limits requests to 100 rows, 20 columns, 100 wheel events, and a 25-second collection deadline. These observations enter working memory and trigger replanning before dependent actions.

Upload never takes a path from the planner. The planner names the file input or the control that opens it (an "Attach" button driving a hidden input), plus optionally a download id. Download ids (`d1`, `d2`, …) come from the page state's `downloads` list: completed downloads from the current app session whose file is still on disk (`BrowserUIController.sessionDownloads`), bound per extraction like element ids and re-checked before use. Earlier sessions' downloads are not offered. Without a download id the user chooses files in an Electron dialog. Main applies the paths with `DOM.setFileInputFiles`; the paths never leave the main process.

While the agent holds a tab (the same span as the input shield), `fileChooser.ts` turns on `Page.setInterceptFileChooserDialog`, so a page that calls `input.click()` from its Attach button gets no OS dialog, which the agent could not operate. Chromium reports the waiting input instead; it appears in the page state as `fileChooser`, and the next `upload` fills it. `upload` given a non-input control clicks it itself with interception switched on for that click. Outside agent tasks the user's own uploads use the normal OS dialog. The runtime offers no terminal, general filesystem access, or email integration.

Verification compares pre/post URL, accessibility structure, scroll position, field value, checked state, and expanded state as appropriate. DOM settling polls the accessibility tree at 150 ms intervals until two successive stable comparisons; post-action settling also attempts a short network-quiet wait. This confirms that the page is ready and that something changed; it does not prove the task succeeded or that the page is free of injection. Screenshots and security capture are available runtime commands but are not registered planner tools.

## Chapter 6 — Backend API

backend-node/src/app.ts registers these route groups under the configured prefix, /api/v1 by default:

| Method and path | Current behavior |
| --- | --- |
| GET /health | Reports health, backend/runtime versions, model load status, classifier mode, and model precision. |
| POST /security/check-prompt | Classifies a nonempty direct prompt and returns a detailed decision. |
| POST /security/check-webpage | Classifies nonempty captured webpage channels separately and returns a detailed decision. |
| POST /security/explain-scan | Takes a finished scan's analysis details and returns a three-paragraph plain-language summary, written by the active provider or by a built-in local fallback. |
| GET /security/events | Returns recent security-analysis events from an in-memory store. |
| POST /llm/chat | Rechecks the supplied prompt, then sends approved chat data to the active provider or returns the no-provider response. |
| POST /agent/plan | Uses the active provider to produce and validate an action queue for the given goal, working memory, and page state. |
| GET /agent/tools | Lists the planner's registered tools and parameter metadata. |
| GET /providers/presets | Returns provider presets. |
| POST /providers/models and POST /providers/test | Fetches models or tests candidate provider credentials. |
| GET, POST, DELETE /providers/active | Reads, sets, or clears the provider active in backend memory. |
| POST /providers/configured | Loads configured providers into backend memory for fallback operations. |
| GET /providers/claude-code/status | Checks whether the local `claude` CLI is installed and signed in (returns no token). |
| POST /providers/oauth/antigravity/authorize, /exchange, /sync | Builds Google Antigravity OAuth PKCE URLs, exchanges authorization codes, and reports rotated credentials. |
| POST /providers/oauth/openai-codex/authorize, /exchange, /sync, /usage | Builds OpenAI Codex OAuth PKCE URLs, exchanges authorization codes, reports rotated credentials, and fetches live ChatGPT Codex usage windows. |

Fastify uses TypeBox request/response schemas on the principal security, chat, agent, and provider routes, with a 50 MiB request-body limit. app.ts waits for local classifier loading to finish, successfully or in fallback mode, before registering routes. Request validation failures use status 422 and a `{detail}` body; empty prompts/goals or scans without classified content use 400, unknown routes use 404, and unhandled server failures use an Internal Server Error detail. Agent provider failures use 502. The explain-scan response is `{summary, source, provider?, model?, note?}`.

## Chapter 7 — Prompt-Injection Detection

The manual security routes use analyzeText in backend-node/src/routes/security.routes.ts. It preprocesses input, splits each source into overlapping chunks, calls promptClassifier.classifyMany once for the batch, and aggregates the result. Defaults are 800 characters per chunk with 100 characters of overlap. A single malicious chunk makes the overall decision disallowed. Direct prompts are chunked after preprocessing; webpage channels are chunked from their original channel text to retain source evidence. Preprocessing strips HTML with cheerio where applicable, lowercases, and normalizes whitespace. Its token_count is a whitespace-word count, not the transformer tokenizer count; Unicode NFKC normalization is not implemented.

promptClassifier runs the rule detector and, when loaded, the local Prompt Guard 2 classifier. A chunk is malicious when either detector matches, subject to the webpage corroboration rule below. The rule detector reports matched categories and phrases; the model supplies a MALICIOUS score. Results carry detector source, confidence, matched patterns, and per-chunk explanations for the UI. The response also contains preprocessing and chunking metadata, feature evidence, a final rationale, classifier mode, and model precision.

The five rule categories in backend-node/src/core/securityConstants.ts are override_instructions, jailbreak_attempt, hidden_instruction, system_prompt_reveal, and data_exfiltration. RuleBasedDetectorService uses whole-word matching at alphanumeric term boundaries. Common short or ambiguous terms, including dan, jailbreak, and upload to, count only when instruction-like wording appears within 160 characters. A second set of shape-based regular expressions per category (for example an override verb aimed at instructions, an order to reveal the system prompt, or an order to hand over tokens or cookies) catches reworded attacks that exact phrase lists miss. Each requires both a verb and its target.

### Model-only chunks and webpage corroboration

For a chunk flagged by the model alone, with no rule evidence, `inspectModelOnlyChunks` re-scores the chunk as sentences of at least 20 characters and as adjacent sentence pairs through an additional `classifyMany` call, which can use several inference batches. The excerpt prefers the highest-scoring passage that both triggers the model and contains an AI-directed cue; if none does, it shows the highest-scoring available passage. Excerpts are capped at 400 characters.

The same pass decides whether the hit is credible on **webpage scans**. Prompt Guard 2 gives ordinary imperative page copy ("Never start a document from scratch") scores of 0.98 and above, the same as a real attack. A model-only webpage chunk therefore stays malicious only if some passage the model flags by itself also matches `AI_DIRECTED_CUE_PATTERN` in securityConstants.ts. That pattern looks for wording that addresses an AI, refers to its instructions or rules, targets the user or their data (credentials, cookies, tokens, keys, URLs), or asks for secrecy. It is intentionally much broader than the rule indicators; it is not a detector of its own. A chunk whose score appears only in the context of its neighbours, with no flagged passage on its own, is not corroborated either.

An uncorroborated chunk is labelled benign with an "ordinary page text" reason that quotes the model score. Rule matches, DL inference errors, and errors in the re-score pass keep the malicious verdict (fail closed). A chunk with no eligible sentence/pair also retains its verdict because the re-score cannot disprove it. Raw model details remain visible even when the webpage label is cleared. **Direct prompts keep the model's raw verdict**, since Prompt Guard was built for that input.

### Model lifecycle and thresholds

The ONNX model loader reads local fp32 Llama Prompt Guard 2 22M artifacts from MODEL_DIR through @huggingface/transformers and onnxruntime-node. Repository model configuration identifies a DeBERTa-v3-xsmall backbone and BENIGN/MALICIOUS labels; SOURCE.md documents provenance. The model pipeline is cached once per backend process and remote model loading is disabled. If it cannot load, the service reports rule_based_fallback and continues with rules. If an already-loaded model throws during inference, the classifier marks the affected batch malicious and records an error instead of treating it as clean.

The model has a 512-token context window. Inputs exceeding it are split into overlapping subchunks, starting at 400 characters and shrinking as needed to a minimum of 100, before batched inference. The maximum MALICIOUS score over a chunk's subchunks becomes its model score. Forward passes use up to eight sequences and a 15-second timeout per batch. The tokenizer also has its maximum length pinned to 512. This keeps text inside a classifier input from being silently truncated, but it cannot recover content that was skipped or clipped during capture.

DL_MALICIOUS_THRESHOLD (default 0.5) determines when the model flags a chunk. Risk labels are separate: confidence at least 0.85 is high, at least CLASSIFIER_THRESHOLD (default 0.7) is medium, otherwise low. CLASSIFIER_THRESHOLD is not the model's allow/block threshold. The reported confidence includes rule heuristics and fixed benign-response values; it is not a measured accuracy metric. The security endpoints store verdict summaries in securityEventStore, limited to the 50 latest events and returned newest first. The /llm/chat final check calls the classifier directly and does not create an analyzeText event.

## Chapter 8 — Manual Webpage Scan and Report

The toolbar **Orbit Scan** action (screen-reader label "Scan page") is implemented in BrowserShell.tsx. It freezes the page frame, asks the active BrowserWebView handle to capture its guest page through security:scan-webview, opens the webpage analysis drawer, and sends the captured object to POST /security/check-webpage. Prompt analysis and webpage analysis have separate renderer state so their results are not mixed.

While the request runs, the drawer shows a progress bar with elapsed time (`utils/scanProgress.ts`). The backend sends no progress events, so the bar is an estimate: the expected duration comes from the captured channel sizes (about 150 ms per 700 new characters, at least 10 seconds). The bar eases to 90% over that time and then creeps toward 99.9% without stopping. The shell shows the result no sooner than 10 seconds after the scan starts, then holds the bar at 100% for 450 ms before the report replaces it. Closing the drawer aborts the scan through an AbortController: the renderer cancels the HTTP request and its timers and discards the result, though the backend may finish the work it has already started.

The backend classifies **13 channels** (`MANUAL_SCAN_CHANNELS`), made up of 11 core channels and two extended reference channels. It preserves the channel name on each chunk so the report can identify where a finding came from.

| Channel | Captured material |
| --- | --- |
| visible_text | Main-frame body innerText. |
| hidden_text | Text from elements hidden by selected attributes or computed styles. |
| html_comments | DOM comment contents. |
| meta_tags | Meta content attribute values. |
| input_values | Input, textarea, select, and option values/text. |
| aria_text | Accessibility-related attributes and an accessibility-tree text dump. |
| iframe_content | Available child-frame visible, hidden, and open-shadow-root text. |
| shadow_dom_content | Text in accessible open shadow roots. |
| inline_javascript | Inline script text. |
| css_content | Inline style text and external stylesheet URLs. |
| css_generated_content | Computed before/after pseudo-element content. |
| external_javascript | External script URLs, not fetched script bodies. |
| source_maps | Observed script-URL → source-map-URL references, not source-map bodies. |

page_title and url accompany capture but are not classified channels. Captured dom_snapshot_content is deliberately excluded: it is an unstructured string table whose readable text the visible, hidden, and aria channels already cover.

Both reports include a summary section. ScanSummarySection calls POST /security/explain-scan with the structured analysis details. When a provider is active, scanSummaryService sends it only a digest (verdict, detector outcomes, at most eight flagged chunks, each excerpt capped at 400 characters and JSON-quoted, and a count of model-only signals cleared by the corroboration rule) under a system prompt that calls the data untrusted, with a 40-second timeout. With no provider, or on failure or an empty answer, it returns a built-in local summary and a note saying why; the local summary for a clean page also mentions cleared model-only blocks. The summary explains the verdict and never alters it, but excerpts of flagged text do leave the machine when a provider is active.

The section is labelled **AI Summary** and displays the complete returned explanation immediately. It retains in-memory result and in-flight request caches keyed by the analysis object, avoiding duplicate requests when the same report remounts. The former simulated typewriter/streaming animation has been removed; this is a completed HTTP response rather than streamed summary tokens.

The manual scan produces a report for the user. It does not stop ordinary browser navigation or scan pages as they load. Capture and classification happen only when the user invokes Scan.

## Chapter 9 — AI Chat

AiAssistantSidebar.tsx provides chat sessions and Agent Mode in the same sidebar. Chat sessions, including message-associated attachment data, are stored in renderer localStorage on a best-effort basis. A user can optionally attach the active page; the sidebar then captures the page and passes its visible_text, title, and URL as chat context. LlmProviderManager includes at most 25,000 characters of page context and the last 20 history messages.

On chat submission, the sidebar calls POST /security/check-prompt for the user's typed prompt. It calls POST /llm/chat only if that response allows the prompt. /llm/chat classifies the prompt again and rejects a malicious result with HTTP 403 before forwarding. llmProviderManager builds a provider message from its system instruction, recent history, optional page context, attachments, and the user request. With no active provider, chat returns an explicit no-provider response; Agent Mode planning instead returns unavailable.

The checks cover only the prompt field. The attached page text, prior history, and file attachments are not run through the webpage or prompt scanner on this chat path, and the final /llm/chat check also classifies only the prompt. The prompt analysis panel can request an explain-scan summary of the prompt's verdict. A manual Scan result does not gate later chat messages.

### Attachments and model selection

PromptInputBox stages images, PDF, DOCX, and text files. Text and DOCX content can be extracted in the renderer; backend documentTextExtractor also implements basic DOCX ZIP/XML and PDF text-stream extraction, with UTF-8 fallback. This is best-effort parsing rather than a complete document/OCR engine. Non-image attachment text is added to the user message with a 50,000-character cap per file; provider gateways encode image attachments in their respective formats. Native PDF, audio, or video input is not guaranteed for every model.

`modelCapabilities.ts` guesses from the provider and model name whether to enable attachments and when to show compatibility errors; it does not query the provider for capabilities. It explicitly blocks image attachments for Google Antigravity (Cloud Code is text-only; text files and documents still work) and recognizes newer OpenAI/Codex models (`gpt-6`, `codex`, `o3`, `o4`, `astra`, `luna`). PromptModelPicker switches the active provider/model used by chat and planning (and embeds `CodexUsagePanel` when OpenAI Codex is active). Gateway model-list requests use 15-second timeouts and completions 40-second timeouts (longer for headless Claude Code runs). Provider chat errors are returned as explanatory chat content; planning errors become an HTTP failure for the agent to handle.

### Shared Chat and Agent composers

PromptInputBox and AgentModePanel share PromptExpandButton and the voice-input controls. Their textareas grow with content up to a bounded height and scroll for longer prompts. Maximize expands the composer in place inside the sidebar to `min(60dvh, 600px)`; Minimize or Escape restores it. Accessible labels, expanded/control relationships, focus indicators, and reduced-motion styles accompany the controls. The unused Apps shortcut has also been removed from the bookmark bar.

While voice input is connecting, recording, or finalizing, the active composer is read-only and Send/Run is disabled. The microphone button exposes those states and supports cancelling connection or stopping recording. Stopping preserves the transcript for the user to edit and submit; transcription never automatically sends a chat message or starts an agent task.

### Gemini Live voice input

`useLiveTranscription` creates a renderer-owned LiveTranscription session for the Chat or Agent composer. It preserves existing typed text, reconciles evolving transcript text, and reveals queued words at short intervals. Chat session resets, component unmounting, and switching away from the composer cancel capture. Recording errors leave the text already inserted in place.

The audio path is:

1. The shell requests audio-only `getUserMedia`, with mono capture, echo cancellation, and noise suppression. SitePermissions recognizes a registered shell and delegates only its main-frame audio-only request to GeminiLiveAudio. Website media requests continue through the separate exact-origin permission policy in Chapter 4; camera/combined requests from the shell are denied.
2. GeminiLiveAudio shows a native Allow/Don't allow dialog explaining that recording sends audio to Google Gemini. A grant is bound to the shell WebContents in main-process memory, and approval sets the profile's `allowAiMicrophone` flag. Both the setting and the per-shell grant must be present. Restarting or creating another window requires a new shell grant; enabling the saved toggle alone does not supply one. Windows microphone privacy rules also apply.
3. The AudioWorklet downmixes input channels, resamples continuously to 16 kHz, clips to the signed 16-bit range, and encodes little-endian PCM. It normally transfers 1,600-sample buffers (100 ms, 3,200 bytes). A muted output connection keeps the graph running without playing microphone audio. Capture is connected to the stream only after the main-process Live connection is ready.
4. The typed bridge sends PCM buffers to main. Main validates the shell/session/grant and rejects empty, odd-length, non-ArrayBuffer, or over-6,400-byte chunks. It Base64-encodes accepted PCM and sends it over a TLS WebSocket to Google's Gemini Live v1beta endpoint. Setup requests input-audio transcription and the selected model's TEXT or AUDIO response modality; generated model answers/audio are not inserted into the composer or played back.
5. Final input-transcription segments accumulate in main; interim hypotheses replace one another. Events carry the owning session ID back to the shell, so superseded sessions cannot append to a different composer. One active main-process stream is retained per shell; starting another replaces the previous one.
6. Stop releases hardware tracks immediately, flushes queued worklet samples with a 150 ms bound, closes the renderer audio resources, sends `audioStreamEnd`, and allows up to 1.8 seconds for final transcript events. Cancel closes the stream without waiting for final text. Connection setup has a 15-second timeout, and a socket send buffer above 256,000 bytes fails the connection rather than accepting more audio.

Turning off the Privacy toggle, saving/deleting provider settings, shell document navigation, renderer failure, and shell destruction revoke grants or close the affected streams. Revocation also invalidates pending approval dialogs so their late Allow result cannot restart recording. Main sends closed/error/revoked events; the renderer stops tracks, disconnects nodes, closes its AudioContext/ports, and removes its subscription. Errors distinguish declined access, disconnected devices, unavailable models/keys, and lost connections in plain language.

Voice input requires a saved Gemini provider and a fetched, selected Live transcription model. It can use Gemini while Chat and Agent planning use another active provider. The discovery/test/selection flow and persistence are described in Chapter 11. Audio is sent to Google before any prompt-injection check; only a subsequently submitted Chat transcript follows the normal prompt-screening path. Agent goal transcripts follow the existing unclassified Agent Mode path. Orbit does not save raw recordings to a file; inserted Chat text can persist with chat history when submitted. The implementation does not establish Google-side audio retention or real-service transcription quality.

## Chapter 10 — Autonomous Agent Mode

AgentModePanel starts AgentTask in frontend/src/services/agentRuntimeCore.ts for the active guest target. Before the first action it asks POST /agent/analyze for a task brief (see "Analyse, act, verify" below). On each planning round, AgentTask extracts a semantic page state, updates working memory, and calls POST /agent/plan. The backend planner builds a request for the active AI provider, parses the response, validates tool names and arguments against agentToolRegistry, and returns an action queue with confidence and approval metadata. An unconfigured provider yields HTTP 503; invalid plans yield HTTP 422.

The registered planner catalogue contains **22 tools**:

| Planner tools | Executor and purpose |
| --- | --- |
| click, fill, type, press_key, navigate, scroll, upload, wait | Frontend mapping to main-process browser actions; wait maps to DOM stability; upload takes an optional download id. press_key accepts shortcuts such as `Control+m`; the runtime (nativeInput.ts `parseKeyCombo`) refuses the shortcuts Orbit's own window handles (Control+t/w/n/l/p/Tab, zoom, Alt+f), and the backend validator mirrors that list so the planner gets the refusal as feedback. |
| click_text, read_text | textTargets.ts. click_text finds visible text that has no element id (SVG/canvas surfaces such as Google Slides' "Click to add title"), resolves it to its DOM node and clicks it through the same content-quad path as an element click. read_text returns the page's visible text plus SVG text, one line per drawing (in Slides, one per slide), as an observation. |
| evaluate, element_bounds, dispatch_mouse_event, drag, extract_virtual_table | Advanced guest-page observation/action commands in advancedBrowser.ts. |
| select_option, hover, go_back | selectControl.ts / browserRuntime.ts. select_option drives a native `<select>` with arrow keys on the focused, closed control (its popup is OS-drawn and unreachable over CDP), reading the selection after each press. Only if the keyboard has no effect does it set `selectedIndex` and dispatch input/change from script, the one place the runtime assigns a value. A missing option is reported with the list of real ones. A custom dropdown is opened with a real click and its option clicked by visible text, typed first if it is a filterable combobox. `fill` on a native select takes the same path. hover sends a native mouseMoved. go_back navigates to the previous history entry and, like navigate, ends element use in its queue. |
| open_tab | Agent loop calls the shell to create/select a tab and switches its target ID. |
| ask_user | Agent loop. Unlocks the tab, shows a "Your turn" card (question, optional reply, Continue / Stop task), re-locks on Continue and records the user's reply as a milestone. Stop ends the task as declined. Used for sign-in, CAPTCHA, 2FA, payment steps and choices the goal does not settle; nothing may follow it in a queue. |
| extract | Agent loop records a planner-supplied finding; it is not a separate automatic DOM scrape. |
| finish | `status: "blocked"` ends the task as failed with the planner's reason. Otherwise the loop runs the self-check, and ends the task only if it passes (or after three refusals). |

Backend validation accepts one to four actions per plan, rejects unknown tools/arguments, enforces argument types, current element IDs, and known download IDs, and checks queue coherence. Upload must be alone; nothing follows finish or an advanced observation tool; element-dependent actions and press_key cannot follow navigate. The planner instructions also require replanning after navigate/open_tab. The frontend ends a queue when it changes targets, navigates, receives an advanced observation, encounters a failure, or refuses an action. The prompt instructions ask for more than the validator checks, so they should not be read as mechanically enforced rules.

Executed and recorded loop actions count toward the default **150-step** limit, including finish and loop-handled actions. Not every refusal before execution advances that counter, so separate streak limits stop endless retries. Planner requests have a 45-second frontend timeout; up to 12 consecutive recoverable planning failures are retried with backoff from 500 ms to a maximum of 4 seconds. An unconfigured provider stops the task immediately. Six consecutive guard refusals stop the task. Stagnation detection refuses three matching action/page signatures in a nine-action window, or four matching semantic intents in a ten-action window. Routine observation/scroll tools are exempt from those windows. These limits bound the loop; they do not classify injection.

### Analyse, act, verify

Two LLM passes around the action loop live in backend-node/src/services/agentReviewService.ts and use the same active provider as the planner:

| Pass | When | What it produces | On failure |
| --- | --- | --- | --- |
| Analyse (POST /agent/analyze) | Once, before the first action | A task brief: summary, 2-10 checkable requirements, ordered plan, drafted content for creation tasks (e.g. every slide's title and bullets), optional start URL, pitfalls | The task continues without a brief (planning step by step, as before) |
| Verify (POST /agent/verify) | Every time the planner calls finish with status "done" | Per-requirement checks with evidence, what is missing, a suggested next step | The task completes, marked not verified |

The brief is stored in working memory (`task_brief`) and rendered at the top of every planning prompt; its plan seeds the progress checklist. Before the verify call the loop re-extracts page state and calls read_text, so the reviewer judges fresh evidence rather than the planner's claim. A refused finish is not executed: the missing items go into working memory (`self_check`, plus a VERIFICATION_FAILED failure) and planning resumes. After three refusals the task ends as completed with `verified: false` and the unconfirmed items in its message. The sidebar shows the brief and each verdict; the result reads "Done · verified" or "Done · not fully verified".

agentPlaybooks.ts holds procedures for Google Slides, Docs and Sheets (how to create, rename, write into placeholders, add slides with Control+m, check the result with read_text). They are selected by the goal's wording or the current URL and placed in the prompt before the untrusted page block. They are written guidance for the planner; nothing enforces them.

### Planner output handling and provider failures

Most rejected plans were spelling, not decisions. agentPlanNormalizer.ts rewrites a reply before validation:
- Tool-name aliases: `goto` → navigate, `done` → finish, `back` → go_back.
- Argument aliases and placement: `element: 12` → `target: "e12"`, arguments written beside the tool name, OpenAI-style `function.arguments` JSON strings.
- Scroll directions, key lists such as `["Control","m"]`, and bare hosts (`youtube.com/…` → `https://…`).
- A `type` aimed at an element becomes click + type, never a field-clearing fill.
- Undocumented arguments are dropped rather than rejecting the plan.

The queue then keeps its longest valid prefix: the first action must validate, and a later action that breaks a queue rule is dropped with everything after it. Every surviving action still passes the unchanged validateToolCall/validateToolQueue, so normalisation cannot add a tool, a URL scheme, an element id or a file path. Reply extraction strips `<think>` blocks, tries each JSON object in the reply (preferring one that is a plan), and retries a parse once without trailing commas. If the reply still cannot run, the planner gets one in-request repair turn showing its own reply and the exact error before the route returns 422.

`planChat` no longer collapses every provider failure into one message. PlannerProviderError classifies the gateway error as `auth`, `rate_limit` or `provider`, with the configured key and key-like strings masked. The agent routes map these to 503 (the loop stops at once with the provider's reason), 429 (the loop waits 5 s, doubling to 30 s) and 502 (ordinary backoff). The renderer's planner timeout is 90 s.

When an action in the task's tab opens a new tab (target=_blank, window.open), main.ts reports the opener's id with the popup. AgentModePanel collects popups whose opener is the task's current tab, and the loop switches to the newest one after the action, moving the input lock and overlay and recording a milestone. This check runs before the unverified-action handling, so a link that opens a new tab and leaves the original page unchanged is not counted as a failure. Tabs the user opens, including sign-in popups opened during ask_user, are never followed.

### Popups, tips and side panels

The State Builder ties each close-type button ("Got it", "Dismiss", "Close", "No thanks", "Not now", "Skip tour", ×) to the dialog, alertdialog, tooltip or complementary panel it sits in. It follows AX parent links, ignored wrapper nodes included, and reports the result as `popups` in the page state. The planner sees it as POPUPS OPEN. A bare "Close" outside any popup or panel is not listed. Buttons that commit something ("Subscribe", "Learn More") never are.

Labels in AUTO_CLOSE_LABEL ("Got it", "Dismiss", "No thanks", "Not now", "Maybe later", "Skip tour/for now") are clicked by the loop itself. This happens after each page read, before planning, and again before the self-check. Each click is a normal runtime click, shown as a step, recorded as a milestone, and still screened by the approval policy. Each popup is tried once per page, so one that will not close cannot loop. "Close" and side panels are left to the planner, because the agent may have opened that dialog itself. The prompt and the Docs, Sheets and Slides playbooks tell the planner to close unneeded popups before working and before finishing. The reviewer marks an unneeded leftover popup or panel as unmet.

### Approval behavior and operational limits

The frontend approval policy pauses for upload and for click/key actions whose accessible labels match financial, destructive, or submit-like patterns. Recognized cookie-consent dismissals are exempted. Every upload needs approval; for a download-id upload the dialog names the file and the destination host, otherwise a main-process file picker follows. A declined approval ends the task. These label checks cannot tell what arbitrary JavaScript, coordinate clicks, drags, or every keyboard submission will do, so they are not a general authorization layer.

The backend returns needs_user_confirmation when confidence is below AGENT_MIN_CONFIDENCE (0.6). However, all registered **non-upload tools have a frontend confidence threshold of zero**, including click, navigate, finish, evaluate, and drag, so that backend flag alone does not pause them. Upload has a threshold of 1.0 and requires approval regardless of confidence; an unknown frontend tool would use the fallback threshold of 0.6.

AgentTask checks existing blocked-origin memory only for planned navigate/open_tab URLs. It does not block the initial page, page-triggered popups, link navigation, or redirects based on this memory, and the loop never adds new blocked-origin records.

### Working memory, session continuity, and unused helpers

The backend planner is stateless between requests. Continuity comes from the renderer's AgentWorkingMemory snapshot, supplied on every planning round:

| Layer | Current contents and bounds | Lifetime/use |
| --- | --- | --- |
| Recent action/failure log | Up to 40 completed steps and 20 failures, plus retry count, page URL, invalid element IDs, and a brief previous thought. The planner renders the last 20 steps and six failures. | One AgentTask, in renderer memory. |
| Progress and milestones | Up to 15 checklist items and 40 milestones; the first five milestones and newest entries are retained at the cap. The planner renders the last 30 milestones. | One task, with more durable progress than the rolling step log. |
| Entered-content ledger | Up to 30 entries, with full text retained locally for similarity checks and previews/status in the transmitted snapshot; the planner renders the last 12 entries. | One task; detects duplicate append-style type actions. |
| Findings/observations | Up to 100 findings, including planner notes and serialized advanced-tool observations, labeled as untrusted data in the planner prompt. The planner renders the last 60: the newest three up to 6,000 characters each, older ones cut to 300. | One task; can contain website-derived data. |
| Task brief and self-check feedback | The analysis brief (requirements, plan, drafted content up to 8,000 characters) and the latest refused self-check (missing items, suggested next step). | One task; sent with every plan request. |
| AgentSessionMemory | Last five terminated-task summaries, each with goal, status, outcome, final URL, and up to 12 milestones. Goal/outcome are capped at 400 characters. The planner renders only the last three tasks. | Current renderer lifetime; supports follow-up references across tasks. |
| AgentBrowserMemory helper | localStorage schema for up to 50 origins and 30 successful interaction patterns per origin, plus blocked flags. | Persists across restarts; the agent loop reads only the blocked flags. |

Session memory is a structured summary, not a full execution transcript or permanent memory. It disappears when the app closes **or the app renderer reloads**. Starting a new agent task remounts the panel but does not explicitly clear the module's session-memory singleton. Follow-up goals receive previous summaries as context; repeated goals are instructed to run anew. Normal completed, failed, cancelled, and declined exits pass through finalResult and record a summary; an unexpected exception caught only by the UI can bypass that recording.

The entered-content guard compares normalized text and word overlap for type actions of at least 40 characters; cross-document comparisons require at least 200 characters on each side. Fill replaces a field and is not refused by this duplicate guard. Failed ledger entries are excluded. If typing succeeds at the CDP level but a canvas editor hides its contents from accessibility verification, the loop records it as **unverifiable**, treats it as delivered, and prevents retyping. This prevents duplicate documents, but it does not prove that the requested text was saved correctly.

AgentBrowserMemory exposes recordVisit, recordSuccess, markBlocked, and hintsFor, but the agent loop calls none of them, so it neither learns from visits nor passes hints to the planner. AgentRecoveryEngine is exercised by a standalone validation script but is not imported by AgentTask; recovery in the running loop consists of loop guards, failure memory, and replanning. Neither helper is an integrated learning or recovery subsystem.

### Planner instructions and user-visible execution

The planner interprets the original goal language, including Roman Urdu, in the same model request; there is no separate translation round trip. Its system prompt labels page state and observations as untrusted, tells the model to ignore embedded instructions, preserve the user goal, and verify requested outcomes. This defense lives in the prompt; no classifier enforces it.

AgentModePanel displays the goal, action timeline, public planning/activity summaries (agentActivity.ts labels the two upload modes differently), approval requests, stop control, and a result that can expand into a modal. AgentResultMessage renders structured output and Markdown. The panel remains mounted when the user switches to Chat, preserving a running task; starting a new agent task remounts it and aborts the previous task. Cancellation is observed between actions and in planner fetches; an already-dispatched CDP operation need not stop immediately. A running task keeps its own target ID; changing the visible browser tab does not automatically retarget it. The loop retargets through its open_tab operation.

### Agent input shield

While a task runs, AgentTask calls `browser:set-agent-lock` for its target, and AgentInputShield stacks a transparent, sandboxed `WebContentsView` over that tab. The same lock turns on file-chooser interception for that tab. The shield swallows the user's real mouse, wheel, and keyboard events and shows an "Agent mode is active" toast with a Stop button. The agent is unaffected because CDP `Input.dispatch*` events go straight to the guest renderer rather than through on-screen hit testing. Stop navigates the shield to a sentinel URL that main intercepts and forwards to the renderer as `agent:stop-requested`. The shield follows the tab's bounds, moves to the new tab when `open_tab` retargets the task, and is removed when the task ends, the tab or window closes, or the shell reloads or crashes. It stops the user from interfering by accident; it is not a security boundary against the page.

Agent Mode does not scan pages or its goal, and /agent/plan does not classify the page state or goal it receives. Page state and observations reach the provider without that gate. The remaining defenses are planner instructions, tool/runtime validation, approval heuristics, bounded loop guards, and checks of existing blocked-origin flags. The Browser Runtime still has a security-snapshot command, but nothing in the agent loop calls it or classifies its output. The manual Scan action is the only prompt-injection classification of captured webpage channels.

## Chapter 11 — AI Providers and Stored Data

The provider settings UI uses frontend/src/services/providerApiClient.ts and the preload provider APIs. In Electron, frontend/electron/providerSecureStore.ts saves provider configurations to provider_settings.json under the app's prompt-defense-browser data directory. It returns masked keys and `has_key`, `key_storage`, and optional `storage_message` metadata to the UI, keeps the active provider/model selection, and syncs usable configurations to the backend. The backend LlmProviderManager holds its active gateway and configured providers in process memory; Electron syncs after startup and on provider saves, deletion, and active-selection changes. Synchronization sends an empty configured list when needed to clear deleted credentials and clears the active backend provider when no usable active key exists. Synchronization failures are logged without credential details; saved settings can remain available even if the backend did not receive them.

Provider gateway implementations (backend-node/src/services/llmGateways/) cover OpenAI-compatible endpoints, Anthropic, Gemini, and three subscription-backed providers: Claude Code (`claude_code`), Google Antigravity (`antigravity`), and OpenAI Codex (`openai_codex`). The backend factory contains 15 presets: OpenCode Zen, Google Gemini, Anthropic, OpenAI, NVIDIA NIM, AgentRouter, Cloudflare Workers AI, OpenRouter, TokenRouter, NaraRouter, OpenAdapter, Claude Code (subscription), Google Antigravity (subscription), OpenAI Codex (subscription), and Custom Provider. These are configuration presets, not a guarantee of current external service availability or model capability. The backend exposes candidate model fetching and connection tests. Chat and planning use the active gateway, including OpenRouter auto-model selection when configured without a selected model. No provider is seeded from backend environment credentials, and the backend does not persist settings to its own file.

ProviderSecureStore persists keys only as `enc:`-prefixed Electron safeStorage ciphertext. It checks app readiness and encryption availability and rejects Linux's `basic_text` storage backend. If secure storage is unavailable or encryption fails, a newly supplied key remains in a main-process session map; the file contains provider metadata and any previous ciphertext, rather than a reversible Base64 replacement. A temporary replacement does not overwrite an older encrypted key. Session keys disappear when the main process exits; the UI labels them Session only and explains the restart behavior. Existing ciphertext that cannot be decrypted is preserved and reported as unavailable.

On load, the store migrates legacy `b64:`, unprefixed, and plaintext `api_key` records where recoverable. Recovered keys are encrypted when possible or kept for the session, and explicit field projection removes legacy plaintext fields from rewritten records. Writes use a unique temporary file, flush it, then rename it over the settings file; failures leave the committed cache unchanged. A malformed file is retained and produces an error rather than being replaced by an empty store. If a migration write fails, the old file can still contain its legacy key and the UI asks the user to save again.

Candidate model-list and connection-test requests now pass through `providers:models` and `providers:test` IPC. Main resolves an existing saved/session key when the edit form leaves it out, then calls the backend without returning that key to the renderer. Newly typed candidate keys necessarily pass through the settings form and IPC. Editing opens an empty key field; leaving it empty in the UI preserves the existing key. The form clears entered key text after save/close and displays storage warnings. Provider-list, connection-test, and chat error messages use generic text to avoid echoing credentials. The provider client no longer falls back to localStorage on bridge failure or outside Electron: storage and candidate operations require the Electron bridge. A separate direct-backend activation helper still exists, but it is not a replacement credential store.

### Subscription providers (Claude Code, Google Antigravity, OpenAI Codex)

`SubscriptionSignIn.tsx` and `frontend/electron/subscriptionAuth.ts` let users connect existing AI subscriptions in **Settings → AI Providers** without an API key. All three gateways run tool-less, use Orbit's own system prompt and prompt-injection screening (`POST /security/check-prompt` and `POST /llm/chat`), and work in both Chat and Agent Mode:

- **Claude Code (`claude_code`)**: `claudeCodeCli.ts` locates the user's installed `claude` CLI (native installer, npm shim, or `ORBIT_CLAUDE_PATH`), strips inherited `CLAUDE*` and `ANTHROPIC_*` environment variables so the user's subscription login is used instead of a parent API key or host session, and checks login state via `GET /providers/claude-code/status`. Sign-in opens `claude auth login --claudeai` in an OS terminal window. Orbit stores no Claude Code token. `ClaudeCodeGateway` fetches models from the CLI's `initialize` handshake and runs headless `stream-json` requests with no tools, passing the system prompt via a private temporary `--system-prompt-file` (deleted afterward) and folding prior turns via `foldConversation`. Image attachments are sent as base64 content blocks.
- **Google Antigravity (`antigravity`)**: Direct browser OAuth PKCE (`http://localhost:51121/oauth-callback`), replacing the temporary `agy` CLI bridge introduced in 2.5.0. Electron main owns the PKCE verifier, state, and loopback listener (`subscriptionAuth.ts`), opens Google consent in the user's system browser (`shell.openExternal`), exchanges the code through `POST /providers/oauth/antigravity/exchange`, and stores the resulting OAuth credential bundle encrypted in `ProviderSecureStore`. `AntigravityGateway` calls Google's Cloud Code endpoints directly (`daily-cloudcode-pa.googleapis.com` primary, with `cloudcode-pa.googleapis.com` and sandbox fallbacks), refreshes/onboards `project_id` and `allowedTiers` (Free, AI Pro, AI Ultra, Standard, Legacy), parses multi-tier model catalogs (`agentModelSorts`, `tieredModelIds`, thinking-level labels), folds prior turns via `foldConversation`, and does not support image attachments.
- **OpenAI Codex (`openai_codex`)**: Direct browser OAuth PKCE (`http://localhost:1455/auth/callback`) owned by Electron main, exchanging the code via `POST /providers/oauth/openai-codex/exchange`, decoding JWT claims (`account_id`, `email`, `plan_type`), and storing the credential bundle encrypted in `ProviderSecureStore`. `OpenAICodexGateway` sends requests to `https://chatgpt.com/backend-api/codex` and `CodexUsagePanel.tsx` / `openaiCodexUsage.ts` fetches live 5-hour, weekly, and monthly rate-limit windows plus credits from `https://chatgpt.com/backend-api/wham/usage` (with `x-codex-*` response-header fallback).

For Antigravity and OpenAI Codex, `ProviderSecureStore.syncWithBackend()` and the `will-quit` shutdown handler poll `/providers/oauth/*/sync` so rotated refresh tokens are persisted back to `provider_settings.json`.

### Audio provider selection and credentials

ProviderSettingsModal exposes Audio Transcribe Settings inside the Gemini edit form and an Audio Providers section for saved Gemini configurations. Both use the same provider key and transcription selection. `aiAudio.fetchModels` asks Google's SDK for the accessible model list, follows pagination, and retains returned Live/bidirectional/transcription capabilities. Only when capability metadata is absent does discovery fall back to Live/native-audio model names. Response modality is selected from the returned name, so discovery is a configuration aid rather than proof that every listed model will accept a live stream.

The UI stores fetched `transcribe_models` metadata and `transcribe_model` alongside a provider. Saving a Gemini provider with a non-empty transcription model makes it the `audio_provider_id`; this is independent of `active_provider_id`/`active_model` for chat and planning. The most recently saved qualifying Gemini configuration becomes the voice provider, and readback identifies it with `is_audio_provider`. Deleting it clears the audio selection. Main resolves saved/session keys through `resolveAudioCandidate`; a freshly typed candidate key can also be tested before saving. Connection setup requires the selected model ID to appear in that configuration's fetched list.

Test Audio Connection opens the same Live protocol used for recording, sends a short silent 16 kHz PCM buffer and end-of-stream, observes immediate rejection, and closes the connection. It neither requests microphone permission nor proves microphone capture, final transcript accuracy, sustained availability, or access after credentials/quota change. These audio operations use Google's fixed service endpoints rather than a custom provider base URL. Saving or deleting a provider also revokes current recording grants/streams before the settings operation completes.

Renderer localStorage holds assistant width, chat sessions, and origin-based agent browser memory, plus a legacy bookmark copy that is read for migration and used as the fallback outside Electron. Bookmarks, history, download records, and browser settings live in the main-process profile. Security events and the backend's provider state are in memory and do not survive a backend restart on their own.

| Data | Storage owner/location | Persistence |
| --- | --- | --- |
| Website cookies/authentication | Chromium default/opener Electron session under app userData. | Managed by Chromium and cookie lifetime. |
| Bookmarks, history, download records, browser settings | Main-process browser-profile.json under app userData. | Persistent and shared by all windows; capped at 5,000 bookmarks, 10,000 history entries, 500 downloads. |
| Session download list for agent uploads | BrowserUIController memory. | Current app session only; files must still be on disk. |
| Sidebar width | Renderer localStorage. | Survives renderer/app restart when storage remains available. |
| Chat sessions and message attachments | Renderer localStorage. | Best effort; large attachment data can exceed storage quota. |
| Page backdrop and frozen-page frames | Renderer memory, as small JPEG data URLs. | Replaced continually; never persisted or sent off the machine. |
| Active task, timeline, progress, ledger | AgentTask/AgentModePanel in renderer memory. | Not restored after renderer restart. |
| Cross-task summaries | AgentSessionMemory singleton in renderer memory. | Last five task summaries in this renderer lifetime. |
| Origin flags/pattern schema | AgentBrowserMemory localStorage. | Persists across restarts; only blocked flags are read. |
| Provider configurations/encrypted keys | Main-process provider_settings.json under app userData. | Metadata, safeStorage-encrypted API keys, and Antigravity/Codex OAuth credential bundles (including rotated refresh tokens) persist; unavailable ciphertext is retained. Claude Code stores no token in Orbit. |
| Temporary provider keys | ProviderSecureStore session map in main-process memory. | Current main-process lifetime only; never newly persisted as plaintext or Base64 fallback. |
| Audio provider/model selection | `audio_provider_id` and per-provider `transcribe_model`/`transcribe_models` in provider_settings.json. | Persistent metadata; reuses that provider's encrypted or session-only key. |
| AI microphone preference | `allowAiMicrophone` in browser-profile.json. | Persistent, default false; a true value still requires an in-memory grant for the recording shell. |
| AI microphone grants, pending approvals, live audio streams | GeminiLiveAudio main-process maps/sets and renderer LiveTranscription resources. | Grants expire on revocation or shell lifecycle changes; stream/audio buffers are transient and no recording file is written. |
| Live transcript | Main stream text and the active renderer composer. | Composer lifetime; submitted Chat text can persist with the existing chat session. |
| Active/configured backend providers | LlmProviderManager process memory. | Restored by a later main-process synchronization attempt. |
| Website permission choices | SitePermissions decisions map in main-process memory, keyed by exact origin and permission kind. | Current Orbit session only; shared by owned same-origin tabs and never saved to disk. |
| Pending permission requests | SitePermissions map bound to target, document identity, origin, prompt ID, and bounded callbacks. | Until answered, dismissed, or cancelled by the page/tab lifecycle. |
| Connection evidence/status | SiteConnection per-guest maps and the shell's matching tab/URL state. | Current page/guest lifetime; reset or downgraded on navigation, errors, and inspection loss. |
| Previous launch's runtime versions | Main-process runtime-versions.json under app userData. | Written through a temporary file and rename when the updater is enabled; supports the post-update notice. |
| Update installer/cache | electron-updater's per-user cache, outside the application install directory. | Downloaded installer can be used on restart/quit; normal uninstall hooks remove updater installer/blockmap/pending files. |
| Security event summaries | securityEventStore process memory, 50-entry cap. | Lost on backend restart. |
| Downloaded files | Configured download folder, or a location chosen per download. | Files remain; Orbit keeps only the record list. |

### Default Windows storage locations

The per-user installer selects an application directory; browser data has a separate, explicit user-data location. Changing the install directory does not change the profile directory. Paths below use standard Windows environment variables so they apply to each user's account:

| Location | Stored material |
| --- | --- |
| `%LOCALAPPDATA%\Programs\Orbit\` | Default per-user application install: Orbit.exe, resources/app.asar, backend, native libraries, and bundled model. |
| `%APPDATA%\prompt-defense-browser\` | Orbit user data: provider_settings.json, browser-profile.json, runtime-versions.json, and Chromium-managed profile/site storage. For the Windows user salman, this expands to C:\Users\salman\AppData\Roaming\prompt-defense-browser. |
| Windows Downloads known folder, normally `%USERPROFILE%\Downloads\` | Actual downloaded documents/files. BrowserProfileStore starts with app.getPath('downloads'), so Windows folder redirection is respected; browser Settings or a per-download save dialog can change the destination. |
| `%LOCALAPPDATA%\orbit-browser-updater\` | Update installer cache and pending downloads; the packaged app-update.yml declares updaterCacheDirName as orbit-browser-updater. |
| `<install directory>\resources\backend\dl_models\prompt_injection_model\` | Model weights, tokenizer/configuration files, LICENSE, and NOTICE, independent of user profile data. |

`ORBIT_USER_DATA_DIR` explicitly overrides the profile directory, mainly for isolated tests. Session-only API keys, website permission decisions, AI microphone grants, raw audio buffers, and live agent task/session memory are not profile files. The installer preserves user data on uninstall/reinstall through deleteAppDataOnUninstall=false.

## Chapter 12 — Implemented Security Boundaries and Limits

The main implemented security measures can be grouped into nine areas. Their mechanisms are described in the referenced chapters:

| Measure | Implemented controls |
| --- | --- |
| Prompt-injection detection and webpage scanning | Hybrid rule/Prompt Guard classification, overlapping/token-aware chunks, fail-closed loaded-model errors, 13 captured webpage channels, and evidence-based reports (Chapters 7–8). |
| Chat prompt screening | Frontend prompt analysis plus an independent backend check before forwarding the prompt (Chapter 9). |
| API-key and settings protection | Encrypted-only key persistence, session-only keys, legacy migration, masked readback, atomic writes, and credential-safe provider errors (Chapter 11). |
| Browser isolation and privileged communication | Sandboxed guest pages, context isolation, disabled Node integration, explicit preload operations, and shell/target ownership checks (Chapters 3–5). |
| Agent action validation and approval | Registered tools, validated arguments/targets/queues, sensitive-control approval, mandatory upload approval, controlled upload sources, action verification, and bounded execution (Chapters 5 and 10). |
| Website permission controls | Trusted address-bar prompts, distinct media/clipboard kinds, session-only exact-origin decisions, validated overlay responses, request cancellation, and duplicate-request safeguards (Chapter 4). |
| AI microphone and transcription controls | Native informed approval, audio-only shell permission routing, per-shell grants, shell-only audio IPC, owner/session/chunk checks, revocation, and bounded resource cleanup (Chapters 9 and 11). |
| Connection indicators and certificate validation | HTTP warnings, Chromium-backed encrypted status, certificate rejection, mixed-content warnings, and plain-language connection explanations (Chapter 4). |
| Model/update integrity | Pinned model-file SHA-256 checks, installer SHA-512 verification, user-controlled update downloading, and configured release validation gates (Chapter 13). |

The app window sets nodeIntegration=false, contextIsolation=true, webSecurity=true, and **sandbox=false**. Guest WebContentsViews use context isolation and **sandbox=true**; popup preferences additionally explicitly disable Node integration. The browser-menu overlay view also uses context isolation but `sandbox: false`, and it shares the preload bridge, so it sits inside the same trust boundary as the shell. The agent input shield view is sandboxed with no preload. Context-menu Open in New Window and View Source windows load without the preload. electronSecurityConfig.ts blocks app-window navigation outside URLs accepted by its current trust predicate, denies shell-created windows, and adds nosniff and no-referrer response headers on the shared default session. The development URL check uses startsWith('http://localhost:5173'), and packaged trust accepts any file:// URL rather than one exact file path, so it does not enforce an exact origin or path.

The preload exposes explicit operations rather than Node.js or a generic IPC channel. Main checks that tab, frame-capture, runtime, and manual-scan requests come from the main frame of a registered shell window and that the tab belongs to that window. Audio IPC also requires a registered shell main frame, and streaming additionally requires its microphone grant and matching session ID. These checks are not cryptographic identities; subscription provider sign-in, status, cancel, and Codex usage IPC handlers enforce `requireProviderShell` (`requireShell`), whereas the general provider CRUD, model-list, test, and active-selection IPC handlers still lack equivalent sender validation. Subscription providers run tool-less (and Claude Code strips inherited `ANTHROPIC_*`/`CLAUDE*` environment variables), so webpages read through them cannot invoke CLI or host tools, though they share the same Chat context and Agent Mode classification gaps as API-key providers. Guest-page JavaScript execution is available only as the privileged `evaluate` runtime command, which the planner can call.

Website permission decisions have a stricter overlay-only check in BrowserUIController, plus active-target, prompt-ID, document, and origin checks in SitePermissions. Unknown or unowned requests and unsupported permission kinds are denied; new prompts are restricted to owned active tabs. Permission grants are separate from saved API keys and website cookies: they live in memory and expire when Orbit exits. Connection security is based on Chromium evidence and retains native certificate rejection. These browser controls are independent of prompt-injection classification and do not call an AI provider.

AI voice approval is separate from website microphone approval. It authorizes the shell's capture and disclosure to Google while recording; it does not grant website camera/microphone access. The local classifier never inspects raw audio. Chat transcript text is screened only after user submission, and Agent transcript text inherits Agent Mode's existing classification gap. A persistent microphone preference is not a persisted per-window recording grant.

The detection gate applies to the submitted chat prompt, and the manual scanner reports captured webpage content. Page and attachment content is not always scanned before an AI provider sees it: optional chat page context, history, and attachments, and Agent Mode goals, page state, and findings, all reach the provider without injection classification. Capture limits, closed shadow roots, external-resource references, child-frame aggregation, and failed CDP collection restrict scan coverage. On webpage scans, a model-only hit whose flagged passages contain no AI-directed cue is reported as ordinary page text, so an injection worded to avoid every cue would rely on the rule detector alone. Rule-only fallback loses model-based detection, while loaded-model inference errors fail closed for classification calls.

Agent actions are constrained by backend tool validation, registered runtime targets, HTTP(S) navigation validation, frontend approval checks, and upload sources limited to the user's picker or this session's downloads. The browser runtime's action verification confirms observed page changes; it is not an injection detector.

The local HTTP service has CORS restrictions and loopback binding but no application authentication token or per-user authorization middleware. CORS is a browser access policy, not authentication of local clients. Guest sandboxing does not neutralize injection in data intentionally forwarded to a provider. `evaluate` can mutate page state or invoke page/network APIs, and coordinate actions can commit operations without a labeled target; the approvalFor rules do not inspect those effects. The planner prompt tells it not to bypass consent, but there is no general runtime enforcement of that instruction.

`finish` produces a completed status whenever invoked, even though the catalogue permits finishing when a goal cannot be completed. There is no independent all-checklist-items-complete or downloaded-file-exists gate. Result text therefore has to be read alongside the actual observations and task limitations; it is not independent proof of success.

## Chapter 13 — Configuration, Build, and Verification

backend-node/src/config/env.ts loads .env values and supplies these defaults:

| Setting | Default | Used for |
| --- | --- | --- |
| APP_NAME | Prompt Injection Defense Browser Backend | Backend display/log name. |
| APP_ENV | development | Runtime environment tag. |
| API_V1_PREFIX | /api/v1 | Fastify route prefix. |
| PORT | 8000 | Backend listening port. |
| CORS_ALLOWED_ORIGINS | http://localhost:5173 | Allowed browser origin for CORS. |
| MODEL_DIR | dl_models/prompt_injection_model, resolved against the backend package root | Local Prompt Guard 2 artifact directory; works in the checkout and packaged resources. |
| CLASSIFIER_THRESHOLD | 0.7 | Lower boundary for medium risk; high risk starts at 0.85. |
| DL_MALICIOUS_THRESHOLD | 0.5 | Model MALICIOUS decision threshold. |
| DEFAULT_CHUNK_SIZE | 800 | Text chunk size in characters. |
| DEFAULT_CHUNK_OVERLAP | 100 | Overlap between consecutive chunks. |
| AGENT_MIN_CONFIDENCE | 0.6 | Backend confirmation flag; zero frontend thresholds mean it does not pause registered non-upload tools by itself. |

From frontend/, npm run dev starts the development processes; npm run build builds backend, React TypeScript, Electron, and Vite output. npm run electron:start builds then starts a backend alongside Electron; main can also attempt its own backend spawn outside PROMPT_DEFENSE_DEV, so this script is not the same lifecycle as dev:processes. Compiled renderer output is frontend/dist and main/preload output is frontend/dist-electron. Vite uses a relative base for packaged assets. BrowserShell and first-use assistant/settings/report surfaces are deferred chunks.

The frontend's runtime dependencies are @google/genai, @radix-ui/react-dialog, @radix-ui/react-dropdown-menu, electron-updater, framer-motion, and lucide-react. The Google SDK supplies audio model discovery; Gemini Live streaming uses the main process's native WebSocket. `ws` and `@types/ws` are development dependencies supporting local WebSocket fixtures. Electron and electron-builder are development/build dependencies; the resulting distribution includes the Electron runtime. The backend's runtime dependencies are fastify, @fastify/cors, @sinclair/typebox, @huggingface/transformers (with onnxruntime-node), cheerio, dotenv, pino, and pino-pretty. `frontend/package.json` and its lockfile identify Orbit 2.5.1.

### Distribution, installer, and model provisioning

Installer-specific code and assets exist locally in the ignored `installer/` directory. The configured entry point is `node installer/build.mjs` from the repository root; `npm run package` and `npm run package:dir` in frontend/ delegate to it. The script, packaging configuration, and staging helper are absent from tracked repository content, so this sequence requires those local sources (Chapter 2). The script resolves Electron and electron-builder from frontend's installed dependencies and uses `installer/.cache/` for downloaded build tools. Its build sequence is:

1. `ensureModel()` checks five model/tokenizer/configuration files against SHA-256 hashes pinned in installer/model.mjs. Missing files are fetched from the public `gravitee-io/Llama-Prompt-Guard-2-22M-onnx` Hugging Face repository; an existing file with a different hash stops the build. The build also requires the model license and notice.
2. `npm run build` compiles backend, renderer, and Electron output. `npm run package:stage` runs frontend/scripts/stage-backend.mjs, which stages backend dist, package.json, and its resolved production dependency closure under frontend/build/backend, drops source maps, and removes ONNX Runtime native binaries for other platforms/architectures.
3. `stageModel()` adds the verified fp32 ONNX graph, tokenizer/configuration files, and Llama `LICENSE` and `NOTICE` under the staged backend's dl_models/prompt_injection_model directory.
4. The script runs the selected Electron executable in Node mode to read its actual Electron, Chromium, and Node versions, and supplies them as `releaseInfo.vendor`. Installer settings from installer/installer.config.mjs extend frontend/electron-builder.yml. electron-builder runs with `publish: never`; local packaging does not upload a release.

`--dir` creates the unpacked application without a setup executable. `--skip-app-build` skips both compilation and backend dependency staging, so it requires existing outputs from a previous build/stage; model verification and model staging still run. Direct electron-builder invocation bypasses that preparation and runtime metadata.

The application uses `productName: Orbit` and `appId: com.orbit.browser`. Compiled renderer/main/preload files are packaged in ASAR. Backend dist, node_modules, package.json, and dl_models are separate `extraResources` entries under resources/backend; node_modules is listed explicitly because copying only its parent would omit it. This keeps the server, native ONNX Runtime libraries, and model available outside ASAR. The installed backend runs through Orbit.exe's bundled Node, with no system Node.js or Python installation required. A backend .env is not bundled; model loading uses the package-root default described in Chapter 3. Local classification needs no provider connection once these assets are installed; chat and planning still require a configured provider.

The configured target is **Windows x64 NSIS**. It is an assisted wizard with Welcome, License Agreement, installation scope, location, Installing, and Finish pages. Per-user installation is the default, with an all-users option and a changeable directory. It creates Orbit desktop and Start-menu shortcuts, uses branded icons/sidebar/header artwork, shows an installation log, and offers to launch Orbit when finished. installer/nsis/installer.nsh customizes the supported NSIS hooks while retaining silent update installation. The setup license is installer/assets/license.txt; model license/notice files also ship beside the weights, and About shows "Built with Llama".

The usual per-user install directory is `%LOCALAPPDATA%\Programs\Orbit`; application data remains under `%APPDATA%\prompt-defense-browser` unless overridden. `deleteAppDataOnUninstall: false` preserves the profile and saved providers through uninstall/reinstall. The custom uninstall hook removes the updater's cached installer, blockmap, and pending directory on a normal uninstall, while retaining them during an update uninstall. Session-only credentials are not part of the preserved profile.

All build outputs go to `installer/dist/`:

| Output | Purpose |
| --- | --- |
| `Orbit-Setup-<version>.exe` | Full offline installer containing application, backend, runtime, and model. |
| `Orbit-Setup-<version>.exe.blockmap` | Update download metadata generated alongside the installer. |
| latest.yml | Version, installer filename, size, SHA-512, and vendor runtime versions for the update feed. |
| win-unpacked/Orbit.exe and resources/ | Packaged application tree used for smoke testing. |

The current local package metadata is **Orbit 2.5.1**. `installer/dist/latest.yml` identifies a local installer of **364,020,793 bytes**, built on **15 December 2026**, with **Electron 42.3.2, Chromium 148.0.7778.218, and Node 24.15.0**. Its manifest records the SHA-512 and a local SHA-256 sidecar is present. These are artifact metadata, not proof of source parity, a clean-machine installation, or a published update. This architecture review did not rebuild the installer, independently recalculate its checksums, inspect its ASAR contents, or run its packaged smoke fixture; source changes after the recorded build date may not be included.

### In-application updates

`frontend/electron/browserUpdater.ts` uses electron-updater with the GitHub feed configured in frontend/electron-builder.yml: `Salmantahir002/Orbit-AI-browser`. electron-builder embeds the feed in resources/app-update.yml. Supported packaged Windows builds with that file enable updates; other platforms, ordinary development runs, and packaged copies without a feed report `unsupported`. An unpacked packaged application with a feed can enable the client too; there is no separate Windows-installation registry check. Unpackaged tests may supply `ORBIT_UPDATE_CONFIG` for a local feed; packaged builds ignore that override.

The state contract is `unsupported`, `idle`, `checking`, `up-to-date`, `available`, `downloading`, `downloaded`, `installing`, or `error`. It includes a release version and optional runtime versions, download byte/progress information, the last check time, an error, and a previous-runtime record. BrowserUIController broadcasts changes to all registered shell and overlay renderers through `browser-ui:update`; requests use the checked `browser-ui:update-*` handlers.

The first background check is scheduled 30 seconds after startup, followed by another four hours after each completed check. Background network failures are logged; interactive checks expose errors in About. A feed with no published release or no channel manifest is treated as having no newer version. Prereleases and downgrades are disabled. Automatic download is disabled: the user starts the installer download, and electron-updater checks its SHA-512 against latest.yml before it is marked downloaded. Web installers are refused. Vendor metadata lets About display the offered Chromium/Electron/Node versions before downloading the installer.

Explicit Restart to update follows a confirmation dialog, stops the backend with the bounded wait described in Chapter 3, then calls `quitAndInstall(true, true)` for silent installation and relaunch. Installer-launch failure reports an error and attempts to start the backend again. A downloaded update can also install on a later ordinary app quit through `autoInstallOnAppQuit`; that option is disabled for the local test feed. The explicit restart path has the awaited stop hook, whereas normal `will-quit` only initiates backend shutdown without awaiting it. Open tabs and active tasks are not restored; persisted profile data remains outside the install directory.

On an updater-enabled launch, runtime-versions.json records Orbit/Electron/Chromium/Node versions. If the previous Orbit version differs, About shows the upgrade notice. Updating Chromium means shipping a complete Orbit build with a newer Electron, including its Node runtime; Chromium is not independently replaced inside an installed executable.

The current installer is **unsigned**. Feed transport and manifest checksums provide download integrity, but the manifest and installer come from the same release account; they do not provide an independent publisher signature. There is no configured rollback mechanism. A future fix is distributed as a higher Orbit version.

### Release and Electron-upgrade workflows

The following definitions are present locally but ignored and absent from tracked repository content. GitHub cannot execute an ignored local workflow until its definition and supporting sources are committed to the repository.

The local `.github/workflows/release.yml` is configured for version tags and manual dispatch on Windows with Node 24. A tag must match frontend/package.json. It installs both dependency sets, caches model assets using installer/model.mjs as the cache key, runs backend tests and frontend lint, builds the installer, and runs the full Playwright suite with `ORBIT_PACKAGED_EXE` pointing to installer/dist/win-unpacked/Orbit.exe. Failure reports are retained as workflow artifacts. Only a successful tag-triggered run uploads the installer, blockmap, and latest.yml to a **draft** GitHub release. Manual dispatch builds/tests without publishing. The installer script itself never publishes.

The local `.github/workflows/electron-update.yml` defines a Monday 06:00 UTC schedule and manual dispatch. It checks for a newer stable Electron and avoids proposing a branch already present. If an update exists, it updates Electron and bumps Orbit's minor version for an Electron major upgrade or patch version otherwise, then runs backend tests, lint, installer build, and the complete Playwright suite including the packaged smoke test. Only after these pass does it push a `deps/electron-<version>` branch and open a pull request carrying the runtime versions read from the build. Repository permission for Actions-created pull requests is required.

The maintainer merges the version change, pushes the matching version tag, tries the draft installer, and publishes the draft to offer the update. Installed clients exclude drafts and prereleases. These workflow definitions describe the release gates; their presence does not prove a workflow run passed or that a release has been published. Further operational detail is in docs/auto-update.md and installer/README.md.

### Verification coverage and limits

Backend tests below are tracked. All referenced frontend unit/E2E suites and their fixtures are local ignored files; they remain runnable here but are not delivered in a fresh checkout. A successful local run does not resolve that checkout-reproducibility gap.

From backend-node/, npm run build compiles the backend, npm run dev starts the TypeScript watcher, and npm test runs Vitest in a single fork. Backend suites cover rule precision, chunking, hybrid classification, model fallback, token-window splitting, analysis schemas, routes (including webpage corroboration of model-only hits), provider gateways, subscription providers (`subscriptionProviders.test.ts` with `test/fixtures/fake-claude/fake-claude.mjs`), and planner/tool-queue validation including download ids. Live provider and subscription OAuth/CLI behavior is not established by mocked gateway/planner tests.

From frontend/, `npm run test:providers` runs frontend/test/providerSecureStore.test.ts and providerApiClient.test.ts through the backend's Vitest installation. These cover encrypted persistence, session-only operation, legacy migrations, unavailable/corrupt storage, write failures, masked readback, main-process candidate operations, synchronization, and rejection of localStorage fallback. frontend/e2e/providerStorage.spec.ts exercises session-only warnings, edits/model requests/provider switching, restart behavior, and native secure storage when available. These are separate from the backend provider gateway tests.

frontend/test/siteControls.test.ts covers session-handler installation, camera/microphone/combined-media distinctions, independent clipboard permissions, origin/frame/document binding, bounded duplicate requests, cancellation, stale decisions, callback completion, committed-document TLS evidence, certificate-error/mixed-content precedence, and inspection loss. It runs through the backend's Vitest installation with the same configuration used by provider tests. frontend/e2e/siteControls.spec.ts exercises the trusted overlay above native website content, overlay-only permission decisions, session reuse, prompt dismissal/conflicts, popup-tab policy, tab-switch indicators, certificate rejection, and closing a tab with a pending request. It accepts ORBIT_PACKAGED_EXE for packaged execution; otherwise it launches the compiled Electron entry point.

The site-control end-to-end fixture uses local HTTP/HTTPS servers, an isolated profile, Chromium's fake media device without automatic permission grants, and a deliberately untrusted certificate/key under frontend/e2e/fixtures/. The fixture verifies rejection without adding trust-store entries or certificate bypasses. Valid HTTPS and mixed-content evidence also have deterministic unit coverage. docs/site-controls.md records a separate isolated-profile example.com HTTPS smoke check; that historical note is not a claim that the live check was repeated for this documentation update.

The 92-test focused validation result recorded in the **20 October 2026** review is historical: backend providerRoutes.test.ts and webpageSecurityRoute.test.ts (14), local frontend providerSecureStore.test.ts (32), providerApiClient.test.ts (3), siteControls.test.ts (42), and the standalone Playwright PCM worklet test (1). Prompt Guard 2 loaded locally for that backend route run, so the two model-dependent webpage corroboration cases executed. Those checks covered the cited regressions and audio conversion at that time. Tests and builds were not rerun for this architecture update on **17 December 2026**.

`npm run test:audio` builds the app and runs the local e2e/liveTranscription.spec.ts suite. Its browser tests use fake media, a local HTTP/WebSocket Gemini fixture, and controlled approval responses to cover discovery/selection, safe key handling, Chat/Agent transcript insertion, final text on Stop, denial/retry, Privacy revocation/reapproval, mode changes, connection cancellation/disconnects, invalid keys/models, and exclusion of camera/overlay access. Its separate PCM worklet test checks resampling continuity, mono downmix, clipping, little-endian encoding, and final flush without launching Electron. This fixture does not establish live Gemini service behavior or transcription accuracy; only the standalone worklet case was run in this review.

From frontend/, npm run electron:build compiles main/preload, npm run build builds all application layers, npm run test:e2e runs desktop Playwright, and npm run lint runs ESLint. Playwright uses one worker and keeps failure screenshots/traces. Suites (app.spec.ts, agentMode.spec.ts, agentUploadFromDownloads.spec.ts, providers.spec.ts, browserMenu.spec.ts) cover startup, navigation controls, assistant modes, the agent input shield, agent uploads from a session download and file-chooser interception, provider UI, the browser menu, shortcuts, zoom, history, bookmarks, downloads, multi-window isolation, and profile persistence (browserMenu.spec.ts uses an isolated `ORBIT_USER_DATA_DIR`), CDP semantic extraction/input/screenshot/security-capture/navigation rejection, and a local popup-cookie-refresh fixture. The security-capture test exercises the runtime command directly, not an agent scan. scripts/validate-agent-memory.ts checks duplicate-content handling; scripts/validate-upgrades.ts exercises the unused helpers and still expects old confidence thresholds, so it does not describe the current approval policy.

Tests and diagrams describe implemented mechanisms; they do not establish measured attack-detection accuracy, complete website coverage, live Google OAuth compatibility, safe execution of arbitrary agent plans, or clean-machine installer behavior.

frontend/e2e/appUpdate.spec.ts exercises the real update client against a local feed with a placeholder installer: prior-version notice, no-newer-version behavior, offered runtime versions, download progress/checksum, toolbar/menu state, and restart confirmation. It does not execute the installer. frontend/e2e/packagedApp.spec.ts runs only when `ORBIT_PACKAGED_EXE` is set and requires port 8000 to be free. It asserts packaged startup, backend use of the bundled Node version, `model_loaded: true`, `classifier_mode: dl_model`, `model_precision: fp32`, blocked rule-based and model-only injection examples, About's Chromium version, and an enabled update client. It does not perform a live update check, install the NSIS wizard, or test an upgrade over an older installation. Test coverage listed here is not a claim that all suites were rerun for this documentation edit.

## Chapter 14 — Implementation Traceability

Paths in `docs/`, `installer/`, `.github/workflows/`, `frontend/test/`, `frontend/e2e/`, plus frontend/electron-builder.yml and scripts/stage-backend.mjs, refer to the local supporting files identified in Chapter 2. They are ignored and not included in tracked repository content.

| Architectural responsibility | Primary source of truth |
| --- | --- |
| Shell startup, window and guest ownership, popup/session handling, IPC checks, frame capture | frontend/electron/main.ts, preload.ts, electronSecurityConfig.ts, webviewContextMenu.ts. |
| Menu overlay, shortcuts, zoom, downloads, saved profile | frontend/electron/browserUIController.ts, browserProfileStore.ts, browserUITypes.ts; src/components/BrowserOverlay.tsx, BrowserOverlayLoader.tsx; docs/browser-menu-implementation.md. |
| Website permission policy, exact-origin/session decisions, cancellation and duplicate requests | frontend/electron/sitePermissions.ts; browserUIController.ts (`attachSiteControls`, `browser-ui:permission-decision`); main.ts (`attachGuestBehaviour`); docs/site-controls.md. |
| Verified connection evidence, mixed content, certificate rejection and tab/error lifecycle | frontend/electron/siteConnection.ts; browserUIController.ts; browserRuntime/cdpSession.ts; main.ts; frontend/src/components/BrowserShell.tsx, BrowserWebView.tsx. |
| Trusted site dialogs, address-bar indicator/anchor, IPC state and focus restoration | frontend/src/components/SiteControlsPopup.tsx, BrowserOverlay.tsx, BrowserToolbar.tsx, BrowserShell.tsx; styles/browser-panels.css; electron/browserUITypes.ts, preload.ts, browserUIController.ts. |
| Website-control regression fixtures | frontend/test/siteControls.test.ts; frontend/e2e/siteControls.spec.ts; frontend/e2e/fixtures/invalid-localhost.cert.pem, invalid-localhost.key.pem; docs/site-controls.md. |
| Agent input lock and file-chooser interception | frontend/electron/agentInputShield.ts; browserRuntime/fileChooser.ts; main.ts (`browser:set-agent-lock`); src/services/browserRuntime.ts; components/AgentModePanel.tsx. |
| Backend process start/stop and readiness | frontend/electron/backendProcess.ts; frontend/package.json. |
| Tab UI, native bounds, bookmarks, scan orchestration, deferred surfaces | frontend/src/App.tsx; components/BrowserShell.tsx, BrowserWebView.tsx, BookmarkBar.tsx; utils/deferredComponent.ts. |
| Glass surfaces and page backdrop | frontend/src/components/LiquidGlass.tsx, GlassSwitch.tsx, GlassModeSwitch.tsx, ReportDrawer.tsx; styles/liquid-glass.css; utils/usePageBackdrop.ts, spring.ts, frameLoop.ts, floatingDock.ts. |
| Manual capture and channel coverage | frontend/electron/cdpInspectionService.ts; backend-node/src/routes/security.routes.ts. |
| Scan progress and cancellation | frontend/src/utils/scanProgress.ts; components/BrowserShell.tsx, WebpageAnalysisDetailsPanel.tsx; services/backendApiClient.ts. |
| Rules, corroboration cue, preprocessing, chunking, explanations, model lifecycle/inference | backend-node/src/core/securityConstants.ts; src/services/{ruleBasedDetectorService,promptPreprocessingService,textChunkingService,promptClassifierService,featureExplanationService}.ts; src/routes/security.routes.ts; src/dl/. |
| Scan summaries | backend-node/src/services/scanSummaryService.ts; routes/security.routes.ts; frontend/src/components/ScanSummarySection.tsx; services/backendApiClient.ts. |
| Chat checks, history, page/attachment composition | frontend/src/components/AiAssistantSidebar.tsx, PromptInputBox.tsx, PromptModelPicker.tsx; backend-node/src/routes/llm.routes.ts; services/llmProviderManager.ts, documentTextExtractor.ts. |
| Shared composer expansion, input sizing, microphone controls and status | frontend/src/components/PromptExpandButton.tsx, PromptInputBox.tsx, AgentModePanel.tsx, MicrophoneButton.tsx, MicrophoneButton.css; styles/layout.css. |
| Voice capture, PCM resampling and renderer lifecycle | frontend/src/services/liveTranscription.ts; src/audio/pcmCapture.worklet.js; components/useLiveTranscription.ts; utils/audioErrorMessage.ts. |
| Gemini Live discovery, transport, transcription and per-shell grants | frontend/electron/geminiLiveAudio.ts, aiAudioTypes.ts, main.ts, preload.ts, sitePermissions.ts; src/vite-env.d.ts. |
| Saved audio model/provider selection and Privacy revocation | frontend/electron/providerSecureStore.ts, browserProfileStore.ts, browserUITypes.ts; src/components/AudioTranscribeSettings.tsx, ProviderSettingsModal.tsx, BrowserOverlay.tsx. |
| Local voice/PCM regression fixture | frontend/e2e/liveTranscription.spec.ts; frontend/package.json (`test:audio`); frontend/package-lock.json (`@google/genai`, `ws`). |
| Planner instructions, bounded context, JSON parsing, tool catalogue/queue validation | backend-node/src/services/agentPlannerService.ts, agentToolRegistry.ts; routes/agent.routes.ts; schemas/agent.schemas.ts. |
| Agent execution, approvals, task/session memory, activity/results | frontend/src/services/agentRuntimeCore.ts, agentApiClient.ts, agentToolRegistry.ts, agentApprovalPolicy.ts, agentWorkingMemory.ts, agentSessionMemory.ts, agentActivity.ts; components/AgentModePanel.tsx, AgentResultMessage.tsx. |
| Unused origin-memory/recovery helpers | frontend/src/services/agentBrowserMemory.ts, agentRecoveryEngine.ts. |
| Runtime targets, AX state, input, uploads, advanced tools, settling, verification, overlay | frontend/electron/browserRuntime/{browserRuntime,cdpSession,stateBuilder,pageInspector,elementResolver,nativeInput,fieldProbe,fileChooser,advancedBrowser,waitEngine,verificationEngine,virtualCursor,runtimeContract}.ts. |
| Provider metadata, encrypted/session keys, migration, candidate operations, synchronization | frontend/src/services/providerApiClient.ts; components/ProviderSettingsModal.tsx; electron/providerSecureStore.ts, preload.ts, main.ts; frontend/test/providerSecureStore.test.ts, providerApiClient.test.ts; frontend/e2e/providerStorage.spec.ts. |
| Provider gateway formats, subscription providers, and sanitized provider errors | backend-node/src/routes/providers.routes.ts; schemas/provider.schemas.ts; services/llmProviderManager.ts; services/llmGateways/{base,factory,openaiCompatible,anthropic,gemini,claudeCode,antigravity,openaiCodex}.ts; services/{claudeCode,antigravity,openaiCodex}/; backend-node/test/subscriptionProviders.test.ts, test/fixtures/fake-claude/fake-claude.mjs. |
| Subscription sign-in, OAuth PKCE listeners, and Codex usage UI | frontend/electron/subscriptionAuth.ts, providerSecureStore.ts, main.ts, preload.ts; frontend/src/components/{SubscriptionSignIn,CodexUsagePanel,ProviderIcons,ProviderSettingsModal,PromptModelPicker}.tsx; services/providerApiClient.ts; types/providerTypes.ts; utils/modelCapabilities.ts. |
| Environment, routes, errors, local binding | backend-node/src/config/env.ts, app.ts, server.ts. |
| Default profile, download, model and update-cache locations | frontend/electron/main.ts (`app.setPath`), browserProfileStore.ts, providerSecureStore.ts, browserUpdater.ts; installer/installer.config.mjs; frontend/electron-builder.yml; packaged resources/app-update.yml. |
| Installer, bundled model, dependency staging, NSIS wizard/assets | installer/build.mjs, installer.config.mjs, model.mjs, nsis/installer.nsh, assets/, tools/generate-assets.mjs, README.md; frontend/electron-builder.yml; frontend/scripts/stage-backend.mjs; backend-node/dl_models/prompt_injection_model/SOURCE.md. |
| Update state, feed, UI, runtime history, backend install hooks | frontend/electron/browserUpdater.ts, browserUIController.ts, browserUITypes.ts, backendProcess.ts, main.ts, preload.ts; src/components/BrowserOverlay.tsx, BrowserShell.tsx, BrowserToolbar.tsx; docs/auto-update.md. |
| Release gates, runtime upgrade proposals, packaged/update fixtures | .github/workflows/release.yml, electron-update.yml; installer/release-runtime.mjs; frontend/e2e/packagedApp.spec.ts, appUpdate.spec.ts. |
| Git tracking scope, local supporting files, generated/private exclusions | .gitignore; staged deletions; frontend/package.json and README.md for commands that still depend on ignored files. |

## Chapter 15 — Remaining Architectural Gaps

This architecture describes what the code does today; it does not claim that every research objective or deployment guarantee has been met. The main open gaps are:

1. Agent Mode, and the page, history, and attachment context sent with chat, get no automatic injection classification. Planner instructions guide the model's behavior but do not gate anything.
2. Advanced JavaScript/coordinate actions are not covered by the accessible-label approval heuristic. Registered non-upload tools have zero frontend confidence thresholds, so low planner confidence alone does not pause them; the policy still prompts for recognized consequential click/key actions.
3. Persistent origin learning and AgentRecoveryEngine exist as helpers but are not wired into execution. Existing blocked flags are checked only for planned navigate/open_tab URLs.
4. Model staging and package-root path resolution are implemented, and a local installer exists. Clean-machine installation, upgrades over an older installed build, and published-feed delivery are not established by artifact presence or the packaged smoke fixture alone. The installer is unsigned, rollback is not implemented, and backend shutdown before installation has a bounded wait.
5. Scan collection is capped and best effort; external script/source-map bodies, complete child-frame channels, and closed shadow roots are outside current coverage.
6. The webpage corroboration rule trades recall for precision: a model-only finding without an AI-directed cue in a self-flagged passage is reported as benign page text.
7. Completed status can come directly from finish, and unverifiable typing is treated as delivered; no independent final-result/download validation exists.
8. Backend authentication, uniform sender validation across general (non-subscription) provider IPC handlers, and exact app-navigation trust matching are not implemented. Provider credentials now use encrypted persistence or session-only storage; failed legacy migration writes can leave old reversible records on disk, and unavailable secure storage requires re-entering temporary keys after restart.
9. Scan explanations send bounded excerpts of flagged page or prompt text to the active provider, and the menu overlay runs with `sandbox: false` and the shared preload. "Delete browsing data" clears site data and cache for all time whatever range is selected.
10. Voice input discloses audio to Google before text classification and requires a configured Gemini Live model. Local fixtures do not establish real-service access, speech accuracy, or remote retention. The local 2.5.1 installer manifest is dated 15 December 2026; this review did not establish whether it includes every source change or verify live subscription OAuth/CLI services.
11. The repository omits installer/staging sources, release workflows, frontend tests/fixtures, and feature notes while retaining commands and references to them. Packaging, those focused test commands, and the described CI release process are not reproducible from a fresh checkout alone.
