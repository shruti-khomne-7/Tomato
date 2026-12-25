import { startServer } from './server.js';
import { type Config, ConfigError, loadConfig } from './shared/config.js';

/** Hosts usually kill a process 10 to 30 seconds after asking it to stop. */
const SHUTDOWN_LIMIT_MS = 9_000;

function readConfig(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`); // there is no logger without a config
    process.exit(1);
  }
}

const { app, close } = await startServer(readConfig());

let stopping = false;
function stop(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'shutting down');

  setTimeout(() => {
    app.log.error('shutdown took too long, exiting now');
    process.exit(1);
  }, SHUTDOWN_LIMIT_MS).unref();

  close().then(
    () => {
      app.log.info('shutdown complete');
    },
    (error: unknown) => {
      app.log.error({ err: error }, 'shutdown failed');
      process.exitCode = 1;
    },
  );
}

process.on('SIGTERM', stop);
process.on('SIGINT', stop);
