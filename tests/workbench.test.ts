import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { prdFile, importPrdFile, requirementDocument, boundRequirementSection, requirementForLocation, requirementSection, requirements, validateRequirements, resolveRequirementPath, validPagePath } from '../src/workbench/requirements';
import { renderMarkdown, updateCostTableIndentation } from '../src/workbench/markdown';
import { readingTarget } from '../src/workbench/reading';
import { initialSession, loadSession, saveSession, changedFiles, type SourceVersion } from '../src/workbench/session';

const prd = readFileSync(prdFile, 'utf8');
const documents = { [prdFile]: prd };

describe('prototype and PRD workbench', () => {
  it('indents import step explanations while preserving the step labels and image alignment', () => {
    const markup = boundRequirementSection(documents, 'REQ-DATA-IMPORT-UPLOAD');
    document.body.innerHTML = '<article class="document">' + renderMarkdown(markup + '\n\n![示例](./prd-assets/example.png)') + '</article>';
    const stylesheet = readFileSync('src/workbench/workbench.css', 'utf8');
    const paragraphRule = stylesheet.match(/([^{}]+)\{[^{}]*text-indent:\s*2em;/);
    expect(paragraphRule).not.toBeNull();
    const selector = paragraphRule![1].trim();
    const stepLabel = [...document.querySelectorAll('li > p')].find((paragraph) => paragraph.textContent === '选择年度和文件');
    expect(stepLabel?.matches(selector)).toBe(false);
    expect(stepLabel?.nextElementSibling?.matches(selector)).toBe(true);
    expect(stepLabel?.nextElementSibling?.nextElementSibling?.matches(selector)).toBe(true);
    expect(document.querySelector('p > img')?.parentElement?.matches(selector)).toBe(false);
  });

  it.each([
    ['BALANCE', 1, '一级用能单元分配比例'],
    ['ANALYSIS', 2, '增减支原因与核查重点'],
    ['BUDGET', 3, '剩余预算与分月要求'],
  ])('reads the %s assistant in its business chapter and the shared rules in the appendix', (assistant, chapterNumber, professionalRule) => {
    const selected = 'REQ-AI-' + assistant;
    const page = boundRequirementSection(documents, 'REQ-ASSET-' + assistant);
    const preceding = 'PRD-3-3-' + chapterNumber + '-4';
    expect(page.indexOf('{#' + preceding + '}')).toBeGreaterThan(-1);
    expect(page.indexOf('{#' + selected + '}')).toBeGreaterThan(page.indexOf('{#' + preceding + '}'));
    expect(prd).toMatch(new RegExp('\\(#' + preceding + '\\)\\r?\\n +-[^\\r\\n]+\\(#' + selected + '\\)'));
    expect(readingTarget(selected, 'page', 'assistant', prdFile).sectionId).toBe(selected);
    expect(boundRequirementSection(documents, selected)).toContain(professionalRule);
    const shared = readingTarget(selected, 'page', 'shared', prdFile);
    expect(shared.sectionId).toBe('REQ-AI-ASSISTANTS');
    expect(boundRequirementSection(documents, shared.sectionId!)).toContain('附录E');
    expect(readingTarget(selected, 'full', 'shared', prdFile).sectionId).toBeUndefined();
    expect(prd).not.toMatch(/^### 3\.3\.5\./m);
  });

  it('keeps the workbench function order aligned with the complete PRD chapter order', () => {
    const positions = requirements.filter((item) => !item.parentId).map((item) => prd.indexOf('{#' + item.id + '}'));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
  it('links every mapped requirement to a unique actual PRD chapter', () => {
    const anchors = [...prd.matchAll(/^#{1,6}\s+.+\{#([^}]+)\}\s*$/gm)].map((match) => match[1]);
    expect(new Set(anchors).size).toBe(anchors.length);
    for (const requirement of requirements) {
      const file = requirementDocument(requirement.id) as keyof typeof documents;
      const documentAnchors = [...documents[file].matchAll(/^#{1,6}\s+.+\{#([^}]+)\}\s*$/gm)].map((match) => match[1]);
      expect(new Set(documentAnchors).size).toBe(documentAnchors.length);
      expect(documentAnchors).toContain(requirement.id);
      const section = boundRequirementSection(documents, requirement.id);
      expect(section).toContain('{#' + requirement.id + '}');
      expect(section.length).toBeGreaterThan(100);
    }
  });

  it('follows energy data tabs and dynamic product workspaces without confusing their chapters', () => {
    expect(requirementForLocation('/data-management/energy-data', '?year=2026')?.id).toBe('REQ-DATA-CONSUMPTION');
    expect(requirementForLocation('/data-management/energy-data', '?tab=costs&year=2026')?.id).toBe('REQ-DATA-COST');
    expect(requirementForLocation('/data-management/energy-data', '?tab=conversion')?.id).toBe('REQ-DATA-CONVERSION');
    expect(requirementForLocation('/product-footprint/projects/example/result')?.id).toBe('REQ-FOOTPRINT-RESULT');
    expect(requirementForLocation('/missing')).toBeUndefined();
    const section = requirementSection(prd, 'REQ-DATA-CONSUMPTION');
    expect(section).not.toContain('{#REQ-DATA-COST}');
    expect(requirementSection(prd, 'REQ-ENERGY-QUERY')).toContain('{#REQ-QUERY-FILTER}');
  });

  it('renders project tables and anchors while keeping document HTML and unsafe links inert', () => {
    document.body.innerHTML = renderMarkdown('### 标题 {#REQ-TEST}\n\n| 名称 | 描述 |\n| --- | --- |\n| 字段 | 第一行<br>第二行 |\n\n<script>window.injected=true</script>\n\n[危险](javascript:alert)\n\n[文档](https://example.com)');
    expect(document.querySelector('#REQ-TEST')?.getAttribute('data-requirement')).toBe('REQ-TEST');
    expect(document.querySelectorAll('tbody td')).toHaveLength(2);
    expect(document.querySelectorAll('td br')).toHaveLength(1);
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelectorAll('a')).toHaveLength(1);
    expect(document.querySelector('a')?.protocol).toBe('https:');
  });

  it('indents cost assistant table cells only while they occupy multiple lines', () => {
    const pane = document.createElement('article');
    pane.innerHTML = renderMarkdown([
      '#### 成本助手 {#REQ-AI-ANALYSIS}',
      '',
      '##### 计算规则',
      '',
      '| 项目 | 说明 |',
      '| --- | --- |',
      '| 费用 | 这里的费用说明会随工作台栏宽自然换行。 |',
      '| 用量 | 第一段说明来自本期台账。<br>第二段说明来自基期台账。 |',
      '',
      '### 下一模块',
      '',
      '| 项目 | 说明 |',
      '| --- | --- |',
      '| 其他 | 其他模块的这段说明同样可能发生换行。 |',
    ].join('\n'));
    const [label, wrapping, , multiline, , other] = pane.querySelectorAll('td');
    expect(wrapping).toBeDefined();
    expect(multiline).toBeDefined();
    expect(other).toBeDefined();
    let narrow = true;
    let measuredCell: Node;
    const range = document.createRange();
    range.selectNodeContents = (cell) => { measuredCell = cell; };
    range.getClientRects = () => [
      new DOMRect(0, 0, 36, 13),
      ...(measuredCell === multiline || measuredCell === other || (narrow && (measuredCell === wrapping || measuredCell === label))
        ? [new DOMRect(0, 25, 24, 13)] : []),
    ] as unknown as DOMRectList;
    const createRange = vi.spyOn(document, 'createRange').mockReturnValue(range);
    try {
      updateCostTableIndentation(pane);
      expect(pane.querySelectorAll('.multiline-cell')).toHaveLength(2);
      expect(wrapping.classList.contains('multiline-cell')).toBe(true);
      expect(multiline.classList.contains('multiline-cell')).toBe(true);
      expect(label.classList.contains('multiline-cell')).toBe(false);
      expect(other.classList.contains('multiline-cell')).toBe(false);
      narrow = false;
      updateCostTableIndentation(pane);
      expect(pane.querySelectorAll('.multiline-cell')).toHaveLength(1);
      expect(wrapping.classList.contains('multiline-cell')).toBe(false);
      expect(multiline.classList.contains('multiline-cell')).toBe(true);
    } finally {
      createRange.mockRestore();
    }
  });

  it('ignores example anchors inside code fences and accepts harmless heading whitespace', () => {
    const text = '```markdown\n### 示例 {#REQ-TEST}\n示例正文\n```\n\n### 实际需求 {#REQ-TEST}  \n实际正文\n\n### 下一个需求\n其他内容';
    expect(requirementSection(text, 'REQ-TEST')).toContain('实际正文');
    expect(requirementSection(text, 'REQ-TEST')).not.toContain('示例正文');
    expect(requirementSection(text, 'REQ-TEST')).not.toContain('其他内容');
    expect(() => requirementSection('### A {#REQ-TEST}\n### B {#REQ-TEST}', 'REQ-TEST')).toThrow('重复需求 ID');
  });

  it('detects a deleted child anchor even when its page chapter is still present', () => {
    expect(validateRequirements({ ...documents, [prdFile]: prd.replace(' {#REQ-QUERY-FILTER}', '') })).toContain('PRD 中缺少关联章节：REQ-QUERY-FILTER');
    expect(validateRequirements(documents)).toEqual([]);
  });

  it('reads complete import rules from the unified PRD and detects missing child anchors', () => {
    const body = boundRequirementSection(documents, 'REQ-DATA-IMPORT');
    expect(body).toContain('#### 3\\.5\\.1\\.4\\. 核对并导入数据');
    expect(body).toContain('保存成功时，本批全部拟变更生效');
    for (const suffix of ['TEMPLATE', 'UPLOAD', 'MATCH', 'VALIDATE', 'REVIEW', 'CONFIRM']) {
      expect(requirementDocument('REQ-DATA-IMPORT-' + suffix)).toBe(importPrdFile);
      expect(body).toContain('{#REQ-DATA-IMPORT-' + suffix + '}');
    }
    expect(importPrdFile).toBe(prdFile);
    expect(validateRequirements({ [prdFile]: prd })).toEqual([]);
    expect(body).not.toContain('Performance Requirements');
    expect(body).not.toContain('{#REQ-DATA-DEVICE-OUTPUT}');
    expect(validateRequirements({ ...documents, [importPrdFile]: documents[importPrdFile].replace(' {#REQ-DATA-IMPORT-CONFIRM}', '') }))
      .toContain('PRD 中缺少关联章节：REQ-DATA-IMPORT-CONFIRM');
    expect(requirementDocument('REQ-QUERY-DETAIL')).toBe(prdFile);
  });

  it('requires a real project context and rejects unrelated or external paths', () => {
    expect(() => resolveRequirementPath('REQ-FOOTPRINT-CHECKLIST', '/energy-analysis/consumption-query')).toThrow('请先');
    expect(resolveRequirementPath('REQ-FOOTPRINT-REPORT', '/product-footprint/projects/123/result?year=2026')).toBe('/product-footprint/projects/123/report');
    expect(validPagePath('//example.com/product-footprint/projects')).toBe(false);
    expect(validPagePath('/missing')).toBe(false);
    expect(validPagePath('/data-management/energy-data?tab=costs')).toBe(true);
  });

  it('preserves ordered steps, nested rules and relative document assets', () => {
    document.body.innerHTML = renderMarkdown('3. 第三步\n4. 第四步\n\n- 父规则\n  - 子规则\n\n[参考](./14-迭代一-数据管理+能源分析-页面公式.md)\n\n![截图](./prd-assets/energy-query-page.png)', prdFile, '/Generic_Energy_Carbon_Platform/');
    expect(document.querySelector('ol')?.getAttribute('start')).toBe('3');
    expect(document.querySelector('ul ul li')?.textContent).toBe('子规则');
    expect(document.querySelector('a')?.pathname).toContain('/Generic_Energy_Carbon_Platform/docs/14-');
    expect(document.querySelector('img')?.getAttribute('src')).toContain('/docs/prd-assets/energy-query-page.png');
    expect(document.querySelector('img')?.getAttribute('loading')).toBe('lazy');
  });

  it('restores drafts with their original targets and handles damaged or unavailable local storage', () => {
    const session = initialSession();
    session.path = '/data-management/energy-data?tab=costs';
    session.drafts.query = { id: 'REQ-ENERGY-QUERY', path: '/energy-analysis/consumption-query', text: '修改年度默认值', conditions: ['用能单元：生产车间 A'], version: 'version-a' };
    let saved = '';
    expect(saveSession({ setItem: (_key, value) => { saved = value; } }, 'test', session)).toBe(true);
    const restored = loadSession({ getItem: () => saved }, 'test');
    expect(restored.drafts.query).toEqual(session.drafts.query);
    expect(restored.path).toBe(session.path);
    expect(loadSession({ getItem: () => '{invalid' }, 'test').path).toBe('/energy-analysis/consumption-query');
    expect(saveSession({ setItem: () => { throw new Error('quota'); } }, 'test', session)).toBe(false);
  });

  it('detects source additions, changes and removals against a review baseline', () => {
    const before: SourceVersion = { version: 'a', prototypeDigest: 'a', prdDigest: 'a', capturedAt: '', published: false, files: { 'old.ts': '1', 'same.ts': '1', 'changed.ts': '1' } };
    expect(changedFiles(before, { ...before, files: { 'same.ts': '1', 'changed.ts': '2', 'new.ts': '1' } }).sort()).toEqual(['changed.ts', 'new.ts', 'old.ts']);
  });

  it('focuses on PRD editing and keeps legacy records out of the daily interface', () => {
    document.body.innerHTML = readFileSync('workbench.html', 'utf8');
    expect(document.getElementById('editDocument')).not.toBeNull();
    expect(document.getElementById('saveDocument')).not.toBeNull();
    expect(document.getElementById('reviewDialog')).toBeNull();
    expect(document.getElementById('request')).toBeNull();
    expect(document.getElementById('exportLegacy')).not.toBeNull();
    const entry = readFileSync('src/workbench/main.ts', 'utf8');
    const references = [...entry.matchAll(/element(?:<[^>]*>)?\('([^']+)'\)/g)].map((match) => match[1]);
    expect(references.filter((id) => !document.getElementById(id))).toEqual([]);
  });
});
