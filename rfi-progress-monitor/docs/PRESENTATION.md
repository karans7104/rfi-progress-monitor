# Slide deck outline (11 slides)

Each slide: a title, 3–5 bullets, and what to say. Take screenshots from the running app for slides 4–8.

---

### 1. RFI Workflow with Layer-wise Progress Monitoring
- Assignment 4: approved RFIs are the only source of progress
- Variant(s) assigned: ___ (built: A curing time, B revoked approval, D minimum length)
- Stack: React + Node/TypeScript + PostgreSQL, one command `docker compose up`

*Say:* the problem in one line: progress reports never match approvals, so progress is now worked out from approvals.

### 2. The problem and the users
- Layers bottom → top: EMB, SG, GSB, WMM, DBM, BC; each needs the layer below approved over the whole stretch
- Contractor raises RFIs · Engineer schedules, inspects, approves / rejects / approves part · PM loads the plan and watches · Admin sets up
- What makes it hard: layer order along chainage ranges, partial approvals, progress only from approvals, two engineers at once

### 3. Architecture
- Diagram from the README (SPA → Express API → PostgreSQL)
- Rules are pure TypeScript functions (`domain/`), and services wrap them in transactions
- The UI never decides; the server re-checks every action
- Why Postgres: range types + exclusion constraint, row locks, append-only audit trigger

### 4. Data model
- `rfis` (number + revision, metres from/to, status, version, at_risk), `layers` (seq), `curing_times`, `monthly_plans`, `audit_log`
- Chainage stored in metres, half-open ranges `[from, to)`
- `EXCLUDE USING gist (package, layer, int4range(from,to) &&)`: the database itself blocks overlaps

### 5. Layer rule along the chainage (show the panel case)
- Missing = requested range − union(approved ranges of the layer below)
- Screenshot: WMM 10+000–11+000 → "GSB not approved on 10+500 to 10+700"
- Re-checked at approval in case the layer below was revoked

### 6. State machine and partial approval
- Transition table (action → from states → role); anything else → 403/409 with the reason
- Partial approval: the RFI shrinks to the approved part, and the rejected part becomes `…/R1` in Draft
- Screenshot: RFI detail with the revision list and history

### 7. Progress, strip view and dashboard
- km done = union of approved ranges (overlaps once); as on any past date
- Strip view: chainage across, layers down, coloured by status, click → RFIs
- Planned vs actual cumulative chart and **days behind**; stuck stretches (> 30 days) and RFIs waiting > 48 h

### 8. Two engineers at once
- `SELECT … FOR UPDATE` + `version` check, and the loser gets 409 naming who approved and when
- Exactly one approval in the audit trail
- Demo: two browsers, same moment

### 9. Variant(s)
- Show the assigned one: A (curing table and refusal message) / B (revoke → at risk cascade → progress drops) / D (100 m unless it exactly fills a smaller gap)
- How it is switched on and how it is tested

### 10. Tests, security and robustness
- **57 automated tests**, ~2 s, real Postgres engine: chainage (gaps, overlaps, partial), state machine (every action × status × role), the panel scenario over HTTP, the race, access control, audit immutability, variants
- `npm run panel` replays the panel's scenario on any running server: 3/3 PASS
- bcrypt + JWT, package scoping (404 for other companies), zod validation, parameterised SQL, Helmet/CSP, CI on GitHub Actions

### 11. Assumptions, what I'd do next, and live-change readiness
- Key assumptions (from the README §9)
- Next: weekly progress PDF, realignment (variant C) via chain equations, photo attachments, notifications
- Where a live change would go: rules live in `server/src/domain/*.ts` with tests next to them
