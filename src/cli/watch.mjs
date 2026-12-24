import { activityRecords } from '../activity.mjs';
import { folderKey } from '../config.mjs';

export async function watch(args) {
  if (args.length) throw new Error('usage: mognet watch');
  const cwd = folderKey(process.cwd());
  let seen = new Map();
  console.log('Watching mognet activity in this folder. Press Ctrl+C to stop.');
  const poll = () => {
    const current = new Map();
    for (const [id, record] of activityRecords(cwd)) {
      const previous = seen.get(id);
      const label = `[mognet: ${record.label} #${id.slice(0, 6)}`;
      for (const event of record.events) {
        if (event.sequence > (previous?.sequence ?? 0)) console.log(`${label} | ${event.time}] ${event.action}`);
      }
      current.set(id, { label, sequence: record.events.at(-1).sequence, finished: record.finished });
    }
    for (const [id, previous] of seen) {
      if (!current.has(id) && !previous.finished) console.log(`${previous.label}] Activity updates stopped`);
    }
    seen = current;
  };
  poll();
  await new Promise((done) => {
    const timer = setInterval(poll, 750);
    process.once('SIGINT', () => { clearInterval(timer); done(); });
  });
}
