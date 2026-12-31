import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { workspaceRoot } from '../src/workspace-size.js';

const app = path.resolve(import.meta.dirname, '..');
const root = workspaceRoot(app);
const packaged = root !== app;
const exe = packaged ? path.join(root, 'JANUS.exe') : createRequire(import.meta.url)('electron');
const args = process.argv.slice(2);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, packaged ? args : [app, ...args], { cwd: root, env, stdio: 'inherit' });
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });
