// Entrypoint: start the web admin panel and the automated scheduler together in
// one process, mirroring the legacy Flask deployment. State is shared via SQLite.

const config = require('./config/config');
const accounts = require('./core/accounts');
const scheduler = require('./core/scheduler');
const { createApp } = require('./server/app');
const { getLogger } = require('./core/logger');

const logger = getLogger('main');

async function main() {
  accounts.seedFromEnv();

  const app = createApp();
  app.listen(config.PORT, '0.0.0.0', () => {
    logger.info(`admin panel + control API listening on http://0.0.0.0:${config.PORT}`);
  });

  // The scheduler loop runs for the life of the process.
  await scheduler.start();
}

main().catch((error) => {
  logger.error(`fatal: ${error.message}`);
  process.exit(1);
});
