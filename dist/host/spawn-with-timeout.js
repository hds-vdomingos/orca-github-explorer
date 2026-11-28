import { spawn } from 'node:child_process';
export function defaultOrcaCommand(platform = process.platform) {
    return platform === 'linux' ? 'orca-ide' : 'orca';
}
export function spawnWithTimeout(command, args, timeoutMs) {
    return new Promise((resolve) => {
        // Windows registers a batch launcher. Only pass literal selector arguments to cmd.
        const batch = process.platform === 'win32' && command === 'orca';
        if (batch && args.some((arg) => !/^[\p{L}\p{N} _.:/\\@+=,-]+$/u.test(arg))) {
            resolve({ ok: false, stdout: '', stderr: 'Selector requires lookup through the worktree list' });
            return;
        }
        const child = batch
            ? spawn('cmd.exe', ['/d', '/v:off', '/s', '/c', 'orca.cmd ' + args.map((arg) => '"' + arg + '"').join(' ')], {
                windowsVerbatimArguments: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
            })
            : spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish({ ok: false, stdout, stderr: stderr || `timed out after ${timeoutMs}ms` });
        }, timeoutMs);
        child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
        });
        child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
        });
        child.on('error', (error) => {
            finish({ ok: false, stdout, stderr: error.message });
        });
        child.on('close', (code) => {
            finish({ ok: code === 0, stdout, stderr });
        });
    });
}
//# sourceMappingURL=spawn-with-timeout.js.map