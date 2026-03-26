/**
 * src/index.js — Public programmatic API
 */

export { getOrCreateClient, getState, getClient, bus, resolveContact, safeSend, destroyClient } from './core/client.js';
export { bus as eventBus, EV } from './core/events.js';
export { logger, setSilent, setDebug } from './core/logger.js';
export { MessageStore } from './storage/messages.js';
export { SessionStore } from './storage/session.js';
export { startREPL } from './ui/repl.js';
export { startLiveChat } from './ui/livechat.js';
export { startBot } from './bot/engine.js';
export { listChats, sendMessage, readMessages, sendMedia } from './commands/messaging.js';
export { watchMessages } from './commands/watch.js';
export { showStatus, logout } from './commands/status.js';
export { scheduleMessage, listScheduled, cancelScheduled, startScheduler } from './automation/scheduler.js';
export { renderMediaCard, downloadMedia } from './media/renderer.js';
export { canSend, waitForSlot } from './core/ratelimit.js';
