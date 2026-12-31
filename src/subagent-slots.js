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
