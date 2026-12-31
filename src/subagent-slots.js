// FIFO among eligible jobs. A queued local job cannot block an available cloud slot.
export class SubagentSlots {
    running = 0;
    localBusy = false;
    local = new Set();
    cloud = new Set();
    sequence = 0;
    limit = 16;

    acquire(local, signal, max) {
        signal.throwIfAborted();
        const configured = typeof max === 'function' ? max() : max;
        this.limit = configured === 'unlimited' ? Infinity
            : Number(configured) > 0 ? Math.max(1, Math.floor(Number(configured))) : 16;
        if (this.local.size || this.cloud.size) this.drain();
        if (this.running < this.limit && !(local && this.localBusy)) return this.reserve(local);
        const queue = local ? this.local : this.cloud;
        return new Promise((resolve, reject) => {
            const cancel = () => {
                queue.delete(job);
                reject(signal.reason);
            };
            const job = { index: this.sequence++, local, start: () => {
                signal.removeEventListener('abort', cancel);
                resolve(this.reserve(local));
            } };
            queue.add(job);
            signal.addEventListener('abort', cancel, { once: true });
        });
    }

    reserve(local) {
        this.running++;
        if (local) this.localBusy = true;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.running--;
            if (local) this.localBusy = false;
            this.drain();
        };
    }

    drain() {
        while (this.running < this.limit) {
            const local = !this.localBusy && this.local.values().next().value;
            const cloud = this.cloud.values().next().value;
            if (!local && !cloud) return;
            const job = local && (!cloud || local.index < cloud.index) ? local : cloud;
            (job.local ? this.local : this.cloud).delete(job);
            job.start();
        }
    }
}

// Start only after admission. Count overlapping UI waits once. Never let a paused
// job hold a slot for more than three wall-clock budgets. One timer per child.
export function watchSubagent(entry, limit, notify) {
    if (!(limit > 0 && Number.isFinite(limit))) return;
    const { agent, abort } = entry;
    const paused = () => agent.pausedTotal?.() ?? (Number(agent.pausedMs) || 0);
    const start = Date.now(), base = paused();
    const reminders = notify ? (limit >= 2000 ? [0.75, 0.9] : [0.75]) : [];
    let timer;
    function tick() {
        if (abort.signal.aborted) return;
        const wall = Date.now() - start;
        const used = wall - Math.max(0, paused() - base);
        if (used >= limit || wall >= limit * 3) {
            entry.timedOut = true;
            return abort.abort();
        }
        while (reminders.length && used >= limit * reminders[0]) {
            const urgent = reminders.shift() === 0.9;
            agent.pendingNotes?.push(urgent
                ? '[URGENT time budget notice: 90% used. Record verified evidence and finish the report now.]'
                : '[Time budget notice: 75% used. Summarize verified findings before starting further work.]');
        }
        const next = Math.min(limit * (reminders[0] ?? 1) - used, limit * 3 - wall);
        timer = setTimeout(tick, Math.min(2_147_483_647, Math.max(1, Math.ceil(next))));
        timer.unref?.();
    }
    tick();
    return () => clearTimeout(timer);
}
