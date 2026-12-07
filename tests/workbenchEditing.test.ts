import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createDocumentEditor } from '../src/workbench/editor';
import { editedDocument, sectionRange } from '../src/workbench/documentEditing';
import { documentService } from '../tools/workbenchDocuments';
import { prdFile, importPrdFile, requirementSection } from '../src/workbench/requirements';

const temporaryRoots: string[] = [];
afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function isolatedProject() {
  const directory = path.resolve('artifacts');
  await mkdir(directory, { recursive: true });
  const root = await mkdtemp(path.join(directory, 'workbench-edit-test-'));
  temporaryRoots.push(root);
  await mkdir(path.join(root, 'docs'));
  for (const file of new Set([prdFile, importPrdFile])) await writeFile(path.join(root, file), await readFile(file));
  return root;
}
function editor(text: string) {
  const container = document.createElement('article');
  document.body.replaceChildren(container);
  return { container, edit: createDocumentEditor(container, text, importPrdFile, () => {}) };
}
const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1aQAAAAASUVORK5CYII=';
const imageHref = './prd-assets/workbench/image-12345678-1234-1234-1234-123456789abc.png';

describe('PRD visual editing and source saving', () => {
  it('round trips the unified real PRD exactly when its content has not been edited', async () => {
    for (const file of new Set([prdFile, importPrdFile])) {
      const text = await readFile(file, 'utf8');
      const { edit } = editor(text);
      expect(edit.dirty()).toBe(false);
      expect(edit.markdown()).toBe(text);
    }
  });
  it('edits paragraph text without rewriting untouched blocks or changing link targets', () => {
    const text = '### 功能 {#REQ-TEST}\n\n说明 **重点** 与 [参考](./reference.md)。\n\n后续正文原样保留。\n';
    const { container, edit } = editor(text);
    const paragraph = container.querySelector('p')!;
    paragraph.firstChild!.textContent = '修订说明 ';
    const result = edit.markdown();
    expect(result).toContain('修订说明 **重点** 与 [参考](./reference.md)。');
    expect(result).toContain('### 功能 {#REQ-TEST}\n\n');
    expect(result.endsWith('后续正文原样保留。\n')).toBe(true);
    expect(edit.dirty()).toBe(true);
  });
  it('preserves table alignment, escaped pipes and nested ordered list numbering', () => {
    const { container, edit } = editor('3. 第三步\n   - 子项\n4. 第四步\n\n| 名称 | 数量 |\n| --- | ---: |\n| 原名 | 2 |\n');
    container.querySelector('li li')!.textContent = '修订子项';
    container.querySelector('td')!.textContent = '名称|别名';
    expect(edit.markdown()).toContain('3. 第三步\n   - 修订子项\n4. 第四步');
    expect(edit.markdown()).toContain('---:');
    expect(edit.markdown()).toContain('名称\\|别名');
  });
  it('keeps relative image sources and requirement anchors when revising a title', () => {
    const { container, edit } = editor('### 功能 {#REQ-TEST}\n\n![截图](./prd-assets/example.png) 图示。\n');
    container.querySelector('h3')!.textContent = '新标题';
    container.querySelector('p')!.append(document.createTextNode('补充')); 
    expect(edit.markdown()).toContain('### 新标题 {#REQ-TEST}');
    expect(edit.markdown()).toContain('![截图](./prd-assets/example.png)');
  });
  it('accepts replacing a whole paragraph or heading with plain text without losing its anchor', () => {
    const { container, edit } = editor('### 原标题 {#REQ-TEST}\n\n原文。\n');
    const blocks = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
    blocks[0].textContent = '修订标题';
    blocks[1].textContent = '完整替换后的正文。';
    expect(edit.markdown()).toContain('### 修订标题 {#REQ-TEST}');
    expect(edit.markdown()).toContain('完整替换后的正文。');
  });
  it('removes and restores image references without changing nearby text or untouched blocks', () => {
    const text = '### 标题 {#REQ-TEST}\n\n前文 ![截图](./prd-assets/old.png) 后文。\n\n![独立图片](./prd-assets/another.png)\n\n尾段原样。\n';
    const { container, edit } = editor(text);
    const remove = container.querySelector<HTMLButtonElement>('[aria-label="删除图片：截图"]')!;
    remove.click();
    expect(edit.dirty()).toBe(true);
    expect(edit.markdown()).not.toContain('old.png');
    expect(edit.markdown()).toContain('前文  后文。');
    expect(edit.markdown()).toContain('![独立图片](./prd-assets/another.png)');
    expect(edit.markdown().endsWith('尾段原样。\n')).toBe(true);
    expect(edit.markdown()).not.toContain('恢复图片');
    remove.click();
    expect(edit.dirty()).toBe(false);
    expect(edit.markdown()).toBe(text);
    container.querySelector<HTMLButtonElement>('[aria-label="删除图片：独立图片"]')!.click();
    expect(edit.markdown()).not.toContain('another.png');
  });
  it('stages replacement images until save and omits a replacement that was then deleted', async () => {
    const { container, edit } = editor('![截图](./prd-assets/old.png)\n');
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File([Buffer.from(pngData, 'base64')], 'new.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    expect(edit.loading()).toBe(true);
    await vi.waitFor(() => expect(edit.loading()).toBe(false));
    expect(edit.images()).toHaveLength(1);
    expect(edit.images()[0].data).toBe(pngData);
    expect(edit.markdown()).toContain(edit.images()[0].href);
    expect(edit.markdown()).not.toContain('data:image');
    expect(edit.markdown()).not.toContain('old.png');
    container.querySelector<HTMLButtonElement>('[aria-label="删除图片：截图"]')!.click();
    expect(edit.images()).toEqual([]);
    container.querySelector<HTMLButtonElement>('[aria-label="恢复图片：截图"]')!.click();
    expect(edit.images()).toHaveLength(1);
  });
  it('keeps the original image when an unsupported replacement is selected', async () => {
    const text = '![截图](./prd-assets/old.png)\n';
    const { container, edit } = editor(text);
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['text'], 'text.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(edit.loading()).toBe(false));
    expect(edit.markdown()).toBe(text);
    expect(edit.images()).toEqual([]);
    expect(container.querySelector('[role=status]')?.textContent).toContain('请选择 PNG');
  });
  it('supports replacing, removing and restoring images inside unsupported Markdown blocks', async () => {
    const text = '> 引用中的流程图 ![流程图](./prd-assets/flow.png)\n\n正文继续。\n';
    const { container, edit } = editor(text);
    const remove = container.querySelector<HTMLButtonElement>('[aria-label="删除图片：流程图"]')!;
    expect(remove).toBeTruthy();
    remove.click();
    expect(edit.markdown()).not.toContain('flow.png');
    remove.click();
    expect(edit.markdown()).toBe(text);
    expect(edit.dirty()).toBe(false);

    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File([Buffer.from(pngData, 'base64')], 'replacement.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(edit.loading()).toBe(false));
    expect(edit.images()).toHaveLength(1);
    expect(edit.markdown()).toContain(edit.images()[0].href);
    expect(edit.markdown()).toContain('> 引用中的流程图 ![流程图](');
  });
  it('preserves bytes outside the edited section and blocks anchor removal', () => {
    const original = '\ufeff# 文档\r\n\r\n### 功能 {#REQ-A}\r\n原文\r\n\r\n### 其他 {#REQ-B}\r\n不变\r\n';
    const range = sectionRange(original, 'REQ-A');
    const next = editedDocument(original, original.slice(range.start, range.end).replace('原文', '修订'), 'REQ-A');
    expect(next.slice(0, range.start)).toBe(original.slice(0, range.start));
    expect(next.slice(next.indexOf('### 其他'))).toBe(original.slice(original.indexOf('### 其他')));
    expect(() => editedDocument(original, '### 功能\n修订\n\n', 'REQ-A')).toThrow('需求编号');
  });
  it('saves the import chapter inside the complete PRD without changing other chapters', async () => {
    const root = await isolatedProject();
    const service = documentService(root);
    const before = await service.read(importPrdFile);
    const section = requirementSection(before.text, 'REQ-DATA-IMPORT');
    const range = sectionRange(before.text, 'REQ-DATA-IMPORT');
    const updated = await service.save({ file: importPrdFile, baseHash: before.hash, sectionId: 'REQ-DATA-IMPORT', content: section.replace('###', '### 修订 ') });
    expect(await readFile(path.join(root, importPrdFile), 'utf8')).toBe(updated.text);
    expect(updated.text.startsWith(before.text.slice(0, range.start))).toBe(true);
    expect(updated.text.endsWith(before.text.slice(range.end))).toBe(true);
    await expect(service.read('docs/23-能源数据Excel导入-需求说明文档.md')).rejects.toThrow('只能编辑');
    await expect(service.save({ file: importPrdFile, baseHash: before.hash, content: before.text })).rejects.toThrow('其他操作修改');
    await expect(service.read('../README.md')).rejects.toThrow('只能编辑');
    await expect(service.save({ file: importPrdFile, baseHash: updated.hash, content: updated.text.replace('{#REQ-DATA-IMPORT}', '') })).rejects.toThrow('需求编号');
    expect(await readFile(path.join(root, importPrdFile), 'utf8')).toBe(updated.text);
  });
  it('serializes overlapping saves so a second stale edit cannot replace the first', async () => {
    const root = await isolatedProject();
    const service = documentService(root);
    const before = await service.read(importPrdFile);
    const results = await Promise.allSettled(['甲', '乙'].map((title) => service.save({ file: importPrdFile, baseHash: before.hash, content: before.text.replace('###', '### ' + title) })));
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(1);
  });
  it('saves replacement assets with their PRD reference and retains the asset when the reference is removed', async () => {
    const root = await isolatedProject();
    const service = documentService(root);
    const before = await service.read(importPrdFile);
    const range = sectionRange(before.text, 'REQ-DATA-IMPORT');
    const section = before.text.slice(range.start, range.end);
    const content = section + '\n![替换图片](' + imageHref + ')\n\n';
    const updated = await service.save({ file: importPrdFile, baseHash: before.hash, sectionId: 'REQ-DATA-IMPORT', content, images: [{ href: imageHref, data: pngData }] });
    const imageFile = path.join(root, 'docs', imageHref);
    expect(await readFile(imageFile)).toEqual(Buffer.from(pngData, 'base64'));
    expect(updated.text).toContain(imageHref);
    const removed = await service.save({ file: importPrdFile, baseHash: updated.hash, sectionId: 'REQ-DATA-IMPORT', content: section });
    expect(removed.text).toBe(before.text);
    expect(await readFile(imageFile)).toEqual(Buffer.from(pngData, 'base64'));
  });
  it('rejects invalid assets and stale image saves without changing the document or existing assets', async () => {
    const root = await isolatedProject();
    const service = documentService(root);
    const before = await service.read(importPrdFile);
    const content = before.text + '\n![图片](' + imageHref + ')\n';
    await expect(service.save({ file: importPrdFile, baseHash: before.hash, content, images: [{ href: '../escape.png', data: pngData }] })).rejects.toThrow('引用无效');
    await expect(service.save({ file: importPrdFile, baseHash: before.hash, content, images: [{ href: imageHref, data: btoa('invalid image') }] })).rejects.toThrow('格式与内容不一致');
    await expect(service.save({ file: importPrdFile, baseHash: 'stale', content, images: [{ href: imageHref, data: pngData }] })).rejects.toThrow('其他操作修改');
    await expect(readFile(path.join(root, 'docs', imageHref))).rejects.toThrow();
    expect((await service.read(importPrdFile)).text).toBe(before.text);
  });
  it('removes newly written assets when a later asset cannot be saved, without deleting an existing file', async () => {
    const root = await isolatedProject();
    const service = documentService(root);
    const before = await service.read(importPrdFile);
    const directory = path.join(root, 'docs/prd-assets/workbench');
    await mkdir(directory, { recursive: true });
    const existingHref = imageHref.replace('123456789abc', '123456789def');
    const existingFile = path.join(root, 'docs', existingHref);
    await writeFile(existingFile, 'existing asset');
    const content = before.text + '\n![新图](' + imageHref + ')\n\n![冲突图](' + existingHref + ')\n';
    await expect(service.save({ file: importPrdFile, baseHash: before.hash, content, images: [{ href: imageHref, data: pngData }, { href: existingHref, data: pngData }] })).rejects.toThrow();
    await expect(readFile(path.join(root, 'docs', imageHref))).rejects.toThrow();
    expect(await readFile(existingFile, 'utf8')).toBe('existing asset');
    expect((await service.read(importPrdFile)).text).toBe(before.text);
  });
});
