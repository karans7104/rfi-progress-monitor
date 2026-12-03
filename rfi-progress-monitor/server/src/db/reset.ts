/** Wipes the database and loads the sample data again: npm run seed:reset */
import { config } from '../config.js';
import { createDb } from './index.js';
import { migrate } from './migrate.js';
import { seedIfEmpty } from './seed.js';

const db = await createDb({ url: config.databaseUrl, pgliteDir: config.pgliteDir });
await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
await migrate(db);
await seedIfEmpty(db);
await db.close();
console.log('Database reset and sample data loaded.');
