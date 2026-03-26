# Plugin development guide

This document describes how to write, test, and ship JavaScript plugins for the WhatsApp CLI bot engine (`wa bot`, REPL `bot`).

## Overview

Plugins are ES modules loaded from:

- `./plugins/*.js` (always scanned), and
- Extra paths listed in `config/bot.json` under `"plugins": [ "/absolute/or/relative/path.js" ]`.

Each file should **`export default`** an object with at least:

| Field | Required | Description |
|--------|----------|-------------|
| `name` | Yes | Command name; users invoke `/name` in chat. Lowercased and sanitized on load. |
| `handler` | Yes | `async (msg, client, config) => { ... }` |
| `description` | No | Shown in logs when the plugin loads. |
| `aliases` | No | Strings; e.g. `['w']` allows `/w` as well as `/weather`. |

The engine wraps your handler in **try/catch**: uncaught errors are logged and never crash the process.

## Plugin anatomy

Minimal plugin:

```javascript
// plugins/hello.js
export default {
  name: "hello",
  description: "Says hi",
  handler: async (msg, client, config) => {
    await client.sendMessage(msg.chatId, `Hi ${msg.senderName || "there"}!`);
  },
};
```

**Rule-invoked plugins:** In `bot.json`, a rule can set `"plugin": "hello"` and `"pluginConfig": { ... }`. The same `handler` runs with `config` equal to that object (not `{ args }`).

**Slash commands:** For `/weather London`, the engine calls:

```javascript
handler(msg, client, { args: ["London"] });
```

(`args` is every token after the command, split on whitespace.)

## Incoming `msg` fields

Messages are normalized before they reach plugins (see `enrichIncomingMessage` in `src/core/client.js`). Typical fields:

| Field | Type | Description |
|--------|------|-------------|
| `id` | string | Serialized message id. |
| `chatId` | string | Chat JID to pass to `sendMessage`. |
| `from` | string | Sender JID. |
| `to` | string | Recipient JID. |
| `body` | string | Text body (may be empty for some media types). |
| `fromMe` | boolean | Usually `false` in bot handlers (outgoing are filtered). |
| `senderName` | string | Display name when resolvable. |
| `timestamp` | number | Unix time in **milliseconds**. |
| `type` | string | e.g. `chat`, `image`, `video`, `audio`, `ptt`, `document`, `sticker`, … |
| `isGroup` | boolean | `true` if `from` / chat is a group. |
| `hasMedia` | boolean | Whether the message has downloadable media. |
| `mediaInfo` | object \| null | `{ mimetype, filename, filesize, caption }` when applicable. |
| `ackStatus` | string | Delivery/read hint (`pending`, `sent`, …). |
| `quotedMsg` | object \| null | `{ body, type }` when the message quotes another. |
| `raw` | object | Underlying Baileys message (advanced use only). |

Always use **`msg.chatId`** when replying so group vs DM routing stays correct.

## `client` methods (common)

Plugins receive the same WhatsApp client instance used elsewhere (or a **dry-run proxy** when `wa bot --dry-run` is active).

Typical calls:

- **`await client.sendMessage(chatId, content, options?)`** — text string or media object.
- **`await client.getChatById(chatId)`**, **`getContactById`**, **`getChats`**, **`getContacts`** — retrieve chat and contact information.

The client provides a facade over Baileys with a simplified API for common operations.

## Using `config` and `config.args`

- **Slash command:** `config.args` is an array of arguments (no leading `/cmd`).
- **Rule with plugin:** `config` is `rule.pluginConfig` from JSON (object you define).

Example:

```json
{
  "name": "VIP ping",
  "keyword": "helpvip",
  "plugin": "alert",
  "pluginConfig": { "tier": "gold" }
}
```

```javascript
handler: async (msg, client, config) => {
  const tier = config.tier || "standard";
  await client.sendMessage(msg.chatId, `VIP (${tier}) acknowledged.`);
};
```

## Error handling

1. **Inside your plugin:** Use try/catch for I/O (HTTP, filesystem). Send a short user-visible error message when appropriate.
2. **Uncaught exceptions:** The engine catches them, increments plugin error stats, and logs `Plugin "name" error: …`.
3. **Never rely on crashing** to signal failure — the session keeps running.

## Hot reload

Run the bot with **`--hot-reload`** (CLI or REPL: `bot --hot-reload`). The engine watches `./plugins/`:

- **Change** `.js` → reload that file.
- **Add** `.js` → load it.
- **Delete** `.js` → remove from registry.

Hot reload uses a dynamic `import()` with a cache-busting query string so your module is re-evaluated.

## Testing plugins

1. **Manual:** `wa bot --hot-reload`, send yourself `/yourcommand` from another device or WhatsApp Web.
2. **Dry run:** `wa bot --dry-run` — rules and plugins run, but `safeSend` and `client.sendMessage` only log `[DRY RUN] Would send to …` (no delivery).
3. **Automated:** Extract pure logic (e.g. formatting, API parsing) into functions and unit-test those with Vitest; mock `client.sendMessage` when testing a thin handler.

## Security rules

1. **Treat `msg.body` and `config` as untrusted** — never pass them unsanitized into shell commands, `eval`, or dynamic `import()` of user-controlled paths.
2. **Minimize data exfiltration** — plugins run with full session access; do not ship plugins you have not read.
3. **Filesystem:** Prefer not reading arbitrary paths from users. If you must, validate and restrict to intended directories.
4. **Network:** Use HTTPS, timeouts, and sane limits on response size for HTTP clients.
5. **Secrets:** Do not commit API keys; use environment variables (e.g. `process.env.WEATHER_API_KEY`).

---

## Full example: `/weather` plugin

Uses [wttr.in](https://github.com/chubin/wttr.in) (no API key) and Node.js built-in `fetch`.

Save as `plugins/weather.js`:

```javascript
// No imports needed - using built-in fetch

export default {
  name: "weather",
  description: "Compact weather line from wttr.in",
  aliases: ["w"],
  handler: async (msg, client, config) => {
    const query = (config.args || []).join(" ").trim() || "London";
    const url = `https://wttr.in/${encodeURIComponent(query)}?format=3`;

    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "whatsapp-cli-plugin/weather" },
      });
      const data = await response.text();
      const line = String(data || "").trim() || "No data.";
      await client.sendMessage(msg.chatId, `🌤 ${line}`);
    } catch (err) {
      await client.sendMessage(
        msg.chatId,
        `Weather lookup failed (${err.message}). Try again later.`,
      );
    }
  },
};
```

Usage in WhatsApp: `/weather` (default city), `/weather Tokyo`, or `/w Paris`.

---

## See also

- `config/bot.json` — rules, `plugin` / `pluginConfig`, automation.
- `README.md` — CLI usage, profiles, anti-ban notes.
- `src/bot/engine.js` — loading, routing, cooldowns, stats.
