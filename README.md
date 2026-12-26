# Foodlabs Asset System

Fixed asset management for Foodlabs: a mobile-first web app for scanning, maintenance, transfers and stock counts, a separate dashboard, and an accounting register with depreciation and Xero journals. Requirements live in the project doc "Foodlabs Asset Management System — Requirements".

## How it fits together

| Part | Where | Notes |
| --- | --- | --- |
| Front end | `app/`, served by GitHub Pages at https://foodlabs-assets.github.io/foodlabs-asset-system/ | Plain HTML/CSS/JS, no build step. Installable to the home screen. |
| Backend | `backend/Code.gs`, an Apps Script project bound to the data spreadsheet | Deployed as a web app: execute as owner, access Anyone. Every request is checked in code. |
| Data | Google Sheet owned by the Foodlabs account | A log only. Sheets carry a warning-only protection; nobody edits by hand. |
| Sign-in | Google Identity Services, OAuth client in Cloud project `foodlabs-asset-system` (audience Internal) | Only company Google accounts can sign in; only users listed in the Users sheet get in. |

## Security model

- No secrets in this repository. The OAuth client ID and backend URL are public by design.
- Each request carries a Google ID token. The backend checks it with Google (audience, issuer, expiry, verified email), caches the result until expiry, then looks the email up in `Users` and checks the role.
- Roles: Admin, Accounting, Management, Manager, Technician, CountTeam. Admin page: Admin and Accounting. Only an Admin can grant or change the Admin role; the last active Admin cannot remove themselves.
- Text written to the sheet is guarded against formula injection.
- Every create and field change is written to `AuditLog`.

## Data tables (phase 1)

`Users`, `Locations`, `Departments`, `Brands`, `Categories`, `Types`, `Settings`, `AuditLog`. Columns are defined once in `SCHEMA` in `Code.gs`; the admin page builds its forms from that definition, so a new column is added there only. `setup()` adds missing sheets and columns without touching data.

## Operations (phase 3)

- **Maintenance** (`Maintenance` sheet, MR-001…): a manager (own locations) or admin/accounting asks from the asset card. The request goes straight to the company technician (the active user with the Technician role). With no technician, it goes to the users marked "Gets maintenance requests when there is no technician" (area and operations managers), who can record the work or pass it on; with none of those either, admins are told. Open → In progress → Work done (technician: work notes and outcome) → Closed (accounting: cost, supplier, invoice number, invoice PDF or photo; an invoice is required when the cost is above 0). Admin and those backup users can reassign; admin or the requester can cancel while open. The asset is In maintenance while a request is open or in progress and back to Active after. Cost and invoices are visible to finance roles only.
- **Transfers** (`Transfers`, TR-001…): the sender asks; the asset stays at the sending location until someone at the receiving location (or admin) scans it and confirms receipt. Then location, department (if chosen) and brand change; the brand becomes the new location's, or none where it has none, and any cost-centre exception is cleared so depreciation follows the new location. A printable transfer form and custody form come from the asset card.
- **Stock counts** (`Counts`, CNT-001…): pick a location (managers: their own; count team and admin: any). The app loads that location's expected list, so each scan beeps at once; scans are saved in batches and kept in the browser until saved. Finishing reports found, missing, found elsewhere and unknown codes, stamps `LastCountAt` on found assets and tells admin and accounting about gaps. Active assets not scanned become **Missing** (not those in maintenance or under review); a missing asset is active again when scanned in any later count or when its location marks it found. Missing assets cannot be moved or sent to maintenance; the home page lists them. Depreciation is not affected: write-off is accounting's decision. Export to Excel from the report.
- **Notifications** (`Notifications`): in-app bell, refreshed every two minutes. Admin > E-mail alerts (`NotificationTypes`) switches e-mail on per alert; seeded on for a new maintenance request, a reassigned request, an asset waiting for receipt and a count with gaps. Mail goes from the owner account; after deploying, run `enableAutomation` once in the editor: it grants the mail and scheduling permissions, installs the daily job and sends a test e-mail. A failed mail never blocks the action. - **Periodic maintenance**: each asset type can have "Periodic maintenance every (months)". The daily job (`dailyJobs`, about 7 am) opens a Preventive request, by `system`, for every active asset of that type that is due (months after its last preventive request, or after registration), unless one is already open; the technician and the location's managers are told. Preventive requests never take an asset out of service. The asset card shows the next due date.
- **Count reminders**: the daily job reminds a location's managers (admins if it has none) when it has had no finished count for `CountReminderMonths` (3; empty turns reminders off), counted from its last finished count or else its last registration; repeated every 14 days until counted. E-mailed by default (alert CountReminder).
- **Warranty**: accounting or admin records the end date and who gives it from the asset card (Add warranty). `WarrantyAlertDays` (30) before it ends, the daily job alerts accounting, the location's managers and the technician (or the maintenance backups), once per warranty date, in the app and by e-mail (alert WarrantyEnding).
- **Search**: by asset code, name, serial number or model; MR-/TR-/CNT- numbers open the record.

## Accounting (phase 4)

- **Schedule per asset.** Straight line, monthly, down to a salvage value of `SalvageValue` (1 KWD) on every asset. An asset from the old register starts at the cut-over month with its opening accumulated depreciation and remaining months; an old asset with no opening balance is worked out from its purchase date; a new asset starts the month after purchase. An asset missing its cost, useful life or purchase date is listed on the month's page and left out, never guessed.
- **Monthly run** (Depreciation page, accounting and admin). Pick the open month, type the month's sales for each cost centre, check the split and Approve. Cost goes to the asset's cost-centre exception, else its location's cost centre, else its department's rule; whole-company and multi-centre amounts are split by the sales typed in, to the thousandth with the leftover going to the largest share. Approval needs every shared amount to have sales. Months close in order and are then locked (`DeprRuns`, `DeprLines` per asset, `DeprAlloc` per cost centre, `SalesMonthly`). Only an admin can reopen, newest month first.
- **Xero journal.** One summed manual journal per approved month: debit lines per cost centre and expense account with the tracking category, credit lines per accumulated depreciation account, plus the lines of disposals dated in the month. Columns follow Xero's manual journal import (`XeroTrackingName`, `XeroTaxRate` in Settings; dates are written dd/mm/yyyy). Export is refused while an account is missing on a category or in Settings.
- **Remaining life.** Admin only (asset card > Change remaining life), with a reason. It applies from the first month not yet approved; closed months never change.
- **Disposals** (`Disposals`, DSP-001…). A manager of the location asks (reason Sold, Damaged, Lost or Scrapped); accounting approves with the date and the sale price, or rejects with a reason; accounting can also dispose directly from the asset card. The book value, gain or loss are fixed at that moment, the asset becomes Disposed, depreciation stops after the disposal month, and the gain or loss goes to `DisposalGainLossAccount` in the month's journal. The date cannot be before the last approved month.
- **Fully depreciated** assets stay on the register at the salvage value and stop costing; the register report flags them for the dashboard.
- **Reports** (CSV, open in Excel): asset register at a month, opening-balance check against a recalculation from each purchase date, disposals, summary by cost centre, depreciation by asset; the Xero reconciliation is on its own page.

## First-time setup

1. Create the Google Sheet on the owner account; open Extensions > Apps Script; paste `backend/Code.gs`.
2. Run `setup` once and approve the permissions. It stores the OAuth client ID and makes the owner the bootstrap admin.
3. Deploy > New deployment > Web app; execute as Me; access Anyone. Copy the `/exec` URL into `app/config.js` (`backendUrl`).
4. Push. The Pages workflow publishes `app/` and renders the PNG icons.

## Moving to a dedicated account later

Transfer the sheet (with its bound script) to the new owner, redeploy the web app from that account, update `backendUrl`, re-run `setup` if needed. Labels hold only the asset code, so printed labels keep working.

## Tests

- `node test/backend.test.js` runs `Code.gs` against in-memory mocks of the Apps Script services.
- `node test/phase3.test.js` covers maintenance, transfers, counts, notifications and search.
- `node test/phase4.test.js` covers schedules, the sales split, month close, disposals, the journal and the reports.
- `node test/phase5.test.js` and `node test/phase6.test.js` cover the dashboard and assets without a label.
- `python3 test/ui_test.py`, `python3 test/ui_phase3.py` and `python3 test/ui_phase4.py` run the front end in headless Chrome against a local mock backend that executes the real `Code.gs`.

## Phases

1. Foundation: sheet schema, backend, Google sign-in, roles, admin page. Done.
2. Initial count and labels: label stock and printing, count-team registration, matching against the old register. Done.
3. Operations: scan and search, maintenance, transfers, fast stock count, notifications. In-app part done; e-mail and scheduled jobs next.
4. Accounting: depreciation, Xero journals, disposals. Done.
5. Dashboard.
6. Field use (0.5.1 to 0.5.9): speed, label printer, assets without a label, suggested matches, makes, simpler registration, keep-warm trigger, kill switch, Edit asset. Done.

## Dashboard (phase 5)

A separate page, `app/dashboard.html`, for people with the Dashboard access flag (Users table). Seven pages, each fed by one backend action: Overview (`dashOverview`), Depreciation (`dashDepr`), Locations (`dashLocation`), Maintenance (`dashMaintenance`), Stock count (`dashCount`), Transfers (`dashTransfers`), Data quality (`dashQuality`). Numbers are for tangible assets, except the Depreciation page, which also includes intangibles and fit-out. The month shown is the last approved depreciation month (before the first approved month, the opening balance month). Every table has an Export button (CSV, opens in Excel). Tests: `node test/phase5.test.js`, `python3 test/ui_phase5.py`.

## Security review (Dec 2026)

Checked: sign-in (Google ID token: audience, issuer, expiry, verified e-mail; the user must also be in the Users table and Active), a role check on every backend action, Admin-role changes (only Admin can grant or touch Admin), formula injection (text starting with = + - @ is stored as text, and CSV exports neutralise it), no HTML built from data in the front end, file and photo access (only through the asset or request the person can see; type and size limits; at most 6 photos or 4 files per request), write locking, audit log, no secrets in the public repository (the Google client ID and backend URL are public by design; the real settings live in Script Properties).

Fixed in this review: cutover date and salvage value cannot change once a month is approved (cutover is Admin only); photo count limit; CSV formula neutralisation; the two script libraries (QR code, scanner) load with a pinned hash (Subresource Integrity).

Left as is, on purpose: the web app is open to Anyone at the Google level, because access is enforced in code; the sign-in token is kept in sessionStorage for the browser session; no Content-Security-Policy (GitHub Pages cannot send headers and a meta tag is fragile); invalid tokens cost a lookup each, so a flood could use up the daily URL-fetch quota. Account-level: switch on two-step verification for the foodlabs-assets GitHub account and for the Google account that owns the Apps Script project.

## Field use (0.5.1 to 0.5.9)

- Speed: a table is read once per request and cached for 6 hours; sign-in skips a duplicate call.
- Printing: Zebra ZD421t, 50 x 25 mm labels, straight from the app. A handheld scanner acts as a keyboard, so the PC keyboard must be on English.
- Assets without a label (CCTV, sink, exhaust hood, cold room, door or shutter, air curtain, fingerprint device): code `FLX-000NNN`, recorded by Admin or Accounting. Old ones through Matching ("No physical item", "Record without label"); new purchases through "Add without label" (backend `createNoLabel_`).
- Matching stays manual; the detail panel suggests up to 6 counted assets (location 40%, type and name 60%).
- Makes: 33 makes from the old register are seeded once as Approved (`SEED_MAKES`, `seedMakes_`). Admin and Accounting add a make from the registration form (`addMake`); others pick from the list.
- Every drop-down with more than 7 choices is searchable (names that start with the text first, then names that contain it).
- Registration shows all fields at once. At least 1 photo (up to 4) is required, in the app and in `registerAsset_`.
- Keep-warm (0.5.4): `keepWarm` reads all tables on a time trigger (`installWarmTrigger` / `removeWarmTrigger`, run once from the editor). The app also sends an early no-cors GET on the sign-in page and when the tab becomes visible after more than 4 minutes. A bare ping still costs 1.4 to 2 s on Apps Script.
- Kill switch (0.5.5): run `createKillKey` once in the editor; only the SHA-256 hash is stored (`KILL_HASH`) and the key is shown once in the Execution log. `app/kill.html` (unlinked, noindex) posts `kill {key, phrase: DESTROY EVERYTHING}`; no Google sign-in is needed. Five wrong tries lock it for 1 hour. It removes triggers, deletes the photo folder and the spreadsheet (`Drive.Files.remove` when the Drive API advanced service is on, otherwise trash), clears and deletes the sheets and properties, and every later request returns `GONE`. It does not delete the GitHub repository or the Apps Script project. Never send a `kill` request to production for testing.
- Edit asset (0.5.6 to 0.5.9, `updateAsset_`, Admin and Accounting): name, category, type, brand, make, model, serial number, condition, notes, location, department, and added photos (6 in all; no photo delete). Money, dates and status stay in Matching. The category cannot change once a month is approved for an asset with a cost. Each change is audited.
- Old asset before matching (0.5.8): in Add without label choose "Old asset: link it to the old register later". `createNoLabel_` with `Pending` creates an FLX- asset, status Under review, no money, 1 to 6 photos. Matching gives it the line's values and sets it Active. Under review assets are only counted on the dashboard.
- Tests: `python3 test/ui_phase6.py`, `ui_phase7.py`, `ui_phase8.py`.
