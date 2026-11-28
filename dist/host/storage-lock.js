/** Serializes async storage mutations in the single-threaded worker. */
export function createStorageLock() {
    let chain = Promise.resolve();
    return async function withLock(fn) {
        const run = chain.then(fn);
        chain = run.then(() => undefined, () => undefined);
        return run;
    };
}
//# sourceMappingURL=storage-lock.js.map