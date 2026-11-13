import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const children = [
  spawn(node, ['--watch', 'server/index.js'], { cwd: root, stdio: 'inherit', env: process.env }),
  spawn(node, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', process.env.PORT || '5173'], { cwd: root, stdio: 'inherit', env: process.env }),
];

function stop() {
  for (const child of children) if (child.exitCode === null) child.kill();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', (code) => {
  if (code && code !== 0) process.exitCode = code;
  stop();
});
