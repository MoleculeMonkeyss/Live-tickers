import fs from 'node:fs';
import readline from 'node:readline';

export function setEnv(values, file = '.env') {
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  for (const [k, v] of Object.entries(values)) {
    const line = `${k}=${v}`;
    text = new RegExp(`^${k}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${k}=.*$`, 'm'), () => line) : `${text.trimEnd()}\n${line}\n`;
  }
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
export const getEnv = (key, file = '.env') => (fs.existsSync(file) && new RegExp(`^${key}=(.*)$`, 'm').exec(fs.readFileSync(file, 'utf8'))?.[1].trim()) || '';

const lines = [];
let waiting = null, rl = null, hide = false, ended = false;
export function ask(question, { hidden = false } = {}) {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    const write = rl._writeToOutput?.bind(rl);
    if (write) rl._writeToOutput = (s) => { if (!hide) write(s); };
    rl.on('line', (l) => { if (waiting) { const w = waiting; waiting = null; w(l); } else lines.push(l); });
    rl.on('close', () => { ended = true; if (waiting) { console.error('\nStopped.'); process.exit(1); } });
  }
  process.stdout.write(question);
  hide = hidden;
  return new Promise((res) => {
    const done = (l) => { hide = false; if (hidden) process.stdout.write('\n'); res(l.trim()); };
    if (lines.length) done(lines.shift()); else if (ended) { console.error('\nStopped.'); process.exit(1); } else waiting = done;
  });
}
export const finish = () => rl?.close();

export async function askPassword() {
  for (;;) {
    const a = await ask('Choose a dashboard password (at least 12 characters, it won’t show as you type): ', { hidden: true });
    if (a.length < 12) { console.log('Please use at least 12 characters. A few unrelated words work well.'); continue; }
    if (a === (await ask('Type it again: ', { hidden: true }))) return a;
    console.log('Those didn’t match. Please try again.');
  }
}
