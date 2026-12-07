export type EditedImage = { href: string; data: string };
export const imageMaxBytes = 5 * 1024 * 1024;
export const imagesMaxBytes = 10 * 1024 * 1024;
export const imageExtensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
