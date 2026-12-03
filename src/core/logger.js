// Minimal timestamped logger. One shared implementation for every module so the
// scheduler, web server, and jobs all log the same way to stdout (captured by
// Docker/Railway logs).

function ts() {
  return new Date().toISOString().replace('T', ' ').replace('Z', '');
}

function make(name) {
  const prefix = (level) => `${ts()} [${level}] ${name}:`;
  return {
    info: (...a) => console.log(prefix('INFO'), ...a),
    warn: (...a) => console.warn(prefix('WARN'), ...a),
    error: (...a) => console.error(prefix('ERROR'), ...a),
    debug: (...a) => {
      if (/^(1|true|debug)$/i.test(process.env.LOG_DEBUG || '')) console.log(prefix('DEBUG'), ...a);
    },
  };
}

module.exports = { getLogger: make };
