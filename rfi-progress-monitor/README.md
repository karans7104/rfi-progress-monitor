# RFI Workflow with Layer-wise Progress Monitoring

A web system for a road project where **approved RFIs are the only source of progress**.
Contractors raise Requests for Inspection (RFIs) for one layer over a chainage range, engineers inspect and
approve / reject / partly approve them, and a dashboard shows planned vs actual km per layer, worked out
only from approvals. The server enforces the order in which layers are built along the chainage.

- **Case study:** Assignment 4 (Full Stack Developer)
- **Variants built:** A (curing time), B (revoked approval) and D (minimum length). Each one can be switched on or off in *Admin → Variants & clock*, or with `VARIANTS=` at first start.

# Demo Video
https://github.com/user-attachments/assets/0237e718-5de1-4b1c-9e02-0135b996f3f7


---

## 1. Run it (one command)

```bash
docker compose up --build
```

Open **http://localhost:3000**. On first start the database is created and loaded with sample data.
To use another port: `APP_PORT=8080 docker compose up --build`.
To switch on your variant at first start: `VARIANTS=A docker compose up --build`.

**Demo accounts.** The password for all of them is `demo123`, and the login screen has one-click buttons.

| Username | Role | Sees |
|---|---|---|
| `apex` | Contractor, Apex Infra | PKG-1 |
| `buildright` | Contractor, BuildRight | PKG-2 |
| `eng1`, `eng2` | Engineers (Ravi Kumar, Anita Sharma) | PKG-1 |
| `eng3` | Engineer (Suresh Patel) | PKG-2 |
| `pm` | Project manager | All packages, plans, dashboard |
| `admin` | Admin | Everything, plus users, packages, layers, variants, test clock |

**Reset to clean sample data:** `docker compose exec app node dist/db/reset.js`. Or wipe the volume with `docker compose down -v` and start again.

### Without Docker

Needs Node 22. When `DATABASE_URL` is not set, the server runs on an embedded PostgreSQL (PGlite), so nothing else has to be installed.

```bash
npm install
npm run local          # builds the web app, starts on http://localhost:3000 with sample data (in memory)
```

To use a real Postgres instead: `DATABASE_URL=postgres://user:pass@localhost:5432/rfi npm run local`.
For development with hot reload: `npm run dev` (API on :3000, web on :5173).

---

## 2. The panel scenario, step by step

PKG-1 sample data is set up so that **GSB is approved on 10+000–10+500 and 10+700–11+000**, and no WMM has been approved yet.

1. Log in as **apex** → *Raise an RFI* → PKG-1, layer **WMM**, 10+000 to 11+000 → *Submit*.
   It is refused with **"GSB not approved on 10+500 to 10+700"**, and nothing is saved.
2. Raise **WMM 10+000 to 10+500** → *Submit*. Log in as **eng1** → open it → *Schedule inspection* → *Mark as inspected* → *Approve part* from 10+000 to 10+300, with a reason.
   On the *Progress dashboard*, WMM shows **0.300 km**. The rejected part, 10+300–10+500, becomes revision **PKG-1/WMM/0001/R1** for the contractor.
3. Get another RFI to *Inspected*. Open it as **eng1** in one browser and as **eng2** in another (or a private window), then press *Approve* in both at the same moment.
   One succeeds. The other sees: *"This RFI was changed while you were looking at it: Ravi Kumar already did "approve" at … Your action was not applied."*

The same scenario can be replayed against any running server, over HTTP:

```bash
BASE_URL=http://localhost:3000 npm run panel
```

It prints PASS/FAIL for each step. It changes data, so reset the sample data afterwards.

---

## 3. Why this stack

| Choice | Why |
|---|---|
| **PostgreSQL** | It has **range types and exclusion constraints**: `EXCLUDE USING gist (package, layer, int4range(from,to) WITH &&)`. With that, the *database itself* refuses two overlapping open RFIs, even if two requests arrive in the same millisecond. It also gives row locks (`SELECT … FOR UPDATE`) for the two-engineer race, and triggers that make the audit table append-only. |
| **Node.js + TypeScript + Express** | One language across the front end, back end and tests. The rules are plain TypeScript functions that are easy to unit test and quick to change in the live round. |
| **React + Vite** | Fast to build forms, the strip view (SVG) and charts (Recharts). |
| **PGlite** (embedded Postgres in WASM) | Tests and the no-Docker run use the *real* Postgres engine, with the same SQL, constraints and triggers, and no separate database to install. |
| **Docker Compose** | Gives the required one-command start. The same image deploys to Render or Railway. |

---

## 4. Architecture

```
 Browser (React SPA)                         Server (Node / Express, one container)
 ┌───────────────────────┐   JSON / JWT   ┌──────────────────────────────────────────────┐
 │ RFIs · Raise RFI      │ ─────────────▶ │ http: auth (JWT, bcrypt), validation (zod),  │
 │ Inspection inbox      │                │       role + package scoping, error mapping  │
 │ Strip view (SVG)      │ ◀───────────── │ services: rfi, progress, admin               │
 │ Dashboard (Recharts)  │                │ domain (pure, unit-tested):                   │
 │ Stuck & overdue       │                │   chainage maths · state machine · rules     │
 │ Admin · Audit trail   │                │   progress / plan / strip / at-risk / stuck  │
 └───────────────────────┘                └───────────────────┬──────────────────────────┘
                                                              │ SQL (parameterised)
                                               ┌──────────────▼──────────────┐
                                               │ PostgreSQL                  │
                                               │ exclusion constraint,       │
                                               │ row locks, append-only audit│
                                               └─────────────────────────────┘
```

- **`server/src/domain/`**: pure functions with no database access: `chainage.ts` (parse, union, subtract, gaps, partial split), `stateMachine.ts`, `rules.ts` (layer rule, curing, overlap, minimum length) and `progress.ts` (km done, planned curve, days behind, strip, at-risk cascade, stuck stretches). Most of the tests target these.
- **`server/src/services/`**: loads data, calls the domain rules, writes changes and the audit trail, all inside one transaction.
- **`server/src/app.ts`**: HTTP routes. Every route is authenticated and scoped to the packages the user may see.
- **`web/src/`**: the React app. It only *displays* rules; it never decides them. Every action is re-checked on the server.

### How the hard rules are enforced

| Rule | Where | How |
|---|---|---|
| Only allowed transitions, only by the right role | `domain/stateMachine.ts`, `performAction` | One transition table. Anything else returns 403 (wrong role) or 409 (wrong state) with the reason, whatever the UI sends. |
| Layer below approved over the whole range | `domain/rules.ts → checkLayerRule` | Requested range **minus** the union of approved ranges of the layer below = the missing stretches, which the error names: "GSB not approved on 10+500 to 10+700". Checked when an RFI is raised, edited, submitted, and again at approval (in case the layer below was revoked in the meantime). |
| No two open/approved RFIs of a layer overlap | `checkNoOverlap` + DB `EXCLUDE` constraint | The app check gives a clear message. The database constraint is the last line of defence against races. |
| Partial approval | `domain/chainage.ts → splitPartial` | The RFI's range shrinks to the approved part (status *Partly approved*; the requested range is kept). Each rejected piece (one, or two if the middle was approved) becomes a new **revision Rn** of the same number, in Draft. |
| Progress only from approvals | `domain/progress.ts → kmDone` | Union of the ranges of approved and partly-approved RFIs, so overlaps count once. Supports **as on any past date**, using decision and revocation timestamps. |
| Two engineers at once | `performAction` | `SELECT … FOR UPDATE` row lock plus a `version` column. The client sends the version it saw. The second engineer waits for the lock, then finds a newer version and gets **409** with who did what and when. |
| Audit trail | `audit_log` table + triggers | Every change writes who, what, old value, new value and when, in the same transaction. `BEFORE UPDATE / DELETE / TRUNCATE` triggers raise an error, so nobody can edit or delete it, not even directly in SQL. |

---

## 5. Data model

```
users(id, username, name, role[admin|contractor|engineer|pm], company, pw_hash, active)
packages(id, code, name, start_m=0, end_m=20000, contractor_company)
package_engineers(package_id, user_id)                       -- which engineers work on which package
layers(id, code, name, seq)                                  -- order bottom→top: EMB, SG, GSB, WMM, DBM, BC
curing_times(layer_id, hours)                                -- variant A waiting time after approval
settings(key, value)                                         -- variants switched on, minimum length
rfi_counters(package_id, layer_id, last_seq)                 -- PKG-1/GSB/0042 numbering
rfis(id, rfi_number, revision, package_id, layer_id,
     from_m, to_m, requested_from_m, requested_to_m, status, description,
     created_by, submitted_at, scheduled_for, inspected_at, inspection_notes,
     decided_at, decided_by, decision_reason, revoked_at, revoke_reason,
     at_risk, at_risk_reason, parent_id, superseded_by, version, created_at, updated_at)
  UNIQUE (rfi_number, revision)
  EXCLUDE USING gist (package_id =, layer_id =, int4range(from_m,to_m) &&) WHERE status is open/approved
monthly_plans(package_id, layer_id, month, planned_km)      -- km planned per layer per month
audit_log(id, at, user_id, user_name, entity, entity_id, action, old_value jsonb, new_value jsonb)  -- append-only
```

**Chainage** is stored as whole metres (12+300 → 12300). Every range is **half-open** `[from, to)`, so
10+000–10+500 and 10+500–11+000 touch but do not overlap, and length = to − from.

**Status flow:** `DRAFT → SUBMITTED → SCHEDULED → INSPECTED → APPROVED | REJECTED | PARTLY_APPROVED`
(plus `APPROVED/PARTLY_APPROVED → REVOKED` with variant B). A rejected RFI is *revised*: a new row with
the same number and revision + 1 (`…/R1`) starts in Draft. The rejected row stays as history.

---

## 6. Variants

Switch them in **Admin → Variants & clock**. All three are implemented and tested.

- **A. Curing time.** The `curing_times` table holds the hours to wait after a layer is approved (defaults: GSB 24 h, WMM 48 h, DBM 72 h, editable in *Admin → Layers & curing*). Raising the next layer earlier is refused with "*GSB on 0+000 to 1+000 is still curing. WMM can be requested from 03 Dec 2026, 10:00 IST (24 h after approval).*"
- **B. Revoked approval.** On an approved RFI, the engineer can *Revoke approval* (for example after a failed lab test), with a reason. Every open or approved RFI on any layer above that stretch is flagged **at risk**. The flag cascades upwards, is shown in purple on the strip view, and **drops out of km done** (the dashboard shows the km at risk separately). When the layer is approved again, the flags clear and progress returns.
- **D. Minimum length.** An RFI must cover at least 100 m (configurable). It may be shorter only if it **exactly fills** a gap shorter than 100 m between two approved stretches of the same layer.

*Variant C (realignment) is not built. Plan if it is assigned: keep a `chain_equations` table (at 14+600 the chainage jumps back to 14+450), store a continuous "running metre" for every RFI next to its displayed chainage, and run all range maths on running metres. The existing chainage functions work unchanged on those numbers, and only parsing and display need to map between the two.*

The **test clock** (*Admin → Variants & clock*) moves the server's "now", so the 48-hour overdue rule, 30-day stuck stretches and curing times can be shown live. Switch it off in production with `ALLOW_TEST_CLOCK=false`.

---

## 7. Tests

```bash
npm test        # 57 tests, about 2 s, real Postgres engine (PGlite), no setup needed
```

| File | Covers |
|---|---|
| `chainage.test.ts` | parse/format, gaps (including the panel's 10+500–10+700), several gaps, touching ranges, overlaps counted once, partial split (start / middle / invalid), gap finding |
| `stateMachine.test.ts` | the happy path, skipped steps, wrong roles, **every action × status × role combination**, revoke only with variant B |
| `rulesAndProgress.test.ts` | layer rule, curing (A), minimum length (D), overlap, km done (overlaps, past date, revoked, at risk), planned curve and days behind, strip colouring, at-risk cascade, stuck stretches, 48 h waiting |
| `api.scenario.test.ts` | **the panel scenario over HTTP**, the concurrent approval race, server-side refusal of bad transitions, the DB-level overlap constraint, revisions, access control (other company → 404), auth, audit fields and append-only, plan upload validation |
| `variants.test.ts` | A, B and D end to end through the services |

---

## 8. Security and robustness

- Passwords are hashed with bcrypt. Sessions use signed JWTs (HS256, 12 h). Login is rate-limited and does not reveal which usernames exist.
- **Every rule is checked on the server.** The UI only hides buttons that the server would refuse anyway.
- Data is scoped by package: contractors see only their company's packages, engineers only the packages they are assigned to. Anything else returns **404**, so nobody can probe what exists.
- SQL is parameterised everywhere, and input is validated with zod. Helmet adds security headers and a Content Security Policy.
- Every change runs in one transaction. Races are handled by row locks, the version check and database constraints.
- Production errors never expose stack traces.

---

## 9. Assumptions

1. Chainage is entered as `km+mmm` (three-digit metres). Ranges are half-open, so touching ranges do not overlap.
2. "Layer below approved over the whole range" means the **directly** lower layer. The bottom layer (Embankment) has no check.
3. The layer rule is checked when a draft is saved as well, not only on submit, so a draft that could never be submitted cannot exist. The overlap rule applies to open and approved RFIs (Submitted, Scheduled, Inspected, Approved, Partly approved). Drafts, rejected and revoked RFIs do not hold chainage.
4. A partly approved RFI keeps its number. Its range becomes the approved part, and the requested range is kept for the record. Each rejected piece becomes a new Draft revision for the contractor to correct and submit.
5. Only an engineer assigned to the package can schedule, inspect and decide. Any assigned engineer can act, which is why the race can happen.
6. A rejected RFI can be revised once (one newer revision). Further corrections continue from the latest revision.
7. **Monthly plan:** a CSV with `month,layer,km` gives km planned *in* that month. The dashboard makes it cumulative and assumes work is spread evenly through the month. Uploading replaces the whole plan for that package.
8. **Days behind** = how many days ago the plan expected the km that has actually been done. It is 0 when on or ahead of plan.
9. **Stuck stretch:** part of an approved stretch, approved more than 30 days ago, where the next layer has no open or approved RFI. A rejected attempt does not count as "started".
10. **Waiting for inspection:** Submitted or Scheduled for more than 48 hours since submission.
11. Variant B: at-risk stretches are excluded from *current* km done. Progress "as on" a past date shows what was approved at that time.
12. The layer order can only be changed while no RFIs exist, because changing it would change which layer counts as "below".
13. All times are stored in UTC and shown in IST.

---

## 10. Deploy (hosted link)

**Render (free):** push this repository to GitHub, then on render.com choose *New → Blueprint* and pick the repo.
`render.yaml` creates the web service (from the Dockerfile) and a Postgres database, and generates `JWT_SECRET`.
The first start loads the sample data. Set `VARIANTS` in the service's environment if you want a variant switched on at the first start.
Note that Render's free Postgres expires after 30 days.

**Railway:** *New project → Deploy from GitHub repo*, add a *PostgreSQL* plugin, then set the variables
`DATABASE_URL=${{Postgres.DATABASE_URL}}` and `JWT_SECRET=<long random string>`. Railway builds the Dockerfile.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | *(empty → embedded PGlite)* | Postgres connection string |
| `JWT_SECRET` | dev value | **Set this in production** |
| `PORT` | 3000 | HTTP port |
| `VARIANTS` | *(none)* | Variants switched on at first seed, e.g. `A` or `A,B,D` |
| `ALLOW_TEST_CLOCK` | `true` | Allows the admin test clock |
| `SEED` | `true` | Load sample data when the database is empty |

---

## 11. Project layout

```
docker-compose.yml  Dockerfile  render.yaml  .github/workflows/ci.yml
server/
  src/domain/       chainage.ts  stateMachine.ts  rules.ts  progress.ts   (pure business rules)
  src/services/     rfiService.ts  progressService.ts  adminService.ts  common.ts
  src/db/           schema.ts  migrate.ts  seed.ts  reset.ts  index.ts (pg / PGlite)
  src/http/auth.ts  src/app.ts  src/index.ts
  test/             57 automated tests
  scripts/          panel-scenario.ts (replays the panel test over HTTP), check-seed.ts
web/src/
  pages/            Login, RfiList, RfiNew, RfiDetail, Strip, Dashboard, Attention, Admin, AuditLog
  api.ts  format.ts  App.tsx  styles.css
docs/PRESENTATION.md   outline for the 10–12 slide deck
```

### API summary

`POST /api/auth/login` · `GET /api/meta` · `GET/POST /api/rfis` · `GET/PATCH /api/rfis/:id` ·
`POST /api/rfis/:id/actions/{submit|schedule|inspect|approve|reject|partly_approve|revoke|revise}` (body includes `version`) ·
`GET /api/packages/:id/{progress?asOf=|strip|dashboard|plan}` · `PUT /api/packages/:id/plan` · `GET /api/stuck` ·
`GET /api/audit` · `/api/admin/{users|packages|layers/order|curing|settings|clock}`
