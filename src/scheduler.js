import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { now } from './db.js';

const JOB = fileURLToPath(new URL('./import-job.js', import.meta.url));

/** Jeden import naraz. Ręczne uruchomienie ustawia next_run_at = 0 i trafia na początek kolejki. */
export function startScheduler(db) {
  let busy = null;
  db.prepare("UPDATE runs SET status = 'error', message = 'Przerwany restartem serwera', finished_at = ? WHERE status = 'running'").run(now());
  const tick = () => {
    if (busy) return;
    const feed = db.prepare('SELECT id FROM feeds WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at, id LIMIT 1').get(now());
    if (!feed) return;
    const child = fork(JOB, [String(feed.id)]);
    busy = child;
    const kill = setTimeout(() => child.kill('SIGKILL'), 20 * 60 * 1000);
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true; clearTimeout(kill); busy = null;
      if (code !== 0) {
        db.prepare("UPDATE runs SET status = 'error', message = 'Import przerwał się niespodziewanie', finished_at = ? WHERE feed_id = ? AND status = 'running'").run(now(), feed.id);
        db.prepare('UPDATE feeds SET next_run_at = ? + interval_min * 60 WHERE id = ?').run(now(), feed.id);
      }
      setImmediate(tick);
    };
    child.on('exit', finish);
    child.on('error', () => finish(1));
  };
  const timer = setInterval(tick, 10000);
  tick();
  return { tick, stop: () => { clearInterval(timer); busy?.kill(); } };
}
