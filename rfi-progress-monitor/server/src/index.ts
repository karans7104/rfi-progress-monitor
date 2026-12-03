import { createApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { seedIfEmpty } from './db/seed.js';

async function main() {
  if (config.isProduction && config.jwtSecret.startsWith('dev-only')) {
    console.warn('WARNING: JWT_SECRET is not set. Set it to a long random value in production.');
  }
  const db = await createDb({ url: config.databaseUrl, pgliteDir: config.pgliteDir });
  await migrate(db);
  if (config.seedOnStart) await seedIfEmpty(db);
  const app = createApp(db);
  const server = app.listen(config.port, () => {
    console.log(`RFI server on http://localhost:${config.port} (database: ${db.kind})`);
  });
  const stop = () => server.close(() => db.close().finally(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
