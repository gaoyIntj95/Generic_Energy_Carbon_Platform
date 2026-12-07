import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applySyncEdit, createSyncEngine, syncContext, syncSnapshot, type SyncRunner } from '../tools/workbenchSync';
import { prdFile, importPrdFile } from '../src/workbench/requirements';

const roots: string[] = [];
function withSyncFixture(markdown: string) {
  const anchor = '{#REQ-DATA-IMPORT-UPLOAD}';
  if (!markdown.includes(anchor)) throw new Error('同步测试缺少上传需求锚点');
  return markdown.replace(anchor, anchor + '\n\n同步测试文案：开始识别。');
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve('artifacts') + path.sep)) throw new Error('测试清理路径无效');
    await rm(root, { recursive: true, force: true });
  }
});
async function project() {
  await mkdir('artifacts', { recursive: true });
  const root = await mkdtemp(path.resolve('artifacts/workbench-sync-test-'));
  roots.push(root);
  for (const dir of ['src', 'docs', 'tools', 'tests']) await mkdir(path.join(root, dir));
  await writeFile(path.join(root, 'src/Page.tsx'), 'export const label = "开始识别";\n');
  for (const file of new Set([prdFile, importPrdFile])) await writeFile(path.join(root, file), withSyncFixture(await readFile(file, 'utf8')));
  for (const name of ['AGENTS.md', 'package.json', 'package-lock.json', 'vite.config.ts', 'vitest.config.ts', 'eslint.config.js', 'index.html', 'workbench.html']) await writeFile(path.join(root, name), name.endsWith('.json') ? '{}' : '');
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { skipLibCheck: true, target: 'ES2022', module: 'ESNext', types: [] }, include: ['src'] }));
  await symlink(path.resolve('node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
async function revisePrd(root: string) {
  const file = path.join(root, importPrdFile);
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('开始识别', '识别收资表'));
}

describe('automatic bidirectional synchronization', () => {
  it('matches structured edits across line endings and preserves unrelated bytes', () => {
    expect(applySyncEdit('前文\r\n原句\r\n下一句\r\n后文\n', '原句\n下一句', '新句\n下一句')).toBe('前文\r\n新句\r\n下一句\r\n后文\n');
    expect(() => applySyncEdit('重复 重复', '重复', '新')).toThrow('唯一匹配');
  });
  it('supplies changed PRD rules and explicitly linked component text to the model', async () => {
    const text = withSyncFixture(await readFile(importPrdFile, 'utf8'));
    const previous = { [importPrdFile]: text, 'src/Page.tsx': 'const id = "REQ-DATA-IMPORT-UPLOAD"; const title="开始识别";' };
    const current = { ...previous, [importPrdFile]: text.replaceAll('开始识别', '识别收资表') };
    const context = JSON.parse(syncContext(current, previous, [importPrdFile]));
    expect(context.sources['src/Page.tsx']).toContain('开始识别');
    expect(context.rules[0].current).toContain('识别收资表');
    expect(context.rules[0].before).toContain('开始识别');
  });
  it('keeps a real import-page edit scoped to its component and rules instead of expanding through the router', async () => {
    const previous = await syncSnapshot(process.cwd());
    const file = 'src/pages/newPrototype/EnergyDataImportPage.tsx';
    const current = { ...previous, [file]: previous[file].replace('重新识别', '识别收资表') };
    expect(current[file]).not.toBe(previous[file]);
    const context = JSON.parse(syncContext(current, previous, [file]));
    expect(context.sources[file]).toContain('识别收资表');
    expect(context.sources['src/app/router.tsx']).toBeUndefined();
    expect(context.rules.some((item: { id: string }) => item.id === 'REQ-DATA-IMPORT')).toBe(true);
  });
  it('applies PRD-driven prototype changes once without triggering a feedback loop', async () => {
    const root = await project();
    let calls = 0;
    const run: SyncRunner = async (directory, prompt) => {
      calls++;
      expect(prompt).toContain('以本次 PRD 改动');
      await writeFile(path.join(directory, 'src/Page.tsx'), 'export const label = "识别收资表";\n');
      return { status: 'completed', summary: '已调整按钮文字' };
    };
    const engine = createSyncEngine(root, () => {}, run);
    await engine.initialize();
    await revisePrd(root);
    await engine.poll();
    expect(engine.state().phase).toBe('done');
    expect(await readFile(path.join(root, 'src/Page.tsx'), 'utf8')).toContain('识别收资表');
    await engine.poll();
    expect(calls).toBe(1);
  });
  it('updates the bound PRD after prototype code changes', async () => {
    const root = await project();
    const engine = createSyncEngine(root, () => {}, async (directory, prompt) => {
      expect(prompt).toContain('以本次原型源码改动');
      await revisePrd(directory);
      return { status: 'completed', summary: '已同步正文' };
    });
    await engine.initialize();
    await writeFile(path.join(root, 'src/Page.tsx'), 'export const label = "识别收资表";\n');
    await engine.poll();
    expect(engine.state().phase).toBe('done');
    expect(await readFile(path.join(root, importPrdFile), 'utf8')).toContain('识别收资表');
  });
  it('retains a newer user edit instead of applying a stale AI result', async () => {
    const root = await project();
    const engine = createSyncEngine(root, () => {}, async (directory) => {
      await writeFile(path.join(directory, 'src/Page.tsx'), 'export const label = "AI旧结果";\n');
      await writeFile(path.join(root, 'src/Page.tsx'), 'export const label = "用户新修改";\n');
      return { status: 'completed', summary: '已处理' };
    });
    await engine.initialize();
    await revisePrd(root);
    await engine.poll();
    expect(engine.state().phase).toBe('conflict');
    expect(await readFile(path.join(root, 'src/Page.tsx'), 'utf8')).toContain('用户新修改');
  });
  it('does not apply a result that changed protected configuration, and pauses future runs', async () => {
    const root = await project();
    let calls = 0;
    const engine = createSyncEngine(root, () => {}, async (directory) => {
      calls++;
      await writeFile(path.join(directory, 'tsconfig.json'), '{}');
      return { status: 'completed', summary: '不合规结果' };
    });
    await engine.initialize();
    await engine.enable(false);
    await revisePrd(root);
    await engine.poll();
    expect(calls).toBe(0);
    await engine.enable(true);
    await engine.poll();
    expect(engine.state().phase).toBe('failed');
    expect(engine.state().message).toContain('同步范围以外');
    await engine.poll();
    expect(calls).toBe(1);
    await engine.retry();
    expect(calls).toBe(2);
  });
});
