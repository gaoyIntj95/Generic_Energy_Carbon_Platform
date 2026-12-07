import type { Plugin } from 'vite';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import { balanceAiHandler } from '../server/balance-ai/http.ts';
import { readDeepSeekConfig } from '../server/balance-ai/deepseek.ts';

export function balanceAiPlugin(): Plugin {
  let service: BalanceAiService | undefined;
  const get = () => service ??= new BalanceAiService(readDeepSeekConfig(), undefined, process.env.BALANCE_HISTORY_DB ?? '.local/balance-history.sqlite');
  return {
    name: 'balance-ai-local-service',
    configureServer(server) {
      server.middlewares.use((req, res, next) => { if (req.url?.startsWith('/api/balance-ai')) void balanceAiHandler(get())(req, res, next); else next(); });
      server.httpServer?.once('close', () => { service?.close(); service = undefined; });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => { if (req.url?.startsWith('/api/balance-ai')) void balanceAiHandler(get())(req, res, next); else next(); });
      server.httpServer.once('close', () => { service?.close(); service = undefined; });
    },
  };
}
