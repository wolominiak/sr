import { openDb, enforceRules } from './db.js';
import { createApp } from './app.js';
import { startScheduler } from './scheduler.js';

const password = process.env.ADMIN_PASSWORD ?? '';
if (password.length < 12) {
  console.error('Ustaw ADMIN_PASSWORD (co najmniej 12 znaków) w pliku .env');
  process.exit(1);
}
const db = openDb();
console.log('Sprawdzam zasady treści w bazie, przy dużej bazie może to potrwać kilka minut...');
console.log(`Ukryte filmy: ${enforceRules(db)}`);
const scheduler = startScheduler(db);
const port = Number(process.env.PORT) || 3000;
const server = createApp(db, { password, tick: scheduler.tick }).listen(port, () => console.log(`Portal działa na porcie ${port}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { scheduler.stop(); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); });
