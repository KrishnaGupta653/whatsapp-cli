/**
 * plugins/help.js — Lists available bot commands
 */
export default {
  name: 'help',
  description: 'Show bot commands — /help',
  handler: async (msg, client) => {
    await client.sendMessage(msg.chatId,
      `🤖 *Bot Commands*\n\n` +
      `/ping — Ping the bot\n` +
      `/echo <text> — Echo your text back\n` +
      `/time — Current server time\n` +
      `/help — Show this message`
    );
  },
};
