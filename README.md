# WhatsApp CLI v3 — Elite Edition

> A terminal-native WhatsApp client with live chat, local history, media tools, automation, and plugins.

Built with Baileys, an unofficial WhatsApp Web protocol library. Use it responsibly and in accordance with WhatsApp's terms.

```
╔══════════════════════════════════════════════╗
║  WhatsApp CLI  v3  Elite Edition             ║
║  Terminal-native WhatsApp + Automation     ║
║  Type help to see all commands               ║
╚══════════════════════════════════════════════╝
```

---

## Requirements

| Dependency | Version | Notes |
|-----------|---------|-------|
| Node.js   | ≥ 20.0.0 | Required |
| better-sqlite3 | Auto-installed | Optional - falls back to JSON storage if unavailable |

**Platform support:** Windows 10+, macOS 12+, Linux (x64/ARM64/ARM)

---

## Installation

### Option 1: From npm (Recommended)

```bash
# Install globally
npm install -g whatsapp-cli

# Launch
wa
```

### Option 2: From source

```bash
# 1. Clone / unzip the project
cd whatsapp-cli

# 2. Install dependencies
npm install

# 3. (Optional) Copy env file
cp .env.example .env

# 4. Make the CLI globally available
npm link

# 5. Launch
wa
```

On first run a QR code will appear — scan it with **WhatsApp → Linked Devices → Link a Device**.

---

## Global CLI flags

These apply to **all** subcommands. You can place `--profile` / `-v` before or after the subcommand (hidden duplicates exist on each command for convenience).

| Flag | Description |
|------|-------------|
| `--no-ansi`, `--plain` | Disable color and styled output (see [Terminal compatibility](#terminal-compatibility)). Also respects `NO_COLOR`. |
| `-v`, `--verbose` | Enable verbose debug logging (same as `WA_DEBUG=1`). |
| `-V`, `--version` | Print CLI version and exit. |
| `--profile <name>` | Use a named session (separate auth and data). See [Multi-account](#multi-account). |

**Per-command flags**

| Flag | Commands | Description |
|------|----------|-------------|
| `--json` | `list`, `read`, `contacts`, `status`, `doctor` | Print a single JSON document/array on stdout (no ANSI); logs stay on stderr. |
| `--no-read` | `read`, `chat` (and REPL `read` / `chat`) | Do not call `sendSeen()` — stealth viewing without read receipts. |
| `--refresh` | `list`, `read`, `contacts`, `status` | Connect and wait for WhatsApp sync instead of relying on saved local data. |
| `--dry-run` | `send`, `bot` | **`send`:** resolve the contact and validate the message, but do not send. **`bot`:** run rules and plugins but log `[DRY RUN]` instead of delivering (also applies to `safeSend` / `client.sendMessage`). |

---

## ⚡ Performance

The repository includes a reproducible synthetic store benchmark. It reports
median and p95 latency for bounded in-memory operations; it does **not** measure
live WhatsApp connection, QR, or delivery latency. See
[PERFORMANCE.md](PERFORMANCE.md) for scope and how to run it.

## Quick start

```bash
wa                              # Interactive REPL (default)
wa repl                         # Same as above
wa --profile work repl          # REPL on the "work" profile
wa chat 919876543210            # Live chat
wa chat 919876543210 --no-read  # Live chat without read receipts
wa read John                    # History (marks chat as read)
wa read "Team Chat"             # Same for groups — name resolves like contacts
wa read John --no-read          # History without read receipts
wa send John "Hey!"             # One-shot send
wa send John "Test" --dry-run   # Validate only
wa list --unread                # Unread chats
wa list                         # Use saved chats when available
wa list --refresh               # Connect and sync before listing
wa read "Family" --no-read      # Read saved messages without sending read receipts
wa read "Family" --no-read --refresh # Refresh from WhatsApp first
wa contacts --search ann        # Address book search
wa contacts --json | jq .       # Scripting (see below)
wa profiles                     # List known profiles
wa watch --groups               # Stream incoming messages
wa bot --hot-reload             # Automation bot + plugins
wa bot --dry-run                # Bot without sending (rules/plugins still run)
wa status --json | jq .         # Machine-readable status
wa doctor                        # Check local setup without connecting
wa logout                       # Logout and clear session
```

---

## All commands

### REPL (interactive shell)

Launch with `wa`, `wa repl`, or `wa --profile <name> repl`.

```
wa❯ list [--unread] [--limit n] [--refresh]
wa❯ chat <contact> [--no-read]
wa❯ send <contact> <message>
wa❯ sendfile <contact> <file> [caption]
wa❯ read <contact> [--limit n] [--no-read] [--refresh]
wa❯ delete <contact> <message-id>   # Revoke your message for everyone (~60h limit; id from read output)
wa❯ contacts [--search <q>] [--limit n] [--refresh]
wa❯ watch [--groups] [--filter keyword]
wa❯ bot [--config path] [--hot-reload] [--dry-run]
wa❯ schedule <contact> <minutes> <message>
wa❯ scheduled
wa❯ cancel <task-id>
wa❯ status [--refresh]
wa❯ doctor
wa❯ logout [-f]
wa❯ clear
wa❯ help
wa❯ exit
```

The REPL keeps up to 500 recent navigation commands in
`data/<profile>/repl-history.txt`, so arrow-key history survives restarts.
Commands that can contain message text or local file paths (`send`, `sendfile`,
and `schedule`) are intentionally never written to that file.

**Contact formats:** phone (`919876543210`, `+91 987 654 3210`), partial contact name (`John`), partial **group chat name** (e.g. `read "Family"`), or JID (`919876543210@c.us`, `...@g.us`).

### One-shot CLI (non-REPL)

| Command | Purpose |
|---------|---------|
| `wa list` | Recent saved chats, or live after `--refresh` (`--limit`, `--unread`, `--json`) |
| `wa read <contact>` | History (`--limit`, `--no-read`, `--refresh`, `--json`) |
| `wa send <contact> <msg>` | Send text (`--quiet`, `--dry-run`) |
| `wa sendfile <contact> <file> [caption]` | Send media |
| `wa contacts` | Saved address book, or live after `--refresh` (`--search`, `--limit`, `--json`) |
| `wa profiles` | List profiles and last-connected hints |
| `wa chat <contact>` | Live chat (`--name`, `--history`, `--no-read`) |
| `wa watch` | Global stream (`--groups`, `--filter`) |
| `wa bot` | Bot engine (`--config`, `--hot-reload`, `--dry-run`) |
| `wa status` | Connection / session (`--refresh`, `--json`) |
| `wa doctor` | Local setup diagnostics; does not connect (`--json`) |
| `wa logout` | End session (`-f` / `--force`) |

---

## Live chat mode (`wa chat <contact>`)

By default, live chat marks the thread as read when history loads and when new messages from the peer are shown. Use `--no-read` for stealth viewing.

| Command | Description |
|---------|-------------|
| `/help` | Show chat commands |
| `/history [n]` | Reload last *n* messages (default 30) |
| `/older [n]` | Load *n* older messages above the current view (default 20, max 200) |
| `/reply <index> <text>` | Send a **quoted reply** to the message shown with `[index]` |
| `/delete <index>` | **Delete for everyone** your message at `[index]` (confirm; ~60h WhatsApp limit) |
| `/search <query>` | Search in this chat |
| `/info` | Contact info |
| `/media` | List received media |
| `/download` | Download the last received media + preview |
| `/schedule <min> <message>` | Schedule a message |
| `/status` | Connection status |
| `/mute` | Silence incoming notifications |
| `/clear` | Clear screen (resets indices) |
| `/exit` | Leave chat |

**Shortcut:** `>3 hello` is the same as `/reply 3 hello`.

**Media:** Rich cards, pixel-art image previews (via `jimp`), `/download` saves under `./data/<profile>/media/`.

---

## Scripting / automation

Use **`--json`** on `list`, `read`, `contacts`, and `status` so stdout is clean JSON for pipes and CI.

```bash
# Unread chat names
wa list --unread --json | jq -r '.[].name'

# Last message bodies for a thread (after connecting)
wa read "Alice" --limit 50 --json | jq -r '.[].body'

# Contacts matching a digit substring
wa contacts --search 555 --json | jq -r '.[].jid'

# Connection state and active profile
wa status --json | jq '{state, profile}'
```

Errors and progress still go to **stderr**; only the JSON payload uses **stdout**.

`list` and `contacts` use saved data when available. `read` can also read saved
messages with `--no-read`; the default `read` still connects so it can send a
read receipt. Add `--refresh` to any of these commands to explicitly connect and
sync first. Human-readable offline results show the last successful sync time;
the existing JSON output shapes remain unchanged.

---

## Multi-account

Each **profile** keeps its own Baileys auth folder and data directory:

- Auth: `.wa_auth/<profile>/`
- Data: `data/<profile>/` (messages, scheduled tasks, media, session meta)
- Logs: `logs/wa-cli-<profile>.log`

The local SQLite store keeps chat/contact snapshots and recent message history
for offline reads (up to 2,000 messages per chat). Before the first schema
migration, an existing `messages.db` is copied to a uniquely named
`messages.db.backup.*` file; the migration is additive and preserves existing
message rows. If the optional SQLite driver is unavailable, the CLI warns and
uses the legacy-compatible JSON message file plus separate chat/contact files.

```bash
# First-time login for a second account
wa --profile personal repl
# … scan QR …

# Later, run any command on that session
wa --profile personal status
wa --profile work list --json

# Or pass the flag after the subcommand
wa list --profile work --json

# See which profiles exist on disk
wa profiles
```

Profile names must match `^[a-zA-Z0-9-]+$`. You can also set `WA_PROFILE=name` in the environment instead of using `--profile`.

---

## Terminal compatibility

Some terminals or log aggregators mishandle ANSI escape codes. Use:

```bash
wa --no-ansi list
NO_COLOR=1 wa read Bob --limit 10
```

`--plain` is an alias for `--no-ansi`. In `--json` mode, styling is already disabled on stdout.

---

## Media support

WhatsApp CLI v3 supports these media types inline:

| Type | Terminal display | Download |
|------|-----------------|----------|
| Image | Rich card + pixel-art preview | Yes (auto-open where supported) |
| Video | Rich card with size | Yes |
| Audio | Rich card + waveform bar | Yes |
| Voice | Rich card + waveform bar | Yes |
| Document | Rich card with filename | Yes |
| Sticker | Rich card | Yes (WebP) |
| Location | Map link + coordinates | — |
| Contact | vCard info | — |

Downloads go under `data/<profile>/media/` as `<type>-<sha256-prefix>.<ext>` (deduplicated by content). Set **`MAX_MEDIA_CACHE_MB`** (default `500`) to cap cache size; oldest files are removed when over the limit (`✔ Media cache pruned: freed … MB` in the log).

---

## Automation & bot engine

### Bot config (`config/bot.json`)

```json
{
  "rules": [
    {
      "name": "Auto-reply when away",
      "enabled": false,
      "dmsOnly": true,
      "reply": "Hey {name}! I'm away. Will reply soon.",
      "stopOnMatch": true
    },
    {
      "name": "Urgent keyword alert",
      "enabled": true,
      "keyword": "urgent",
      "reply": "⚡ Got your urgent message, {name}!",
      "stopOnMatch": false
    },
    {
      "name": "After-hours auto-reply",
      "enabled": false,
      "timeWindow": { "from": "18:00", "to": "09:00" },
      "dmsOnly": true,
      "reply": "Our hours are 9AM–6PM. We'll respond then! 🕘"
    },
    {
      "name": "Greeting",
      "enabled": false,
      "regex": "^(hey|hi|hello)\\b",
      "reply": "Hey {name}! 👋 How can I help?",
      "stopOnMatch": true
    }
  ],
  "plugins": []
}
```

**Template variables:** `{name}` `{msg}` `{time}` `{date}`

**Rule fields:** `keyword`, `regex`, `from`, `dmsOnly`, `groupsOnly`, `timeWindow`, `stopOnMatch`, `plugin`, etc.

### Scheduled messages

```bash
wa❯ schedule 919876543210 30 "Team standup in 30 mins!"
wa❯ scheduled
wa❯ cancel sched-abc123
```

Tasks persist in `data/<profile>/scheduled.json` (scheduler ticks every 15
seconds while the REPL, bot, watch, or live-chat process is running). This CLI
does not install a background service: a closed CLI cannot send a task until a
scheduler-owning command is running again. Failed sends retry with bounded
backoff and become visible as failed tasks rather than retrying indefinitely.

---

## Plugin development

Bots can load JavaScript plugins from `./plugins/`. Plugins are fully trusted
local code: they can access the authenticated client, filesystem, process, and
network. Only install plugins you have reviewed. For the API (`msg` shape,
handler signature, hot reload, and safety rules), see
**[docs/PLUGIN_DEVELOPMENT.md](docs/PLUGIN_DEVELOPMENT.md)**.

---

## Anti-ban safeguards

- Token-bucket rate limiter (per destination)
- Human-like send delay before each send
- No built-in mass-broadcast API
- LocalAuth / official QR flow

**Best practices:** avoid cold outreach, one session per phone number, vary message text, slow down if WhatsApp warns you.

---

## Security

| Feature | Implementation |
|---------|-----------------|
| Session storage | Baileys multi-file auth state (per profile) |
| Log redaction | Sensitive patterns redacted in logs |
| Input sanitization | Control chars stripped; length limits |
| Plugin isolation | try/catch per handler |
| Log rotation | Logs rotate at 5MB |
| `.gitignore` | Session dirs, data, `.env` excluded |

---

## Debugging

```bash
wa -v repl
wa repl --debug
WA_DEBUG=1 wa status

tail -f logs/wa-cli-default.log
# or, with a profile:
tail -f logs/wa-cli-work.log
```

By default, the CLI does not mark your WhatsApp account online when it connects.
Set `WA_MARK_ONLINE_ON_CONNECT=1` to enable that presence behavior.

---

## Project structure

```
whatsapp-cli/
├── bin/wa.js                 CLI entry (Commander)
├── docs/
│   └── PLUGIN_DEVELOPMENT.md Plugin API reference
├── src/
│   ├── core/                 client, events, logger, ratelimit, terminal, paths (profiles)
│   ├── ui/                   repl, livechat
│   ├── commands/             messaging, contacts, watch, status, profiles
│   ├── bot/engine.js
│   ├── automation/scheduler.js
│   ├── media/renderer.js
│   ├── storage/
│   └── index.js              Programmatic API
├── plugins/                  User plugins
├── config/bot.json
├── tests/
└── ...
```

---

## Troubleshooting

**Connection errors (405)** — WhatsApp server connectivity issues. Usually resolves itself within a few minutes. Check your internet connection and try again.

**QR code not showing / startup hang** — Remove `.wa_auth/<profile>/` and retry. Check network connectivity and firewall settings.

**Messages not sending** — `wa status` should show `READY`; check logs.

**Broken or flickering TTY output** — Prefer Windows Terminal; use `--no-ansi` on legacy consoles.

**Image preview missing** — `npm install jimp`

**better-sqlite3 build fails** — Optional dependency; JSON fallback is used automatically.

---

## License

MIT
