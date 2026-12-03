const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const releaseDirectory = path.join(projectRoot, 'release');

if (path.basename(releaseDirectory) !== 'release') {
    throw new Error(`Unexpected release directory: ${releaseDirectory}`);
}

fs.mkdirSync(releaseDirectory, { recursive: true });
for (const entry of fs.readdirSync(releaseDirectory, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.vsix')) {
        fs.unlinkSync(path.join(releaseDirectory, entry.name));
    }
}

const vscePackage = require.resolve('@vscode/vsce/package.json');
const vsceCli = path.join(path.dirname(vscePackage), 'vsce');
const result = spawnSync(
    process.execPath,
    [vsceCli, 'package', '--out', releaseDirectory, '--allow-missing-repository'],
    { cwd: projectRoot, stdio: 'inherit' }
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
