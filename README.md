# Jobcerta Setup

Loads a new customer's data once and populates every Jobcerta app. A separate app in the suite with its own database. The customer's office manager can run it themselves as a guided checklist, or the Jobcerta setup team can run it for them as a paid service, using the same screens.

Design: the high-level design doc (Jobcerta onboarding tool) and its decisions of 5 December 2026.

## What release 1 does

| Step | What happens |
|---|---|
| Firm and apps | Creates the firm with **one firm id used by every app**, registers it with each app on the plan and gives the owner a sign-in |
| People (HR) | Upload Xero Payroll's employee export, Xero contacts (CIS subcontractors), the Jobcerta people template or the firm's own list. Columns are mapped automatically, can be re-mapped, and the mapping is remembered. The same person in several files becomes one record (NI number, then work email, then name and date of birth). Every row is checked against HR's rules; problems are fixed in Setup or the row is skipped with a reason. Commit loads people into HR line managers first, as Active, with catch-up tasks instead of onboarding blocks. HR's own link makes the Mi Timesheet worker; Setup gives each person their sign-in |
| Rates and kits (Quoting) | Upload the BOM import template (Rates list, Kits, Kit questions, Kit lines). Rates become Quoting's rates list with their HR job titles (labour costed by role); kits become draft kits in Quoting's own format that name price items and never store prices. Lines with no rate import as pending allowances; unit mismatches switch to the rate's unit; unknown codes must be fixed |
| Verify | Reads every app back and marks each expected copy (HR person, timesheet worker, sign-in, price item, kit) found or missing |
| Readiness and go-live | The readiness checks from the design that apply to release 1. Go-live is refused while any blocking check is open |
| Data protection | Bank columns are dropped on upload and never stored. Staging copies are deleted 30 days after go-live (`npm run purge`, daily); the event log stays |

Not yet: customers, sites, open quotes and won jobs; Scheduling, Mi Timesheet and Finance Control Centre set-up; a live Xero connection (release 1 takes Xero's file exports, the agreed stop-gap); document zips; the MIS baseline snapshot and Xero tracking options at go-live.

## Talking to the other apps

Setup writes only through each master app's import API: [docs/APP-CONTRACTS.md](docs/APP-CONTRACTS.md). **Those endpoints still have to be added to HR, Quoting and the sign-in.** Until then, run Setup with the stand-in apps (`SETUP_APPS=memory`), which behave as the contract says.

## Running it

Node 22 or later, PostgreSQL.

    npm install
    psql -d DB -f db/001-setup-foundation.sql      # as the database owner
    psql -d DB -c "ALTER ROLE setup_app PASSWORD '...'"

Try it with the stand-in apps:

    DATABASE_URL=postgresql://setup_app:PASSWORD@localhost/DB SETUP_APPS=memory SETUP_DEV_USER=you@example.co.uk npm start
    # open http://127.0.0.1:3040

Production settings: `DATABASE_URL`, `SIGNIN_URL`, `SIGNIN_KEY`, `SETUP_SERVICE_TENANT` (the Jobcerta team's own sign-in tenant: its members can open every firm), and for each app `HR_URL`/`HR_SETUP_KEY`, `QUOTING_URL`/`QUOTING_SETUP_KEY`, `SIGNIN_SETUP_KEY`, plus `TIMESHEET_`, `SCHEDULING_`, `FINANCE_`, `MIS_` URL and key for firm registration. `SETUP_DEV_USER` and `SETUP_APPS=memory` are refused when `NODE_ENV=production`.

Each app holds the same key as its own `SETUP_KEY` setting (HR, Quoting and the sign-in service). Mi Timesheet is registered before HR, because HR refuses a firm the timesheet does not have. See `docs/APP-CONTRACTS.md` for where each app stands.

## Tests

    npm test                       # cleaning, matching, checks, BOM reading (the Davlav sample prices to £26,800)
    TEST_ADMIN_DATABASE_URL=postgresql://postgres@localhost/setup_test \
    TEST_DATABASE_URL=postgresql://setup_app:PASSWORD@localhost/setup_test npm run test:integration

## Layout

| Path | What it is |
|---|---|
| `src/people/` | People fields and column names, template, staging, matching and checks |
| `src/quoting/bom.js` | Reads the BOM import template into a rates list and kit definitions |
| `src/setup.js` | The steps: firm, stage, fix, skip, commit, verify, readiness, go-live, purge |
| `src/adapters/` | `http.js` (the real apps) and `memory.js` (stand-ins for demo and tests) |
| `db/` | Setup's own schema |
| `public/` | The screens |
| `templates/` | The BOM import template customers download |
