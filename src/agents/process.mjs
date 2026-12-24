import { execFileSync, spawn } from 'node:child_process';

// Every process on macOS and Linux, as { pid, parent, line }.
export function processes() {
  const table = execFileSync('ps', ['-Aww', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', timeout: 8000, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  return [...table.matchAll(/^ *(\d+) +(\d+) +(.*)$/gm)].map(([, pid, parent, line]) => ({ pid: Number(pid), parent: Number(parent), line }));
}

// The children of a process, theirs, and so on.
export function descendants(pid, all) {
  return all.filter((p) => p.parent === pid).flatMap((p) => [p.pid, ...descendants(p.pid, all)]);
}

// Killing the shell or the agent alone leaves what it started running.
export function killTree(child) {
  if (process.platform === 'win32' && child.pid) {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      return;
    } catch { /* fall back to killing the shell */ }
  }
  let below = [];
  if (process.platform !== 'win32' && child.pid) {
    try { below = descendants(child.pid, processes()); } catch { /* without ps, only the child */ }
  }
  child.kill('SIGKILL');
  for (const pid of below) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* it has already ended */ }
  }
}

// Vendor streams can mix JSON and diagnostics. Decode before splitting, and
// flush any final line even when a CLI exits without a trailing newline.
export function readEvents(stream, receive) {
  let buffer = '';
  const parse = (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event && typeof event === 'object') receive(event);
  };
  stream.setEncoding('utf8').on('data', (chunk) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) parse(line);
  });
  return function flush() {
    if (buffer) parse(buffer);
    buffer = '';
  };
}

export function runStreaming(command, args, { cwd, input = '', shell = false, timeout = 900000 }, receive) {
  return new Promise((resolve, reject) => {
    let err = '';
    const child = spawn(command, args, { cwd, shell, env: { ...process.env, MOGNET_CHILD: '1' } });
    let timedOut = false;
    const flush = readEvents(child.stdout, (event) => {
      if (!timedOut) receive(event);
    });
    const timer = setTimeout(() => {
      flush();
      timedOut = true;
      reject(new Error(`agent timed out after ${Math.round(timeout / 60000)} minutes`));
      killTree(child);
    }, timeout);
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.stdin.on('error', () => {}); // An early exit closes the pipe. Report the child's error.
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      flush();
      resolve({ code, err: err.trim() });
    });
    child.stdin.end(input);
  });
}
