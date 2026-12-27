# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a Tauri-based desktop voice recording application with real-time audio visualization and AI-powered transcription. The application features:

- Audio capture from system microphones using Rust (cpal library)
- Real-time audio level visualization
- Transcription providers:
  - OpenAI Whisper API (batch processing via WAV file upload)
  - Local `whisper-rs` (offline, native inference with model caching)
- Configurable global keyboard shortcuts (toggle, push-to-talk, show window)
- Multi-window architecture with a main dashboard and floating mini visualizer
- System tray integration with hide-to-tray behavior
- Auto-update system with cryptographic signature verification (tauri-plugin-updater)
- Persistent settings and transcription history using Tauri Store plugin
- Auto-paste transcriptions to active window via keyboard simulation
- Structured logging from Rust to frontend

## Development Commands

### Running the Application

```bash
pnpm tauri dev (not allowed, ask to user to use the command)
```

This runs both the Vite dev server (frontend) and Tauri development build (Rust backend).

### Building for Production

```bash
pnpm build           # Build frontend (TypeScript compilation + Vite build)
pnpm tauri build     # Build complete application bundle
```

**IMPORTANT**: Always use `pnpm tauri build` for production builds, NOT `cargo build`. The Tauri CLI orchestrates the full build process including frontend bundling.

### Building without GPU (Vulkan)

Vulkan GPU acceleration is **enabled by default**. On machines where it causes issues (e.g. Windows MAX_PATH errors during cmake compilation), disable it with `--no-default-features`:

```bash
# Dev
pnpm tauri dev -- -- --no-default-features

# Build
pnpm tauri build -- --no-default-features

# Cargo only
cargo check --no-default-features
```

The app will still work — whisper inference falls back to CPU automatically. It's slower and uses more RAM, but functional.

### Frontend Only

```bash
pnpm dev            # Vite dev server only (port 1420)
pnpm build          # TypeScript + Vite build
```

### Rust Only

```bash
cd src-tauri
cargo build         # Debug build
cargo check         # Fast type checking
cargo tree | grep tauri-plugin-updater  # Verify updater plugin
```

### Release Management

```bash
# Generate update signing keys (only needed once)
pnpm tauri signer generate --write-keys src-tauri/private.key --ci -p ""

# Trial run (builds and signs, publishes nothing)
gh workflow run release.yml -f version=3.x.x -f dry_run=true

# Real release (from main, after adding the CHANGELOG entry)
gh workflow run release.yml -f version=3.x.x -f dry_run=false
```

**Note**: Pushing a tag does not trigger a release. See `docs/GITHUB_RELEASE.md`.

## Architecture

### Multi-Window System

The application uses a dual-window architecture:

1. **Main Window** (`index.html` → `src/main.tsx` → `App.tsx`)

   - Full dashboard with recording controls and transcription history
   - Settings dialog for API configuration, hotkeys, and preferences
   - Hides to system tray on close (doesn't quit)
   - Window state (position, size, maximized/minimized) is persisted via Tauri Store
   - Standard window decorations

2. **Mini Window** (`mini.html` → `src/mini-window.tsx`)
   - Floating audio visualizer (233x42px by default, resizable)
   - Pre-created at startup but hidden by default
   - Shows/hides on recording toggle
   - Positioned at bottom-center of current monitor with 32px margin
   - Transparent, frameless, always-on-top
   - Displays real-time audio bars with recording timer
   - Receives "audio-level" and "recording-state" events from Rust backend

Both windows are defined in Vite's multi-page configuration (`vite.config.ts` rollupOptions.input).

### Rust Backend Architecture

Located in `src-tauri/src/`:

- **`main.rs`**: Entry point, delegates to library
- **`lib.rs`**: Tauri setup, window management, global shortcuts, system tray, window state persistence, and all Tauri command handlers
- **`audio.rs`**: Audio recording implementation using cpal with stream lifecycle management
- **`transcription.rs`**: Audio file I/O (WAV), OpenAI Whisper API integration, recordings cleanup, and legacy directory migration
- **`transcription_local.rs`**: Local `whisper-rs` inference with model + state caching, model download from HuggingFace
- **`updater.rs`**: Auto-update functionality with download progress tracking and signature verification
- **`logging.rs`**: Custom tracing layer that emits structured logs to frontend via Tauri events

#### Audio Recording Flow

1. **Device Selection**: `get_audio_devices()` lists available input devices via cpal with default device detection
2. **Recording Start**:
   - `start_recording()` increments stream ID counter, clears buffer, builds audio stream
   - Stream uses `std::mem::forget()` to keep it alive (intentional leak)
   - Stream ID mechanism prevents old stream callbacks from interfering when restarting
   - Audio callback runs continuously, converting samples to i16, calculating RMS
   - Handles mono/stereo/multi-channel → mono conversion via averaging
   - Emits "audio-level" events (0-1 normalized, 50x amplification) for real-time visualization
   - Uses device native sample rate for compatibility (16000, 44100, 48000, etc.)
3. **Recording Stop**:
   - Sets `is_recording` flag to false (stops callback processing)
   - Waits 50ms for stream to stop
   - Returns captured i16 samples from buffer along with sample rate

#### Global Shortcuts Architecture

Located in `lib.rs:458-588`:

The application supports three configurable hotkeys:

- **Toggle Recording** (default: Ctrl+F11): Start/stop recording, show/hide mini window
- **Push-to-Talk** (default: Ctrl+F12): Record while pressed, transcribe on release
- **Open Window** (default: Ctrl+Alt+O): Show and focus main window

**Hotkey Management Flow**:

1. Hotkeys loaded from settings store on startup (`load_hotkey_config`)
2. Frontend can update hotkeys via `update_hotkeys()` command
3. Conflict validation prevents duplicate shortcuts
4. On update, old shortcuts are unregistered, new ones registered
5. Rollback on failure to maintain working state
6. Hotkey handlers use shared helper functions (`start_recording_shortcut`, `stop_recording_shortcut`, `show_mini_window`, `hide_mini_window`)

**Recording from Shortcuts**:

- Toggle/PTT shortcuts trigger audio capture in Rust
- On stop, audio samples emitted via "audio-captured" event to frontend
- Frontend's Dashboard listens and auto-transcribes via `transcribe_audio()` callback

#### Window State Persistence

Located in `lib.rs:209-336`:

- Main window geometry (size + position) and state (normal/maximized/minimized) saved to Tauri Store
- Geometry only saved when in "normal" state (not maximized/minimized)
- Uses WIDTHxHEIGHT+X+Y format for storage
- Window state restored on app launch before showing window
- Changes captured on resize, move, and close events
- Supports `--minimized` flag for autostart without showing window

#### Transcription and Keyboard Paste

Located in `lib.rs:633-729` and `transcription.rs`:

**Transcription Flow**:

1. Frontend calls `transcribe_audio()` with samples, sample rate, API key, language, keep_last count
2. Audio saved to WAV file in `%APPDATA%/com.nolyo.lexena/recordings/` with timestamp filename
3. Legacy recordings directory (`%APPDATA%/voice-tool/recordings/`) migrated on first run
4. WAV file sent to OpenAI Whisper API with language code (ISO-639-1 first 2 chars)
5. Old recordings cleaned up, keeping only last N files
6. Transcription text and audio path returned to frontend

**Auto-Paste Feature**:

- If enabled, transcription copied to clipboard via `clipboard-manager` plugin
- `paste_text_to_active_window()` simulates Ctrl+V using enigo library
- 50ms delay between clipboard write and paste for reliability

#### Streaming Mode (live transcription, cloud-only)

Located in `src-tauri/src/streaming.rs` + `src/hooks/useStreamingSession.ts`:

- Setting `streaming_mode` (default false), effective only when provider is LexenaCloud
  and the user is cloud-eligible; `CloudContext` pushes the combined flag to Rust via
  `set_streaming_enabled` (same pattern as `set_cloud_gate`)
- Rust: the audio callback feeds an optional tap (`AudioRecorder.chunk_tap`) into a
  worker thread running `SpeechSegmenter` (pure state machine, 20ms RMS windows,
  adaptive threshold, cuts at ≥600ms pauses, min 1.4s / force-cut 15s, click guard);
  segments emitted as `streaming-chunk` events; `streaming-session-started/-end/-cancelled`
  frame the session. Wired in both start paths (command + hotkey), never in the mic-test
  monitor. On hotkey stop with an active session, `audio-captured` is NOT emitted
- Frontend: `useStreamingSession` uploads chunks sequentially through the existing
  `transcribeCloud` (billing/quota unchanged, idempotency key per chunk), assembles
  ordered text (`src/lib/streaming/assembler.ts` + `session.ts`, both unit-tested),
  broadcasts `streaming-transcript` (consumed by the mini window and the home hero card),
  and on session end hands the text to the standard finalization (post-process →
  snippets → history entry with `isStreaming: true` → paste)
- Error policy: quota/auth → abort + stop recording; isolated network failure → chunk
  skipped (warning toast at the end); >2 consecutive failures → abort
- Design spec: `docs/superpowers/specs/2026-07-02-streaming-transcription-design.md`;
  E2E checklist: `docs/v3/streaming-e2e-checklist.md`

#### Voice Edit (AI on the selection, system-wide)

Located in `src-tauri/src/commands/selection.rs` + `src-tauri/src/voice_edit.rs` +
`src/components/voice-edit/` + `src/hooks/useVoiceEdit.ts`:

- Setting `voice_edit_hotkey` (default `Ctrl+F9`, empty = disabled) + `voice_edit_primary_lang` /
  `voice_edit_secondary_lang`. Surfaced in Settings → Shortcuts (`ShortcutsSection` row +
  `VoiceEditCard`)
- Flow: hotkey → `capture_selection_inner` (reads the clipboard → clears it **only if it
  held text** → simulated `Ctrl+C` via enigo → reads back → restores the previous text, and
  records the source `HWND` from `GetForegroundWindow`) → `voice-edit-open` event → overlay
  window shown → mic opened for a single instruction
- **Clipboard rule**: a non-textual clipboard (image, files, RTF) is never written to — the
  plugin cannot read it back, so clearing it would destroy it. The cost is that a capture
  started from an empty/non-textual clipboard leaves the copied text there, exactly like a
  manual `Ctrl+C`
- **Capture happens before the overlay is shown** — the simulated `Ctrl+C` goes to whichever
  window holds the focus
- `voice_edit.rs` reuses the streaming `SpeechSegmenter` with its own profile
  (`silence_gap_ms: 800`, `min_segment_ms: 400`) and stops at the **first** complete segment.
  `streaming.rs` is untouched. A 30 s **absolute deadline** closes the mic if nothing is said
  (a per-`recv` timeout would be rearmed forever — the audio callback pushes batches whether
  or not anyone is speaking)
- **Recorder ownership** is the tap slot: `VoiceEditRuntime.tap` is `Some` exactly while a
  Voice Edit capture owns the mic. `is_capture_active` gates the record/PTT shortcuts (they
  stand down, so the instruction is never shipped as `audio-captured` and pasted), and
  `stop_instruction_capture` is a no-op unless it can take the tap (so Escape or a palette key
  in the overlay can never kill a dictation). Conversely Voice Edit is refused while a
  dictation runs, with a `voice-edit-blocked` event so the renderer can toast
- The overlay (`voice-edit.html`, capability `voice-edit.json`, pre-created hidden at startup
  like the mini window) is a **passive display**: it captures digit keys and Escape, and emits
  `voice-edit-run` / `voice-edit-retry` / `voice-edit-close`. It is `focusable(true)`, unlike
  the mini window. It mounts no auth/cloud provider — that was the detached-notes failure mode
  — but it does call `bootstrapSecondaryWindow()` for theme + `language-changed`, like the
  mini and detached-note windows
- **Mic feedback**: `start_instruction_capture` emits `voice-edit-listening`
  (`{ sessionId, timeoutMs }`) *only* on the success path; the overlay swaps its static
  prompt for `VoiceEditMicMeter` (live bars off the existing `audio-level` broadcast + a
  draining 30 s gauge). The meter is never rendered speculatively — "is the mic on" must not
  be a guess. It clears on any transition out of `listening`
- `useVoiceEdit` (mounted once in `Dashboard`) owns everything needing settings/auth/cloud:
  eligibility gate (upsell **before** any network call), the captured selection (from
  `voice-edit-open`, which is what the dictated-instruction path applies the prompt to),
  instruction transcription via `transcribeCloud`, LLM call via the **unchanged**
  `notes_assist_cloud`
- **Both sides run `nextVoiceEditState`**: the overlay applies `palette-key` / `retry` locally,
  `useVoiceEdit` mirrors them and pushes machine *events* (not raw states) over
  `voice-edit-state`. That mirror is what lets a palette key that won the race drop the
  in-flight instruction before it is billed
- Replacement (`replace_selection`) does `SetForegroundWindow` + `type_text_at_cursor`, always
  — Replace is an explicit action, so it ignores `insertion_mode` exactly like the repaste
  shortcut. **Known risk**: Windows restricts `SetForegroundWindow`; if it fails, the text
  stays in the overlay and on the clipboard. Case 1 of the E2E checklist is the blocking
  validation
- Prompts and action labels live in i18n under `voiceEdit.*` (same pattern as `ai-prompts.ts`),
  with a Voice-Edit-specific suffix — the notes one preserves *Markdown*, which would paste
  back as literal asterisks here
- **Not shipped**: palette action customisation (labels/prompts are fixed)
- Design spec: `docs/superpowers/specs/2026-07-25-voice-edit-design.md`;
  plan: `docs/superpowers/plans/2026-07-25-voice-edit.md`;
  E2E checklist: `docs/v3/voice-edit-e2e-checklist.md`

#### Auto-Update System

Located in `updater.rs`:

**Update Flow**:

1. **Availability Check**: `is_updater_available()` returns false in dev mode or when running as portable (not installed)
2. **Update Check**: `check_for_updates()` queries GitHub Releases for `latest.json`
3. **Download**: `download_and_install_update()` downloads signed installer with progress events
4. **Verification**: Signature verified against public key in `tauri.conf.json`
5. **Installation**: On success, app restarts automatically with new version

**Frontend Integration**:

- `UpdaterContext` checks for updates 10 seconds after startup (if enabled in settings)
- `UpdaterTab` component in settings dialog for manual checks
- Header notification button when update available
- Download progress bar during update
- Settings toggle for automatic update checking

**Security**:

- All updates cryptographically signed with private key (stored in GitHub Secrets)
- Public key embedded in `tauri.conf.json` for verification
- HTTPS-only downloads from GitHub Releases
- Signature mismatch blocks installation

**Release Workflow** (`.github/workflows/release.yml`):

- Started manually (`workflow_dispatch`) with a version and a `dry_run` flag (on by default); pushing a tag does nothing
- Jobs: `prepare` → `build` (Windows, no secret) → `sign` (environment `release`, manual approval) → `publish`
- Publishes the NSIS installer, the portable exe, the portable MCP zip, checksums, `latest.json` and `latest-beta.json`
- `-beta.N` versions are published as prereleases for the beta channel
- `main` is protected: the version bump and `releases.json` land on a `release/vX` branch to merge by pull request
- `VITE_*` production values come from repository variables (`.env.production` is gitignored)
- Setup and usage: `docs/GITHUB_RELEASE.md`. Local fallback: `scripts/make-release.ps1`

#### Logging System

Located in `logging.rs`:

- Custom `TauriLogLayer` implements tracing subscriber
- All Rust logs (info, warn, error, etc.) emitted as "app-log" events to frontend
- Frontend hooks (`useAppLogs`) can subscribe to display logs in UI
- Log format includes timestamp, level, and message
- Filter: INFO+ for lexena_lib crate, WARN+ for dependencies

### Frontend Architecture

Built with React 19, TypeScript, and Tailwind CSS v4.

**Component Structure**:

- `Dashboard` (main orchestrator): Manages recording state, handles Tauri commands, listens for "audio-captured" and "recording-state" events
- `RecordingCard`: Recording controls UI with toggle button and status
- `TranscriptionList`: List of past transcriptions with delete/copy actions
- `TranscriptionDetails`: Detail view sidebar with audio playback
- `MiniWindow`: Standalone mini visualizer with 16 animated bars and recording timer
- `SettingsDialog`: Multi-tab configuration (API keys, hotkeys, audio devices, general settings, updates)
- `UpdaterTab`: Update checker and installer UI in settings dialog
- `DashboardHeader`: Header with update notification button
- `LogsTab`: Real-time Rust log viewer in settings dialog

**State Management**:

- React Context for settings (`SettingsContext`), updater (`UpdaterContext`), and shared state
- Custom hooks for data persistence and logic:
  - `useSettings`: Settings CRUD via Tauri Store plugin
  - `useTranscriptionHistory`: Transcription history persistence in IndexedDB
  - `useAudioDevices`: Audio device list loading
  - `useSoundEffects`: Start/stop/success sound effects
  - `useAppLogs`: Subscribe to Rust tracing logs
  - `useUpdater`: Auto-update checking, download, and installation with progress tracking

**Tauri Integration**:

- Commands invoked via `@tauri-apps/api/core` invoke()
- Events via `@tauri-apps/api/event` listen()/emit()
- Persistent storage via `@tauri-apps/plugin-store` Store
- Clipboard operations via `@tauri-apps/plugin-clipboard-manager`

### Key Technical Details

**Audio Processing**:

- Sample rate: Uses device native rate (typically 16000, 44100, or 48000 Hz)
- Buffer type: `Vec<i16>`
- RMS calculation for visualization with 50x amplification factor (src-tauri/src/audio.rs:276)
- Multi-channel → mono conversion via averaging (audio.rs:254-259)
- Stream lifecycle managed via stream ID counter to prevent callback interference

**Window Lifecycle**:

- Main window close prevented, hidden instead (lib.rs:832-840)
- Mini window created at startup (`create_mini_window`, lib.rs:732-749), toggled via show()/hide()
- Mini window positioned at bottom-center of current monitor (lib.rs:338-371)
- System tray provides "Afficher" (Show) and "Quitter" (Quit) menu items (French UI)

**Recordings Directory Migration**:

- Legacy path: `%APPDATA%/voice-tool/recordings/`
- New path: `%APPDATA%/com.nolyo.lexena/recordings/` (resolved via `app.path().app_data_dir()`, identifier `com.nolyo.lexena`)
- Automatic migration via rename (fallback to copy) on first run (transcription.rs:38-78)
- Note: pre-rebrand installs created `%APPDATA%/com.nolyo.voice-tool/recordings/`; manual copy required (no auto-migration from old identifier)

**Build System**:

- Vite for frontend bundling
- Tauri CLI orchestrates Rust compilation and frontend bundling
- Frontend dev server runs on port 1420
- TypeScript path alias: `@/` → `./src/`

## Important Notes

- The lib crate is named `lexena_lib` (with underscore) to avoid Windows-specific naming conflicts with the `lexena` binary (Cargo.toml:18)
- Audio stream is intentionally leaked via `std::mem::forget()` and controlled by `is_recording` flag and stream ID counter
- The mini window must be created at startup for instant display; creating on-demand causes noticeable lag
- Always use `pnpm tauri build` for production builds, not `cargo build` alone
- UI text is primarily in French (menu items, error messages, etc.)
- Autostart feature uses `tauri-plugin-autostart` with `--minimized` flag support
- Settings and transcription history are persisted separately (Store plugin for settings, IndexedDB for transcriptions)
- **Update Signing Keys**:
  - Private key (`src-tauri/private.key`) is gitignored and stored in GitHub Secrets as `TAURI_SIGNING_PRIVATE_KEY`
  - Public key (`src-tauri/private.key.pub`) is committed and embedded in `tauri.conf.json`
  - NEVER regenerate keys or modify public key in `tauri.conf.json` unless creating a new signing identity
  - See [docs/UPDATER_SETUP.md](docs/UPDATER_SETUP.md) for complete setup guide
- Auto-updater is disabled in development mode and for portable installations (not in Program Files or AppData)

## V3 Documentation

- `docs/v3/` — sous-épiques v3 (comptes, sync, billing)
- `docs/v3/runbooks/` — rotations, backups, incidents (cf. `docs/v3/runbooks/README.md`)
- `docs/v3/compliance/` — registre GDPR, base légale
- `docs/v3/ops/` — bootstrap infra (Supabase, Cloudflare Pages) et checklist 2FA
- `docs/superpowers/plans/` — plans d'implémentation actifs (les sous-épiques clôturées sont dans `docs/archive/superpowers/plans/`, dont `2026-04-24-v3-sub-epic-00-security-foundations.md`)
- `docs/archive/` — plans/specs des sous-épiques livrées (≤ 2026-05-19) + research POC, conservés pour mémoire

### V3 Auth (livré sous-épique 01)

- Backend auth : `src-tauri/src/auth.rs` (keyring + oauth nonce + deep link parsing + 11 tests unitaires)
- Deep link scheme : `lexena://auth/callback?type=<magiclink|oauth|signup|recovery|email_change>&...`
- Frontend client Supabase : `src/lib/supabase.ts` (env vars `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` dans `.env.local` gitignored)
- État global : `src/contexts/AuthContext.tsx` + `src/hooks/useAuth.ts`
- Écrans auth : `src/components/auth/*` (AuthModal, Login, Signup, Reset×2, 2FA Challenge, 2FA Activation, RecoveryCodesPanel, AccountCTA, PasswordStrengthMeter)
- Settings tabs : `src/components/settings/sections/AccountSection.tsx` + `SecuritySection.tsx` + `DevicesList.tsx` (visibles uniquement signed-in)
- Pwned passwords : `src/lib/pwned-passwords.ts` + liste embarquée top-10k SHA-256 (9999 entrées)
- Migrations Supabase : `supabase/migrations/20260501*` (user_devices, rate_limit_log, recovery_codes, new_device_trigger, account_deletion)
- Page callback : repo séparé `voice-tool-auth-callback` déployé sur Cloudflare Pages (`lexena-auth-callback.pages.dev` après rebrand — penser à mettre à jour le repo callback pour rediriger vers `lexena://`)
- Supabase CLI : `pnpm exec supabase <cmd>` (dev dep du projet)

### V3 Sync settings (livré sous-épique 02)

- Backend Rust : `src-tauri/src/sync.rs` (commandes filesystem backups + export download)
- Sync engine TS : `src/lib/sync/` (types, mapping, _mutex, queue, backups, merge, client, stores snippets/dictionary, schemas Zod)
- Context : `src/contexts/SyncContext.tsx` + hook `src/hooks/useSync.ts`
- Stores locaux : `sync-snippets.json` + `sync-dictionary.json` + `sync-queue.json` + `sync-meta.json` (Tauri Store plugin)
- Edge Functions : `supabase/functions/sync-push/`, `supabase/functions/account-export/` (déploiement distant encore à autoriser)
- Tables Supabase : `user_settings`, `user_dictionary_words`, `user_snippets` (migrations `20260525*`)
- Clés settings syncées : 9 scalaires (theme, ui_language, record_hotkey, ptt_hotkey, open_window_hotkey, insertion_mode, enable_sounds, transcription_provider, local_model_size)
- Non syncé : clés API (ADR 0003), settings hardware-dépendants, notes, historique transcriptions, autres profils
- Tests : pgtap RLS cross-tenant (`supabase/tests/`) + Vitest unitaires (queue/merge/mapping/stores/client) = 37 tests
- Supabase CLI : `pnpm exec supabase functions deploy sync-push` / `account-export`
- Checklist E2E : `docs/v3/02-sync-settings-e2e-checklist.md`
- ADR de clôture : `docs/v3/decisions/0010-sub-epic-02-closure.md`

### V3 Sync notes (livré sous-épique 03, 2026-05-19)

- Backend Rust : `src-tauri/src/notes.rs` (soft-delete `deleted_at`, filtres `is_note_active`, `purge_soft_deleted_notes_post_pull`, `import_note_for_backup`) + `src-tauri/src/folders.rs` (idem + `updated_at` LWW + migration backfill `migrate_folder_updated_at_if_needed`)
- Sync engine TS : `src/lib/sync/` étendu — `types.ts` (LocalNoteMeta/LocalFolderMeta/CloudUserNoteRow/CloudUserFolderRow + 4 nouvelles SyncOperation kinds), `schemas.ts` (CloudUserNoteRowSchema, CloudUserFolderRowSchema), `mapping.ts` (4 helpers), `client.ts` (pullAll étendu notes+folders), `merge.ts` (`mergeNoteLWW`, `mergeFolderLWW` per-item), `notes-store.ts` (push-on-mutate + debounce registry + tombstone guard), `folders-store.ts` (idem), `quota.ts` (QUOTA_BY_PLAN, getQuotaForPlan, getWarningThreshold, formatBytes), `backups.ts` (BackupPayload v2 inclut notes + folders).
- Hooks : `src/hooks/useNotes.ts` (mutations via *Synced, debounce 2s sur updateNote, flush au logout via `notes-store.flushPendingNoteUpdates`) + `src/hooks/useFolders.ts` (mutations *Synced).
- Context : `src/contexts/SyncContext.tsx` étendu (pull lifecycle notes + folders + purge `purge_soft_deleted_*_post_pull` + flush debounce dans disableSync).
- Edge Functions : `sync-push` v2 (4 nouvelles ops note/folder upsert/delete + per-plan quota lookup via `subscriptions(plan, status)` + 413 `{ error: "quota_exceeded", plan, used, limit }`), `account-export` v2 (export_version 2 inclut user_notes + user_folders avec deleted_at), `purge-account-deletions` étendu (DELETE FROM user_notes/user_folders WHERE deleted_at < now() - 30j, sync_items_purged + sync_purge_error reporté).
- Tables Supabase : `user_notes` (id, user_id, title, content_html, folder_id, favorite, order, created_at, updated_at, deleted_at + CHECK octet_length <= 3 MB + FK folder_id ON DELETE SET NULL), `user_folders` (id, user_id, name, order, created_at, updated_at, deleted_at) — migrations `20260601000800-001000`. Fonction quota `compute_user_sync_size_v2` inclut notes + folders actifs.
- UX : `src/components/notes/NoteSizeWarning.tsx` (banner amber >3 MB via TextEncoder bytecount) + `SyncActivationModal.tsx` (compteurs notes/folders, threshold non-trivial étendu) + `AccountSection.tsx::SyncedInventoryGrid` (5 cards : Préférences + Snippets + Dictionnaire + Notes + Dossiers) + `SyncPlanCard` (carte plan Free/Starter/Pro avec upsell free).
- Quotas freemium : Free 10 MB / Starter 100 MB / Pro 500 MB. Hard cap par note 3 MB tous plans (relevé de 1 → 3 MB le 2026-06-29, migration `20260629000000_user_notes_content_size_3mb`). Lecture plan via table `subscriptions` — `active` + `on_trial` actifs, sinon fallback free.
- Soft-delete + purge : tombstones préservés 30j serveur (cron `purge-account-deletions-daily` étendu), purge client post-pull à réception via `purge_soft_deleted_*_post_pull`.
- Tests : pgtap RLS cross-tenant (`rls_user_folders.sql`, `rls_user_notes.sql` avec test FK SET NULL, `notes_content_size_constraint.sql`) + Rust unit (6 notes + 9 folders) + Deno Edge (28 sync-push + 12 account-export + 10 purge) + Vitest (266/266 incluant mapping/client/merge/stores/quota/backups).
- Backup local v2 : `BackupPayload` étendu avec `notes: NoteWithContent[]` + `folders: FolderMeta[]`. Restore préserve les IDs via `import_note_for_backup` + `import_folders_for_backup`. Rétro-compat v1 (notes/folders absents → restore stores uniquement).
- Checklist E2E : `docs/v3/03-sync-notes-e2e-checklist.md` (12 cas — bloquant avant tag bêta).
- ADR principal : `docs/v3/decisions/0016-notes-sync-strategy.md` (figé).
- ADR de clôture : `docs/v3/decisions/0017-sub-epic-03-closure.md`.
- Supabase CLI : `pnpm exec supabase functions deploy sync-push` / `account-export` / `purge-account-deletions` (déploiement distant à faire avant tag bêta).
- **Isolation sync par profil (fix 2026-06-23)** : la sync est mono-profil (ADR 0016 §10). Stores `sync-queue.json` + `sync-meta.json` déplacés sous `profiles/<id>/` (commandes Rust `get_active_profile_sync_queue_path` / `get_active_profile_sync_meta_path` dans `commands/profiles.rs`), donc le flag `enabled` est par profil. Garde process-wide `src/lib/sync/sync-gate.ts` (`isSyncActive()`) : `notes-store`/`folders-store` n'enqueuent que si la sync est active pour le profil courant ; `SyncContext` pilote le gate (mount/enable/disable). Snippets + dictionnaire restent globaux (racine). Nettoyage one-shot au démarrage des stores racine legacy contaminés (`cleanup_legacy_root_sync_stores`) → re-activer la sync une fois après le build corrigé. Plan : `docs/superpowers/plans/2026-06-23-sync-profile-isolation.md`.
- **Partitionnement cloud par profil — Plan A (feat/sync-multi-profile, 2026-06-25)** : coupe nette — chaque profil local obtient un `cloud_profile_id` UUID (stocké dans `sync-meta.json` per-profile, via `ensureCloudProfileId` dans `src/lib/sync/cloud-profile.ts`, câblé par `SyncContext`). Nouvelle table Supabase `user_profiles` (id, user_id, name, created_at, updated_at, deleted_at — LWW + soft-delete comme `user_folders`) avec RLS stricte (`auth.uid() = user_id`). Colonne `profile_id` (FK → `user_profiles.id` ON DELETE CASCADE) ajoutée aux 5 tables sync : `user_settings` (PK → `(user_id, profile_id)`), `user_dictionary_words` (PK → `(user_id, profile_id, word)`), `user_snippets`, `user_notes`, `user_folders` ; index par profil ajoutés. RLS inchangé — `profile_id` est un discriminant intra-user, pas une frontière de sécurité. `sync-push` Edge Function v3 : stamp `profile_id` sur chaque upsert + gère les ops `profile-upsert` / `profile-delete`. `account-export` v3 : settings en array + table `user_profiles` incluse (`export_version: 3`) — résout le crash GDPR multi-profil. Quota (`compute_user_sync_size`) inchangé = par compte. Côté TS : `client.ts` scope `pullAll`/`pushOperations` par `profile_id` ; stores snippets/dictionnaire déplacés per-profile (commandes Rust `get_active_profile_snippets_path` / `get_active_profile_dictionary_path` → `snippets_store_path` / `dictionary_store_path` dans `profiles.rs`) + migration locale one-shot. Tests : 2 pgtap (`rls_user_profiles.sql`, `profile_id_columns.sql`), tests Rust unit (profil path helpers + migration), 40 Deno Edge (sync-push v3), Vitest (cloud-profile, client, schemas, stores). Plan B (suivi) : onboarding multi-appareils, UI suppression profil propagée, rework `AccountSection`, pull du registre `user_profiles` (`PullResult.profiles` vide en Plan A). Garde-fou connu (à durcir en Plan B) : `flushQueue` peut drainer des ops note/folder avant que le `profile-upsert` n'atterrisse pendant la fenêtre d'activation → violation FK transitoire → retry/DLQ, pas de perte. Plan : `docs/superpowers/plans/2026-06-25-sync-multi-profile-plan-a-foundation.md` ; spec : `docs/superpowers/specs/2026-06-25-sync-multi-profile-design.md`.
- **Fix push initial robuste + cap note (2026-06-26)** : root cause d'un sync « vert mais DB vide » → une note > 1 Mo (UTF-8) fait rejeter TOUT le batch (`PushBodySchema` Zod valide le body de façon atomique → 400 `invalid body`), erreur avalée par `enableSync`. Corrigé : (1) `src/lib/sync/note-size.ts` (`NOTE_SIZE_LIMIT_BYTES`, `noteContentBytes`, `isNoteSyncable` — byte-count UTF-8 = autorité DB `octet_length`) ; les notes hors-cap sont **sautées** du push (restent locales) au lieu d'empoisonner le batch — gardé dans `notes-store` (enqueue) ET `SyncContext.fullPush` ; comptées via `scanOversizedNoteCount` → `SyncState.oversized_note_count` → bannière `sync.oversizedNotes_warning` dans `AccountSection`. (2) Push initial extrait en `fullPush` **idempotent** + flag `initial_push_done` dans sync-meta : l'effet de mount le **re-tente** tant qu'il n'a pas réussi (offline / erreur transitoire / note trimmée), `syncNow` le rejoue aussi → plus besoin de toggle off/on pour récupérer. (3) `enableSync`/`fullPush` remontent le **vrai statut** (`error` + `last_error`) au lieu de toujours afficher `idle` ; inspection de `resp.results[].ok` (échecs per-op FK/RLS) en plus de `resp.ok`. `NoteSizeWarning.tsx` réutilise désormais le helper centralisé.
- **Import multi-appareils — Plan B partiel (feat/sync-multi-device-import, 2026-06-26)** : résout la régression « PC2 vierge ne voit aucun profil PC1 ». Cause : chaque appareil mintait un `cloud_profile_id` aléatoire et le pull était scopé dessus (`client.ts` `.eq("profile_id", …)`), donc un appareil ne pouvait jamais découvrir les partitions créées ailleurs (`PullResult.profiles` vide en Plan A). Livré : (1) `client.ts::pullProfilesRegistry()` lit le registre `user_profiles` account-wide (RLS SELECT `auth.uid() = user_id`, policy `user_profiles_select_own` déjà présente), drop+count des rows malformées. (2) `src/lib/sync/profile-import.ts` : `listLocalCloudBindings()` (map `cloud_profile_id → local id` en lisant chaque sync-meta), `listImportableCloudProfiles()` (registre cloud moins les déjà-liés), `importCloudProfile()` (crée un profil local, pré-écrit `cloud_profile_id`+`enabled=true`+`initial_push_done=false` dans son sync-meta, renvoie le nouvel id ; le caller `switch_profile` → reload → le mount lifecycle existant pull les données). (3) Commande Rust `get_profile_sync_meta_path(id)` (chemin sync-meta d'un profil **non-actif**, valide l'existence dans le manifest) dans `commands/profiles.rs` + enregistrée `lib.rs`. (4) UI `CloudProfilesImportCard` dans `AccountSection` (signed-in, rendu seulement s'il y a des importables) + i18n `sync.import.*`. Tests : Vitest `profile-import.test.ts` (6) + `client.test.ts` (pullProfilesRegistry, +2 ; helper `makeQuery` étendu `.is`). **Reste Plan B** : suppression de profil cloud propagée (les partitions « Default » junk créées par activation sur appareil vierge restent visibles comme importables), onboarding auto au login, garde-fou FK `flushQueue` pendant l'activation. Pas de migration DB (registre déjà créé en Plan A).

### V3 Email templates Supabase Auth (livré phase 1, 2026-05-02)

- Source de vérité : `emails/templates/*.tsx` (React Email + `@react-email/components` 1.0.12)
- 3 templates Supabase Auth : `MagicLink`, `SignupConfirmation`, `PasswordReset` (EN uniquement v3.0)
- Build : `pnpm email:build` → `emails/dist/*.html` (commités pour traçabilité, hors du `dist/` Vite pour ne pas être wipé au build frontend)
- Preview : `pnpm email:dev` → `localhost:3001` (nécessite `@react-email/ui` en devDep)
- Composants partagés : `emails/components/` (Layout, Header, Footer, Button, Heading, Text, SecurityNote, tokens)
- `tokens.ts` : `colors`, `fontStack` (Inter + fallbacks), `logoUrl` (GitHub raw monogram, placeholder à migrer post-marketing site)
- Liquid safety : `unescapeLiquid()` dans `build.tsx` post-traite le HTML pour préserver `{{ .ConfirmationURL }}`
- Tests : 23 vitest (4 tokens + 18 templates + 5 build dont 1 regression `git show HEAD:emails/dist/...`)
- Procédure de déploiement Supabase : `emails/DEPLOY_SUPABASE.md` (manuel, dashboard)
- Checklist multi-clients : `emails/COMPATIBILITY.md` (à remplir via Litmus / Email on Acid)
- Phase 2 prévue : 4 templates Resend via Edge Functions (welcome, new-device, deletion ×2)
- Spec : `docs/archive/superpowers/specs/2026-05-02-email-templates-supabase-auth-design.md`
- Plan : `docs/archive/superpowers/plans/2026-05-02-email-templates-supabase-auth.md`

## Commit and Push

- Use conventional commits: - Format: `<type>: <message>`
  - feat for new features
  - fix for bug fixes
  - docs for documentation changes
  - style for code style changes
  - refactor for code refactoring
  - test for adding or updating tests
  - chore for maintenance tasks
- Always in English, short and precise.
