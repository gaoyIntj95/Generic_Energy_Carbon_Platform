import { build } from 'vite';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';

const root = process.cwd();
const artifactRoot = path.resolve(root, 'artifacts');
const staging = path.resolve(artifactRoot, 'workbench-publish-' + randomUUID());
const reviews = path.resolve(root, 'outputs/workbench-reviews');
const localTime = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replace(/[^0-9]/g, '');
const version = 'v' + localTime + '-' + randomUUID().slice(0, 8);
const summary = process.argv.slice(2).filter((argument) => argument !== '--summary').join(' ') || '本地工作台评审快照';
process.env.WORKBENCH_SNAPSHOT = '1';
process.env.WORKBENCH_REVIEW_VERSION = version;
const hash = (data) => createHash('sha256').update(data).digest('hex');

async function cleanStaging() {
  const relative = path.relative(artifactRoot, staging);
  if (!relative.startsWith('workbench-publish-') || relative.includes(path.sep) || path.isAbsolute(relative)) throw new Error('临时目录超出预期范围。');
  await rm(staging, { recursive: true, force: true });
}

try {
  await mkdir(staging, { recursive: true });
  await build({ root, configFile: path.join(root, 'vite.config.ts'), base: './', build: { outDir: staging, emptyOutDir: true, rolldownOptions: { input: { app: path.join(root, 'index.html'), workbench: path.join(root, 'workbench.html') } } } });
  const manifest = JSON.parse(await readFile(path.join(staging, 'release-manifest.json'), 'utf8'));
  for (const [relative, expected] of Object.entries(manifest.files)) {
    const content = await readFile(path.join(root, relative));
    if (hash(content) !== expected) throw new Error('构建期间来源发生变化，请重新发布：' + relative);
    const destination = path.join(staging, 'sources', relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content);
    if (relative.startsWith('docs/')) {
      const asset = path.join(staging, relative);
      await mkdir(path.dirname(asset), { recursive: true });
      await copyFile(path.join(root, relative), asset);
    }
  }
  // Re-read after copying so the exported source set and build have the same hashes.
  for (const [relative, expected] of Object.entries(manifest.files)) if (hash(await readFile(path.join(root, relative))) !== expected) throw new Error('保存来源期间文件发生变化，请重新发布：' + relative);
  const currentFiles = Object.keys(manifest.files).filter((file) => !file.includes('/'));
  async function collectFiles(directory) {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      const relative = directory + '/' + entry.name;
      if (entry.isDirectory() && !['__pycache__', 'node_modules'].includes(entry.name)) await collectFiles(relative);
      else if (entry.isFile()) currentFiles.push(relative);
    }
  }
  for (const directory of ['src', 'docs', 'tools', 'tests']) await collectFiles(directory);
  if (JSON.stringify(currentFiles.sort()) !== JSON.stringify(Object.keys(manifest.files).sort())) throw new Error('构建期间来源文件有增删，请重新发布。');
  await mkdir(reviews, { recursive: true });
  let previous;
  try { previous = JSON.parse(await readFile(path.join(reviews, 'latest.json'), 'utf8')); } catch { /* First release. */ }
  if (previous?.prototypeDigest === manifest.prototypeDigest && previous?.prdDigest === manifest.prdDigest && (await stat(path.join(reviews, previous.version, 'workbench.html')).catch(() => null))) {
    await cleanStaging();
    console.log(JSON.stringify({ changed: false, version: previous.version, entry: path.join(reviews, previous.version, 'workbench.html') }));
  } else {
    manifest.summary = summary;
    await writeFile(path.join(staging, 'release-manifest.json'), JSON.stringify(manifest, null, 2));
    const destination = path.join(reviews, version);
    if (path.dirname(destination) !== reviews) throw new Error('评审输出目录无效。');
    await mkdir(destination);
    // Windows watchers may hold a directory open. Copy the completed build and
    // expose its entry last, avoiding a recursive directory move.
    const entry = await readFile(path.join(staging, 'workbench.html'));
    await cp(staging, destination, { recursive: true, filter: (source) => source !== path.join(staging, 'workbench.html') });
    await writeFile(path.join(destination, 'workbench.html'), entry);
    const pointer = path.join(reviews, '.latest-' + randomUUID() + '.json');
    await writeFile(pointer, JSON.stringify(manifest, null, 2));
    await rename(pointer, path.join(reviews, 'latest.json'));
    await cleanStaging();
    console.log(JSON.stringify({ changed: true, version, entry: path.join(destination, 'workbench.html'), url: 'http://localhost:5173/Generic_Energy_Carbon_Platform/outputs/workbench-reviews/' + version + '/workbench.html', sources: path.join(destination, 'sources') }));
  }
} catch (error) {
  await cleanStaging();
  console.error(error);
  process.exitCode = 1;
}
