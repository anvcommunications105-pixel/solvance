import { Router } from 'express';
import {
  checkPostgresHealth,
  getMaskedDatabaseHost,
  getPersistenceDiagnostics,
  getTableRowCounts,
} from '../data/persistence.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';

async function readHealth() {
  const pg = await checkPostgresHealth();
  const diag = getPersistenceDiagnostics();
  const usesPostgres = diag.storageMode === 'postgresql';
  return {
    diag,
    ok: usesPostgres ? pg.connected && !diag.lastPgSaveError : true,
    dbConnected: usesPostgres ? pg.connected : true,
  };
}

/** Public for the Render health check, which needs only the HTTP status. Row counts cover every agency, so only a Super Admin sees the details. */
export function createHealthRouter(): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const { ok, dbConnected } = await readHealth();
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', dbConnected });
  });

  router.get('/details', authenticate, requireRole('Super Admin'), async (_req, res) => {
    const { diag, ok, dbConnected } = await readHealth();
    const ephemeral = diag.storageMode === 'ephemeral-json';
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      dbConnected,
      service: 'solvance-api',
      env: process.env.NODE_ENV || 'development',
      storage: diag.storageMode,
      persistent: !ephemeral,
      warning:
        process.env.NODE_ENV === 'production' && ephemeral
          ? 'Ephemeral JSON storage active. Configure DATABASE_URL (PostgreSQL) or /var/data Persistent Disk on Render to prevent data loss across restarts.'
          : diag.lastPgSaveError
            ? `PostgreSQL write error: ${diag.lastPgSaveError}`
            : undefined,
      dbHost: getMaskedDatabaseHost(),
      lastPgSavedAt: diag.lastPgSavedAt,
      counts: getTableRowCounts(),
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
