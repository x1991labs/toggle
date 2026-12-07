import { closeDb, getDb } from '../src/server/db.ts';
import { applyMigrations } from '../src/server/migrate.ts';

async function main() {
  const db = await getDb();
  const res = await applyMigrations(db);
  console.log('[toggle] migrations:', res);
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
