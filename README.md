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

© M. Suresh Jewellery Pvt. Ltd. All times are in India Standard Time (Asia/Kolkata).

---

## 13. Task Management & Time Tracking

Employees keep a task list (**My Tasks**); admins monitor every task on **Admin → Task Management**.

### How it works
- **Lineup → Ongoing → Completed.** A Lineup task counts no time. **Start task** stores `started_at`, **Complete task** stores `completed_at` and `duration_seconds`. All three timestamps come from the database clock (`now()`), never from the phone.
- The live timer is "server-synchronised now − `started_at`", so it keeps running correctly after a refresh, on another device, or after logging out, until the task is completed.
- **One Ongoing task per employee**, enforced by a unique database index (no duplicate timers, even with parallel requests). Starting a second task shows "Complete your current task first".
- Lineup tasks can be edited or deleted. Started and completed tasks are permanent history: a trigger blocks deleting them and editing completed tasks.
- All times are displayed in IST.

### Database (`supabase/migrations/20261208000000_task_management.sql`)
- Table `employee_tasks` (RLS: employees read their own tasks, admins read all; no direct writes).
- Functions `task_create`, `task_start`, `task_complete`, `task_update`, `task_delete`. The employee is taken from the session (`auth.uid()`), never from the request.
- Reporting `task_overview` (summary cards) and `task_daily_summary` (per-employee daily history); both respect RLS.
- `employee_tasks` is added to the realtime publication, so the admin page updates live (with a 30-second poll as a fallback).

### Deploy
1. Run `supabase/migrations/20261208000000_task_management.sql` in the Supabase SQL Editor (safe to re-run; it does not touch attendance or GPS).
2. Deploy the frontend. Until the migration is installed, both task pages show a "not set up yet" message and the rest of the app works as before.

### Rollback
Run `supabase/rollback/20261208000000_task_management_rollback.sql`. **This deletes all task history.** Attendance is not affected.

