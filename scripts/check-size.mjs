import { measureWorkspace, workspaceRoot } from '../src/workspace-size.js';
import path from 'node:path';

const root = workspaceRoot(path.resolve(import.meta.dirname, '..'));
const usage = await measureWorkspace(root);
const mb = n => (n / 1e6).toFixed(2);
if (process.argv.includes('--json')) console.log(JSON.stringify(usage));
else console.log(`JANUS · ${mb(usage.bytes)} / ${mb(usage.limit)} MB · ${usage.files} files · ${usage.links} links skipped`);
if (!usage.ok) {
    console.error(`Workspace exceeds the 1 GB limit by ${-usage.remaining} bytes. Review generated files before publishing.`);
    process.exitCode = 1;
}
