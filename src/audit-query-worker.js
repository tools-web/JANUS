import { parentPort, workerData } from 'node:worker_threads';
import { queryAuditPage } from './audit-ledger.js';

parentPort.postMessage(queryAuditPage(workerData.options, workerData.directory));
