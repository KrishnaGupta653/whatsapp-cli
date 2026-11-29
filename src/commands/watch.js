/**
 * src/commands/watch.js  v2
 * Global message watcher — fixed SIGINT accumulation, media rendering, search
 */

import chalk from "chalk";
import dayjs from "dayjs";
import { getOrCreateClient, destroyClient } from "../core/client.js";
import { startScheduler, stopScheduler } from "../automation/scheduler.js";
import { bus, EV, registerShutdownHandler } from "../core/events.js";
import { logger } from "../core/logger.js";
import { renderMediaCard } from "../media/renderer.js";

export async function watchMessages(opts = {}) {
  await getOrCreateClient();
  startScheduler();

  console.log(
    "\n" +
      chalk.bold.greenBright("  Watching messages…") +
      " " +
      chalk.dim("(Ctrl+C to stop)\n"),
  );
  console.log(chalk.gray("  " + "─".repeat(68)));
  if (opts.filter) console.log(chalk.dim(`  Keyword filter: "${opts.filter}"`));
  if (!opts.groups)
    console.log(
      chalk.dim("  DMs only — use --groups to include group messages"),
    );
  console.log(chalk.gray("  " + "─".repeat(68)) + "\n");

  const handler = (msg) => {
    logger.verbose(
      `watch: incoming ${msg.isGroup ? "group" : "dm"} from ${msg.senderName || msg.from} (${msg.id})`,
    );
    if (!opts.groups && msg.isGroup) return;
    if (
      opts.filter &&
      !msg.body.toLowerCase().includes(opts.filter.toLowerCase())
    )
      return;

    const time = chalk.gray(dayjs(msg.timestamp).format("HH:mm:ss"));
    const from = chalk.bold.yellow(msg.senderName.slice(0, 20).padEnd(20));
    const tag = msg.isGroup ? chalk.dim("[group]") : chalk.dim("[dm]   ");

    if (msg.hasMedia || (msg.type !== "chat" && msg.type !== "revoked")) {
      console.log(`  ${time}  ${tag}  ${from}`);
      console.log(renderMediaCard(msg));
    } else {
      const body =
        msg.body.slice(0, 80) + (msg.body.length > 80 ? chalk.gray("…") : "");
      console.log(`  ${time}  ${tag}  ${from}  ${body}`);
    }
  };

  bus.on(EV.MSG_INCOMING, handler);

  // Clean up properly — use a single disposable listener
  await new Promise((resolve) => {
    let disposeShutdown = () => {};
    const cleanup = async () => {
      disposeShutdown();
      stopScheduler();
      bus.removeListener(EV.MSG_INCOMING, handler);
      try {
        await destroyClient();
      } catch (err) {
        console.error(`Error during client cleanup: ${err.message}`);
      }
      console.log("\n" + chalk.dim("  Watch stopped.\n"));
      resolve();
    };
    disposeShutdown = registerShutdownHandler(cleanup);
  });
}
