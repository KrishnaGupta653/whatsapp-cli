/**
 * In-memory Baileys sync store — chats, contacts, messages for CLI compatibility.
 */

import { getChatId } from "@whiskeysockets/baileys";
import { jidNormalizedUser } from "@whiskeysockets/baileys";
import {
  baileysToEnriched,
  serializeMessageKey,
} from "./baileys-compat.js";
import { logger } from "./logger.js";

export const MAX_MESSAGES_PER_CHAT = 500;
export const MAX_MESSAGES = 50_000;

function messageTimestamp(message) {
  const timestamp = Number(message?.messageTimestamp || 0);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function compareEntries(a, b) {
  return a.timestamp - b.timestamp || a.order - b.order;
}

export class BaileysDataStore {
  /** @type {Map<string, import('@whiskeysockets/baileys').Chat>} */
  chats = new Map();
  /** @type {Map<string, import('@whiskeysockets/baileys').Contact>} */
  contacts = new Map();
  /** @type {Map<string, string>} */
  lidToPn = new Map();
  /** @type {Map<string, import('@whiskeysockets/baileys').WAMessage>} */
  messages = new Map();
  /** @type {Map<string, Array<{id: string, chatId: string, message: import('@whiskeysockets/baileys').WAMessage, timestamp: number, order: number}>>} */
  _messagesByChat = new Map();
  /** @type {Map<string, {id: string, chatId: string|null, message: import('@whiskeysockets/baileys').WAMessage, timestamp: number, order: number}>} */
  _messageEntries = new Map();
  /** @type {Array<{id: string, chatId: string|null, message: import('@whiskeysockets/baileys').WAMessage, timestamp: number, order: number}>} */
  _evictionHeap = [];
  _nextMessageOrder = 0;

  // ─── History-sync tracking ──────────────────────────────────────────────────
  /** True once the initial history sync has delivered at least one batch */
  _initialSyncDone = false;
  /** Resolvers waiting for the first history batch */
  _syncWaiters = [];
  /** Track if we got ANY sync event (not just messaging-history) */
  _anySyncReceived = false;

  constructor({ persistence = null, encodeRawMessage = null } = {}) {
    this.persistence = persistence;
    this.encodeRawMessage = encodeRawMessage;
  }

  _persistMessage(message) {
    if (!this.persistence) return;
    try {
      const enriched = baileysToEnriched(message);
      let rawMessage = null;
      try {
        rawMessage = this.encodeRawMessage?.(message) || null;
      } catch (err) {
        logger.debug(`Raw message encoding failed: ${err.message}`);
      }
      this.persistence.enqueueMessage({ ...enriched, rawMessage });
    } catch (err) {
      logger.error(`Message persistence preparation failed: ${err.message}`);
    }
  }

  _upsertChat(chat, persist = true) {
    const id = this.normalizeJid(chat?.id);
    if (!id) return null;
    const next = { ...this.chats.get(id), ...chat, id };
    this.chats.set(id, next);
    if (persist) this.persistence?.enqueueChat(next);
    return next;
  }

  _upsertContact(contact, persist = true) {
    const id = this.normalizeJid(contact?.id);
    if (!id) return null;
    const phoneJid = contact.phoneJid || this.getPhoneJidForLid(id);
    const next = { ...this.contacts.get(id), ...contact, id };
    if (phoneJid) next.phoneJid = phoneJid;
    this.contacts.set(id, next);
    if (persist) this.persistence?.enqueueContact(next);
    return next;
  }

  hydrate({ chats = [], contacts = [], messages = [] } = {}) {
    for (const chat of chats) this._upsertChat(chat, false);
    for (const contact of contacts) this._upsertContact(contact, false);
    for (const message of messages) this.indexMessage(message, { persist: false });
  }

  /**
   * Returns a promise that resolves once the first `messaging-history.set`
   * OR chats.set/contacts.set event has been received, or after `timeoutMs`.
   * This lets the CLI wait for chats to load before showing "ready".
   */
  waitForInitialSync(timeoutMs = 15_000) {
    if (this._initialSyncDone || this._anySyncReceived) return Promise.resolve();
    return new Promise((resolve) => {
      const onSync = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this._syncWaiters = this._syncWaiters.filter((waiter) => waiter !== onSync);
        resolve();
      }, timeoutMs);
      this._syncWaiters.push(onSync);
    });
  }

  /** Called internally when the first history batch arrives */
  _onInitialSync() {
    if (this._initialSyncDone) return;
    this._initialSyncDone = true;
    for (const fn of this._syncWaiters) fn();
    this._syncWaiters = [];
  }

  /** @param {string} jid */
  normalizeJid(jid) {
    if (!jid) return jid;
    try {
      return jidNormalizedUser(jid);
    } catch {
      return jid;
    }
  }

  getPhoneJidForLid(jid) {
    return this.lidToPn.get(this.normalizeJid(jid)) || null;
  }

  getChatIdForJid(jid) {
    const normalized = this.normalizeJid(jid);
    for (const [lid, pn] of this.lidToPn) {
      if (pn === normalized && this.chats.has(lid)) return lid;
    }
    return normalized;
  }

  /** @param {import('@whiskeysockets/baileys').WAMessage} m */
  indexMessage(m, { persist = true } = {}) {
    if (!m?.key) return;
    const id = serializeMessageKey(m.key);
    if (!id) return;

    const previous = this._messageEntries.get(id);
    if (previous) this._removeFromChatIndex(previous);
    const chatId = this._messageChatId(m.key);
    const entry = {
      id,
      chatId,
      message: m,
      timestamp: messageTimestamp(m),
      order: previous?.order ?? this._nextMessageOrder++,
    };
    this.messages.set(id, m);
    this._messageEntries.set(id, entry);
    if (chatId) {
      this._insertIntoChatIndex(entry);
      if (chatId !== "status@broadcast") {
        const chat = this.chats.get(chatId) || { id: chatId };
        const nextChat = {
          ...chat,
          id: chatId,
          conversationTimestamp: Math.max(
            Number(chat.conversationTimestamp || 0),
            entry.timestamp,
          ),
        };
        this.chats.set(chatId, nextChat);
        if (persist) this.persistence?.enqueueChat(nextChat);
      }
    }
    if (persist && chatId && chatId !== "status@broadcast") {
      this._persistMessage(m);
    }
    this._pushEvictionEntry(entry);

    const chatMessages = chatId ? this._messagesByChat.get(chatId) : null;
    while (chatMessages?.length > MAX_MESSAGES_PER_CHAT) {
      this._removeMessage(chatMessages[0].id);
    }

    while (this.messages.size > MAX_MESSAGES) {
      const oldest = this._popEvictionEntry();
      if (!oldest) throw new Error("Message eviction index is inconsistent.");
      if (this._messageEntries.get(oldest.id) === oldest) {
        this._removeMessage(oldest.id);
      }
    }
    this._compactEvictionHeap();
  }

  _messageChatId(key) {
    if (!key) return null;
    try {
      const chatId = this.normalizeJid(getChatId(key));
      if (chatId) return chatId;
    } catch {}
    return this.normalizeJid(key.remoteJid) || null;
  }

  _insertIntoChatIndex(entry) {
    let chatMessages = this._messagesByChat.get(entry.chatId);
    if (!chatMessages) {
      chatMessages = [];
      this._messagesByChat.set(entry.chatId, chatMessages);
    }
    let low = 0;
    let high = chatMessages.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (compareEntries(chatMessages[middle], entry) <= 0) low = middle + 1;
      else high = middle;
    }
    chatMessages.splice(low, 0, entry);
  }

  _removeFromChatIndex(entry) {
    if (!entry.chatId) return;
    const chatMessages = this._messagesByChat.get(entry.chatId);
    if (!chatMessages) return;
    const index = chatMessages.indexOf(entry);
    if (index >= 0) chatMessages.splice(index, 1);
    if (!chatMessages.length) this._messagesByChat.delete(entry.chatId);
  }

  _removeMessage(messageId) {
    const entry = this._messageEntries.get(messageId);
    if (entry) {
      this._removeFromChatIndex(entry);
      this._messageEntries.delete(messageId);
    }
    return this.messages.delete(messageId);
  }

  _pushEvictionEntry(entry) {
    const heap = this._evictionHeap;
    let index = heap.length;
    heap.push(entry);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (compareEntries(heap[parent], entry) <= 0) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = entry;
  }

  _popEvictionEntry() {
    const heap = this._evictionHeap;
    if (!heap.length) return null;
    const first = heap[0];
    const last = heap.pop();
    if (heap.length) {
      let index = 0;
      while (index * 2 + 1 < heap.length) {
        const left = index * 2 + 1;
        const right = left + 1;
        const child =
          right < heap.length && compareEntries(heap[right], heap[left]) < 0
            ? right
            : left;
        if (compareEntries(last, heap[child]) <= 0) break;
        heap[index] = heap[child];
        index = child;
      }
      heap[index] = last;
    }
    return first;
  }

  _compactEvictionHeap() {
    if (this._evictionHeap.length <= Math.max(1000, this.messages.size * 2)) {
      return;
    }
    this._evictionHeap = [];
    for (const entry of this._messageEntries.values()) {
      this._pushEvictionEntry(entry);
    }
  }

  /** @param {import('@whiskeysockets/baileys').BaileysEventMap['messages.delete']} update */
  handleMessagesDelete(update) {
    if ("keys" in update && update.keys) {
      for (const k of update.keys) {
        const id = serializeMessageKey(k);
        this._removeMessage(id);
        if (id) this.persistence?.enqueueDeleteMessage(id);
      }
      this._compactEvictionHeap();
    }
  }

  /** @param {import('@whiskeysockets/baileys').BaileysEventEmitter} ev */
  bind(ev) {
    const listeners = [];
    const on = (event, listener) => {
      ev.on(event, listener);
      listeners.push([event, listener]);
    };

    on("messaging-history.set", ({ chats, contacts, messages }) => {
      if (chats) {
        for (const c of chats) this._upsertChat(c);
      }
      if (contacts) {
        for (const c of contacts) this._upsertContact(c);
      }
      if (messages) {
        for (const m of messages) this.indexMessage(m);
      }
      if (chats?.length || contacts?.length || messages?.length) {
        this._anySyncReceived = true;
        this._onInitialSync();
      }
    });

    on("messaging-history.status", ({ status }) => {
      if (status === "complete") {
        this._anySyncReceived = true;
        this._onInitialSync();
      }
    });

    on("chats.set", (chats) => {
      for (const c of chats) this._upsertChat(c);
      if (chats.length) {
        this._anySyncReceived = true;
        this._onInitialSync();
      }
    });

    on("contacts.set", (contacts) => {
      for (const c of contacts) this._upsertContact(c);
      if (contacts.length) {
        this._anySyncReceived = true;
        this._onInitialSync();
      }
    });

    on("chats.upsert", (list) => {
      for (const c of list) this._upsertChat(c);
    });

    on("chats.update", (list) => {
      for (const patch of list) {
        this._upsertChat(patch);
      }
    });

    on("chats.delete", (ids) => {
      for (const id of ids) {
        const j = this.normalizeJid(id);
        if (!j) continue;
        this.chats.delete(j);
        this.persistence?.enqueueDeleteChat(j);
        for (const entry of [...(this._messagesByChat.get(j) || [])]) {
          this._removeMessage(entry.id);
        }
      }
      this._compactEvictionHeap();
    });

    on("contacts.upsert", (list) => {
      for (const c of list) this._upsertContact(c);
    });

    on("contacts.update", (list) => {
      for (const patch of list) {
        this._upsertContact(patch);
      }
    });

    on("messages.upsert", ({ messages }) => {
      for (const m of messages) this.indexMessage(m);
    });

    on("messages.update", (list) => {
      for (const { key, update } of list) {
        const id = serializeMessageKey(key);
        const prev = this.messages.get(id);
        if (!prev) continue;
        const next = { ...prev, ...update };
        if (update.status !== undefined) next.status = update.status;
        this.indexMessage(next);
      }
    });

    on("messages.delete", (u) => this.handleMessagesDelete(u));

    on("lid-mapping.update", ({ lid, pn }) => {
      const normalizedLid = this.normalizeJid(lid);
      const normalizedPn = this.normalizeJid(pn);
      if (normalizedLid && normalizedPn) {
        this.lidToPn.set(normalizedLid, normalizedPn);
        const contact = this.contacts.get(normalizedLid);
        if (contact) this._upsertContact({ ...contact, phoneJid: normalizedPn });
      }
    });

    return () => {
      for (const [event, listener] of listeners) {
        if (typeof ev.off === "function") ev.off(event, listener);
        else ev.removeListener(event, listener);
      }
    };
  }

  getMessageBySerializedId(serialized) {
    return this.messages.get(serialized) || null;
  }

  /** Messages in one chat, oldest first */
  getMessagesForChat(chatJid, limit = 50) {
    const j = this.normalizeJid(chatJid);
    const entries = this._messagesByChat.get(j) || [];
    const start = limit && entries.length > limit ? entries.length - limit : 0;
    return entries.slice(start).map((entry) => entry.message);
  }

  /** Return the newest retained message in a chat. */
  getLastMessageForChat(chatJid) {
    const j = this.normalizeJid(chatJid);
    const messages = this._messagesByChat.get(j);
    return messages?.[messages.length - 1]?.message || null;
  }

  /** @param {string} beforeSerialized — message id; return messages strictly older */
  getMessagesBefore(chatJid, beforeSerialized, pageSize) {
    const j = this.normalizeJid(chatJid);
    const target = this._messageEntries.get(beforeSerialized);
    const entries = this._messagesByChat.get(j);
    const count = Math.max(0, Math.floor(Number(pageSize) || 0));
    if (!target || target.chatId !== j || !entries || count === 0) return [];

    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (compareEntries(entries[middle], target) < 0) low = middle + 1;
      else high = middle;
    }
    if (entries[low] !== target || low === 0) return [];
    return entries
      .slice(Math.max(0, low - count), low)
      .map((entry) => entry.message);
  }
}
