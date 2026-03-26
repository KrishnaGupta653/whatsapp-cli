/**
 * plugins/echo.js — Echo back a message
 */
export default {
  name: 'echo',
  description: 'Echo text back to sender — /echo <text>',
  aliases: [],
  handler: async (msg, client, { args = [] }) => {
    const text = args.join(' ').trim();
    if (!text) { await client.sendMessage(msg.chatId, '⚠️ Usage: /echo <your message>'); return; }
    await client.sendMessage(msg.chatId, `🔁 ${text}`);
  },
};
