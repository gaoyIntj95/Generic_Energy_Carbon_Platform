import { requirementDocument, requirements, sharedRequirements } from './requirements';

export type AssistantReading = 'assistant' | 'shared';

// Keep the prototype selection separate from the document section being read.
// This target is also used for editing and exporting so they cannot drift.
export function readingTarget(selected: string, mode: string, assistantView: AssistantReading, source: string) {
  const item = requirements.find((requirement) => requirement.id === selected);
  if (!item) throw new Error('未知需求：' + selected);
  if (mode === 'full') return { file: source, sectionId: undefined, title: '整份需求文档' };
  const sectionId = item.sharedId
    ? assistantView === 'shared' ? item.sharedId : item.id
    : item.parentId ?? item.id;
  const title = [...requirements, ...sharedRequirements].find((requirement) => requirement.id === sectionId)?.title ?? sectionId;
  return { file: requirementDocument(sectionId), sectionId, title };
}
