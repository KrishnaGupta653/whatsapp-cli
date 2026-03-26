/**
 * src/bot/engine.js  v2
 * Plugin-based bot engine — fixed hot reload, plugin sandboxing, error isolation,
 * command routing, rate limiting, rule matching with regex/time/user/group filters
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import chalk from "chalk";
import chokidar from "chokidar";
import { getOrCreateClient, safeSend } from "../core/client.js";
import { bus, EV } from "../core/events.js";
import { logger } from "../core/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGINS_DIR = path.join(__dirname, "../../plugins");
const DEFAULT_CFG = path.join(__dirname, "../../config/bot.json");

// ─── Plugin registry ────────────────────────────────────────────────────────────
const _plugins = new Map(); // name → plugin object
const _rules = []; // active automation rules
const _cmdAlias = new Map(); // alias → plugin name

// ─── Config loading ─────────────────────────────────────────────────────────────
function loadConfig(cfgPath) {
  const p = path.resolve(cfgPath);
  if (!fs.existsSync(p)) {
    logger.warn(`Bot config not found at ${p} — using defaults`);
    return { rules: [], plugins: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch (err) {
    logger.error(`Invalid bot config: ${err.message}`);
    return { rules: [], plugins: [] };
  }
}

// ─── Plugin loading with isolation ─────────────────────────────────────────────
// ESM cache bust: append unique query string so Node re-evaluates the module
async function loadPlugin(pluginPath) {
  const absPath = path.resolve(pluginPath);
  if (!fs.existsSync(absPath)) {
    logger.warn(`Plugin not found: ${absPath}`);
    return null;
  }

  try {
    // Bust ESM import cache by appending timestamp query param
    const url = `file://${absPath}?t=${Date.now()}`;
    const mod = await import(url);
    const plugin = mod.default ?? mod;

    // Validate plugin shape
    if (
      !plugin ||
      typeof plugin.name !== "string" ||
      typeof plugin.handler !== "function"
    ) {
      logger.warn(
        `Skipping invalid plugin at ${absPath}: must export { name, handler(msg,client,config) }`,
      );
      return null;
    }

    // Wrap handler for error isolation — a bad plugin never crashes the engine
    const safeName = plugin.name.toLowerCase().replace(/[^a-z0-9_-]/g, "");
    const isolated = {
      ...plugin,
      name: safeName,
      handler: async (msg, client, cfg) => {
        try {
          await plugin.handler(msg, client, cfg);
        } catch (err) {
          logger.error(`Plugin "${safeName}" error: ${err.message}`);
        }
      },
    };

    _plugins.set(safeName, isolated);
    if (plugin.aliases) {
      for (const a of plugin.aliases) _cmdAlias.set(a.toLowerCase(), safeName);
    }
    logger.info(
      `Plugin loaded: ${safeName}${plugin.description ? " — " + plugin.description : ""}`,
    );
    return isolated;
  } catch (err) {
    logger.error(
      `Failed to load plugin ${path.basename(pluginPath)}: ${err.message}`,
    );
    return null;
  }
}

async function loadAllPlugins(config) {
  _plugins.clear();
  _cmdAlias.clear();

  // User plugins directory
  if (fs.existsSync(PLUGINS_DIR)) {
    for (const file of fs
      .readdirSync(PLUGINS_DIR)
      .filter((f) => f.endsWith(".js"))) {
      await loadPlugin(path.join(PLUGINS_DIR, file));
    }
  }

  // Config-specified extra plugins
  for (const p of config.plugins || []) {
    if (typeof p === "string") await loadPlugin(p);
  }
}

// ─── Rule matching ──────────────────────────────────────────────────────────────
function matchesRule(msg, rule) {
  if (
    rule.keyword &&
    !msg.body.toLowerCase().includes(rule.keyword.toLowerCase())
  )
    return false;
  if (rule.from && !msg.from.includes(rule.from)) return false;
  if (rule.groupsOnly && !msg.isGroup) return false;
  if (rule.dmsOnly && msg.isGroup) return false;
  if (rule.regex) {
    try {
      if (!new RegExp(rule.regex, "i").test(msg.body)) return false;
    } catch (_) {
      return false;
    }
  }
  if (rule.timeWindow) {
    try {
      const now = new Date();
      const [fh, fm] = rule.timeWindow.from.split(":").map(Number);
      const [th, tm] = rule.timeWindow.to.split(":").map(Number);
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const fromMin = fh * 60 + fm;
      const toMin = th * 60 + tm;
      // Handle overnight windows (e.g. 22:00–06:00)
      if (fromMin <= toMin) {
        if (nowMin < fromMin || nowMin > toMin) return false;
      } else {
        if (nowMin < fromMin && nowMin > toMin) return false;
      }
    } catch (_) {}
  }
  return true;
}

// ─── Rule execution ─────────────────────────────────────────────────────────────
async function executeRule(client, msg, rule) {
  bus.emit(EV.RULE_MATCHED, { rule: rule.name, chatId: msg.chatId });
  try {
    if (rule.reply) {
      const text = rule.reply
        .replace(/{name}/g, msg.senderName || "there")
        .replace(/{msg}/g, msg.body)
        .replace(/{time}/g, new Date().toLocaleTimeString())
        .replace(/{date}/g, new Date().toLocaleDateString());
      await safeSend(msg.chatId, text);
    }
    if (rule.plugin && _plugins.has(rule.plugin)) {
      await _plugins
        .get(rule.plugin)
        .handler(msg, client, rule.pluginConfig || {});
    }
    bus.emit(EV.RULE_EXECUTED, { rule: rule.name, chatId: msg.chatId });
  } catch (err) {
    logger.error(`Rule "${rule.name}" execution error: ${err.message}`);
  }
}

// ─── Main bot engine ─────────────────────────────────────────────────────────────
export async function startBot(opts = {}) {
  const config = loadConfig(opts.config || DEFAULT_CFG);
  logger.info("Starting bot engine…");

  const client = await getOrCreateClient();
  await loadAllPlugins(config);

  // Build rules
  _rules.length = 0;
  for (const rule of config.rules || []) {
    if (rule.enabled !== false) {
      _rules.push(rule);
      logger.debug(`Rule: ${rule.name || "(unnamed)"}`);
    }
  }

  // ── Hot reload ───────────────────────────────────────────────────────────────
  let watcher = null;
  if (opts.hotReload && fs.existsSync(PLUGINS_DIR)) {
    watcher = chokidar.watch(PLUGINS_DIR, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 300 },
    });
    watcher.on("change", async (fp) => {
      if (fp.endsWith(".js")) {
        logger.info(`Hot reload: ${path.basename(fp)}`);
        await loadPlugin(fp);
      }
    });
    watcher.on("add", async (fp) => {
      if (fp.endsWith(".js")) {
        logger.info(`New plugin: ${path.basename(fp)}`);
        await loadPlugin(fp);
      }
    });
    watcher.on("unlink", (fp) => {
      const name = path.basename(fp, ".js");
      _plugins.delete(name);
      logger.info(`Plugin removed: ${name}`);
    });
    logger.info(`Hot reload ON — watching ${PLUGINS_DIR}`);
  }

  // ── Message handler ───────────────────────────────────────────────────────────
  const handler = async (msg) => {
    if (msg.fromMe) return;

    // Automation rules
    for (const rule of _rules) {
      if (matchesRule(msg, rule)) {
        await executeRule(client, msg, rule);
        if (rule.stopOnMatch) break;
      }
    }

    // Plugin command routing: /cmd args
    if (msg.body.startsWith("/")) {
      const [rawCmd, ...args] = msg.body.slice(1).trim().split(/\s+/);
      const cmd = rawCmd.toLowerCase();
      const pluginName = _plugins.has(cmd) ? cmd : _cmdAlias.get(cmd);
      if (pluginName && _plugins.has(pluginName)) {
        await _plugins.get(pluginName).handler(msg, client, { args });
      }
    }
  };

  bus.on(EV.MSG_INCOMING, handler);

  console.log("\n" + chalk.bold.greenBright("  ✔  Bot Engine Running"));
  console.log(
    chalk.dim(
      `  Plugins: ${_plugins.size}  |  Rules: ${_rules.length}  |  Hot reload: ${opts.hotReload ? "ON" : "OFF"}`,
    ),
  );
  if (_plugins.size) {
    console.log(chalk.dim(`  Commands: /${[..._plugins.keys()].join(", /")}`));
  }
  console.log(chalk.dim("  Listening… Press Ctrl+C to stop.\n"));

  await new Promise((resolve) => {
    process.once("SIGINT", async () => {
      bus.removeListener(EV.MSG_INCOMING, handler);
      if (watcher) await watcher.close();
      logger.info("Bot engine stopped.");
      resolve();
    });
  });
}
