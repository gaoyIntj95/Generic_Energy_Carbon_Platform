import type { IncomingMessage, ServerResponse } from 'node:http';
import { ImportError } from './parser.ts';
import type { EnergyImportService } from './service.ts';

async function body(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new ImportError('请求内容过大，请减少文件内容后重试。', 'TOO_LARGE', 413); chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}
export function importHandler(service: EnergyImportService) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void = () => { res.statusCode = 404; res.end(); }) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/energy-import')) { next(); return; }
    const send = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
    try {
      const hostname = new URL('http://' + req.headers.host).hostname;
      if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname) || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) throw new ImportError('当前导入服务仅供本机访问。', 'FORBIDDEN', 403);
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw new ImportError('导入服务仅接受同源请求。', 'FORBIDDEN', 403);
      const path = url.pathname.slice('/api/energy-import'.length);
      const yearText = url.searchParams.get('year') ?? ''; const year = Number(yearText);
      if ((path === '/records' || path === '/batches') && (!/^[1-9]\d*$/.test(yearText) || !Number.isSafeInteger(year))) throw new ImportError('请提供有效的目标年度。');
      if (path === '/health' && req.method === 'GET') { send(200, { mode: 'local', storage: 'sqlite', company: '本地验证企业' }); return; }
      if (path === '/records' && req.method === 'GET') { send(200, { items: service.records(year) }); return; }
      if (path === '/batches' && req.method === 'POST') { send(201, await service.upload(await body(req, 10 * 1024 * 1024), url.searchParams.get('fileName') ?? '', year, url.searchParams.get('confirmYear') === 'true')); return; }
      const match = path.match(/^\/batches\/([a-f0-9-]{36})(\/(commit|audit))?$/);
      if (!match) throw new ImportError('接口不存在。', 'NOT_FOUND', 404);
      if (req.method === 'GET' && match[3] !== 'commit') { send(200, match[3] === 'audit' ? { items: service.audit(match[1]) } : service.get(match[1])); return; }
      let input;
      try { input = JSON.parse((await body(req, 256 * 1024)).toString('utf8')); } catch (error) { if (error instanceof ImportError) throw error; throw new ImportError('请求内容不是有效JSON。', 'BAD_REQUEST', 400); }
      if (!input || !Number.isSafeInteger(input.revision) || input.revision < 1) throw new ImportError('请提供有效批次版本。');
      if (req.method === 'PATCH' && !match[3]) { send(200, service.review(match[1], input.revision, input.decisions, input.previewOnly === true)); return; }
      if (req.method === 'POST' && match[3] === 'commit') { send(200, service.commit(match[1], input.revision)); return; }
      throw new ImportError('请求方法不支持。', 'METHOD_NOT_ALLOWED', 405);
    } catch (error) {
      if (error instanceof ImportError) send(error.status, { code: error.code, message: error.message, ...('batch' in error ? { batch: error.batch } : {}) });
      else { console.error('[energy-import]', error); send(500, { code: 'INTERNAL_ERROR', message: '导入服务处理失败，本批未保存。预览仍保留，请稍后重试。' }); }
    }
  };
}
