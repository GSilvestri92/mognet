const [who, ...args] = process.argv.slice(2);
const mode = process.env['FAKE_' + who.toUpperCase()] ?? 'ok';
const expected = { claude: '-p /usage --no-session-persistence', agy: 'usage', codex: 'app-server' }[who];
if (args.join(' ') !== expected) { process.stderr.write('unexpected arguments: ' + args.join(' ') + '\n'); process.exit(9); }
if (mode === 'fail') { process.stderr.write(who + ' is not logged in\nsecond line\n'); process.exit(1); }
if (mode === 'exit') process.exit(3);
if (who === 'claude') {
  process.stdout.write('Usage\n\nCurrent session: 72% used · resets Dec 24, 4:50am (Europe/Rome)\r\nCurrent week (all models): 21% used · resets Dec 25, 3am (Europe/Rome)\n');
} else if (who === 'agy') {
  process.stdout.write('Gemini\tWeekly Limit Remaining\t92%\t2026-12-30T08:00:00Z\nClaude and GPT models\tWeekly Limit Remaining\t40%\n');
} else {
  const reply = (m) => {
    const bytes = Buffer.from(JSON.stringify(m) + '\n');
    // Cut inside the first two-byte character, to check that the reader decodes a stream.
    const cut = bytes.indexOf(0xc3) + 1;
    if (cut < 1) return process.stdout.write(bytes);
    process.stdout.write(bytes.subarray(0, cut));
    setTimeout(() => process.stdout.write(bytes.subarray(cut)), 50);
  };
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      if (m.id === 1) { process.stdout.write('a log line, not JSON\n'); reply({ id: 1, result: {} }); }
      if (m.id === 2 && mode === 'error') reply({ id: 2, error: { message: 'accès refusé — connectez-vous' } });
      else if (m.id === 2) reply({ id: 2, result: { rateLimits: {
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1798675200 },
        secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: 1799107200 },
      } } });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
