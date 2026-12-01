# saasmodels.tech — Module Blueprint

This is the source of truth for how every module behaves. Code must match it.

## 0. Design principles (what makes saasmodels.tech different)

Most suites (Zoho, Odoo, SAP B1, Keka, Freshworks) are separate apps glued together with sync jobs. saasmodels.tech is one database with one ledger.

1. **Connected by default.** A business event updates every module it touches, inside the same transaction path. No exports, no "sync", no duplicate entry. Built-in automations (toggleable per workspace):
   - Deal **won** → draft invoice (CRM → Finance) and a project (CRM → Projects).
   - Invoice **sent** → ledger posting and stock issue for product lines (Finance → Accounting → Inventory).
   - Payment **recorded** → ledger, plus invoice status partial/paid.
   - Purchase order **received** → stock receipt at weighted-average cost, plus an unpaid vendor bill (Inventory → Finance).
   - Payroll **paid** → salary journal (PF/ESI/TDS/PT liabilities) and an expense record (Payroll → Finance).
   - Billable **hours** → one-click invoice (Projects → Finance).
   - Leave **approved** → attendance marked "leave" → payroll loss-of-pay (HRM → Payroll).
2. **One double-entry ledger.** Every money event posts balanced journal lines (Σ debit = Σ credit). Voids create reversing entries; nothing is silently deleted. The P&L, balance sheet and trial balance always reconcile.
3. **Money is exact.** All amounts are stored as integer **minor units** (paise/cents). Tax is computed per line and rounded once.
4. **Transparent compliance.** Payroll shows every statutory calculation (PF, ESI, PT, TDS under the employee's chosen regime; GPSSA, ADPF and GCC pensions in the UAE) line by line, so it can be audited.
5. **Fast everywhere.** ⌘K / Ctrl-K command palette searches every module. Drag-and-drop boards (pipeline, tasks). Inline status changes. CSV export on every list.
6. **Self-service.** Every employee gets "My space": check in/out, leave balance and requests, payslips, tasks, timesheet.
7. **Accountable.** An activity log records who did what, shown on the overview and on records.
8. **Honest insights.** Rule-based signals computed from live data: stuck deals, overdue invoices, stock-out forecast, SLA breaches, expense spikes. No fake "AI" claims.

Conventions: every table has `org_id` and every query filters by it. Every action calls `requireWorkspace({ module })` and validates with zod. Mutations call `logActivity`.

---

## 1. HRM — People
**Data:** departments, employees, onboarding_tasks, holidays, leave_types, leave_requests, attendance.

- **Employee profile** (`/app/hrm/[id]`), with tabs Overview / Job / Compensation / Leave / Attendance / Onboarding:
  - **Personal:** name, email, phone, gender, DOB, address.
  - **Job:** code (EMP-0001), department, designation, manager (org chart), employment type (full-time / part-time / contract / intern), work location, join date, probation end, linked user account.
  - **Compensation:** annual CTC and an auto salary structure preview (Basic 50% of CTC; HRA 40% of Basic, 50% if metro; Special = rest), PF enrolled, metro flag.
  - **Statutory:** PAN, UAN, bank account, IFSC (masked in lists).
  - **Lifecycle:** active → notice → exited (exit date + reason). Creating an employee generates a default onboarding checklist; moving to notice generates an offboarding checklist.
- **Directory:** search, filter by department/status/type, headcount KPIs (active, joiners this month, on notice, attrition 12-month), CSV export.
- **Departments:** CRUD with department head; headcount per department.
- **Org chart:** tree from the manager links.
- **Leave:**
  - **Types** with annual quota, paid/unpaid and colour. Defaults: Casual 12, Sick 12, Earned 15, Unpaid 0.
  - **Balance** = quota − approved days this calendar year.
  - **Days** counted as working days only (skip Sat/Sun and holidays); half-day = 0.5.
  - **Validation:** blocks overlap with existing pending/approved leave and blocks exceeding balance for paid types.
  - **Approvals:** approve / reject / cancel. Approving marks attendance rows as `leave`; cancelling an approved leave removes them.
  - **Leave calendar:** who's out this week / month.
- **Attendance:**
  - Daily register: present, absent, half-day, leave, holiday, WFH, with check-in / check-out times.
  - Monthly grid (employees × days) with a summary of present / absent / leave / LOP days.
  - Bulk "mark all present" for a date.
  - Self check-in / check-out from My space.
- **Holidays:** yearly calendar CRUD.
- **My space** (`/app/me`, every role):
  - my profile, check in/out today, my leave balances and requests (apply / cancel), my attendance this month, my payslips.
  - Requires the user to be linked to an employee record (matched by email automatically, or set by HR).

### HRM completion — shifts, biometrics, surveys, OKRs
**Data:** shifts, shift_assignments, attendance_devices, attendance_punches, surveys, survey_questions, survey_responses, survey_answers, survey_participation, objectives, key_results, key_result_checkins (+ `employees.biometric_id`, `employees.default_shift_id`, and shift/variance columns on `attendance`).

- **Shifts & rosters** (`/app/hrm/shifts`, `/app/hrm/shifts/roster`; HRM tab *Shifts*):
  - A shift has a name, start/end time, break minutes, grace minutes and colour. An end earlier than the start makes it **overnight** (ends next day).
  - The **weekly roster** is an employees × days grid (Monday-start). Cells are a shift, *Day off*, or blank (= the employee's default shift on working days, nothing on weekends). **Save** stores drafts; **Publish** makes the week live; **Copy last week** replaces the week with last week's entries (as drafts). Only published entries affect attendance.
  - Employees see their published roster (this + next week) in My space. A default shift and a **biometric ID** are set on the employee's Job tab.
  - **Shift awareness:** every attendance write (manual register, self check-in/out, regularisation, biometric fold) stores the shift in force and `late`, `early`, `overtime` and `worked` minutes. Once check-in passes *start + grace*, the full lateness counts; leaving more than *grace* before the end is early leave; overtime starts 15 minutes past the end; worked = span − break. Overnight shifts work across midnight (a 22:00 shift checked in at 00:30 is 150 min late). Publishing a roster or editing a shift recalculates affected records.
  - **Attendance → Report** (`view=report`): per-employee present/absent/leave, late, early-leave, overtime and worked hours for a date range and department, with CSV export (`/api/attendance/report?from=&to=&department=`).
- **Biometric sync** (Attendance → *Biometric*):
  - Register a device (name + serial number). An API key is generated and shown once (stored as a SHA-256 hash; regenerate any time).
  - **ZKTeco / eSSL ADMS ("push SDK")** endpoints, outside the auth proxy: `GET|POST /iclock/cdata` and `GET /iclock/getrequest` (also `/iclock/devicecmd`, and `.aspx` aliases). The device is identified by its serial number (`SN`); unknown or disabled serials get a plain-text 404. `GET cdata` answers with the option block (`GET OPTION FROM: <SN>`, `ATTLOGStamp`, `Realtime=1`, …); `POST cdata?table=ATTLOG` parses tab-separated `PIN  YYYY-MM-DD HH:MM:SS  status  verify …` lines and replies `OK:<n>`; `getrequest` replies `OK`.
  - **Generic JSON API:** `POST /api/attendance/punches` with `Authorization: Bearer <device API key>` and `{ "punches": [{ "pin", "timestamp", "status"? }] }`. Timestamps with an offset/`Z` are converted to the workspace timezone; bare times are workspace local time.
  - **CSV import** on the Biometric view (`pin,timestamp` or `pin,date,time`).
  - Punches are stored raw and de-duplicated per device + PIN + time; PINs without a matching employee are kept and linked when a biometric ID is assigned. Punches fold into daily attendance: first punch = check-in, last = check-out (a second scan within 2 minutes is a double-tap); early-morning punches after an overnight shift belong to that shift. Existing leave rows are never overwritten.
  - The device list shows last-seen time/online status and recent punches. Device setup on a ZKTeco/eSSL terminal: *Menu → Comm. → Cloud Server Setting* → server address = your host name, port = 443 (or 80), HTTPS on only if the firmware supports it.
  - ADMS has no authentication besides the serial number, so treat serials as semi-secret; use the JSON API (secret key) where possible.
- **Surveys** (`/app/hrm/surveys`; employees answer at `/app/me/surveys/[id]`):
  - Types **pulse**, **eNPS** and **custom**; questions are rating 1–5, eNPS 0–10, single choice or free text (one per line in the editor; blank uses the standard pulse / eNPS questions). Audience is everyone or selected departments; open/close dates; draft → open → closed.
  - **Publish** emails every addressed employee individually (via `sendEmail`, once per survey). Employees see open surveys in My space.
  - **Results:** response rate, per-question aggregates (rating distribution, choice counts, comments), eNPS (promoters 9–10 − detractors 0–6), and department splits.
  - **Anonymity:** anonymous responses carry no employee id; who took part is kept separately (one answer per person) and cannot be joined to answers. Anonymous results stay hidden until **3** responses; department splits show only groups of 3+ (smaller teams merge into "Other"); comments are listed alphabetically without names or times.
- **Goals & OKRs** (`/app/hrm/goals`, plan feature *performance*):
  - Objectives at **company / department / individual** level, aligned to a higher-level parent, per cycle (`2026-H2`, `2026-Q4`, …). Key results have unit, start, target, current, owner, due date and a status (on track / at risk / off track).
  - Progress = (current − start) / (target − start), clamped 0–100 (decreasing targets work). Objective progress = average of its key results, or of the objectives aligned beneath it when it has none.
  - **Check-ins** record a new value, status and note (history kept). HR manages everything; employees check in on key results they own and create their own individual objectives.
  - An employee's OKRs appear on their **performance review** page and in **My space**.

## 2. Payroll
**Data:** payroll_runs, payslips (+ employees, attendance, leave from HRM).

**Monthly run flow:** **draft** → **approved** (locked) → **paid**.

1. **Create run for a period (YYYY-MM).** Working days = calendar days of the month; salaried staff are paid for all calendar days minus LOP.
   - Includes employees active at any point in the month: joined ≤ month end, and not exited before month start.
   - Pro-rated for mid-month joiners and exits.
2. **LOP days** = absent days + unpaid-leave days + half-days × 0.5, taken from attendance and approved unpaid leave.
   - Paid days = days in month − LOP − days before joining − days after exit.
3. **Earnings** (monthly, from CTC/12, pro-rated by paid days / days in month): Basic, HRA, Special, plus adjustments (bonus, other earnings).
4. **Deductions (India):**
   - **PF:** employee 12% of Basic, capped at a ₹15,000 basic wage (max ₹1,800); employer the same. Only if PF enrolled.
   - **ESI:** if monthly gross ≤ ₹21,000, employee 0.75% and employer 3.25% of gross.
   - **Professional Tax:** ₹200 if gross > ₹15,000, otherwise ₹0.
   - **TDS (s.192), new or old regime, per employee per financial year** (`payroll-tax-in.ts`; FY 2025-26 and FY 2026-27 are configured — add a year by extending `TAX_YEARS`):
     - Each month: projected annual tax (earlier payslips of the FY + this month + the recurring salary for the months left) minus TDS already deducted, divided by the months left. A mid-year change in declarations or pay re-spreads the balance and March settles the exact annual tax. One-off bonuses are taxed once, not projected. If payroll started mid-year, the missing earlier months are assumed at the steady rate (no opening balances are modelled).
     - **New regime (default):** slabs 0–4L 0%, 4–8L 5%, 8–12L 10%, 12–16L 15%, 16–20L 20%, 20–24L 25%, >24L 30%; standard deduction ₹75,000; s.87A rebate up to ₹60,000 for taxable income ≤ ₹12L, with marginal relief just above; only employer NPS 80CCD(2) (14% of basic) is allowed besides the standard deduction.
     - **Old regime:** slabs 0–2.5L 0%, 2.5–5L 5%, 5–10L 20%, >10L 30% (senior 3L and super-senior 5L exemption limits from the date of birth); standard deduction ₹50,000; s.87A rebate ₹12,500 for taxable income ≤ ₹5L (no marginal relief); professional tax; HRA exemption (least of HRA received, rent − 10% of basic, 50%/40% of basic — 50% cities are the four metros, plus Bengaluru, Hyderabad, Pune and Ahmedabad from FY 2026-27); LTA; home-loan interest 24(b) up to ₹2L; Chapter VI-A: 80C ₹1.5L (own PF counts), 80CCD(1B) ₹50k, 80CCD(2) 10% of basic, 80D (₹25k/₹50k self and parents, senior limits), 80E, 80G.
     - Both regimes: surcharge 10/15/25% (37% above ₹5Cr, old regime only) with marginal relief, 4% cess, tax rounded to ₹10 (ss.288A/288B). Estimates for review, not tax advice.
   - **Other deductions:** manual adjustment.
   - **Investment declarations (India):** Payroll → Declarations. Employees (and HR/finance for anyone) choose the regime and declare 80C, NPS, 80D, rent/HRA, home-loan interest, 80E, 80G and LTA for a financial year. Status moves *declared → proof submitted → verified by HR*. TDS uses declared amounts until the proof deadline and HR-verified amounts afterwards (window dates per FY are editable). Employees reach their own form from their payslip page or `/app/payroll/declarations`. Regimes can also be set per employee under Payroll → Employee settings.
   - **UAE pension schemes** (`payroll-pension-ae.ts`; set per employee under Employee settings, suggested from nationality and work emirate):
     - **GPSSA** (UAE nationals outside Abu Dhabi): 11% employee, 12.5% employer (15% from AED 20,000), bounded AED 3,000–70,000.
     - **ADPF** (UAE nationals in Abu Dhabi): 15% employer; 11% employee for members from 31 Oct 2023 (cap AED 100,000), 5% for earlier members (cap AED 150,000).
     - **GCC nationals** (unified extension, home-country rates; the UAE employer pays at most what it pays for a UAE national and the employee pays the rest): Saudi GOSI 9% + 9% on basic + housing (cap SAR 45,000); Kuwait PIFSS 11% employer, 7.5% (+2.5% on the first KWD 1,500) employee, cap KWD 2,750; Bahrain SIO 7% employee, employer 15% (2026) → 16% (2027) → 17% (2028); cap BHD 4,000; Oman SPF 7.5% + 11% (cap OMR 3,000); Qatar GRSIA 7% + 14% on basic + housing (housing up to QAR 6,000, cap QAR 100,000). GCC nationals accrue no UAE gratuity.
     - Pension lines post through the shared `pension_payable` / `employer_contrib` accounts; **Pension report** (`/app/payroll/pension-report`, CSV at `/api/payroll/pension-report`) lists contributions per scheme for each month.
5. **Review screen:** edit bonus / other earnings / other deductions per payslip while in draft, with live recalculation. Totals: gross, deductions, net, employer cost.
6. **Approve** locks it; **Mark paid** posts the salary journal and creates an expense record (category Salaries, source payroll). A paid run cannot be edited or deleted. Delete is allowed only for drafts.
7. **Payslip page:** printable, with earnings / deductions breakdown, employer contributions, paid / LOP days and net in words. Visible to payroll roles and to the employee themselves.
8. **Statutory summary per run:** PF (employee + employer), ESI, PT and TDS totals for challans. CSV export of the bank-transfer list.
9. **Form 16 / Form 130 (India):** Payroll → Form 16 builds a printable Part A summary (quarter-wise TDS, employer TAN/PAN, employee PAN) and Part B (gross salary, section 10 exemptions, standard deduction, Chapter VI-A, taxable income, tax, rebate, surcharge, cess, TDS deducted) per employee and FY from paid runs, with a bulk view that prints one certificate per page. It is a reference copy: the official Part A comes only from TRACES. From FY 2026-27 the form is titled Form 130 (Income-tax Act 2025).

## 3. CRM
**Data:** companies, contacts, deals, crm_activities, quotes, quote_lines, quote_signature_requests, quote_signatures.

- **Companies (accounts):** industry, website, phone, GSTIN, billing address / city / state / country, owner.
  - Company page shows contacts, deals, activities, invoices (from Finance) and tickets (from Helpdesk): a full 360° view.
- **Contacts:** title, email, phone, company, owner, lifecycle (lead → prospect → customer → churned), source (website / referral / outbound / event / partner / other).
- **Pipeline:**
  - Stages and their default probabilities: lead 10%, qualified 25%, proposal 50%, negotiation 75%, won 100%, lost 0%.
  - **Drag-and-drop board** with a per-column count and total.
  - Deal fields: value, company, contact, owner, source, expected close, probability.
  - `stage_changed_at` records when the deal entered its current stage.
  - **Won:** sets `closed_at` and runs the automations (draft invoice + project, contact → customer).
  - **Lost:** requires a lost reason.
- **Deal page:** details, stage history (from the activity log), activities timeline (note / call / meeting / email / task with due date and done), linked invoice and project.
- **Follow-ups:** "My tasks" list of open activities with due dates, with overdue ones highlighted.
- **Forecast:** weighted pipeline (value × probability) by expected-close month for the next 6 months; win rate; average deal size; sales cycle (created → won, in days); lost reasons breakdown.
- **Lead score (0–100), rule-based:**
  - +20 has email, +10 has phone, +10 linked company.
  - +up to 30 by deal value percentile.
  - +20 activity in the last 14 days.
  - −20 if stuck in its stage for more than 21 days.
- **Quotes with e-signature (`/q/[token]`):**
  - **Send for signature** on a draft or sent quote mints a secret link (older links are revoked), emails it to the customer and moves the quote to *sent*; if email is unavailable the link is shown to copy.
  - The customer sees the quote (lines, tax via the country pack, totals, terms) and either **accepts** (types their full name, draws a signature, ticks the e-sign consent) or **declines** with a reason. Expired quotes, revoked links and quotes revised back to draft cannot be signed.
  - The decision is stored with signer name and email, the drawn signature (compact SVG path, size-limited), timestamp, IP, user agent and a SHA-256 of the quote content. Quote status becomes *accepted* / *declined*, the activity log records it and the deal / company / contact owner (else the workspace owner) is emailed.
  - The quote page and its print view show the signature block with the audit trail (sent, opened, signed, IP, device, document hash). Links can be revoked at any time.

## 4. Finance & Accounting
**Data:** accounts (chart), journal_entries, journal_lines, invoices, invoice_lines, payments, expenses, vendors, fx_rates, fx_revaluations, einvoice_settings, consolidation_groups, consolidation_eliminations.

- **Chart of accounts:** seeded per workspace (Bank, AR, Inventory, GST Input, AP, GST Payable, PF/ESI payable, TDS payable, PT payable, Equity, Sales, Other income, COGS, Salaries, Employer contributions, and expense categories). Custom accounts can be added.
- **Invoices:**
  - **Header:** customer (pick a CRM company or type a name), email, billing address, GSTIN, place of supply, issue / due date, notes.
  - **Lines:** product (optional, from Inventory, which pre-fills price and tax), description, quantity, unit price and GST rate (0 / 5 / 12 / 18 / 28%). Line amount and tax are computed per line.
  - **GST split:** shown as CGST + SGST when the place of supply = workspace state, else IGST.
  - **Numbering** auto INV-1001… per workspace.
  - **Statuses:** draft → sent → partial → paid; void.
    - **Send** posts the ledger (Dr AR / Cr Sales / Cr GST payable) and issues stock for product lines (Dr COGS / Cr Inventory at average cost).
    - **Record payment** (date, amount ≤ balance, method UPI / bank transfer / card / cash / cheque, reference) posts Dr Bank / Cr AR.
    - **Void** is allowed only with no payments; it reverses both the ledger and the stock.
  - **Printable invoice page** (tax invoice layout, amount in words).
  - **List:** filters by status, an overdue flag and a days-overdue column.
- **Expenses / bills:**
  - Fields: vendor, category, amount, GST input, payment method, reference, date, and status paid/unpaid with a due date.
  - **Paid** posts Dr Expense, Dr GST Input, Cr Bank. **Unpaid** posts Cr AP instead; "Pay bill" later posts Dr AP / Cr Bank.
  - Bills come from purchase orders and payroll automatically.
- **Vendors:** shared with Inventory.
- **Reports** (date range; the default is the current fiscal year, April–March):
  - **Profit & Loss** from the ledger: income − COGS = gross profit; − expenses = net profit; monthly columns.
  - **Balance sheet:** assets = liabilities + equity + retained earnings.
  - **Trial balance.**
  - **Receivables aging:** current, 1–30, 31–60, 61–90, 90+ by customer.
  - **GST summary:** output tax − input credit = net payable, by month.
  - **Cash flow:** bank account movement.
  - **Payables aging** (unpaid bills by due date) and **FX gain / loss** (realized FX by settlement, plus unrealized from revaluations).
- **Manual journal entry** (balanced lines) for adjustments.
- **Multi-currency** (`src/lib/fx.ts`, `fx-data.ts`; Finance → Currencies):
  - The workspace currency (`org.currency`) is the base/functional currency. Invoices, credit notes, bills/expenses and payments can be in USD, EUR, GBP, AED, INR, SAR, QAR, OMR, KWD, BHD, SGD, AUD, CAD or JPY. Minor units follow ISO 4217 (JPY 0, KWD/BHD/OMR 3, rest 2).
  - Each foreign document stores its currency and an exchange rate (1 unit of document currency = rate units of base), entered by the user and pre-filled with the last rate used for that currency (`fx_rates`). Base documents are stored with no currency and rate 1.
  - Document amounts stay in the document currency; the ledger always posts in base, converting subtotal and tax once at the document rate so journals balance. Base amounts are kept on the document (`base_*` columns) for reports.
  - Payments and bill payments carry their own rate. AR/AP is cleared at the carrying (booked) amount and the difference to the cash moved posts to **Realized FX gain / loss** (accounts `4950` / `6950`). The last payment or credit note on an invoice clears any base rounding so a settled invoice leaves exactly zero on AR.
  - **Period-end revaluation** values open foreign receivables/payables at closing rates entered per currency, posts unrealized FX (`4960` / `6960`) on the chosen date and auto-reverses it the next day, so later settlements still clear the original carrying amount. It can be undone.
  - Invoice view/print shows the document currency (with the base total and rate); customer statements show the document amount per row with base balances and per-currency closing balances; receivables/payables aging shows document currency per line and base totals; GST/VAT returns and every ledger report use base amounts. Customers and vendors can have a default currency.
- **Group consolidation** (Finance → Group, `src/lib/consolidation.ts`): for a user who is owner/admin in two or more workspaces (other workspaces are never included). Pick workspaces, a presentation currency and a period; P&L is translated at an entered average rate, balance sheet at an entered closing rate (equity and opening retained earnings at an optional historical rate), and the difference is a *Currency translation reserve* line. Per-entity columns, a manual intercompany **Eliminations** column (balanced entries, per period) and the consolidated total, for P&L, balance sheet and trial balance, with CSV export.
- **E-invoicing exports** (Finance → E-invoicing; export and storage only, no live submission):
  - **India (NIC IRP, schema 1.1):** JSON per invoice or in bulk for a date range (B2B, SEZ and export supply types) with validation of GSTIN, state codes, PIN, HSN/SAC and rates. After uploading to the IRP, the IRN, Ack No., Ack date and signed QR are stored on the invoice (cross-checked against the QR contents) and the QR prints on the invoice. HSN/SAC is entered per invoice line.
  - **UAE (PINT AE):** UBL 2.1 XML per invoice (`urn:peppol:pint:billing-1@ae-1`) with validation of TRN, seller/buyer data, emirate codes and AED amounts; the ASP reference is stored on the invoice. Direct submission needs GSP/ASP credentials, which are not configured.
  - Seller details the workspace record lacks (legal name, address, PIN, legal registration, IBAN) are kept per workspace in `einvoice_settings`.

## 5. Inventory & Purchasing
**Data:** warehouses, products, stock_levels, stock_movements, vendors, purchase_orders, purchase_order_lines.

- **Products:**
  - SKU (unique), barcode, category, unit (pcs / box / kg / l / m), cost price (weighted average, read-only after the first receipt), selling price, GST rate, reorder level, reorder quantity, preferred vendor, track-stock flag, active.
  - Product page: stock by warehouse, movement ledger, POs, and margin %.
- **Warehouses:** multi-location, with one default. Created per workspace as "Main warehouse".
- **Stock operations:**
  - Every operation writes a signed stock movement: receive / issue / adjust / **transfer between warehouses**.
  - Negative stock is allowed but flagged red.
  - Stock movement types: opening, receipt, issue, sale, sale_return, transfer_in, transfer_out, adjustment, production_in, production_out.
- **Valuation:** weighted-average cost recalculated on every receipt:
  - new cost = (on-hand × cost + received × unit cost) / (on-hand + received).
  - Inventory value = Σ qty × cost.
- **Purchase orders:**
  - PO-0001 numbering; vendor, destination warehouse, lines (product, quantity, unit cost, GST), expected date.
  - Statuses: draft → ordered → received (or cancelled).
  - **Receive** adds stock and updates the average cost, then creates an unpaid bill (Dr Inventory / Dr GST Input / Cr AP).
  - Printable PO.
- **Reorder planner:** products at or below their reorder level, grouped by preferred vendor, with suggested quantity = reorder qty. One click creates a draft PO per vendor.
- **Stock-out forecast:** average daily issue over the last 30 days → days of cover; flag items with < 14 days.
- **Vendors (suppliers):** contact details, GSTIN, POs and bills, plus the supplier portal link (below).

### Batches, lots & serial numbers
**Data:** stock_batches, batch_stock, stock_serials, stock_allocations (plus `products.tracking_mode` / `shelf_life_days`).

- **Tracking mode per product:** none (default, behaves exactly as before), batch (lot with manufacturing + expiry dates) or serial (one unit per serial number, unique per product within the workspace).
- **Stock is held per batch / serial per warehouse.** Receipts capture the details: PO receiving panel (batch no./dates or serial list per line), opening stock on a new product, positive adjustments, and production output. Missing batch numbers are generated (e.g. `PO-0004`, `ADJ-20261201`); serials are required on manual entry and generated otherwise.
- **Allocation lives in `moveStock()`**, so invoices, stock counts, transfers and production get it with no caller changes:
  - batches go **first-expiry-first-out** (no expiry last, then oldest receipt); sales prefer non-expired lots and fall back to expired ones only when nothing else is left;
  - serials go oldest-received first;
  - manual issues / adjustments / transfers can pick one batch or list serial numbers; picks must be in stock in that warehouse and cover the quantity exactly;
  - transfers carry the same batches / serials to the destination; sale returns and invoice voids return to the batch / serial they were sold from;
  - anything the tracked stock cannot cover stays unallocated (negative stock remains allowed, as for untracked products).
- **Traceability:** every movement stores its allocations. `Batches & serials` lists lots and units; each batch / serial page shows where it came from (PO, production order, adjustment…) and everywhere it went.
- **Expiry alerts:** the overview lists batches with stock that expire within 30 / 60 / 90 days or have already expired.
- Switching an existing product to tracking adopts current stock (one `LEGACY` batch per warehouse, or generated serials).

### Barcodes & labels
- **Scan inputs** (keyboard-wedge scanners type the code then Enter): product search (exact barcode / SKU opens the product), stock counts (each scan adds 1 to the item's counted quantity) and PO receiving (jumps to the item's batch / serial fields).
- **Labels** (`Labels` tab): Code 128 SVG generated by `src/lib/barcode.ts` (code sets B and C, mod-103 check) with name, SKU, price and batch / expiry (or serial) — printable sheet, one label set per batch optionally.

### Manufacturing
**Data:** boms, bom_lines, production_orders, production_order_lines. Logic in `src/lib/manufacturing.ts` (pure maths in `inventory-bom.ts`).

- **Bill of materials:** finished product, output quantity, component lines (quantity per run, scrap %), optional labour and overhead per finished unit. A component that is itself manufactured makes the BOM multi-level; cycles are rejected. The BOM page shows the exploded structure and the rolled-up standard cost.
- **Production orders** (`MO-0001`): draft → released → completed (or cancelled). Release freezes the component requirements. The order page shows availability with shortages (and raw materials if sub-assemblies were built too).
- **Completion** is refused while components are short; otherwise it receives the finished good (batch / serial details optional, expiry defaults from shelf life), then consumes the components via `moveStock` (`production_out`, with FEFO), at their current average cost. The finished good is received (`production_in`) at actual component cost + labour + overhead and re-averages its cost.
- **Ledger:** labour and overhead absorbed post `Dr Inventory / Cr Manufacturing overhead absorbed` (an expense-type account created on first use, system key `mfg_overhead_absorbed`), keeping the inventory account equal to stock value. Components and finished goods net out inside Inventory.
- Production history and cost breakdown (material / labour / overhead / unit cost) per order; each product page lists its production orders.

### Supplier (vendor) portal
**Data:** `vendors.portal_token`, purchase-order vendor-response columns, po_shipments, vendor_portal_events.

- Each vendor can have a **secret link** (`/vendor/[token]`, public, not matched by the auth proxy). The token is 192 random bits, can be regenerated (the old link dies immediately) or disabled, and can be emailed to the vendor from the vendor page.
- The vendor sees **only its own non-draft purchase orders in that workspace**: it can acknowledge an order, confirm / adjust the delivery date, add notes, and mark items shipped with carrier and tracking number (per-line quantities, never above what was ordered).
- The PO page shows the acknowledgement, the vendor's date (with a one-click "use as expected date"), notes, shipments and an activity trail.
- Input is validated and length-limited; invalid-token lookups and actions are rate-limited per IP / vendor.

## 6. Projects
**Data:** projects, milestones, tasks, task_comments, time_entries.

- **Projects:**
  - Code (PRJ-001), client (CRM company), description, owner, colour, start / due dates.
  - Status: planning / active / on hold / done / cancelled.
  - Billing: fixed fee (budget) / hourly (rate) / non-billable.
- **Board:** drag-and-drop columns backlog / to do / in progress / review / done.
  - Task cards show priority, assignee avatar, due date (red if overdue) and estimate.
- **List view:** sortable table. **Timeline (Gantt):** tasks and milestones drawn on a date grid from start / due dates.
- **Task detail:** description, comments thread, assignee (employee), priority, estimate hours, logged hours, start / due dates, milestone.
- **Milestones** with due date and done state; progress = done tasks / total.
- **Timesheets:**
  - Log hours (project, task, employee, date, hours, description, billable).
  - Weekly timesheet view per person.
  - Logging is available from My space too.
- **Profitability:**
  - Cost = Σ hours × employee hourly cost (annual CTC / 2,080 hrs).
  - Revenue = fixed budget, or billable hours × rate.
  - Margin and budget burn %.
- **Bill time:** unbilled billable hours → draft invoice (grouped by task) via automation; entries are marked invoiced.

## 7. Helpdesk
**Data:** tickets, ticket_messages, sla_policies, canned_responses, kb_articles, helpdesk_channels, whatsapp_connections.

- **Tickets:**
  - TCK-1001 numbering; subject, requester name / email (auto-linked to a CRM contact / company by email).
  - Channel (email / phone / chat / WhatsApp / web / portal), category, priority, assignee (workspace member).
  - Status: open → pending (waiting on customer) → on hold → resolved → closed.
- **Conversation:** public replies and internal notes (yellow), with **canned responses** to insert. The first agent public reply sets `first_responded_at`.
- **SLA policies** per priority:
  - Defaults: urgent 1h response / 4h resolve; high 4h / 24h; medium 8h / 48h; low 24h / 120h.
  - Due timestamps are set at creation and recomputed if the priority changes.
  - Badges: on track / at risk (< 25% time left) / breached.
  - Compliance % on the dashboard.
- **Views:** all, unassigned, mine, overdue SLA, and by status; sort by SLA due.
- **Customer portal** (public, `/support/[workspace-slug]`):
  - Search published knowledge-base articles, read an article, submit a ticket.
  - Each ticket gets a private link (`/support/[slug]/ticket/[token]`) where the requester sees the thread, replies, and rates **CSAT** 1–5 after resolution.
- **Knowledge base:** articles with category, body, published flag and view count.
- **Metrics:** open by priority, avg first response time, avg resolution time, SLA compliance, CSAT average.
- **Omnichannel inbox** (all channels create ordinary tickets with a channel icon; filter by channel on the Tickets tab):
  - **Email:** each workspace has `<slug>@INBOUND_EMAIL_DOMAIN`. Resend Receiving posts `email.received` to `/api/inbound/email` (svix-signed with `RESEND_INBOUND_WEBHOOK_SECRET`); the body is fetched from the Resend API. New mail opens a ticket (CRM contact matched or created by email). Replies join the ticket by the `[#TCK-1001]` subject token or by In-Reply-To/References, only when the sender is the ticket's requester and passes DMARC. Auto-replies are ignored. Agent public replies on email tickets are emailed with the token in the subject and Reply-To set to the inbound address. Customers can also forward their own support@ mailbox to the inbound address.
  - **WhatsApp (Meta Cloud API):** per-workspace phone number ID, access token, app secret (encrypted) and a generated verify token on Integrations → WhatsApp. `/api/inbound/whatsapp` answers the verify handshake and accepts `X-Hub-Signature-256`-signed events, routed by `phone_number_id`. Text, button and media messages create or thread tickets by phone (contact matched or created by phone). Agent replies go through the Graph API only within 24 hours of the customer's last message; otherwise the composer shows a clear error. Delivery receipts update message status.
  - **Live chat:** Helpdesk → Settings shows the snippet `<script src="…/chat.js" data-workspace="slug" async>`. The script shows a bubble (only when chat is turned on) that opens `/chat/[slug]`; visitors give name and email, messages create a `chat` ticket and the widget polls `/api/chat/[slug]/messages` every few seconds. Public inputs are validated, size-limited and rate-limited per IP and workspace.

## 8. Analytics
Live cross-module dashboard with a date range (this month / last 3 months / fiscal year):
- **Finance:** revenue, expenses, net profit, cash balance, receivables, GST payable; monthly revenue vs expense chart.
- **Sales:** pipeline by stage, weighted forecast, win rate, avg cycle.
- **People:** headcount trend (12 months), joiners / exits, attrition %, leave utilisation, payroll cost trend.
- **Operations:** inventory value, low stock, stock-out risk.
- **Projects:** active projects, overdue tasks, utilisation (billable hours / logged hours), margin by project.
- **Support:** open tickets, SLA compliance, CSAT.
- **Insights feed** (rule-based, each linking to the record):
  - Deals stuck > 21 days; invoices overdue > 30 days.
  - Expenses this month > 25% above the 3-month average.
  - Products with < 14 days of cover; SLA breaches today.
  - Projects over 90% budget burn; employees with probation ending in 14 days.
- **Scheduled reports** (`/app/analytics/reports`): each user can subscribe to an email digest (daily, weekly on a chosen weekday, or monthly on day 1–28) of KPIs and top insights for the modules their role and plan allow, with a **Send me a test now** button. The existing daily cron (`/api/cron/webhooks`) sends whatever is due (a missed day is caught up, nothing fires the day a subscription is created), skipping locked workspaces and members who left.

## Cross-cutting
- **⌘K command palette:** searches employees, companies, contacts, deals, invoices, products, projects, tasks and tickets (respecting role access), plus quick actions.
- **Activity log:** module, entity, action, summary, actor and time. Shown as the overview feed and on records.
- **Automation settings** (`/app/settings/automations`): toggle each built-in automation.
- **CSV export:** `/api/export/[entity]`, role-checked.
- **Print:** invoice, payslip and PO pages hide app chrome when printed.
- **Defaults per workspace:** chart of accounts, main warehouse, leave types, SLA policies, workspace slug.
