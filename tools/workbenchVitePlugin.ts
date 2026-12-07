import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { Plugin } from 'vite';
import { documentMiddleware, isLocalRequest } from './workbenchDocuments';
import { createSyncEngine } from './workbenchSync';

export function workbenchSourcePlugin(): Plugin {
  let root = '';
  let building = false;
  let cached: ReturnType<typeof capture> | undefined;
  const virtualId = '\0virtual:workbench-source';
  const hash = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
  function capture() {
    const files: Record<string, string> = {};
    const walk = (directory: string) => {
      for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
        const file = directory + '/' + entry.name;
        if (entry.isDirectory() && !['__pycache__', 'node_modules'].includes(entry.name)) walk(file);
        else if (entry.isDirectory()) continue;
        else files[file] = hash(readFileSync(path.join(root, file)));
      }
    };
    walk('src');
    walk('docs');
    walk('tools');
    walk('tests');
    for (const file of ['index.html', 'workbench.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'vitest.config.ts', 'eslint.config.js', 'tsconfig.json']) files[file] = hash(readFileSync(path.join(root, file)));
    const signature = (predicate: (file: string) => boolean) => hash(JSON.stringify(Object.entries(files).filter(([file]) => predicate(file)).sort(([a], [b]) => a.localeCompare(b))));
    const prototypeDigest = signature((file) => !file.startsWith('docs/'));
    const prdDigest = signature((file) => file.startsWith('docs/'));
    return { version: process.env.WORKBENCH_REVIEW_VERSION ?? '编辑-' + hash(prototypeDigest + prdDigest).slice(0, 10), prototypeDigest, prdDigest, files, capturedAt: new Date().toISOString(), published: process.env.WORKBENCH_SNAPSHOT === '1' };
  }
  return {
    name: 'workbench-source-version',
    configResolved(config) { root = config.root; building = config.command === 'build'; },
    resolveId(id) { if (id === 'virtual:workbench-source') return virtualId; },
    load(id) { if (id === virtualId) { cached = capture(); return 'export default ' + JSON.stringify(cached); } },
    generateBundle() { if (cached) this.emitFile({ type: 'asset', fileName: 'release-manifest.json', source: JSON.stringify(cached, null, 2) }); },
    configureServer(server) {
      const sync = createSyncEngine(root, (state) => server.ws.send({ type: 'custom', event: 'workbench:sync-state', data: state }));
      let active = false;
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (!url.pathname.endsWith('/__workbench/sync')) return next();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        try {
          if (!isLocalRequest(req)) { res.statusCode = 403; throw new Error('同步仅供本机使用。'); }
          if (req.method === 'POST') {
            if (req.headers.origin !== 'http://' + req.headers.host || req.headers['x-workbench-action'] !== 'sync') { res.statusCode = 403; throw new Error('操作来源无效。'); }
            const action = url.searchParams.get('action');
            if (action === 'retry') void sync.retry();
            else if (action === 'pause') await sync.enable(false);
            else if (action === 'resume') await sync.enable(true);
            else throw new Error('未知同步操作。');
          } else if (req.method !== 'GET') { res.statusCode = 405; throw new Error('不支持此操作。'); }
          await sync.initialize();
          active = true;
          res.end(JSON.stringify(sync.state()));
        } catch (error) { if (res.statusCode === 200) res.statusCode = 409; res.end(JSON.stringify({ error: error instanceof Error ? error.message : '同步服务异常。' })); }
      });
      server.middlewares.use(documentMiddleware(root, sync.busy));
      const syncTimer = setInterval(() => { if (active) void sync.poll().catch(() => {}); }, 2500);
      let timer: ReturnType<typeof setTimeout>;
      const changed = (_event: string, file: string) => {
        const relative = path.relative(root, file).replaceAll('\\', '/');
        if (!(relative.startsWith('src/') || relative.startsWith('docs/') || relative.startsWith('tools/') || relative.startsWith('tests/') || ['index.html', 'workbench.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'vitest.config.ts', 'eslint.config.js'].includes(relative))) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          try {
            const module = server.moduleGraph.getModuleById(virtualId);
            if (module) server.moduleGraph.invalidateModule(module);
            server.ws.send({ type: 'custom', event: 'workbench:source-changed', data: capture() });
          }
          catch { server.ws.send({ type: 'custom', event: 'workbench:source-error', data: {} }); }
        }, 100);
      };
      server.watcher.on('all', changed);
      server.httpServer?.once('close', () => { clearInterval(syncTimer); clearTimeout(timer); server.watcher.off('all', changed); });
    },
    buildStart() { if (building) cached = undefined; },
  };
}
