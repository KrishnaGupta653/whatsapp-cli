/**
 * In-memory Baileys sync store — chats, contacts, messages for CLI compatibility.
 */

import { getChatId } from "@whiskeysockets/baileys";
import { jidNormalizedUser } from "@whiskeysockets/baileys";
import { serializeMessageKey } from "./baileys-compat.js";

export class BaileysDataStore {
  /** @type {Map<string, import('@whiskeysockets/baileys').Chat>} */
  chats = new Map();
  /** @type {Map<string, import('@whiskeysockets/baileys').Contact>} */
  contacts = new Map();
  /** @type {Map<string, import('@whiskeysockets/baileys').WAMessage>} */
  messages = new Map();

  /** @param {string} jid */
  normalizeJid(jid) {
    if (!jid) return jid;
    try {
      return jidNormalizedUser(jid);
    } catch {
      return jid;
    }
  }

  /** @param {import('@whiskeysockets/baileys').WAMessage} m */
  indexMessage(m) {
    if (!m?.key) return;
    const id = serializeMessageKey(m.key);
    if (!id) return;
    this.messages.set(id, m);
  }

  /** @param {import('@whiskeysockets/baileys').BaileysEventMap['messages.delete']} update */
  handleMessagesDelete(update) {
    if ("keys" in update && update.keys) {
      for (const k of update.keys) {
        this.messages.delete(serializeMessageKey(k));
      }
    }
  }

  /** @param {import('@whiskeysockets/baileys').BaileysEventEmitter} ev */
  bind(ev) {
    ev.on("messaging-history.set", ({ chats, contacts, messages }) => {
      if (chats) {
        for (const c of chats) {
          const id = this.normalizeJid(c.id);
          if (id) this.chats.set(id, { ...this.chats.get(id), ...c, id });
        }
      }
      if (contacts) {
        for (const c of contacts) {
          const id = this.normalizeJid(c.id);
          if (id) this.contacts.set(id, { ...this.contacts.get(id), ...c, id });
        }
      }
      if (messages) {
        for (const m of messages) this.indexMessage(m);
      }
    });

    ev.on("chats.upsert", (list) => {
      for (const c of list) {
        const id = this.normalizeJid(c.id);
        if (!id) continue;
        const prev = this.chats.get(id) || {};
        this.chats.set(id, { ...prev, ...c, id });
      }
    });

    ev.on("chats.update", (list) => {
      for (const patch of list) {
        const id = this.normalizeJid(patch.id);
        if (!id) continue;
        const prev = this.chats.get(id) || { id };
        this.chats.set(id, { ...prev, ...patch, id });
      }
    });

    ev.on("chats.delete", (ids) => {
      for (const id of ids) {
        const j = this.normalizeJid(id);
        if (j) this.chats.delete(j);
      }
    });

    ev.on("contacts.upsert", (list) => {
      for (const c of list) {
        const id = this.normalizeJid(c.id);
        if (id) this.contacts.set(id, { ...this.contacts.get(id), ...c, id });
      }
    });

    ev.on("contacts.update", (list) => {
      for (const patch of list) {
        const id = this.normalizeJid(patch.id);
        if (!id) continue;
        const prev = this.contacts.get(id) || { id };
        this.contacts.set(id, { ...prev, ...patch, id });
      }
    });

    ev.on("messages.upsert", ({ messages }) => {
      for (const m of messages) this.indexMessage(m);
    });

    ev.on("messages.update", (list) => {
      for (const { key, update } of list) {
        const id = serializeMessageKey(key);
        const prev = this.messages.get(id);
        if (!prev) continue;
        const next = { ...prev, ...update };
        if (update.status !== undefined) next.status = update.status;
        this.messages.set(id, next);
      }
    });

    ev.on("messages.delete", (u) => this.handleMessagesDelete(u));

  }

  getMessageBySerializedId(serialized) {
    return this.messages.get(serialized) || null;
  }

  /** Messages in one chat, oldest first */
  getMessagesForChat(chatJid, limit = 50) {
    const j = this.normalizeJid(chatJid);
    const out = [];
    for (const m of this.messages.values()) {
      if (!m.key) continue;
      try {
        const cid = this.normalizeJid(getChatId(m.key));
        if (cid === j) out.push(m);
      } catch {
        const rj = this.normalizeJid(m.key.remoteJid);
        if (rj === j) out.push(m);
      }
    }
    out.sort(
      (a, b) =>
        Number(a.messageTimestamp || 0) - Number(b.messageTimestamp || 0),
    );
    if (limit && out.length > limit) return out.slice(-limit);
    return out;
  }

  /** @param {string} beforeSerialized — message id; return messages strictly older */
  getMessagesBefore(chatJid, beforeSerialized, pageSize) {
    const all = this.getMessagesForChat(chatJid, 5000);
    const idx = all.findIndex(
      (m) => serializeMessageKey(m.key) === beforeSerialized,
    );
    if (idx <= 0) return [];
    const older = all.slice(0, idx);
    return older.slice(-pageSize);
  }
}
