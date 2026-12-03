import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { z, ZodError } from 'zod';
import { config } from './config.js';
import type { Db } from './db/index.js';
import { HOLDS_RANGE, STATUSES } from './domain/stateMachine.js';
import { AppError, badRequest } from './errors.js';
import { authenticate, login } from './http/auth.js';
import * as admin from './services/adminService.js';
import { accessiblePackageIds, type AuthUser } from './services/common.js';
import * as progress from './services/progressService.js';
import * as rfi from './services/rfiService.js';

type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).then((body) => (body === undefined ? undefined : res.json(body)), next);
};

const id = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest('Invalid id');
  return n;
};
const optId = (v: unknown) => (v === undefined || v === '' ? undefined : id(v));
const me = (req: Request) => req.user as AuthUser;

const createRfiBody = z.object({
  packageId: z.number().int(),
  layerId: z.number().int(),
  from: z.union([z.string(), z.number()]),
  to: z.union([z.string(), z.number()]),
  description: z.string().max(2000).optional(),
  submit: z.boolean().optional(),
});

export function createApp(db: Db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
        },
      },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();

  api.get('/health', h(async () => ({ ok: true, db: db.kind })));

  api.post(
    '/auth/login',
    rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false }),
    h(async (req) => {
      const body = z.object({ username: z.string().min(1), password: z.string().min(1) }).parse(req.body);
      return login(db, body.username.trim(), body.password);
    }),
  );

  api.use(authenticate(db));

  api.get('/auth/me', h(async (req) => me(req)));

  /** Everything the UI needs to draw menus: layers, visible packages, switched-on variants, statuses. */
  api.get(
    '/meta',
    h(async (req) => {
      const ids = await accessiblePackageIds(db, me(req));
      const pkgs = (await admin.listPackages(db)).filter((p: any) => ids === 'all' || ids.includes(p.id));
      const settings = await admin.getSettings(db);
      return {
        user: me(req),
        layers: await admin.listLayers(db),
        packages: pkgs,
        variants: settings.variants,
        minLengthM: settings.minLengthM,
        serverNow: settings.clock.now,
        testClockAllowed: settings.clock.testClockAllowed,
        statuses: STATUSES,
        openStatuses: HOLDS_RANGE,
      };
    }),
  );

  // ---- RFIs
  api.get(
    '/rfis',
    h(async (req) =>
      rfi.listRfis(db, me(req), {
        packageId: optId(req.query.packageId),
        layerId: optId(req.query.layerId),
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
        overdue: req.query.overdue === 'true',
      }),
    ),
  );
  api.post(
    '/rfis',
    h(async (req, res) => {
      const out = await rfi.createRfi(db, me(req), createRfiBody.parse(req.body));
      res.status(201);
      return out;
    }),
  );
  api.get('/rfis/:id', h(async (req) => rfi.getRfi(db, me(req), id(req.params.id))));
  api.patch(
    '/rfis/:id',
    h(async (req) => {
      const body = z
        .object({
          from: z.union([z.string(), z.number()]).optional(),
          to: z.union([z.string(), z.number()]).optional(),
          description: z.string().max(2000).optional(),
          version: z.number().int(),
        })
        .parse(req.body);
      return rfi.editDraft(db, me(req), id(req.params.id), body);
    }),
  );
  api.post(
    '/rfis/:id/actions/:action',
    h(async (req) => {
      const nextId = await rfi.performAction(db, me(req), id(req.params.id), req.params.action, req.body ?? {});
      return rfi.getRfi(db, me(req), nextId);
    }),
  );

  // ---- progress
  api.get('/packages/:id/progress', h(async (req) => progress.getProgress(db, me(req), id(req.params.id), req.query.asOf as string)));
  api.get('/packages/:id/strip', h(async (req) => progress.getStrip(db, me(req), id(req.params.id))));
  api.get('/packages/:id/dashboard', h(async (req) => progress.getDashboard(db, me(req), id(req.params.id))));
  api.get('/packages/:id/plan', h(async (req) => progress.getPlan(db, me(req), id(req.params.id))));
  api.put(
    '/packages/:id/plan',
    h(async (req) => progress.uploadPlan(db, me(req), id(req.params.id), z.object({ csv: z.string().max(200_000) }).parse(req.body).csv)),
  );
  api.get('/stuck', h(async (req) => progress.getStuck(db, me(req), optId(req.query.packageId))));

  // ---- admin
  api.get('/admin/users', h(async (req) => admin.listUsers(db, me(req))));
  api.post('/admin/users', h(async (req) => admin.createUser(db, me(req), req.body)));
  api.patch('/admin/users/:id', h(async (req) => admin.updateUser(db, me(req), id(req.params.id), req.body)));
  api.post('/admin/packages', h(async (req) => admin.createPackage(db, me(req), req.body)));
  api.patch('/admin/packages/:id', h(async (req) => admin.updatePackage(db, me(req), id(req.params.id), req.body)));
  api.put('/admin/layers/order', h(async (req) => admin.reorderLayers(db, me(req), z.array(z.number().int()).parse(req.body?.layerIds))));
  api.put('/admin/curing', h(async (req) => admin.setCuringTimes(db, me(req), req.body?.items)));
  api.get('/admin/settings', h(async () => admin.getSettings(db)));
  api.put('/admin/settings', h(async (req) => admin.updateSettings(db, me(req), req.body)));
  api.post('/admin/clock', h(async (req) => admin.setClock(db, me(req), req.body)));
  api.get(
    '/audit',
    h(async (req) =>
      admin.listAudit(db, me(req), {
        entity: req.query.entity as string | undefined,
        entityId: req.query.entityId as string | undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      }),
    ),
  );

  api.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such API route' } }));

  app.use('/api', api);

  // Serve the built React app (single deployable unit).
  const dist = config.webDist || path.resolve(process.cwd(), '../web/dist');
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      const message = err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      return res.status(400).json({ error: { code: 'VALIDATION', message } });
    }
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === '23P01') {
      // Exclusion constraint: two requests raced past the app check; the database stopped the second.
      return res.status(409).json({ error: { code: 'OVERLAP', message: 'Another open or approved RFI for this layer overlaps this range.' } });
    }
    if (pgCode === '40001' || pgCode === '40P01') {
      return res.status(409).json({ error: { code: 'RETRY', message: 'Someone else changed this at the same moment. Please try again.' } });
    }
    if ((err as { type?: string })?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON' } });
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: config.isProduction ? 'Something went wrong.' : String(err) } });
  });

  return app;
}
