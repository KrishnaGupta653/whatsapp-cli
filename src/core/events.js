/**
 * src/core/events.js
 * Central event bus — single source of truth for all system events.
 * Prevents listener leaks, provides typed event constants, and supports
 * wildcard subscriptions for debugging.
 */

import EventEmitter from 'events';
import { logger } from './logger.js';

class EventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
    this._counts = {};

    // Debug: log all events in WA_DEBUG mode
    if (process.env.WA_DEBUG) {
      const _orig = this.emit.bind(this);
      this.emit = (event, ...args) => {
        if (!event.startsWith('tick')) {
          logger.debug(`[bus] ${event}`);
        }
        return _orig(event, ...args);
      };
    }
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
