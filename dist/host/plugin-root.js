import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Plugin install root (contains orca-plugin.json and panel.html). */
export function resolvePluginRoot(moduleUrl) {
    const hostDir = dirname(fileURLToPath(moduleUrl));
    return join(hostDir, '..', '..');
}
/** Orca copies approved installs into a SHA-256-named dir; mutating it breaks worker/panel verify. */
export function pluginInstallIsContentHashed(rootDir) {
    return /^[a-f0-9]{64}$/u.test(basename(rootDir));
}
//# sourceMappingURL=plugin-root.js.map