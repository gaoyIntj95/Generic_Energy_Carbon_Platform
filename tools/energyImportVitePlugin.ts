import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { EnergyImportService } from '../server/energy-import/service.ts';
import { importHandler } from '../server/energy-import/http.ts';
export function energyImportPlugin(): Plugin {
  let service: EnergyImportService | undefined;
  const get = () => service ??= new EnergyImportService(resolve(process.env.ENERGY_IMPORT_DB ?? '.local/energy-import.sqlite'));
  return {
    name: 'energy-import-backend',
    configureServer(server) { server.middlewares.use((req, res, next) => { if (req.url?.startsWith('/api/energy-import')) void importHandler(get())(req, res, next); else next(); }); server.httpServer?.once('close', () => { service?.close(); service = undefined; }); },
    configurePreviewServer(server) { server.middlewares.use((req, res, next) => { if (req.url?.startsWith('/api/energy-import')) void importHandler(get())(req, res, next); else next(); }); server.httpServer.once('close', () => { service?.close(); service = undefined; }); },
  };
}
