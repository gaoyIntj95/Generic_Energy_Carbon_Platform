export const prdFile = 'docs/08-prd-通用工业企业能碳SaaS平台需求规格说明书-0920.md';

// The import feature is chapter 3.5.1 of the complete PRD; keep this alias for callers.
export const importPrdFile = prdFile;
export type Requirement = { id: string; title: string; path: string; parentId?: string; document?: string; sharedId?: string };
export type RequirementDocuments = Record<string, string>;

// Explicit page/section links; keep IDs stable when page names change.
export const requirements: Requirement[] = [
  { id: 'REQ-ENERGY-QUERY', title: '能耗查询', path: '/energy-analysis/consumption-query' },
  { id: 'REQ-QUERY-FILTER', title: '查询与分析范围', path: '/energy-analysis/consumption-query', parentId: 'REQ-ENERGY-QUERY' },
  { id: 'REQ-QUERY-SUMMARY', title: '结果摘要与趋势', path: '/energy-analysis/consumption-query', parentId: 'REQ-ENERGY-QUERY' },
  { id: 'REQ-QUERY-STRUCTURE', title: '能源结构分析', path: '/energy-analysis/consumption-query', parentId: 'REQ-ENERGY-QUERY' },
  { id: 'REQ-QUERY-DETAIL', title: '明细下钻与导出', path: '/energy-analysis/consumption-query', parentId: 'REQ-ENERGY-QUERY' },
  { id: 'REQ-ENERGY-INTENSITY', title: '能耗指标', path: '/energy-analysis/intensity' },
  { id: 'REQ-ENERGY-BENCHMARK', title: '能效对标', path: '/energy-analysis/benchmarking' },
  { id: 'REQ-ENERGY-FLOW', title: '能流分析', path: '/energy-analysis/flow-analysis' },
  { id: 'REQ-CARBON-PREVIEW', title: '碳排放概览', path: '/carbon-accounting/preview' },
  { id: 'REQ-CARBON-INVENTORY', title: '碳核算清单', path: '/carbon-accounting/inventory' },
  { id: 'REQ-CARBON-SUPPORT', title: '碳核查支撑', path: '/carbon-accounting/support' },
  { id: 'REQ-CARBON-REPORT', title: '碳排放报告', path: '/carbon-accounting/report' },
  { id: 'REQ-CARBON-FACTORS', title: '碳排放因子库', path: '/carbon-accounting/factors' },
  { id: 'REQ-ASSET-BALANCE', title: '能效平衡与优化', path: '/asset-strategy/balance' },
  { id: 'REQ-AI-BALANCE', title: '能效助手研判', path: '/asset-strategy/balance', parentId: 'REQ-ASSET-BALANCE', sharedId: 'REQ-AI-ASSISTANTS' },
  { id: 'REQ-ASSET-ANALYSIS', title: '用能分析与策略推荐', path: '/asset-strategy/analysis' },
  { id: 'REQ-AI-ANALYSIS', title: 'AI用能成本优化助手', path: '/asset-strategy/analysis', parentId: 'REQ-ASSET-ANALYSIS', sharedId: 'REQ-AI-ASSISTANTS' },
  { id: 'REQ-ASSET-BUDGET', title: '用能与碳排放预算管理', path: '/asset-strategy/budget' },
  { id: 'REQ-AI-BUDGET', title: 'AI能碳预算助手', path: '/asset-strategy/budget', parentId: 'REQ-ASSET-BUDGET', sharedId: 'REQ-AI-ASSISTANTS' },
  { id: 'REQ-ASSET-MANAGEMENT', title: '碳资产管理', path: '/asset-strategy/assets' },
  { id: 'REQ-FOOTPRINT-PROJECT', title: '碳足迹项目', path: '/product-footprint/projects' },
  { id: 'REQ-FOOTPRINT-CHECKLIST', title: '碳足迹核算清单', path: '/product-footprint/projects/:projectId/checklist' },
  { id: 'REQ-FOOTPRINT-RESULT', title: '碳足迹核算结果', path: '/product-footprint/projects/:projectId/result' },
  { id: 'REQ-FOOTPRINT-REPORT', title: '碳足迹报告管理', path: '/product-footprint/projects/:projectId/report' },
  { id: 'REQ-FOOTPRINT-FACTORS', title: '碳足迹因子库', path: '/product-footprint/factors' },
  { id: 'REQ-SUPPLIER-DATA', title: '供应商碳数据采集', path: '/supply-chain-carbon/suppliers' },
  { id: 'REQ-FOOTPRINT-DISCLOSURE', title: '产品碳足迹披露', path: '/supply-chain-carbon/delivery' },
  { id: 'REQ-DATA-IMPORT', title: '数据导入', path: '/data-management/energy-import', document: importPrdFile },
  ...[
    ['TEMPLATE', '标准模板下载与填写'], ['UPLOAD', '文件上传与识别'], ['MATCH', '查看核对结果'],
    ['VALIDATE', '核对规则'], ['REVIEW', '处理问题'], ['CONFIRM', '确认导入'],
  ].map(([suffix, title]) => ({ id: 'REQ-DATA-IMPORT-' + suffix, title, path: '/data-management/energy-import', parentId: 'REQ-DATA-IMPORT' })),
  { id: 'REQ-DATA-ENERGY-TYPES', title: '能源品种', path: '/data-management/energy-types' },
  { id: 'REQ-DATA-UNITS', title: '用能单元', path: '/data-management/units' },
  { id: 'REQ-DATA-DEVICES', title: '重点设备', path: '/data-management/devices' },
  { id: 'REQ-DATA-DEVICE-OUTPUT', title: '设备产出数据', path: '/data-management/device-output' },
  { id: 'REQ-DATA-CONSUMPTION', title: '能源消费', path: '/data-management/energy-data' },
  { id: 'REQ-DATA-COST', title: '能源成本', path: '/data-management/energy-data?tab=costs' },
  { id: 'REQ-DATA-CONVERSION', title: '能源转换回收与外供', path: '/data-management/energy-data?tab=recovery' },
  { id: 'REQ-DATA-OPERATIONS', title: '运营数据', path: '/data-management/operations' },
];

// Shared sections are readable/editable references, never prototype routes.
export const sharedRequirements = [{ id: 'REQ-AI-ASSISTANTS', title: '助手共用说明（正文内）', document: prdFile }];

export function assistantRequirement(id: string) {
  return requirements.find((item) => item.sharedId && (item.id === id || item.parentId === id));
}

export function isBoundDocumentSection(id: string, file: string) {
  return [...requirements, ...sharedRequirements].some((item) => item.id === id && requirementDocument(id) === file);
}

export function requirementDocument(id: string): string {
  const shared = sharedRequirements.find((item) => item.id === id);
  if (shared) return shared.document;
  const item = requirements.find((requirement) => requirement.id === id);
  if (!item) throw new Error('未知需求：' + id);
  return item.document ?? (item.parentId ? requirementDocument(item.parentId) : prdFile);
}

export function boundRequirementSection(documents: RequirementDocuments, id: string): string {
  const file = requirementDocument(id);
  if (typeof documents[file] !== 'string') throw new Error('缺少需求文档：' + file);
  return requirementSection(documents[file], id);
}

export function requirementForLocation(pathname: string, search = '') {
  const tab = new URLSearchParams(search).get('tab');
  if (pathname === '/data-management/energy-data') {
    return requirements.find((item) => item.id === (tab === 'costs' ? 'REQ-DATA-COST'
      : ['conversion', 'recovery', 'external', 'flow'].includes(tab ?? '') ? 'REQ-DATA-CONVERSION' : 'REQ-DATA-CONSUMPTION'));
  }
  return requirements.find((item) => !item.parentId && new RegExp('^' + item.path.replace(':projectId', '[^/]+') + '$').test(pathname));
}

export function requirementSection(markdown: string, id: string) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const headings = documentHeadings(markdown);
  const matches = headings.filter((heading) => heading.id === id);
  if (!matches.length) throw new Error('PRD 中缺少关联章节：' + id);
  if (matches.length > 1) throw new Error('PRD 中存在重复需求 ID：' + id);
  const heading = matches[0];
  const end = headings.find((item) => item.line > heading.line && item.level <= heading.level)?.line ?? lines.length;
  return lines.slice(heading.line, end).join('\n');
}

export function documentHeadings(markdown: string) {
  const headings: Array<{ id?: string; title: string; level: number; line: number }> = [];
  let fence = '';
  markdown.replace(/\r\n/g, '\n').split('\n').forEach((text, line) => {
    const marker = text.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && /^ {0,3}(?:`+|~+)\s*$/.test(text)) fence = '';
      return;
    }
    if (fence) return;
    const match = text.match(/^ {0,3}(#{1,6})\s+(.+?)\s*$/);
    if (!match) return;
    const anchor = match[2].match(/\s+\{#([A-Za-z][A-Za-z0-9_-]*)\}\s*$/);
    headings.push({ id: anchor?.[1], title: (anchor ? match[2].slice(0, anchor.index) : match[2]).replace(/\\([.\-*_>#])/g, '$1'), level: match[1].length, line });
  });
  return headings;
}

export function validateRequirements(documents: RequirementDocuments) {
  const problems: string[] = [];
  for (const requirement of requirements) {
    try {
      boundRequirementSection(documents, requirement.id);
      if (requirement.parentId) requirementSection(boundRequirementSection(documents, requirement.parentId), requirement.id);
      if (requirement.sharedId) boundRequirementSection(documents, requirement.sharedId);
    }
    catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
  }
  return problems;
}

export function resolveRequirementPath(id: string, currentPath: string) {
  const requirement = requirements.find((item) => item.id === id);
  if (!requirement) throw new Error('未知需求：' + id);
  if (!requirement.path.includes(':projectId')) return requirement.path;
  const projectId = currentPath.match(/^\/product-footprint\/projects\/([^/?]+)\/(?:checklist|result|report)(?:\?|$)/)?.[1];
  if (!projectId) throw new Error('请先在左侧打开一个碳足迹项目，再切换清单、结果或报告。');
  return requirement.path.replace(':projectId', projectId);
}

export function validPagePath(path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('#') || path.includes('\\')) return false;
  const url = new URL(path, 'http://workbench.local');
  return Boolean(requirementForLocation(url.pathname, url.search));
}
