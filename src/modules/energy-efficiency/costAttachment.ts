export const costAttachmentAccept = '.pdf,.png,.jpg,.jpeg,.xlsx';
export const costAttachmentMaxBytes = 10 * 1024 * 1024;

export type CostAttachmentPreview = {
  excerpts: { location: string; text: string }[];
  notices: string[];
  status: 'partial' | 'parsed' | 'failed';
};
