/**
 * plugins/time.js — Send current server time
 */
export default {
  name: 'time',
  description: 'Send current server time — /time',
  handler: async (msg, client) => {
    const now = new Date().toLocaleString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    });
    await client.sendMessage(msg.chatId, `🕐 ${now}`);
  },
};
