# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm start` — runs `node run-migrations.js` then `node server.js` (port `PORT` env or 3000). To run the server alone: `node server.js`; migrations alone: `node run-migrations.js`.
- `node createAdmin.js` / `node resetPassword.js` — admin user helper scripts.
- `node backup.js` — copies `database.sqlite` into `backups/`.
- No test or lint tooling is configured (`npm test` is a placeholder).
- Env: copy `.env.example` to `.env` and set `JWT_SECRET` (read by `jwtConfig.js`; falls back to an insecure dev default). Note `config.js` also holds a hardcoded secret but the middleware uses `jwtConfig.js`.

## Architecture

Plain Express 4 + SQLite (`sqlite3`, no ORM) multi-company ERP/accounting backend that also serves a vanilla-JS SPA from `public/` (`dashboard.html`, `login.html`, `app-script.js`).

- **`server.js`** — loads routers from a hard-coded `routeList` using try/catch (a router that fails to load is logged and skipped, not fatal). Mount paths are decided by an if/else chain mapping route name → `/api/<base>` (e.g. `partyRoutes` → `/api/users`, `inventoryRoutes` and `productRoutes` both → `/api/products`). **Adding a route file requires adding it to `routeList` and, if the name doesn't kebab-case to the desired path, to the mapping chain.** Order matters: `authMiddleware` on `/api` → routers → `auditLogMiddleware` → static files → SPA fallback (`dashboard.html`) → error handler. `auditLogRoutes.js`/`authRoutes.js` exist but are not in `routeList`.
- **Auth** — `middlewares/jwtAuthMiddleware.js` exports `authMiddleware` (applied globally; only populates `req.user` from the Bearer JWT, never blocks) and `checkAuth` (enforces 401; apply per-route). The JWT payload is `{ user: {...} }`; handlers rely on `req.user.active_company_id` for multi-tenancy, and nearly every query filters by `company_id`.
- **`db.js`** — opens `database.sqlite` as a promise (`db`), exports `dbRun/dbAll/dbGet(dbInstance, sql, params)` promise wrappers (the instance is passed explicitly: `const dbInstance = await dbModule.db;`), `initializeDb()` (creates ~28 tables and seeds default ledger groups/accounts/bank/admin) and `ensureCompanyHasAccounts` (per-company seeding). Foreign keys are ON. Other `.db` files in the root (`erp.db`, `erp_system.db`) are not the active database.
- **Migrations** — `run-migrations.js` runs `migrations/*.js` in filename order inside a single transaction, tracking applied names in a `migrations` table. Each file exports `up(db)` returning a Promise (raw sqlite3 `db`, not the helpers). Base schema changes live in `db.js`; incremental changes go in migrations (make them idempotent, e.g. tolerate "duplicate column name").
- **Domain areas** (in `routes/`): parties, company, ledger/vouchers/transactions (double-entry), invoices, inventory/products, sales orders, business agreements, lenders, chit funds, reconciliation, reports, notifications, audit log, and Google Sheets import (`services/googleSheetService.js`, uses `google-credentials.json`).
- `controllers/` and `models/` are sparse; business logic mostly lives directly in route handlers.
