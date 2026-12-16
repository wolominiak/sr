// Osobny proces, żeby duży import nie spowalniał strony.
import { openDb } from './db.js';
import { runFeed } from './importer.js';

const db = openDb();
await runFeed(db, Number(process.argv[2]));
db.close();
