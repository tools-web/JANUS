import { parentPort, workerData } from 'node:worker_threads';
import { buildAuditCsv } from './audit-ledger.js';

parentPort.postMessage(buildAuditCsv(workerData.options, workerData.directory));
