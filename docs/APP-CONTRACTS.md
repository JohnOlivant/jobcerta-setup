# What Setup needs from each app

Setup never writes into another app's tables. It commits through an import API on each master app, so the app's own rules, audit trail and links to other apps run exactly as they do when someone uses the app. This file is the contract. **None of these endpoints exist yet**: each app needs a small change to add them (see "Changes needed in each app").

Every call carries `Authorization: Bearer <that app's Setup service key>` and the firm id (`?firm=<uuid>`). Bodies and answers are JSON. Errors answer `{error: "plain sentence"}` with a 4xx status; Setup shows the sentence to the customer against the record.

## Every app: register the firm

`PUT /api/setup/firm/{firmId}` with `{name, legal_name, vat_number, cis_registered, year_start_month, pay_frequency, owner_email}`.

Creates the firm in the app **using Setup's id as the app's own firm id** (Quoting's `company_id`, the timesheet's `client_id`, HR's `client_id`, Finance and MIS). This is the "one firm id across the suite" decision (5 Dec 2026, MIS gap G5). Repeating it is harmless.

## HR

| Call | What it does |
|---|---|
| `GET /api/setup/people?firm=` | `{people: [{person_id, email, first_name, last_name}]}`: who is already in HR, for matching |
| `POST /api/setup/people?firm=` | Creates or updates one person from the payload below; answers `{person_id, created}` |
| `GET /api/setup/readback?firm=` | `{people: [{person_id, status, email, first_name, last_name, job_title, engagement_type, has_leave_balance, timesheet_worker_id}]}` |

The person payload (built by `hrPayload()` in `src/people/stage.js`):

```json
{
  "setup_ref": "ni:AB123456C",
  "person_id": null,
  "status": "active",
  "imported": true,
  "person": {"first_name": "", "last_name": "", "preferred_name": null, "email": "", "phone": null, "date_of_birth": null,
             "ni_number": null, "address_line1": null, "address_line2": null, "town": null, "postcode": null},
  "employment": {"engagement_type": "paye", "start_date": "2021-03-01", "continuous_service_date": null},
  "position": {"job_title": "Installer", "department": null, "contracted_hours": "39", "working_pattern": "five_day_39",
               "manager_person_id": "uuid or null", "effective_from": "2021-03-01"},
  "pay_rate": {"basis": "hourly", "amount": "19.50", "grade": null, "effective_from": "2021-03-01"},
  "payroll": {"xero_employee_id": "XE-002"},
  "cis": null,
  "emergency_contacts": [{"name": "", "relationship": null, "phone": ""}],
  "right_to_work": {"method": "manual", "checked_on": "2021-03-01", "expires_on": null},
  "qualifications": [{"type_code": "ECS", "number": "1234567", "expires_on": "2027-12-31"}],
  "leave": {"opening_balance_days": "12.5"},
  "catch_up": [{"code": "contract", "text": "Upload the signed contract or written statement."}]
}
```

HR must:

- Match on `setup_ref` first (store it on the person), then `person_id`, then NI number, then work email, so a repeat is an update, never a second person.
- Create the person straight as **Active** when `imported` is true, skipping the onboarding blocks, and add each `catch_up` item to their onboarding checklist as an open (non-blocking) task.
- Run its normal Active step, which calls `integration.upsert_worker_v1` to make the Mi Timesheet worker. If the timesheet refuses (for example the manager is not a supervisor), refuse the whole person with that reason.
- Never accept bank details (Setup never sends them).
- Write every import to `hr.events` with actor "Jobcerta Setup".

## Quoting

| Call | What it does |
|---|---|
| `GET /api/setup/price-items?firm=` | `{items: {lower-case code: {id, unit, rate, description}}}` from supplier price lists, for kit lines not on the rates list |
| `POST /api/setup/rates?firm=` | `{list: {name, kind: "rates", source_file}, items: [price item]}` → `{list_id, items: [{code, id}]}`. Upserts the firm's single rates list by code |
| `POST /api/setup/kits?firm=` | `{kits: [{setup_ref, name, description, job_type, status: "draft", definition}]}` → `{kits: [{setup_ref, id} or {setup_ref, error}]}` |
| `GET /api/setup/readback?firm=` | `{items: [{id, code, line_type, rate, rate_confirmed, valid_to, hr_job_titles}], kits: [{id, name, status, lines: [{priceItemId}]}]}` |

Price items are `quoting.price_items` rows: `code, description, line_type, category, unit, rate, rate_confirmed, valid_from, valid_to, source, raw`. `raw.hr_job_titles` carries the HR job titles each labour rate covers (labour costed by role). `definition` is Quoting's `KitDefinition` (questions and lines; lines name `priceItemId`, never a price). Quoting must refuse to change a kit that is no longer `draft`.

## Sign-in

| Call | What it does |
|---|---|
| `POST /api/service/setup-provision` | `{tenantId, tenantName, email, displayName, app, role, active}`: like `/api/service/provision`, but Setup may name the `app` |
| `GET /api/service/setup-accounts?tenant=` | `{accounts: [{email, apps: {app: role}}]}` |

## Changes needed in each app

| App | Change |
|---|---|
| HR | Setup import routes above, `setup_ref` on `hr.people`, firm registration |
| Quoting | Setup import routes above, firm registration with Setup's id as `company_id` |
| Sign-in | Setup's own service key allowed to provision any app at a firm |
| Mi Timesheet, Scheduling, Finance, MIS | Firm registration only in this release |
