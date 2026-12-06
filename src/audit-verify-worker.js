import { parentPort, workerData } from 'node:worker_threads';
import { verifyAuditLedger } from './audit-ledger.js';

parentPort.postMessage(verifyAuditLedger('', workerData?.directory));
