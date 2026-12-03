// Telegram notifications. An account may carry its own bot token / chat id;
// otherwise the global config values act as a shared fallback.

const config = require('../config/config');
const { getLogger } = require('./logger');

const logger = getLogger('telegram');

async function sendTelegramMessage(message, account = null) {
  let botToken = account ? account.telegram_bot_token || '' : '';
  let chatId = account ? account.telegram_chat_id || '' : '';
  botToken = botToken || config.SEED.telegram_bot_token;
  chatId = chatId || config.SEED.telegram_chat_id;

  if (!botToken || !chatId) {
    logger.debug('telegram not configured; skipping notification');
    return false;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      logger.info('telegram message sent');
      return true;
    }
    logger.error(`telegram send failed: HTTP ${res.status}`);
    return false;
  } catch (error) {
    logger.error(`telegram network error: ${error.message}`);
    return false;
  }
}

module.exports = { sendTelegramMessage };
