# Changelog

## Unreleased

- Correct package metadata, supported Node.js version, npm contents, and license.
- Replace unverified performance claims with benchmark methodology.
- Fix live-chat local search and media listing; implement notification muting.
- Make scheduler retries bounded and recover safely from a corrupt schedule file.
- Add `wa doctor` and clean JSON output for terminal diagnostics.
- Persist privacy-filtered REPL navigation history per profile.
- Add contribution conduct and pull-request verification guidance.

## v3.0.0 — Baileys rewrite

### Breaking changes

- Replaced `whatsapp-web.js` and its browser dependency with Baileys.
- Authentication moved to `.wa_auth/`; existing sessions must be paired again.
- The transport now uses the WhatsApp Web protocol through Baileys.

### Migration notes

- Consult [MIGRATION.md](MIGRATION.md) before updating an existing installation.
- Historic startup, memory, and latency comparisons were removed because they
  did not have a reproducible methodology. Current performance work is scoped
  in [PERFORMANCE.md](PERFORMANCE.md).

---

## v2.2.0 — Phase 4

Polish and UX hardening on top of Phase 3.

1. **Global `-v` / `--verbose`** — One flag to enable debug logging (`WA_DEBUG=1`) for any subcommand.
2. **`wa send --dry-run`** — Resolve the recipient and validate text without delivering a message.
3. **`-V` / `--version`** — Standard version flag (frees `-v` for verbose).
4. **`wa --profile` on every subcommand** — Profile can appear before or after the command via mirrored hidden options.
5. **`wa profiles` command** — First-class listing of profile dirs and last-connected hints (backed by `listProfiles()`).
6. **Per-profile log files** — `logs/wa-cli-<profile>.log` for clearer multi-account operations.
7. **Graceful `SIGTERM` handling** — REPL, live chat, watch, and bot shut down the client cleanly when terminated.
8. **Scheduler async save queue** — Serialized writes to `scheduled.json` to avoid corruption under concurrency.
9. **Debounced JSON message store flush** — Reduces event-loop stalls from frequent disk writes.
10. **Live chat `/older` index shifting** — Loaded history keeps stable `[index]` references for `/reply` and `/delete`.
11. **Confirm prompts for destructive actions** — `/delete` and REPL `delete` require explicit confirmation.
12. **Clear errors for old message revoke** — User-facing copy when WhatsApp rejects delete (~60h rule).
13. **`NO_COLOR` / `--no-ansi` parity** — Documented and tested plain output for automation and weak terminals.
14. **`--json` + QR login guidance** — JSON mode surfaces a clear message when interactive QR is required.
15. **Documentation pass** — README sections for scripting, multi-account, terminal compatibility, and [docs/PLUGIN_DEVELOPMENT.md](docs/PLUGIN_DEVELOPMENT.md).

---

## v2.1.0 — Phase 3

New commands, scripting output, multi-account paths, and live-chat power features.

1. **`wa contacts`** — List/search address book with `--search`, `--limit`, and `--json`.
2. **`--json` on `list`, `read`, `contacts`, `status`** — Stable JSON on stdout for scripting; stderr for logs.
3. **Global `--no-ansi` / `--plain`** — Disable chalk styling; respects `NO_COLOR`.
4. **Profile-scoped storage** — `WA_PROFILE` / `--profile` for separate `data/<name>/` and `.wwebjs_auth/<name>/`.
5. **REPL `delete <contact> <message-id>`** — Revoke your own messages for everyone (with validation and age limits).
6. **Live chat `/delete <index>`** — Same revoke flow using session message indices.
7. **Live chat `/older [n]`** — Paginate older messages above the current transcript.
8. **Live chat `/reply <index> <text>`** — Quoted replies; shorthand `>n text`.
9. **`src/core/paths.js`** — Centralized profile validation, data/auth/media/log paths.
10. **`src/commands/profiles.js`** — Discover profiles from disk and show session metadata.
11. **Client heartbeat & disconnect reasons** — Safer detection of stale sessions (`tests/client-heartbeat.test.js`).
12. **Bot engine session stats & rule cooldown** — Metrics and throttling hooks (`tests/bot-engine-*.test.js`).
13. **JSON / contacts / no-ansi test suites** — Regression coverage for CLI scripting and plain output.
14. **Status & logout respect profile paths** — Session teardown targets the active profile’s auth directory.
15. **Programmatic API exports** — `paths`, `listProfiles`, `contacts` helpers on `src/index.js`.

---

## v2.0.0 — Phase 1 & 2

Stability, correctness, and production readiness.

- **Storage & lifecycle** — Message store factory (`createMessageStore`) removes top-level await hazards; optional `better-sqlite3` with JSON fallback; debounced persistence where applicable.
- **Process boundaries** — Library code throws instead of calling `process.exit()`; bin layer handles exit codes.
- **Reconnection & client teardown** — Non-recursive reconnect loop; `destroyClient()` clears bus listeners to prevent duplicate handlers.
- **Scheduler** — Async write locking prevents `scheduled.json` races under parallel updates.
- **Messaging** — Quote handling fixed in send path; `downloadMedia` can rehydrate from the live client when stored rows lack `.raw`.
- **Live chat & scheduler UX** — ACK status updates, `sendSeen` behavior aligned with product rules, `MessageMedia.fromFilePath` guarded with validation.
- **REPL** — Context-aware tab completion for flags; input validation and sanitization (length, Unicode, control characters).
- **Contact resolution** — Disambiguation when multiple matches share a name fragment.
- **Testing** — Vitest wired with `npm test`; async scheduler and messaging tests stabilized.
- **Read receipts control** — `read` / `chat` mark threads as read by default, with **`--no-read`** for stealth viewing.
- **Docs & packaging** — Engines field, `.gitignore` hardening, structured logging and redaction kept consistent through refactors.
