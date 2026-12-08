# PQ ATTENDANCE

GPS-geofenced employee attendance system for **M. Suresh Jewellery Pvt. Ltd.**, SEEPZ, Andheri East, Mumbai 400096.

Employees punch in and out from their phone browser only when they are within **100 m** of the office (19.1232245, 72.8764886). The database server checks the location, GPS accuracy, reading age and time. Administrators manage employees, correct attendance with a mandatory reason (every change is audited), review GPS logs and export monthly Excel reports.

**Stack:** React 19 + Vite 8 · Tailwind CSS 4 · Supabase (Auth + PostgreSQL + RLS) · Vercel (static hosting + serverless `/api`)

---

## Contents

1. [Features](#1-features)
2. [Architecture & security model](#2-architecture--security-model)
3. [Project structure](#3-project-structure)
4. [Database design](#4-database-design)
5. [Setup: Supabase](#5-setup-supabase)
6. [Setup: local development](#6-setup-local-development)
7. [Deploy to Vercel](#7-deploy-to-vercel)
8. [Using the system](#8-using-the-system)
9. [GPS geofencing: how it works and its limits](#9-gps-geofencing-how-it-works-and-its-limits)
10. [Tests](#10-tests)
11. [Troubleshooting](#11-troubleshooting)
12. [One Employee = One Registered Device](#12-one-employee--one-registered-device)
13. [Task Management & Time Tracking](#13-task-management--time-tracking)
14. [Multi-office desktop attendance](#14-multi-office-desktop-attendance)

---

## 1. Features

**Employee portal** (`/login`, sign in with Employee ID + password)
- Name, Employee ID, live IST date and clock (synchronised with the server)
- One-tap **Punch In** / **Punch Out** with server-side GPS verification
- Live GPS status: permission state, distance from office, accuracy, and a geofence radar
- Today's punch-in and punch-out times and a live working-hours counter
- Monthly summary (present / absent / late days, total hours)
- Attendance history by month, plus a log of the employee's own punch attempts

**Admin console** (`/admin/login`, sign in with email + password)
- Live dashboard: present, working now, late, not punched in, completed; updates in realtime
- Employees: add, edit, activate/deactivate, reset password (signs the employee out everywhere)
- Attendance: filter by day, month or date range, search by Employee ID or name, add missed punches, correct or delete records. A reason is mandatory and every change is audited.
- Monthly reports per employee: present, absent and late days, missing punch-outs, total hours, average punch-in/out times, attendance %
- **Excel export**: monthly report (Summary + Daily Details sheets), filtered attendance records, and GPS punch attempts
- Location logs: every punch attempt with coordinates, accuracy, distance, server time, IP, device and spoofing flags
- Immutable audit log of all admin changes
- Settings: office coordinates (including "use my current location"), radius, GPS accuracy threshold, maximum reading age, office hours, late grace period, weekly offs and holidays

---

## 2. Architecture & security model

```
 Browser (React SPA)                Vercel                         Supabase
 ───────────────────                ──────                         ────────
 Employee / Admin UI ──anon key──►  static files  ──────────────►  Auth (JWT)
        │                                                          PostgreSQL + RLS
        ├── supabase.rpc('record_punch', raw GPS) ───────────────► record_punch()  ◄─ geofence,
        │                                                          (SECURITY DEFINER)   accuracy,
        ├── supabase.rpc('admin_save_attendance', …, reason) ────► audited corrections  freshness,
        │                                                                               server time
        └── fetch('/api/admin/*', Bearer JWT) ──► /api functions ──service-role key──► Auth Admin API
                                                  (verify admin)                       employees table
```

| Rule | How it is enforced |
|---|---|
| Never trust frontend coordinates alone | The browser sends only raw readings (lat, lng, accuracy, capture time). `record_punch()` in PostgreSQL computes the distance itself (haversine), checks accuracy against the configured threshold, rejects stale or replayed readings, and rate-limits attempts. |
| Server time only | `punch_in_at` / `punch_out_at` = `now()` in the database. The attendance date = `now()` in **Asia/Kolkata**. |
| One punch in and one punch out per day; punch out only after punch in | Checked in `record_punch()` under an advisory lock, plus `UNIQUE (employee_id, attendance_date)` and `CHECK` constraints. |
| Employees see only their own data | Row Level Security on every table. |
| Nobody writes attendance directly | `INSERT`/`UPDATE`/`DELETE` on `attendance` are revoked for API roles. Writes happen only through `record_punch()`, `admin_save_attendance()` and `admin_delete_attendance()`. |
| Admin changes are audited | A trigger writes every attendance, settings and holiday change to `attendance_audit_logs`, with the admin's name and the mandatory reason. Employee account changes are logged by the API. Audit rows cannot be updated or deleted. |
| Service-role key never reaches the browser | Only Vercel functions read `SUPABASE_SERVICE_ROLE_KEY`. The app refuses to start if a secret key is placed in a `VITE_*` variable. |
| Every attempt logged | `attendance_location_logs` stores coordinates, accuracy, distance, device and server time, result code, IP, user agent and spoofing flags for accepted **and** rejected attempts. |
| HTTPS | Vercel serves HTTPS only. `vercel.json` adds HSTS, CSP, X-Frame-Options, a Permissions-Policy allowing geolocation only for this site, and more. |

---

## 3. Project structure

```
PQ ATTENDANCE/
├── api/                              Vercel serverless functions (server-only)
│   ├── _lib/                         private helpers (not routable)
│   │   ├── auth.js                   verifies JWT + active admin
│   │   ├── audit.js                  writes audit entries for API changes
│   │   ├── http.js                   JSON/POST handling, errors
│   │   ├── supabaseAdmin.js          service-role client
│   │   └── validation.js             input validation
│   └── admin/
│       ├── create-employee.js        creates Auth login + employee profile
│       ├── update-employee.js        edits details (and login if ID changes)
│       ├── reset-password.js         sets new password, revokes sessions
│       └── set-employee-status.js    activate / deactivate (Auth ban)
├── public/favicon.svg
├── scripts/create-admin.mjs          creates the first administrator
├── shared/identity.js                Employee ID rules, password policy (browser + server)
├── src/
│   ├── App.jsx                       routes (employee portal, admin console)
│   ├── main.jsx, index.css           entry + design system (navy / light blue)
│   ├── components/
│   │   ├── admin/                    employee + attendance modals
│   │   ├── attendance/               geofence radar, status badges, month picker
│   │   ├── layout/AppShell.jsx       sidebar, top bar, mobile drawer
│   │   └── ui/                       Button, Card, Badge, Modal, Field, Feedback, Layout
│   ├── context/                      Auth, Office (settings + server clock), Toast
│   ├── hooks/                        useGeolocation, useNow, useEmployees
│   ├── lib/                          supabase client, geo, time (IST), attendance maths, excel, api
│   └── pages/
│       ├── auth/                     EmployeeLogin, AdminLogin
│       ├── employee/                 EmployeeDashboard, EmployeeHistory
│       └── admin/                    Dashboard, Employees, Attendance, Reports,
│                                     LocationLogs, AuditLogs, Settings
├── supabase/migrations/
│   └── 20261127000000_pq_attendance.sql   complete schema, functions, RLS
├── tests/
│   ├── db.test.mjs                   52 checks against the real SQL (in-memory Postgres)
│   └── api.test.mjs                  24 checks of the /api handlers (mock Supabase)
├── .env.example
├── vercel.json                       SPA rewrites + security headers
└── vite.config.js                    also serves /api locally during `npm run dev`
```

---

## 4. Database design

All of it lives in [`supabase/migrations/20261127000000_pq_attendance.sql`](supabase/migrations/20261127000000_pq_attendance.sql). The file is safe to re-run.

| Table | Purpose |
|---|---|
| `employees` | Profile linked 1:1 to a Supabase Auth user: `employee_code` (login ID), name, contact, department, designation, joining date, `is_active` |
| `admin_users` | Administrators (linked to Auth users) |
| `attendance` | One row per employee per IST date: punch in/out times, GPS lat/lng/accuracy/distance for each, source (`gps` / `admin`), `work_minutes`, `is_late`, correction details, remarks |
| `office_settings` | Single row: office coordinates, `radius_m` (100), `max_accuracy_m` (50), `max_location_age_s` (120), office hours (10:00–19:00), late grace (15 min), weekly offs (Sunday) |
| `attendance_audit_logs` | Immutable audit trail: entity, action, **reason**, old/new data, admin id + name |
| `attendance_location_logs` | Every punch attempt with GPS evidence, result code and flags |
| `holidays` | Company holidays (not counted as absent) |

**Functions:** `record_punch`, `admin_save_attendance`, `admin_delete_attendance`, `get_server_context`, `is_admin`, `my_employee_id`, `distance_m`, `revoke_user_sessions` (service role only).

**Derived rules:**
- **Late:** punch-in time (IST) after `work_start_time + late_grace_minutes`.
- **Absent:** a past working day (not a weekly off or holiday, on or after the joining date) with no punch-in.
- **Working hours:** punch-out minus punch-in.

---

## 5. Setup: Supabase

### 5.1 Create the project
1. Go to <https://supabase.com/dashboard> → **New project**. Region **Mumbai (ap-south-1)** gives the lowest latency.
2. Wait for it to finish provisioning.

### 5.2 Create the database
1. Open **SQL Editor** → **New query**.
2. Paste the entire contents of `supabase/migrations/20261127000000_pq_attendance.sql` and click **Run**.
   It creates all tables, functions, triggers, RLS policies and the default office settings (SEEPZ coordinates, 100 m).
   *(Using the Supabase CLI instead: `supabase link` then `supabase db push`.)*

### 5.3 Configure Authentication
In **Authentication → Sign In / Providers**:
- **Email** provider: enabled.
- **Allow new users to sign up: OFF.** Important: only administrators create accounts.
- "Confirm email" can stay as it is. Accounts created by admins are pre-confirmed and no emails are sent.

In **Authentication → URL Configuration**, set **Site URL** to your Vercel URL once deployed (e.g. `https://pq-attendance.vercel.app`).

### 5.4 Collect your keys
In **Project Settings → API Keys** (and **Data API** for the URL):

| Value | Used as | Where |
|---|---|---|
| Project URL | `VITE_SUPABASE_URL` and `SUPABASE_URL` | browser + server |
| `anon` / publishable key | `VITE_SUPABASE_ANON_KEY` | browser (safe: RLS enforced) |
| `service_role` / secret key | `SUPABASE_SERVICE_ROLE_KEY` | **server only** (Vercel env / `.env.local`) |

### 5.5 Create the first administrator
After step 6.1 (`npm install` and `.env.local`):

```bash
npm run create-admin -- --email admin@yourcompany.com --name "Your Name"
```

You will be asked for a password (input is hidden). Alternatively, create a user in **Authentication → Users → Add user** (tick *Auto Confirm*) and run this in the SQL Editor:

```sql
insert into public.admin_users (user_id, full_name, email)
select id, 'Your Name', email from auth.users where email = 'admin@yourcompany.com'
on conflict (user_id) do update set is_active = true;
```

---

## 6. Setup: local development

Requires **Node.js 20.19+ or 22.12+**.

### 6.1 Install and configure
```bash
npm install
cp .env.example .env.local     # Windows: copy .env.example .env.local
```
Edit `.env.local` and fill in the values from step 5.4:

```ini
VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...            # anon / publishable key
VITE_EMPLOYEE_EMAIL_DOMAIN=pq-attendance.local
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...         # service_role / secret key (never VITE_)
```

> `VITE_EMPLOYEE_EMAIL_DOMAIN`: employees sign in with their Employee ID. Internally, `PQ001` becomes the Auth login `pq001@<domain>`; no email is ever sent to it. **Set it once before creating employees and do not change it afterwards.** If Supabase rejects the address when you create an employee, use a domain your company owns, e.g. `staff.yourcompany.com`.

### 6.2 Run
```bash
npm run dev
```
Open <http://localhost:5173>. The dev server also runs the `/api` functions, so the full app works without the Vercel CLI.

- Employee portal: <http://localhost:5173/login>
- Admin console: <http://localhost:5173/admin/login>

Browsers allow GPS on `http://localhost`. To test on a **phone**, the page must be served over HTTPS. The easiest way is a Vercel preview deployment (step 7).

### 6.3 Production build
```bash
npm run build && npm run preview
```

---

## 7. Deploy to Vercel

### Option A: Vercel dashboard (recommended)
1. Put the project in a Git repository and push it to GitHub, GitLab or Bitbucket:
   ```bash
   git init && git add . && git commit -m "PQ ATTENDANCE"
   git branch -M main
   git remote add origin https://github.com/<you>/pq-attendance.git
   git push -u origin main
   ```
   `.env.local` is git-ignored, so secrets are not pushed.
2. In <https://vercel.com/new>, **import** the repository. Vercel detects Vite and reads `vercel.json`. Keep the defaults: build `npm run build`, output `dist`.
3. Under **Environment Variables**, add the following for **Production** and **Preview**:

   | Name | Value |
   |---|---|
   | `VITE_SUPABASE_URL` | `https://xxxx.supabase.co` |
   | `VITE_SUPABASE_ANON_KEY` | anon / publishable key |
   | `VITE_EMPLOYEE_EMAIL_DOMAIN` | same value you use locally |
   | `SUPABASE_URL` | `https://xxxx.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role / secret key (mark as **Sensitive**) |

4. Click **Deploy**. The site is served over HTTPS automatically.
5. In Supabase, set **Authentication → URL Configuration → Site URL** to the Vercel URL.
6. Optional: add a custom domain in **Vercel → Settings → Domains**.

### Option B: Vercel CLI
```bash
npm i -g vercel
vercel login
vercel link
vercel env add VITE_SUPABASE_URL
vercel env add VITE_SUPABASE_ANON_KEY
vercel env add VITE_EMPLOYEE_EMAIL_DOMAIN
vercel env add SUPABASE_URL
vercel env add SUPABASE_SERVICE_ROLE_KEY
vercel --prod
```

> `VITE_*` variables are embedded at **build time**. Redeploy after changing them.
> If you use a **custom Supabase domain**, add it to `connect-src` in the `Content-Security-Policy` header in `vercel.json`.

---

## 8. Using the system

### Administrator
1. Sign in at `/admin/login`.
2. **Settings**: confirm the office location. The best way is to stand in the office with GPS on and click **Use my current location**, then **Save**. Adjust the radius, accuracy threshold, office hours, late grace, weekly offs, and add holidays.
3. **Employees → Add employee**: enter the Employee ID (e.g. `PQ001`), name and other details. A strong password is generated. After saving, the login details are shown **once**; share them privately.
4. Daily: the **Dashboard** shows who is present, working, late or not yet in, plus security alerts.
5. **Attendance**: fix missed punches with **Add / Edit**. A reason is mandatory and every change appears in the **Audit log**.
6. **Reports**: choose a month and click **Download Excel**.

### Employee
1. Open the site on the phone and sign in with the **Employee ID** and password.
2. Allow location access when the browser asks.
3. Inside the office, tap **Punch In**. When leaving, tap **Punch Out** and confirm.
4. **Attendance History** shows each day and the employee's own punch attempts.

Forgotten passwords are reset by an administrator (Employees → Password).

---

## 9. GPS geofencing: how it works and its limits

**On each punch:**
1. The browser asks for a fresh high-accuracy fix, waiting up to 12 s for one at least as accurate as the target. A reading from the live tracker that is at most 30 s old is reused.
2. It sends raw `latitude`, `longitude`, `accuracy` and capture time to `record_punch()`. The capture time is corrected for any difference between the phone's clock and the server's.
3. The database checks, in order:
   - signed-in, active employee
   - rate limit (15 attempts / 5 min)
   - attendance rules (already punched in or out, punch-out before punch-in, punch-out within 1 minute of punch-in)
   - valid coordinates
   - accuracy ≤ `max_accuracy_m`
   - reading age ≤ `max_location_age_s`
   - distance ≤ `radius_m`
4. If accepted, the server records `now()`. Either way, the attempt is logged.

**Result codes:** `SUCCESS`, `OUTSIDE_RADIUS`, `LOW_ACCURACY`, `STALE_LOCATION`, `INVALID_COORDINATES`, `INVALID_ACCURACY`, `ALREADY_PUNCHED_IN`, `ALREADY_PUNCHED_OUT`, `NOT_PUNCHED_IN`, `PUNCH_OUT_TOO_SOON`, `TOO_MANY_ATTEMPTS`.

**Spoofing flags** (logged and shown to admins; the punch is not blocked): `EXACT_OFFICE_COORDINATES`, `UNREALISTIC_ACCURACY` (< 1 m), `IMPOSSIBLE_TRAVEL` (> 2 km at > 250 km/h).

**Limitations (please read):**
- **Browser GPS cannot guarantee spoofing prevention.** Rooted or jailbroken phones and "mock location" apps can fake coordinates. The server-side checks, rate limits, flags and complete logs make abuse harder and visible, but cannot rule it out. Review **Location logs** regularly. For stronger assurance, combine with Wi-Fi/IP checks, a native app with device attestation, or biometric devices.
- Indoors, GPS accuracy can be ±30–100 m. If genuine employees are rejected with `LOW_ACCURACY`, ask them to move near a window, or raise **Maximum GPS accuracy** slightly in Settings.
- Location permission is required. The app explains how to re-enable it on Android and iPhone if it was denied.
- A shift must start and end on the same IST date (no overnight shifts).

---

## 10. Tests

```bash
npm test            # both suites
npm run test:db     # 52 checks: runs the real migration in in-memory PostgreSQL (PGlite)
npm run test:api    # 24 checks: /api handlers against a mock Supabase
```

The database suite covers the geofence and distance, accuracy and freshness checks, duplicate and ordering rules, IST dates, the late flag, RLS isolation (employee vs admin vs anonymous), audited admin corrections, immutable audit rows, settings and holiday auditing, and session revocation.

---

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| "Supabase is not configured" screen | Set the `VITE_SUPABASE_*` variables, then restart the dev server or redeploy. |
| "Unsafe key detected" screen | You put the service-role key in `VITE_SUPABASE_ANON_KEY`. Use the anon/publishable key, and **rotate** the exposed secret key in Supabase. |
| Admin actions fail with "Server is not configured" | Add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Vercel (or `.env.local`) and redeploy. |
| "Server API not found" | Run with `npm run dev` (not a plain static server) or deploy to Vercel. |
| Creating an employee fails with an invalid email | Set `VITE_EMPLOYEE_EMAIL_DOMAIN` to a domain your company owns (before creating employees). |
| "This account does not have administrator access" | Add the user to `admin_users` (see 5.5). |
| Employees always get `LOW_ACCURACY` | Turn on precise location on the phone and move near a window, or raise **Maximum GPS accuracy** in Settings. |
| `STALE_LOCATION` | The phone's clock or GPS cache is far off. Refresh location, or raise or disable (0) **Maximum reading age**. |
| Location blocked | Re-enable location for the site in browser settings (instructions are shown on the dashboard) and reload. The site must be opened via `https://`. |
| Dashboard doesn't update live | The migration adds `attendance` to the `supabase_realtime` publication. Check **Database → Publications**. The dashboard also refreshes every 60 s. |

---

## 12. One Employee = One Registered Device

Each employee can punch only from **one registered device**, verified with **WebAuthn passkeys** (fingerprint, Face ID, Windows Hello, Touch ID or the device PIN). The private key never leaves the device; the server stores only the credential ID and public key and verifies a fresh signature for every punch.

### How it works
1. **Registration:** after signing in, the employee taps **Register this device**. The server issues a single-use challenge (5 min). The browser creates a platform passkey with user verification required. The server verifies challenge, origin, RP ID and signature, then binds the credential to the employee.
   - Self-registration is allowed **only for an employee's first device**.
   - Any later device (new phone, cleared browser, revoked device) needs an admin **Approve new device** with a reason. This opens a single-use, 72-hour window.
2. **Every punch:** the app asks for fingerprint/face/PIN. `/api/device/punch-verify` checks:
   - the single-use challenge (3 min) and the punch action
   - that the credential belongs to this employee and the binding is active
   - the signature, user verification and a signature counter that never goes backwards (clone detection)

   It then returns a **single-use token valid for 2 minutes**. `record_punch()` consumes that token inside the database. Geofence, accuracy, freshness, rate limit and attendance rules are unchanged.
3. **Enforcement switch:** **Admin → Devices → Require registered device for punching**. It is **OFF** after installation, so employees can register first without anyone being locked out. When it is ON, punches without a valid token are rejected by the database, including direct API calls.

### Database (`supabase/migrations/20261203000000_device_binding.sql`)
| Object | Purpose |
|---|---|
| `employee_device_bindings` | `credential_id` (unique across all employees), `public_key`, `device_name`, `device_type`, `is_active`, `registered_at`, `last_verified_at`, `revoked_at`, status `active` / `blocked` / `revoked` / `replaced`. A partial unique index allows only **one active device per employee**; registrations are also serialised with an advisory lock. |
| `device_registration_grants` | Admin-approved replacement windows (single use, 72 h) |
| `webauthn_challenges` | Single-use challenges with expiry. Server-only, no API access. |
| `device_punch_tokens` | SHA-256 hashes of single-use 2-minute punch tokens. Server-only. |
| `office_settings.require_registered_device` | The enforcement switch |
| `attendance_location_logs.device_binding_id` | Which device verified each punch |
| `record_punch(…, p_device_token)` | The old 5-argument version is **dropped** so it cannot bypass the check |

Admin functions (`admin_device_set_status`, `admin_device_approve_replacement`, `admin_device_cancel_grant`) require admin rights and a reason, and are written to the audit log. Blocking, revoking or replacing a device invalidates its outstanding tokens immediately.

### API (Vercel functions, `@simplewebauthn/server` v14)
| Endpoint | Purpose |
|---|---|
| `POST /api/device/register-options` | Registration challenge (platform authenticator, UV required) |
| `POST /api/device/register-verify` | Verifies the attestation and binds the credential |
| `POST /api/device/punch-options` | Assertion challenge for the active credential and action |
| `POST /api/device/punch-verify` | Verifies the assertion and returns the 2-minute punch token |

### Deploy
1. Run `supabase/migrations/20261203000000_device_binding.sql` in the Supabase SQL Editor. It is non-destructive and binds no one automatically.
2. In Vercel, set `WEBAUTHN_RP_ID` (e.g. `pq-attendance.vercel.app`) and `WEBAUTHN_ORIGINS` (e.g. `https://pq-attendance.vercel.app`) for **Production**, then redeploy.
3. Ask employees to open the app on their phone and tap **Register this device**. Watch progress on **Admin → Devices**.
4. When everyone is registered, turn on **Require registered device for punching**.

The app works with or without the migration: until it is installed, the device feature stays hidden and punching works exactly as before.

### Rollback
1. Fastest: turn the switch **OFF** on Admin → Devices. Punching then works without device verification.
2. Full: run `supabase/rollback/20261203000000_device_binding_rollback.sql`. It restores the original `record_punch` and keeps the device history. Then redeploy the previous commit (`git revert` the device commit and push, or **Promote** an earlier deployment in Vercel).

### Limitations (please read)
- **Synced passkeys:** on iPhone (iCloud Keychain) and most Android phones (Google Password Manager), passkeys are synced to the employee's own Apple / Google account. The same passkey can then work on **that employee's other devices** signed into the same account. It can never be used by another employee's account. Admin → Devices shows each device as **Synced passkey** or **This device only**. True single-hardware binding needs device-bound authenticators (e.g. security keys or managed devices), which most phones do not offer to websites.
- WebAuthn cannot prove *which physical phone* is used. Browser fingerprints, IP addresses, MAC addresses and cookies are **not** used as identity.
- The device must have a screen lock (PIN, fingerprint or face). Without one, the app shows a clear message and never bypasses verification.
- Supported: Android Chrome / Samsung Internet, iPhone/iPad Safari (iOS 16+), Windows Chrome/Edge (Windows Hello), macOS Safari/Chrome (Touch ID / password). Very old browsers show an "unsupported" message.
- Passkeys are tied to the domain (`WEBAUTHN_RP_ID`). If you move to a new domain, employees must register again (approve replacements).

### Recovery (lost / changed phone)
**Admin → Devices → Approve new device** (reason required). The old device stops working at once, and the employee registers the new phone from their own login within 72 hours.

---

## 13. Task Management & Time Tracking

Employees submit tasks on **My Tasks**; admins approve them, set deadlines and monitor everything on **Admin → Task Management**.

### How it works
- **Workflow:** employee creates a task → **Pending approval** → admin sets a **deadline** (required) and approves → the task becomes **Ongoing** if the employee has fewer than 3 ongoing tasks, otherwise **Line Up** → employee completes it → the next Line Up task starts automatically. Admins can also **reject** a task (with an optional reason).
- **Maximum 3 ongoing tasks per employee**, enforced in the database by a trigger plus a per-employee lock (`pg_advisory_xact_lock`). Two admins approving at the same moment cannot push anyone above 3; the second approval waits and goes to Line Up.
- **Line Up order:** priority (high → medium → low), then nearest deadline, then approval time. When an ongoing task is completed, the next one is promoted in the same transaction.
- **Deadlines are set only by admins** (date picker, end of day IST). Employees can see the deadline and a countdown but cannot set or change it. Admins can change a deadline or priority later; the old and new values and the reason are kept in the task history.
- **Overdue** = an Ongoing or Line Up task whose deadline has passed. It is shown in red and stays Ongoing. Nothing is completed automatically.
- Employees can edit or withdraw a task only while it is **Pending approval**. Approved, completed and rejected tasks are permanent history and cannot be deleted.
- Admins can add a comment or instruction to any task; the employee sees the latest one on the task card.
- `started_at`, `completed_at` and `duration_seconds` come from the database clock (`now()`), never from the phone. All times are IST.
- **Notifications:** the **Task Management** menu item shows the number of pending tasks; a new submission shows a toast (and an optional desktop notification) to admins. Employees get a toast when their task is approved, rejected, promoted from Line Up, or its deadline changes.

### Database
- `supabase/migrations/20261208000000_task_management.sql`: table `employee_tasks` and the original functions.
- `supabase/migrations/20261210000000_task_approval_workflow.sql`: the approval workflow on top of it.
  - New columns on `employee_tasks`: `priority`, `deadline`, `admin_note`, `approved_at`/`approved_by`, `rejected_at`/`rejected_by`. Statuses: `pending`, `lineup`, `ongoing`, `completed`, `rejected`.
  - New table `employee_task_events`: full history (submitted, approved, rejected, deadline/priority changes, comments, started, completed) with timestamps and who did it. Read-only for users.
  - Employee functions: `task_create`, `task_update`, `task_delete` (pending only), `task_complete`.
  - Admin functions: `task_admin_approve`, `task_admin_reject`, `task_admin_update`, `task_admin_comment`.
  - Reporting: `task_overview`, `task_employee_stats`, `task_daily_summary` (all respect RLS).
  - **Existing tasks are kept** (same IDs): Ongoing and Completed tasks stay as they are (without a deadline until an admin sets one); old Lineup tasks become Pending approval so an admin can set their deadline.

### Deploy
1. Run `supabase/migrations/20261210000000_task_approval_workflow.sql` in the Supabase SQL Editor (it needs `20261208000000_task_management.sql`; safe to re-run; attendance, GPS and devices are not touched).
2. Then deploy the frontend. If the frontend is deployed first, the task pages show "The task approval update is not installed yet"; the rest of the app works as before.

### Tests
```bash
npm run test:tasks        # unit tests + the full workflow against the real migrations (PGlite)
npm run test:tasks:race   # real PostgreSQL: parallel approvals never exceed 3 ongoing
```
`test:tasks:race` needs the `pg` and `embedded-postgres` packages (not installed by default). Point `PQ_PG_MODULES` at a folder that has them, otherwise the test prints SKIPPED.

### Rollback
- Workflow only: run `supabase/rollback/20261210000000_task_approval_workflow_rollback.sql`, then redeploy the previous frontend. It first copies everything into `employee_tasks_backup_20261210` and `employee_task_events_backup_20261210`, then restores the one-ongoing-task version (extra ongoing tasks go back to Lineup, rejected tasks are removed from the live table).
- Whole module: `supabase/rollback/20261208000000_task_management_rollback.sql`. **This deletes all task history.** Attendance is not affected.

---

## 14. Multi-office desktop attendance

Staff who work at a desk can punch from their **registered Windows office desktop** instead of their phone. GPS is not used for them. A desktop punch is accepted only when **both** of these are true:

1. the request is signed by the employee's registered desktop passkey (Windows Hello), and
2. the server sees the request coming from a static public IP of **the employee's own office**.

Mobile GPS attendance and the geofence are unchanged for everyone else.

### How it works
- **Offices** (Admin → Offices): each office has one or more static public IPs. An entry can be a single IPv4 address, an IPv4 range down to /24, or an IPv6 prefix down to /48 (at most 20 per office). Ranges cannot overlap between offices, and private/LAN addresses (192.168.x.x, 10.x.x.x, …) are rejected. IPs are stored in the database and are visible to administrators only; they are never sent to employees.
- **Assignment** (Admin → Device & Network → click the employee's office): office and attendance mode, either *Mobile GPS* or *Office desktop*. Only administrators can change it: a database trigger blocks every other path, and every change is written to the audit log.
- **Desktop registration:** the employee signs in on the office PC, connected to the office network, and clicks **Register this desktop**. The server requires all of the following:
  - the employee is in desktop mode;
  - their office has an IP configured, and the request comes from that office's network;
  - the passkey is a Windows Hello (platform) passkey;
  - the passkey is **not synced** (`backup_eligible = false`).
- **Every desktop punch** (`POST /api/desktop/punch`) is checked on the server in this order:
  1. the account is active and in desktop mode;
  2. an office is assigned, the office is active and it has an IP configured;
  3. a device is registered, active and a desktop, and it is the same passkey;
  4. the Windows Hello signature, user verification and signature counter are valid;
  5. the server knows the client IP, and the IP belongs to an office;
  6. that network and its office are active;
  7. the network belongs to the employee's **own** office;
  8. the normal attendance rules pass (already punched in, too-soon punch out, …).
- **Logging:** every attempt is logged, accepted or rejected, with the method, IP, assigned office, detected office, device and result code. Rejected network and device attempts appear as **Unauthorized punch attempts** on Admin → Device & Network and Admin → Location logs.
- **GPS is blocked for desktop users:** `record_punch` rejects GPS punches from desktop-mode employees (`DESKTOP_MODE_REQUIRED`). A phone on the office Wi-Fi therefore cannot be used instead of the desktop.

### How the server gets the client IP (spoofing)
The IP comes from `api/_lib/clientIp.js`:
- **On Vercel**, it is read from `x-vercel-forwarded-for`, then `x-real-ip`, then the last entry of `x-forwarded-for`. Vercel's edge sets these headers to the real connecting IP and overwrites any value sent by the client.
- **Anywhere else**, only the TCP socket address is used and all forwarding headers are ignored.
- An IP sent by the browser (in the body, the query or a custom header) is never used.
- **Do not put another proxy or CDN in front of Vercel**, for example Cloudflare with the proxy ("orange cloud") turned on. Vercel would then see the proxy's IP:
  - every desktop punch would fail;
  - **Use my current network** would suggest the proxy's IP. Never add that IP to an office.

  If a proxy is unavoidable, change `clientIp.js` to trust only that proxy's header, and only from the proxy's own IP ranges.

### Setup checklist
1. **SQL:** in the Supabase SQL Editor, run all of `supabase/migrations/20261209000000_multi_office_desktop.sql`. Open the file and copy everything. Do this **before** deploying. It is safe to run again. If you ever re-run an *older* migration (device binding or GPS) after this one, run this one again afterwards, because it recreates `record_punch` and `device_register_binding`.
2. **Deploy** to Vercel as usual. No new environment variables are needed.
3. **Static IPs:** every office needs a **static** public IP from its internet provider. Ask for "static IP": a dynamic IP changes and locks staff out. If the office uses IPv6, add the prefix the ISP assigned (usually a /64 or /56). If an office has two internet lines, add both.
4. **Offices:** Admin → Offices → **Add office**. The easiest way to add the IP is to open Admin → Offices **on a computer at that office** and click **Use my current network**.
5. **Employees:** Admin → Device & Network → click the employee's office → choose the office and **Office desktop**. If the employee already registered a phone, tick **Allow registering the office desktop now**. From then on the phone no longer works for attendance.
6. **Desktops:** each employee signs in on their office PC (on the office network) → **Register this desktop** → Windows Hello prompt. When asked where to save the passkey, choose **Windows Hello / this Windows device**. Do not choose a phone, a security key, or Google Password Manager: synced passkeys are rejected.
7. **Check:** the employee dashboard shows **Office verification: Verified**, and Admin → Device & Network shows the employee as **Ready**.
8. **Spoofing test after every deployment**, run from outside the office:
   ```bash
   curl -s https://<your-app>.vercel.app/api/desktop/status \
     -H "X-Forwarded-For: 203.0.113.10" -H "X-Real-IP: 203.0.113.10" -H "X-Vercel-Forwarded-For: 203.0.113.10"
   ```
   The `ip` in the response must be **your real IP**, not 203.0.113.10.

### Windows PC requirements
- Windows 10 or 11 with **Windows Hello** set up: Settings → Accounts → Sign-in options. A PIN is enough; fingerprint or face also work.
- TPM 2.0 is recommended. All Windows 11 PCs have it, and Windows Hello then keeps the private key in the TPM.
- A current version of Microsoft Edge or Google Chrome.
- **One Windows account per employee.** Windows Hello checks whoever unlocks the Windows account, not the employee. On a shared Windows account, anyone who knows the Windows PIN *and* the employee's app password could punch for them.
- No software, browser extension or certificate has to be installed. The app is a website, and HTTPS is provided by Vercel. If an organisation's IT policy disables Windows Hello, it must be enabled for these PCs. Without it, the app explains the requirement and never skips verification.

### What this proves, and what it doesn't (please read)
- **Strong:**
  - The private key is created by Windows Hello and cannot be copied off the PC (with a TPM).
  - Cookies, localStorage, browser fingerprints and user-agent strings are **not** used as proof of identity, so copying them achieves nothing.
  - IPs reported by the browser are ignored.
- **Not cryptographically proven:**
  - Browsers do not give ordinary websites hardware attestation, so registration uses attestation `none`. The server therefore cannot *prove* that the key is in a TPM, or that the device is a desktop rather than a laptop.
  - What it does enforce: a platform authenticator, a non-synced passkey, and a user-agent check that rejects iPhone, iPad and Android. A determined user could fake the user-agent check.
  - If laptops must be excluded, control which computers employees can sign in on.
- **The network check means "the request came through the office internet connection".** Anything that leaves through the office IP passes it, for example a laptop on the office Wi-Fi, or a VPN that routes a home connection through the office.
  - Phones on the office Wi-Fi share that IP, but the device check stops them.
  - Keep the office Wi-Fi password private, and do not route remote VPN users out through the office IP.
- **ISP changes:** when an office's IP changes, desktop punches there fail with "unauthorized network" until an administrator updates the IP. Mobile GPS staff are not affected.
- **New or reinstalled PC:** Admin → Devices → **Approve new device**. The employee then registers the new desktop from the office network within 72 hours.

### Local development
Off Vercel, the server sees `127.0.0.1` / `::1`, which is not an office IP. To test the desktop flow locally:
1. Add `DEV_SIMULATED_CLIENT_IP=203.0.113.10` to `.env.local` and restart `npm run dev`. Every request is then treated as coming from that IP.
2. Add that IP to an office.

This variable is ignored on Vercel and when `NODE_ENV=production`.

### Database (`supabase/migrations/20261209000000_multi_office_desktop.sql`)
| Object | Purpose |
|---|---|
| `offices`, `office_networks` | Office locations and their static IPs (`cidr`). An exclusion constraint makes overlapping active networks impossible. RLS: admins see everything; an employee can read only their own office row, and never any network. |
| `employees.office_id`, `employees.attendance_mode` | The assignment. A trigger allows changes only through `admin_set_employee_office`. |
| `employee_device_bindings.device_class`, `registered_ip`, `registered_office_id` | Whether a passkey is an office desktop, and where it was registered |
| `attendance.punch_in/out_office_id`, `…_ip`, `…_device_id`; source `desktop` | Audit trail for each punch. Desktop punches store no coordinates. |
| `attendance_location_logs.method`, `assigned_office_id`, `verified_office_id` | Every attempt and its result |
| `desktop_status`, `record_desktop_punch`, `desktop_registration_check`, `desktop_ip_lookup` | Server-only (service role). They cannot be called from the browser. |
| `admin_save_office`, `admin_add_office_network`, `admin_set_office_network_active`, `admin_delete_office_network`, `admin_set_employee_office`, `admin_device_network_overview` | Admin functions. Each change is written to the audit log. |

### API
| Endpoint | Purpose |
|---|---|
| `GET /api/desktop/status` | The signed-in employee's verification status: office, device, network and the IP the server sees. With `?scope=admin`, it returns the administrator's current IP and which office it belongs to. |
| `POST /api/desktop/punch` | Verifies the Windows Hello signature and records the desktop punch |
| `POST /api/device/register-options`, `/register-verify` | The same endpoints phones use. For desktop-mode employees they also require the office network and a non-synced platform passkey. |

### Tests
`npm run test:desktop` runs 100 checks. It installs all migrations in PGlite, applying this one twice to prove it is safe to re-run. It then calls the real `/api` handlers through a small PostgREST stand-in. It covers:
- a successful punch and a duplicate punch;
- wrong office (with the exact message);
- an unauthorized network;
- an inactive network and an inactive office;
- unregistered, mismatched and forged devices;
- GPS still working for mobile staff;
- IP spoofing through the body, custom headers and `X-Forwarded-For`;
- rollback and reinstall.

### Rollback
Run `supabase/rollback/20261209000000_multi_office_desktop_rollback.sql`, then redeploy the previous frontend.
- It removes offices, networks and assignments, and restores the previous `device_register_binding`. Every employee goes back to GPS attendance.
- Attendance rows and logs are kept, including desktop punches.
- An employee who registered a desktop needs **Approve new device** on Admin → Devices to register a phone again.

---

© M. Suresh Jewellery Pvt. Ltd. All times are in India Standard Time (Asia/Kolkata).
