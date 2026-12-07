import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isBoundDocumentSection, requirementDocument, requirements, validateRequirements } from '../src/workbench/requirements';
import { editedDocument } from '../src/workbench/documentEditing';
import { imageMaxBytes, imagesMaxBytes, type EditedImage } from '../src/workbench/images';

export const documentHash = (text: string) => createHash('sha256').update(text).digest('hex');
const allowed = [...new Set(requirements.map((item) => requirementDocument(item.id)))];
function imageFiles(images: EditedImage[], content: string) {
  if (!Array.isArray(images) || images.length > 100) throw new Error('图片内容无效。');
  const names = new Set<string>();
  let total = 0;
  return images.map((image) => {
    const match = typeof image?.href === 'string' && image.href.match(/^\.\/prd-assets\/workbench\/(image-[0-9a-f-]{36}\.(png|jpg|webp|gif))$/);
    if (!match || typeof image.data !== 'string' || image.data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(image.data) || !/^[^=]*={0,2}$/.test(image.data) || names.has(match[1]) || !content.includes('](' + image.href + ')')) throw new Error('图片内容或引用无效。');
    names.add(match[1]);
    const data = Buffer.from(image.data, 'base64');
    total += data.length;
    if (!data.length || data.length > imageMaxBytes || total > imagesMaxBytes) throw new Error('单张图片不能超过 5 MB，本次图片合计不能超过 10 MB。');
    const valid = match[2] === 'png' ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : match[2] === 'jpg' ? data[0] === 255 && data[1] === 216 && data[2] === 255
      : match[2] === 'gif' ? ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString())
      : data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP';
    if (!valid) throw new Error('图片格式与内容不一致，请重新选择有效图片。');
    return { name: match[1], data };
  });
}
export function documentService(root: string) {
  const queues = new Map<string, Promise<unknown>>();
  async function target(file: string) {
    if (!allowed.includes(file)) throw new Error('只能编辑已绑定的 PRD 正文。');
    const actual = await realpath(path.resolve(root, file));
    const docs = await realpath(path.resolve(root, 'docs'));
    if (path.dirname(actual) !== docs) throw new Error('文档路径超出允许范围。');
    return actual;
  }
  async function read(file: string) {
    const text = await readFile(await target(file), 'utf8');
    return { text, hash: documentHash(text) };
  }
  function save(input: { file: string; baseHash: string; content: string; sectionId?: string; images?: EditedImage[] }) {
    const task = (queues.get(input.file) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const filename = await target(input.file);
      const original = await readFile(filename, 'utf8');
      if (documentHash(original) !== input.baseHash) throw new Error('文档已被其他操作修改。你的编辑仍保留，请备份后退出编辑，重新读取最新正文。');
      if (input.sectionId && !isBoundDocumentSection(input.sectionId, input.file)) throw new Error('编辑章节与文档不匹配。');
      const next = editedDocument(original, input.content, input.sectionId);
      const images = imageFiles(input.images ?? [], input.content);
      const documents = Object.fromEntries(await Promise.all(allowed.map(async (file) => [file, file === input.file ? next : (await read(file)).text])));
      const problems = validateRequirements(documents).filter((problem) => !validateRequirements({ ...documents, [input.file]: original }).includes(problem));
      if (problems.length) throw new Error('修改会破坏需求关联：' + problems.join('；'));
      if (next !== original) {
        const temporary = filename + '.workbench-' + randomUUID() + '.tmp';
        const created: string[] = [];
        let saved = false;
        try {
          if (images.length) {
            const docs = await realpath(path.join(root, 'docs'));
            const assets = path.join(docs, 'prd-assets');
            await mkdir(assets, { recursive: true });
            if (await realpath(assets) !== assets) throw new Error('图片目录超出允许范围。');
            const directory = path.join(assets, 'workbench');
            await mkdir(directory, { recursive: true });
            if (await realpath(directory) !== directory) throw new Error('图片目录超出允许范围。');
            for (const image of images) {
              const target = path.join(directory, image.name);
              await writeFile(target, image.data, { flag: 'wx' });
              created.push(target);
            }
          }
          await writeFile(temporary, next, { encoding: 'utf8', flag: 'wx' });
          if (documentHash(await readFile(filename, 'utf8')) !== input.baseHash) throw new Error('保存前文档发生变化，你的编辑仍保留，请重新核对。');
          await rename(temporary, filename);
          saved = true;
        } finally {
          await unlink(temporary).catch(() => {});
          if (!saved) await Promise.all(created.map((file) => unlink(file)));
        }
      }
      return { text: next, hash: documentHash(next) };
    });
    queues.set(input.file, task);
    return task;
  }
  return { read, save };
}

export function isLocalRequest(req: IncomingMessage) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '');
}
export function documentMiddleware(root: string, busy = () => false) {
  const service = documentService(root);
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.endsWith('/__workbench/document')) return next();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    try {
      const host = req.headers.host ?? '';
      if (!isLocalRequest(req)) { res.statusCode = 403; throw new Error('正文编辑仅供本机工作台使用。'); }
      if (req.method === 'GET') { res.end(JSON.stringify(await service.read(url.searchParams.get('file') ?? ''))); return; }
      if (req.method !== 'POST') { res.statusCode = 405; throw new Error('不支持此操作。'); }
      if (req.headers.origin !== 'http://' + host || !req.headers['content-type']?.startsWith('application/json')) { res.statusCode = 403; throw new Error('保存请求来源无效。'); }
      if (busy()) throw new Error('AI 正在同步两侧，请等待本次任务完成后再保存。你的编辑仍保留。');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const data = Buffer.from(chunk);
        size += data.length;
        if (size > 16 * 1024 * 1024) { res.statusCode = 413; throw new Error('正文与图片过大，请分次保存。'); }
        chunks.push(data);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (typeof input.file !== 'string' || typeof input.content !== 'string' || typeof input.baseHash !== 'string' || (input.sectionId !== undefined && typeof input.sectionId !== 'string')) throw new Error('保存内容不完整。');
      res.end(JSON.stringify(await service.save(input)));
    } catch (error) {
      if (res.statusCode === 200) res.statusCode = 409;
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : '操作失败，请重试。' }));
    }
  };
}
