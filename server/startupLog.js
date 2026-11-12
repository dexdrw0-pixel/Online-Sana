// server/startupLog.js
// Persistent startup / first-launch / provisioning log written to the Electron
// userData dir (app.getPath('userData')/logs by default) so a stuck
// "Starting local database..." screen on a clean offline PC always leaves a
// traceable file: version, packaged flag, resources path, each provisioning
// step, process PIDs, stdout/stderr tails, exit codes and error stacks.
import fs from 'node:fs';
import path from 'node:path';

function fmtTime(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds())}`
  );
}

function safeString(v) {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/**
 * Create a persistent startup logger writing to <dir>/startup-<date>.log.
 * Returns { log, warn, error, file }. Never throws — logging must never break
 * the boot path.
 */
export function createStartupLogger(dir) {
  const targetDir = path.normalize(
    dir || process.env.SANA_LOG_DIR || path.join(process.cwd(), 'logs')
  );

  // A GUI/detached launch can have a closed or invalid stdout/stderr pipe.
  // Writing to it raises an *asynchronous* EPIPE 'error' event on the stream,
  // which Node reports as an uncaughtException. The handler below would then
  // log again, producing an endless EPIPE loop (and a multi-hundred-MB log).
  // Swallow stream errors and stop writing to the console after the first one.
  let consoleBroken = false;
  for (const stream of [process.stdout, process.stderr]) {
    if (stream && typeof stream.on === 'function') {
      stream.on('error', () => {
        consoleBroken = true;
      });
    }
  }

  let file = null;
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    file = path.join(targetDir, `startup-${stamp}.log`);
    fs.appendFileSync(file, `== ${fmtTime()} startup log opened ==\n`, 'utf8');
  } catch (err) {
    // Even if we cannot write, keep object usable (console only).
    file = null;
    try {
      console.error('[startupLog] cannot create log file:', err?.message);
    } catch {
      /* ignore */
    }
  }

  const emit = (level, parts) => {
    if (!consoleBroken) {
      try {
        console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log'].apply(
          null,
          ['[sana]'].concat(parts.map(safeString))
        );
      } catch {
        consoleBroken = true;
      }
    }
    if (file) {
      try {
        fs.appendFileSync(file, `${fmtTime()} [${level}] ${parts.map(safeString).join(' ')}\n`, 'utf8');
      } catch {
        /* ignore */
      }
    }
  };

  return {
    file,
    log: (...parts) => emit('info', parts),
    warn: (...parts) => emit('warn', parts),
    error: (...parts) => emit('error', parts),
  };
}