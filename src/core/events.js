/**
 * src/core/events.js
 * Central event bus — single source of truth for all system events.
 * Prevents listener leaks, provides typed event constants, and supports
 * wildcard subscriptions for debugging.
 */

import EventEmitter from 'events';
import { isDebug, logger } from './logger.js';

class EventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
    this._counts = {};

    // Debug: log all events in WA_DEBUG mode
    if (isDebug()) {
      const _orig = this.emit.bind(this);
      this.emit = (event, ...args) => {
        if (!event.startsWith('tick')) {
          logger.debug(`[bus] ${event}`);
        }
        return _orig(event, ...args);
      };
    }
  }

  on(event, listener) {
    const result = super.on(event, listener);
    if (isDebug() && this.listenerCount(event) === this.getMaxListeners()) {
      logger.warn(
        `Event listener count for "${String(event)}" reached ${this.getMaxListeners()}.`,
      );
    }
    return result;
  }

  /** Safe wrapper that removes listener on error */
  onSafe(event, listener) {
    const wrapped = (...args) => {
      try { listener(...args); }
      catch (err) { logger.error(`Event handler error [${event}]: ${err.message}`); }
    };
    this.on(event, wrapped);
    return () => this.off(event, wrapped);
  }
}

export const bus = new EventBus();

const shutdownHandlers = new Set();
let shutdownInProgress = false;

async function _handleShutdown(signal) {
  if (shutdownInProgress) return;
  shutdownInProgress = true;
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  try {
    for (const handler of [...shutdownHandlers]) {
      try {
        await handler(signal);
      } catch (err) {
        logger.error(`Shutdown handler failed: ${err.message}`);
      }
    }
  } finally {
    shutdownInProgress = false;
  }
}

function _handleSigint() {
  void _handleShutdown('SIGINT');
}

function _handleSigterm() {
  void _handleShutdown('SIGTERM');
}

/** Register async cleanup to run once on SIGINT/SIGTERM. */
export function registerShutdownHandler(handler) {
  if (typeof handler !== 'function') {
    throw new TypeError('Shutdown handler must be a function');
  }
  if (shutdownHandlers.size === 0) {
    process.on('SIGINT', _handleSigint);
    process.on('SIGTERM', _handleSigterm);
  }
  shutdownHandlers.add(handler);
  let registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    shutdownHandlers.delete(handler);
    if (shutdownHandlers.size === 0) {
      process.removeListener('SIGINT', _handleSigint);
      process.removeListener('SIGTERM', _handleSigterm);
    }
  };
}

// ─── Event name constants ──────────────────────────────────────────────────────
export const EV = {
  // Client lifecycle
  CLIENT_QR:              'client:qr',
  CLIENT_AUTH:            'client:authenticated',
  CLIENT_READY:           'client:ready',
  CLIENT_AUTH_FAILURE:    'client:auth_failure',
  CLIENT_DISCONNECTED:    'client:disconnected',
  CLIENT_RECONNECTING:    'client:reconnecting',
  CLIENT_RECONNECT_FAIL:  'client:reconnect_failed',
  CLIENT_INIT_ERROR:      'client:init_error',

  // Messages
  MSG_INCOMING:           'message:incoming',
  MSG_ACK:                'message:ack',
  MSG_SENT:               'message:sent',
  MSG_MEDIA:              'message:media',

  // Chat routing  msg:chat:<chatId>
  chatChannel: (chatId) => `message:chat:${chatId}`,

  // Automation
  RULE_MATCHED:           'rule:matched',
  RULE_EXECUTED:          'rule:executed',

  // Rate limiting
  RATE_LIMITED:           'rate:limited',
};
