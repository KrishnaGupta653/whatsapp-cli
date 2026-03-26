# WhatsApp CLI v2 — Elite Edition

> A production-grade, terminal-native WhatsApp client with live chat, inline media rendering, automation engine, plugin ecosystem, and anti-ban safeguards.

```
╔══════════════════════════════════════════════╗
║  WhatsApp CLI  v2.0.0  Elite Edition         ║
║  Terminal-native WhatsApp + Automation       ║
║  Type help to see all commands               ║
╚══════════════════════════════════════════════╝
```

---

## Requirements

| Dependency | Version |
|-----------|---------|
| Node.js   | ≥ 18.0.0 |
| npm       | ≥ 9.0.0  |
| Chromium  | Auto-downloaded by Puppeteer (or set `PUPPETEER_EXECUTABLE_PATH`) |

**Platform support:** Windows 10+, macOS 12+, Linux (x64/ARM64/ARM)

---

## Installation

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

## Quick Start

```bash
wa                        # Launch interactive REPL (default)
wa repl                   # Same as above
wa chat 919876543210      # Open live chat directly
wa send John "Hey!"       # Send a one-shot message
wa list --unread          # Show unread chats
wa watch --groups         # Stream all incoming messages
wa bot --hot-reload       # Start automation bot engine
wa status                 # Connection info
wa logout                 # Logout and clear session
```

---

## All Commands

### REPL (Interactive Shell)

The REPL is the primary interface. Launch with `wa` or `wa repl`.

```
wa❯ list [--unread] [--limit n]
wa❯ chat <contact>
wa❯ send <contact> <message>
wa❯ sendfile <contact> <file> [caption]
wa❯ read <contact> [--limit n]
wa❯ watch [--groups] [--filter keyword]
wa❯ bot [--config path] [--hot-reload]
wa❯ schedule <contact> <minutes> <message>
wa❯ scheduled
wa❯ cancel <task-id>
wa❯ status
wa❯ logout [-f]
wa❯ clear
wa❯ help
wa❯ exit
```

**Contact formats accepted:**
- Phone number: `919876543210` or `+91 987 654 3210`
- Name (partial match): `John` → searches contacts
- JID: `919876543210@c.us`

### Live Chat Mode (`wa chat <contact>`)

Real-time chat session with full slash commands:

| Command | Description |
|---------|-------------|
| `/help` | Show chat commands |
| `/history [n]` | Reload last n messages |
| `/search <query>` | Search messages in this chat |
| `/info` | Show contact info |
| `/media` | List received media in this chat |
| `/download` | Download last received media + pixel-art preview |
| `/schedule <min> <message>` | Schedule a message N minutes from now |
| `/status` | Connection status |
| `/clear` | Clear screen |
| `/exit` | Leave chat |

**Media handling in live chat:**
- All received media (images, videos, audio, documents, stickers) shows a rich card with type, filename, and size
- `/download` saves the last media file and opens it in your default app
- Images render as pixel-art previews directly in terminal (requires `jimp` — auto-installed)
- Voice messages show a visual waveform bar

---

## Media Support

WhatsApp CLI v2 supports all media types inline:

| Type | Terminal display | Download |
|------|-----------------|----------|
| 🖼 Image | Rich card + pixel-art preview | ✔ auto-opens |
| 🎬 Video | Rich card with size | ✔ |
| 🎵 Audio | Rich card + waveform bar | ✔ |
| 🎙 Voice | Rich card + waveform bar | ✔ |
| 📄 Document | Rich card with filename | ✔ |
| 🎭 Sticker | Rich card | ✔ as WebP |
| 📍 Location | Map link + coordinates | — |
| 👤 Contact | vCard info | — |

Media is saved to `./data/media/` when downloaded.

---

## Automation & Bot Engine

### Bot Config (`config/bot.json`)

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

**Rule template variables:** `{name}` `{msg}` `{time}` `{date}`

**Rule matching options:**

| Field | Type | Description |
|-------|------|-------------|
| `keyword` | string | Case-insensitive substring match |
| `regex` | string | Regular expression match |
| `from` | string | Filter by sender JID |
| `dmsOnly` | bool | Only match private messages |
| `groupsOnly` | bool | Only match group messages |
| `timeWindow` | object | `{ from: "HH:MM", to: "HH:MM" }` — supports overnight windows |
| `stopOnMatch` | bool | Stop processing further rules |
| `plugin` | string | Invoke a named plugin |

### Scheduled Messages

```bash
# Via REPL
wa❯ schedule 919876543210 30 "Team standup in 30 mins!"

# List scheduled
wa❯ scheduled

# Cancel
wa❯ cancel sched-abc123
```

Scheduled messages persist across restarts (stored in `data/scheduled.json`). The scheduler ticks every 15 seconds.

---

## Plugin Development

Plugins live in `./plugins/*.js`. Each plugin exports a default object:

```js
// plugins/mybot.js
export default {
  name: 'mybot',              // triggered by /mybot in WhatsApp
  description: 'My plugin',
  aliases: ['mb'],            // /mb also triggers this plugin
  handler: async (msg, client, config) => {
    const { args } = config;  // args = words after /mybot
    await client.sendMessage(msg.chatId, `Hello ${msg.senderName}! Args: ${args.join(', ')}`);
  },
};
```

**Available msg fields:**
```js
msg.chatId      // Chat JID
msg.body        // Message text
msg.from        // Sender JID
msg.senderName  // Sender display name
msg.isGroup     // Boolean
msg.hasMedia    // Boolean
msg.type        // 'chat' | 'image' | 'video' | 'audio' | 'ptt' | 'document' | ...
msg.timestamp   // Unix ms
msg.quotedMsg   // { body, type } or null
```

**Plugin rules:**
1. A plugin that throws never crashes the engine — errors are isolated
2. Hot reload watches `./plugins/` — save a file to reload it instantly (use `--hot-reload`)
3. Always call `client.sendMessage(msg.chatId, ...)` to reply
4. Never read files outside `./plugins/` or `./data/`

---

## Anti-Ban Safeguards

WhatsApp CLI v2 includes built-in protection to minimize ban risk:

- **Token bucket rate limiter** — max 10 messages / 60s per destination
- **Human-like send delay** — 100–400ms random delay before each send
- **No bulk broadcast** — no API for mass-sending to multiple contacts at once
- **LocalAuth** — uses the official WhatsApp Web QR auth flow, same as the official app

**Best practices:**
- Don't send to contacts who haven't interacted with you
- Don't run more than 1 session per phone number
- Don't send identical messages repeatedly
- If WhatsApp shows a warning in the app, reduce send frequency

---

## Security

| Feature | Implementation |
|---------|---------------|
| Session storage | Handled by `whatsapp-web.js` LocalAuth (browser profile) |
| Log redaction | Sensitive patterns (tokens, passwords) auto-redacted before logging |
| Input sanitization | All user input stripped of control chars and limited to 4096 chars |
| Plugin isolation | Each plugin handler wrapped in try/catch — errors never crash engine |
| Log rotation | Logs auto-rotate at 5MB |
| `.gitignore` | Session files, data, and `.env` excluded from git |

---

## Debugging

```bash
# Enable debug mode (verbose logs)
WA_DEBUG=1 wa repl

# Or in REPL
wa repl --debug

# View live log
tail -f logs/wa-cli.log
```

---

## Project Structure

```
whatsapp-cli/
├── bin/
│   └── wa.js                  Entry point (Commander CLI)
├── src/
│   ├── core/
│   │   ├── client.js           WhatsApp client singleton
│   │   ├── events.js           Central event bus + event constants
│   │   ├── logger.js           Logger with redaction & rotation
│   │   ├── ratelimit.js        Token-bucket rate limiter
│   │   └── terminal.js         Cross-platform terminal utilities
│   ├── ui/
│   │   ├── repl.js             Interactive REPL shell
│   │   └── livechat.js         Real-time live chat session
│   ├── commands/
│   │   ├── messaging.js        list / send / sendfile / read
│   │   ├── watch.js            Global message watcher
│   │   └── status.js           Status + logout
│   ├── bot/
│   │   └── engine.js           Plugin-based bot + automation rules
│   ├── automation/
│   │   └── scheduler.js        Scheduled message engine
│   ├── media/
│   │   └── renderer.js         Media cards + image pixel-art
│   ├── storage/
│   │   ├── messages.js         SQLite / JSON message store
│   │   └── session.js          Session metadata
│   └── index.js               Public programmatic API
├── plugins/
│   ├── echo.js                 /echo plugin
│   ├── ping.js                 /ping plugin
│   ├── time.js                 /time plugin
│   └── help.js                 /help plugin
├── config/
│   └── bot.json               Bot rules config
├── tests/
│   ├── ratelimit.test.js
│   ├── scheduler.test.js
│   ├── messaging.test.js
│   └── terminal.test.js
├── data/                      (auto-created) messages.db, scheduled.json
├── logs/                      (auto-created) wa-cli.log
├── .wwebjs_auth/             (auto-created) WhatsApp session
├── .env.example
├── .gitignore
└── README.md
```

---

## Troubleshooting

**QR code not showing / startup hang**
- Delete `.wwebjs_auth/` and retry
- On ARM Linux: `sudo apt install chromium-browser` and set `PUPPETEER_EXECUTABLE_PATH`

**Messages not sending**
- Run `wa status` to confirm state is `READY`
- Check `logs/wa-cli.log` for errors

**Live chat flickers or shows broken output**
- On Windows CMD: upgrade to Windows Terminal (`winget install Microsoft.WindowsTerminal`)
- On old terminals: use `--no-ansi` flag if available

**Image preview not showing**
- Install jimp: `npm install jimp`

**better-sqlite3 build fails**
- Falls back to JSON storage automatically
- To fix: `npm rebuild better-sqlite3`

---

## License

MIT
