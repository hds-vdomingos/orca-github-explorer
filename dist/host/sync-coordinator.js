/** Serializes refreshes and coalesces concurrent requests into the strongest needed follow-up. */
export function createSyncCoordinator(runSync, log) {
    let running = null;
    let queued = null;
    const request = (kind) => {
        if (running) {
            if (kind === 'full' || queued === null)
                queued = kind;
            return running;
        }
        const drain = async () => {
            let next = kind;
            while (next) {
                try {
                    await runSync(next);
                }
                catch (error) {
                    log(error instanceof Error ? error.message : String(error));
                }
                next = queued;
                queued = null;
            }
        };
        let current;
        current = drain().finally(() => {
            if (running === current)
                running = null;
            if (queued) {
                const pending = queued;
                queued = null;
                void request(pending);
            }
        });
        running = current;
        return current;
    };
    return { request, isRunning: () => running !== null };
}
//# sourceMappingURL=sync-coordinator.js.map