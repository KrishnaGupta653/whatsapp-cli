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
import {
  getOrCreateClient,
  safeSend,
  destroyClient,
  createDryRunClientProxy,
  setBotDryRun,
} from "../core/client.js";
import { startScheduler, stopScheduler } from "../automation/scheduler.js";
import { bus, EV, registerShutdownHandler } from "../core/events.js";
import { logger } from "../core/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGINS_DIR = path.join(__dirname, "../../plugins");
const DEFAULT_CFG = path.join(__dirname, "../../config/bot.json");

// ─── Plugin registry ────────────────────────────────────────────────────────────
const _plugins = new Map(); // name → plugin object
const _rules = []; // active automation rules
const _cmdAlias = new Map(); // alias → plugin name

/** ruleId → (chatId → last fired timestamp ms) */
const _ruleCooldownLast = new Map();

// ─── Session stats (in-memory; cleared each startBot) ───────────────────────────
let _sessionStartedAt = 0;
let _messagesProcessed = 0;
/** ruleId → { displayName, matched, executed, lastFiredAt } */
const _ruleStats = new Map();
/** plugin name → { invoked, errors, lastInvokedAt } */
const _pluginStats = new Map();

function resetSessionStats() {
  _sessionStartedAt = Date.now();
  _messagesProcessed = 0;
  _ruleStats.clear();
  _pluginStats.clear();
}

function initRuleStatsEntry(ruleId, displayName) {
  _ruleStats.set(ruleId, {
    displayName,
    matched: 0,
    executed: 0,
    lastFiredAt: null,
  });
}

function initPluginStatsEntry(name) {
  if (!_pluginStats.has(name)) {
    _pluginStats.set(name, {
      invoked: 0,
      errors: 0,
      lastInvokedAt: null,
    });
  }
}

function recordRuleMatched(ruleId) {
  const s = _ruleStats.get(ruleId);
  if (s) s.matched++;
}

function recordRuleExecuted(ruleId) {
  const s = _ruleStats.get(ruleId);
  if (!s) return;
  s.executed++;
  s.lastFiredAt = Date.now();
}

function recordPluginInvocation(name, hadError) {
  initPluginStatsEntry(name);
  const s = _pluginStats.get(name);
  const now = Date.now();
  s.invoked++;
  s.lastInvokedAt = now;
  if (hadError) s.errors++;
}

/**
 * @param {object} params
 * @returns {string[]}
 */
export function formatBotSessionStatsLines({
  nowMs = Date.now(),
  sessionStartedAt,
  messagesProcessed,
  rules,
  plugins,
}) {
  const uptimeMs = Math.max(0, nowMs - sessionStartedAt);
  const lines = [];
  lines.push("─── Bot Session Stats ───");
  lines.push(`Uptime: ${formatUptime(uptimeMs)}`);

  if (messagesProcessed === 0) {
    lines.push("No messages processed this session.");
    return lines;
  }

  lines.push(`Messages processed: ${messagesProcessed}`);
  lines.push("");
  lines.push("Rules:");
  const ruleNameW = rules.reduce((w, r) => Math.max(w, r.name.length), 0);
  for (const r of rules) {
    const pad = " ".repeat(Math.max(1, ruleNameW - r.name.length + 4));
    let line = `    ${r.name}${pad}matched: ${r.matched}   executed: ${r.executed}`;
    if (r.lastFiredAt != null) {
      line += `  last: ${formatTimeHm(r.lastFiredAt)}`;
    }
    lines.push(line);
  }
  lines.push("");
  lines.push("Plugins:");
  const plugNameW = plugins.reduce((w, p) => Math.max(w, p.name.length), 0);
  for (const p of plugins) {
    const pad = " ".repeat(Math.max(1, plugNameW - p.name.length + 4));
    lines.push(
      `    ${p.name}${pad}invoked: ${p.invoked}   errors: ${p.errors}`,
    );
  }
  return lines;
}

function formatUptime(ms) {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  const minRem = m % 60;
  if (h === 0) return `${m}m`;
  if (minRem === 0) return `${h}h`;
  return `${h}h ${minRem}m`;
}

function formatTimeHm(tsMs) {
  const d = new Date(tsMs);
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${min}`;
}

function getOwnJidSerialized(client) {
  try {
    const w = client?.info?.wid;
    if (!w) return null;
    if (w._serialized) return w._serialized;
    const u = w.user;
    const s = w.server || "c.us";
    if (u) return `${u}@${s}`;
  } catch (_) {}
  return null;
}

function printBotSessionStats() {
  const rules = _rules.map((rule) => {
    const s = _ruleStats.get(rule._ruleId);
    return {
      name: s.displayName,
      matched: s.matched,
      executed: s.executed,
      lastFiredAt: s.lastFiredAt,
    };
  });
  const plugins = [..._pluginStats.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, s]) => ({
      name,
      invoked: s.invoked,
      errors: s.errors,
    }));
  const lines = formatBotSessionStatsLines({
    sessionStartedAt: _sessionStartedAt,
    messagesProcessed: _messagesProcessed,
    rules,
    plugins,
  });
  console.log("\n" + lines.join("\n") + "\n");
}

/**
 * @param {object} rule
 * @param {string} ruleId
 * @param {string} chatId
 * @param {number} [nowMs]
 * @param {Map<string, Map<string, number>>} [map]
 */
export function ruleCooldownBlocksExecution(
  rule,
  ruleId,
  chatId,
  nowMs = Date.now(),
  map = _ruleCooldownLast,
) {
  const sec = Number(rule.cooldown);
  if (!Number.isFinite(sec) || sec <= 0) return false;
  const byChat = map.get(ruleId);
  const t = byChat?.get(chatId);
  if (t == null) return false;
  return nowMs - t < sec * 1000;
}

/**
 * @param {string} ruleId
 * @param {string} chatId
 * @param {number} [nowMs]
 * @param {Map<string, Map<string, number>>} [map]
 */
export function recordRuleCooldownFire(
  ruleId,
  chatId,
  nowMs = Date.now(),
  map = _ruleCooldownLast,
) {
  if (!map.has(ruleId)) map.set(ruleId, new Map());
  map.get(ruleId).set(chatId, nowMs);
}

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
        let hadError = false;
        try {
          await plugin.handler(msg, client, cfg);
        } catch (err) {
          hadError = true;
          logger.error(`Plugin "${safeName}" error: ${err.message}`);
        }
        recordPluginInvocation(safeName, hadError);
      },
    };

    _plugins.set(safeName, isolated);
    initPluginStatsEntry(safeName);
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
    recordRuleExecuted(rule._ruleId);
    const cd = Number(rule.cooldown);
    if (Number.isFinite(cd) && cd > 0 && rule._ruleId) {
      recordRuleCooldownFire(rule._ruleId, msg.chatId);
    }
  } catch (err) {
    logger.error(`Rule "${rule.name}" execution error: ${err.message}`);
  }
}

// ─── Main bot engine ─────────────────────────────────────────────────────────────
export async function startBot(opts = {}) {
  const config = loadConfig(opts.config || DEFAULT_CFG);
  resetSessionStats();
  logger.info("Starting bot engine…");

  setBotDryRun(!!opts.dryRun);
  const waClient = await getOrCreateClient();
  const ownJidSerialized = getOwnJidSerialized(waClient);
  const client = opts.dryRun
    ? createDryRunClientProxy(waClient)
    : waClient;
  startScheduler();
  await loadAllPlugins(config);
  for (const name of _plugins.keys()) initPluginStatsEntry(name);

  // Build rules
  _rules.length = 0;
  _ruleCooldownLast.clear();
  const cfgRules = config.rules || [];
  for (let i = 0; i < cfgRules.length; i++) {
    const rule = cfgRules[i];
    if (rule.enabled === false) continue;
    const ruleId = rule.id != null ? String(rule.id) : `rule-${i}`;
    _rules.push({ ...rule, _ruleId: ruleId });
    initRuleStatsEntry(ruleId, rule.name || "(unnamed)");
    logger.debug(`Rule: ${rule.name || "(unnamed)"}`);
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
      _pluginStats.delete(name);
      logger.info(`Plugin removed: ${name}`);
    });
    logger.info(`Hot reload ON — watching ${PLUGINS_DIR}`);
  }

  // ── Message handler ───────────────────────────────────────────────────────────
  const handler = async (msg) => {
    if (msg.fromMe) return;
    const senderJid = msg.raw?.author || msg.from;
    if (ownJidSerialized && senderJid === ownJidSerialized) return;
    _messagesProcessed++;

    // Automation rules
    for (const rule of _rules) {
      if (!matchesRule(msg, rule)) continue;
      recordRuleMatched(rule._ruleId);
      if (
        ruleCooldownBlocksExecution(rule, rule._ruleId, msg.chatId)
      ) {
        continue;
      }
      await executeRule(client, msg, rule);
      if (rule.stopOnMatch) break;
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

  if (opts.dryRun) {
    console.log(
      chalk.yellow.bold("\n  ⚠  DRY RUN MODE — no messages will be sent\n"),
    );
  }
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
    let disposeShutdown = () => {};
    const shutdown = async () => {
      disposeShutdown();
      printBotSessionStats();
      stopScheduler();
      setBotDryRun(false);
      bus.removeListener(EV.MSG_INCOMING, handler);
      if (watcher) await watcher.close();
      try {
        await destroyClient();
      } catch (err) {
        logger.debug(`Error during client cleanup: ${err.message}`);
      }
      logger.info("Bot engine stopped.");
      resolve();
    };
    disposeShutdown = registerShutdownHandler(shutdown);
  });
}
