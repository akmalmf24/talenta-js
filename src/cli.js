// One-off CLI: clock in/out for a single account by id or label.
//   node src/cli.js clockin [accountIdOrLabel]
//   node src/cli.js clockout [accountIdOrLabel]
// With no account given, acts on the first account.

const accounts = require('./core/accounts');
const jobs = require('./core/jobs');
const { getLogger } = require('./core/logger');

const logger = getLogger('cli');

async function main() {
  const action = (process.argv[2] || '').toLowerCase();
  const who = process.argv[3];
  if (!['clockin', 'clockout'].includes(action)) {
    logger.error('usage: node src/cli.js clockin|clockout [accountIdOrLabel]');
    process.exit(1);
  }

  const all = accounts.listAccounts();
  if (!all.length) {
    logger.error('no accounts configured');
    process.exit(1);
  }

  let account;
  if (who) {
    account = all.find((a) => String(a.id) === String(who) || a.label === who);
    if (!account) {
      logger.error(`account not found: ${who}`);
      process.exit(1);
    }
  } else {
    account = all[0];
  }

  const runner = action === 'clockout' ? jobs.clockOutForAccount : jobs.clockInForAccount;
  const result = await runner(account, 'manual');
  logger.info(`${action} result: ${result.status} - ${result.message}`);
  process.exit(result.success ? 0 : 1);
}

main().catch((error) => {
  logger.error(`fatal: ${error.message}`);
  process.exit(1);
});
