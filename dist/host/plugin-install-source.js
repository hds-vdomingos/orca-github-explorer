import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizePanelMirrorRoot } from './panel-bootstrap.js';
import { pluginInstallIsContentHashed } from './plugin-root.js';
export function pluginKeyFromManifest(pluginRoot) {
    const raw = readFileSync(join(pluginRoot, 'orca-plugin.json'), 'utf8');
    const manifest = JSON.parse(raw);
    if (!manifest.publisher?.trim() || !manifest.id?.trim()) {
        throw new Error('orca-plugin.json missing publisher or id');
    }
    return `${manifest.publisher.trim()}.${manifest.id.trim()}`;
}
export function orcaPluginsLockPath() {
    if (process.platform === 'darwin') {
        return join(homedir(), 'Library', 'Application Support', 'orca', 'plugins', 'plugins.lock.json');
    }
    if (process.platform === 'win32') {
        const appData = process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming');
        return join(appData, 'orca', 'plugins', 'plugins.lock.json');
    }
    return join(process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config'), 'orca', 'plugins', 'plugins.lock.json');
}
/** Folder Orca copied from on install — writable; panel updates when that folder is the loaded plugin root. */
export function resolveLocalInstallSourceMirror(pluginRoot) {
    if (!pluginInstallIsContentHashed(pluginRoot))
        return null;
    const lockPath = orcaPluginsLockPath();
    if (!existsSync(lockPath))
        return null;
    let pluginKey;
    try {
        pluginKey = pluginKeyFromManifest(pluginRoot);
    }
    catch {
        return null;
    }
    try {
        const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
        const source = lock.plugins?.[pluginKey]?.source;
        if (source?.kind !== 'local-path' || typeof source.path !== 'string')
            return null;
        const root = normalizePanelMirrorRoot(source.path);
        if (!root || pluginInstallIsContentHashed(root))
            return null;
        return existsSync(join(root, 'orca-plugin.json')) ? root : null;
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=plugin-install-source.js.map