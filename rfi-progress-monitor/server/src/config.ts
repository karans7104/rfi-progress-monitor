export const config = {
  port: Number(process.env.PORT ?? 3000),
  /** Empty = run on an embedded PGlite database (handy for quick local runs and tests). */
  databaseUrl: process.env.DATABASE_URL ?? '',
  /** Folder for the embedded database. Empty = in-memory. */
  pgliteDir: process.env.PGLITE_DIR ?? '',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me-in-production',
  /** Lets an admin move the server clock from the Admin screen (demo / panel testing). */
  allowTestClock: (process.env.ALLOW_TEST_CLOCK ?? 'true') === 'true',
  /** Variants switched on when the database is first seeded, e.g. "A" or "A,B,D". */
  initialVariants: (process.env.VARIANTS ?? '')
    .split(',')
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean),
  seedOnStart: (process.env.SEED ?? 'true') === 'true',
  webDist: process.env.WEB_DIST ?? '',
  isProduction: process.env.NODE_ENV === 'production',
};
