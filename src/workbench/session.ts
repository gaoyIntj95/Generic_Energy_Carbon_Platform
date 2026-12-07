export type SourceVersion = { version: string; prototypeDigest: string; prdDigest: string; files: Record<string, string>; capturedAt: string; published: boolean };
export type Draft = { text: string; id: string; path: string; conditions: string[]; version: string; document?: string; readingSource?: string };
export type ReviewRecord = { key: string; id: string; path: string; text: string; status: '待处理' | '已修改' | '待确认' | '已关闭'; result: string; createdAt: string; version: string; document?: string; readingSource?: string; blocking?: boolean };
export type Baseline = { version: SourceVersion; prd: string; documents?: Record<string, string>; pageId?: string; capturedAt: string; confirmed: boolean; checks: string[] };
export type Session = { path: string; selected: string; scale: string; split: number; drafts: Record<string, Draft>; records: ReviewRecord[]; baseline?: Baseline };

export function initialSession(): Session {
  return { path: '/energy-analysis/consumption-query', selected: 'REQ-ENERGY-QUERY', scale: 'fit', split: 50, drafts: {}, records: [
    { key: 'rule-completeness', id: 'REQ-ENERGY-QUERY', path: '/energy-analysis/consumption-query', text: '待确认规则：PRD 对当前月累计值“完整”与“进行中”的判定存在冲突。', status: '待确认', result: '', createdAt: '2026-11-08', version: '审查发现', blocking: true },
    { key: 'rule-daily-drilldown', id: 'REQ-ENERGY-QUERY', path: '/energy-analysis/consumption-query', text: '待确认规则：PRD 中一期关闭日度下钻与已接入日度数据时提供下钻的描述，需要明确适用阶段。', status: '待确认', result: '', createdAt: '2026-11-08', version: '审查发现', blocking: true },
  ] };
}

export function loadSession(storage: Pick<Storage, 'getItem'>, key: string): Session {
  const initial = initialSession();
  try {
    const saved = JSON.parse(storage.getItem(key) ?? 'null');
    if (!saved || typeof saved !== 'object') return initial;
    return { ...initial, path: typeof saved.path === 'string' ? saved.path : initial.path,
      selected: typeof saved.selected === 'string' ? saved.selected : initial.selected,
      scale: ['fit', '1', '0.85', '0.75', '0.65'].includes(saved.scale) ? saved.scale : initial.scale,
      split: typeof saved.split === 'number' && Number.isFinite(saved.split) ? Math.min(75, Math.max(35, saved.split)) : initial.split,
      drafts: saved.drafts && typeof saved.drafts === 'object' ? Object.fromEntries(Object.entries(saved.drafts).filter(([, item]) => validDraft(item))) as Record<string, Draft> : {},
      records: Array.isArray(saved.records) ? saved.records.filter((item: ReviewRecord) => item && ['key', 'text', 'id', 'path', 'result', 'createdAt', 'version'].every((key) => typeof item[key as keyof ReviewRecord] === 'string') && ['待处理', '已修改', '待确认', '已关闭'].includes(item.status)) : initial.records,
      baseline: saved.baseline && typeof saved.baseline.prd === 'string' && saved.baseline.version?.prototypeDigest && saved.baseline.version?.prdDigest && saved.baseline.version?.files && typeof saved.baseline.version.files === 'object' ? saved.baseline : undefined,
    };
  } catch { return initial; }
}

function validDraft(item: unknown): item is Draft {
  if (!item || typeof item !== 'object') return false;
  const draft = item as Partial<Draft>;
  return typeof draft.text === 'string' && typeof draft.id === 'string' && typeof draft.path === 'string' && Array.isArray(draft.conditions) && draft.conditions.every((condition) => typeof condition === 'string') && typeof draft.version === 'string';
}

export function saveSession(storage: Pick<Storage, 'setItem'>, key: string, session: Session) {
  try { storage.setItem(key, JSON.stringify(session)); return true; }
  catch { return false; }
}

export function changedFiles(before: SourceVersion, after: SourceVersion) {
  return [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter((file) => before.files[file] !== after.files[file]);
}
