import { documentHeadings } from './requirements';

/** Offsets refer to the original string, including its line endings. */
export function sectionRange(text: string, id: string) {
  const headings = documentHeadings(text);
  const matches = headings.filter((item) => item.id === id);
  if (matches.length !== 1) throw new Error('需求章节缺失或重复，请先恢复有效关联。');
  const heading = matches[0];
  const endLine = headings.find((item) => item.line > heading.line && item.level <= heading.level)?.line;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const offset = (line: number) => lines.slice(0, line).join('').length;
  return { start: offset(heading.line), end: endLine === undefined ? text.length : offset(endLine) };
}

export function editedDocument(original: string, content: string, sectionId?: string) {
  const normalized = content;
  let next = normalized;
  if (sectionId) {
    const { start, end } = sectionRange(original, sectionId);
    next = original.slice(0, start) + normalized + original.slice(end);
  }
  const identities = (text: string) => documentHeadings(text).filter((item) => item.id).map(({ id, level }) => ({ id, level }));
  if (JSON.stringify(identities(original)) !== JSON.stringify(identities(next))) {
    throw new Error('需求编号或章节层级发生变化，无法保存。请保留原有需求标题与关联。');
  }
  return next;
}
