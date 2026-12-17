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
12. [Device registration removed (GPS only)](#12-device-registration-removed-gps-only)
13. [Task Management & Time Tracking](#13-task-management--time-tracking)
14. [GPS failed: live photo attendance request](#14-gps-failed-live-photo-attendance-request)
15. [Monthly late punch-in control](#15-monthly-late-punch-in-control)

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
| `office_settings` | Single row: office coordinates, `radius_m` (default 100, allowed 10–3000 m; up to 3000 since `20261212000000_radius_3km.sql`), `max_accuracy_m` (50), `max_location_age_s` (120), office hours (10:00–19:00), late grace (15 min), weekly offs (Sunday) |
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
npm test            # every suite below
npm run test:db     # 52 checks on the base migration, then 59 on the full current schema (all migrations, incl. the 3 km radius, photo requests and late control)
npm run test:api    # /api handlers against a mock Supabase
npm run test:gps    # GPS maths + GPS diagnostics + device-registration removal (in-memory PostgreSQL, PGlite)
npm run test:tasks  # task management unit tests + full workflow against the real migrations
npm run test:photo  # GPS-failure photo requests: unit checks + full workflow against the real migrations
npm run test:late   # monthly late punch-in control: unit checks + full workflow against the real migrations
npm run test:late:race  # late control on a real PostgreSQL with simultaneous requests (needs: npm i --no-save embedded-postgres pg)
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
| One Android phone shows "Approximate location only", ±2000 m, "Can't measure" (Google Maps is fine on the same phone) | Android is giving **Chrome** only *approximate* location: every reading is exactly ±2000 m and the same grid point repeats for days. A website cannot change this. On the phone: Settings → Apps → **Chrome** → Permissions → Location → "Allow only while using the app" + **"Use precise location" ON** (Android 12+; Google Maps has its own separate permission), then close Chrome fully and reopen. The dashboard's **Live location → Location details** shows the accuracy, browser, real Android version and model; Admin → GPS Diagnostics shows every attempt. ±1000–1999 m on Android means a tower / Wi-Fi estimate without GPS: turn on Location and "Google Location Accuracy". |
| Employees always get `LOW_ACCURACY` | Turn on precise location on the phone and move near a window, or raise **Maximum GPS accuracy** in Settings. |
| `STALE_LOCATION` | The phone's clock or GPS cache is far off. Refresh location, or raise or disable (0) **Maximum reading age**. |
| Location blocked | Re-enable location for the site in browser settings (instructions are shown on the dashboard) and reload. The site must be opened via `https://`. |
| Dashboard doesn't update live | The migration adds `attendance` to the `supabase_realtime` publication. Check **Database → Publications**. The dashboard also refreshes every 60 s. |

---

## 12. Device registration removed (GPS only)

Device registration ("One Employee = One Registered Device", WebAuthn passkeys) and the office-desktop mode built on it (Windows Hello + office IP) have been **removed**. Every employee now signs in from **any phone, tablet or computer browser** and punches with **GPS geofencing only**:

Employee login → Attendance dashboard → GPS location check → Punch In / Punch Out.

GPS geofencing is **unchanged**: the same office location, radius, accuracy limit, reading-age limit, minimum time before Punch Out and server-side checks in `record_punch`.

### What was removed
- Employee screens: **Register this device**, the device status card, fingerprint/Face ID/Windows Hello prompts before punching, and the desktop verification card.
- Admin screens: **Devices**, **Device & Network** and **Offices**, plus the **Require registered device for punching** switch.
- Server: the `/api/device/*` and `/api/desktop/*` functions, `@simplewebauthn/*` packages and the `WEBAUTHN_RP_ID` / `WEBAUTHN_ORIGINS` environment variables. Only the four `/api/admin/*` functions remain.
- Database: every device and desktop function and trigger, the challenge and punch-token tables, and `office_settings.require_registered_device`. `record_punch` no longer checks a device token or desktop mode.

### What was kept (no data lost)
- Employees, logins and passwords, admins, attendance history, monthly data, location logs, holidays, the audit log, office settings and tasks: no rows, columns or constraints changed.
- `employee_device_bindings`, `device_registration_grants`, `offices` and `office_networks` stay in the database as **history only**. The app can no longer read or change them.
- Old punches made with a registered device or office desktop still show in Attendance, Location logs and Audit logs.

### Deploy
1. Run all of `supabase/migrations/20261211000000_remove_device_registration.sql` in the Supabase SQL Editor (safe to re-run).
2. Push / redeploy the app.
3. Optional: delete `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGINS` from Vercel. They are no longer used.

SQL first is recommended. Pages that are still open keep working, because `record_punch` ignores the old `p_device_token` argument. If the app is deployed first, punches keep working as long as the old **Require registered device** switch is OFF.

### Undo
Run `20261203000000_device_binding.sql`, then `20261209000000_multi_office_desktop.sql` again, and redeploy the previous app version. The kept history brings devices and offices back as they were.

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

## 14. GPS failed: live photo attendance request

When a punch **cannot be verified by GPS**, the front camera opens so the employee can send a live photo for **administrator approval**. The photo never records attendance by itself.

### When the camera opens
- No location at all: location permission denied, Location / GPS off, no GPS signal (timeout), browser without location support.
- Location not good enough to check the geofence: approximate location (±1 km or worse, e.g. Android "Approximate location"), accuracy worse than the office limit, only an old reading; or the server refuses the reading for the same reasons (`LOW_ACCURACY`, `STALE_LOCATION`, invalid reading).
- **Not** when the location is accurate but outside the office radius (`OUTSIDE_RADIUS`). That is a real geofence answer and stays a normal rejection. The radius is not changed.
- There is no automatic GPS retry loop. One GPS attempt is made (as before; on a phone stuck on approximate location the app gives up after about 10–30 s), then the camera opens with the message *"GPS verification failed. Please capture a live photo with your office surroundings visible."* A **Take live photo** button stays on the dashboard if the employee closes the camera.

### The photo
- Live front camera only. There is no file or gallery picker. The server also refuses camera-app / gallery JPEGs (EXIF block), photos older than 10 minutes and anything that is not a JPEG of 2 KB–1.5 MB.
- An on-device face check (face-api tiny face detector, downloaded only when the camera opens; model in `public/models/`) shows *"Please move your phone slightly away so your surroundings are visible."* and blocks capture while the face fills the frame. It is guidance only and is not face recognition.
- The capture time is recorded (phone clock corrected to the server clock). The employee can retake before submitting.
- Sent with the photo: action (Punch In / Out), the GPS failure reason and message, the GPS reading the phone had (if any) and the office settings at that moment. The server re-checks that reading (`gps_check`: NONE / APPROXIMATE / LOW_ACCURACY / STALE / INSIDE / OUTSIDE) and stores the employee ID and name, request time, IP and browser.
- **A photo does not prove that the employee was at the office.** The administrator compares the background and the GPS details and decides.

### Rules
- Status is **Pending Approval** until an administrator approves or rejects. Nothing is ever approved automatically.
- One pending or approved request per employee, day and punch (database unique index). Up to 10 requests per employee per 24 h. A rejected request can be sent again.
- While a Punch In request is pending, the employee can still send a Punch Out request (also by photo). An administrator must approve the Punch In first.
- **Approve** writes the punch at the time the request was sent (server clock) with source `photo`. The late flag and working time are computed by the existing rules. Approval is refused if the day already has that punch (for example, GPS worked later): reject the request instead.
- **Reject** takes an optional reason, which the employee sees on the dashboard.
- Every decision is in the audit log (`attendance_request` approve/reject, with the admin and the reason). An approval also creates the normal attendance audit entry.

### Screens
- Employee dashboard: camera dialog, "Approval pending" on the punch card, and a **Photo attendance requests** card with Pending Approval / Approved / Rejected (+ the reason).
- Admin → **GPS Failed Requests** (live count badge): list with photo, employee, failure reason and GPS check. Opening a request shows the details and the **Approve** / **Reject** buttons.
- Attendance tables show a **Photo** tag. The Excel export shows "Photo (admin approved)".

### Database (`supabase/migrations/20261218000000_photo_attendance_requests.sql`)
- New table `attendance_requests`: the request, the GPS evidence, the office snapshot and the decision. Employees read their own rows and admins read all. Nobody can write directly.
- New table `attendance_request_photos`: the photo (bytea, ≤ 1.5 MB). Row-level security is on with no policies and no table grants. Photos are readable only through `get_attendance_request_photo()` by the employee who sent it or an admin.
- Functions: `submit_attendance_request` (employee), `get_attendance_request_photo`, `admin_decide_attendance_request` (admin only, audited).
- Existing checks only gain values: punch source `photo`; audit entity `attendance_request`; audit actions `approve` and `reject`. No existing row, column or function (including `record_punch`) is changed. The table is added to Supabase Realtime.
- Storage: a photo is usually 100–250 KB, so about 1 MB per 5–10 requests in the database.

### Deploy
1. Run all of `supabase/migrations/20261218000000_photo_attendance_requests.sql` in the Supabase SQL Editor (safe to re-run).
2. Then deploy the frontend. `vercel.json` now allows the camera for this site only: `Permissions-Policy: camera=(self)`. If the frontend goes first, the fallback cannot send requests until the SQL is run; GPS punching is unaffected.

### Tests
```bash
npm run test:photo   # 55 unit checks + 97 database checks on the real migrations (PGlite)
```

---

## 15. Monthly late punch-in control

Every employee may punch in late on **3 different dates per calendar month**. From the **4th late date** of the month, a late Punch In is **not recorded** until an administrator approves it. Everything is decided on the server (`record_punch`), in Asia/Kolkata time.

### The rule
- Reporting time and grace come from Settings (`work_start_time` 10:00, `late_grace_minutes` 15). A Punch In at or before **10:15** is on time; from **10:16** it is late. Whole minutes are compared, as the app shows them (10:15:59 is still on time).
- The count is the number of **dates** this month with a late Punch In in attendance. Attendance has one row per employee per day, so repeated attempts on one date never count twice. Approved late days count too.
- A new month starts at **0 / 3** automatically. Nothing is deleted: the count only looks at the current month, and earlier months stay in the history.
- Late punches on a weekly off or holiday count like any other day (the same late flag the reports use).
- The GPS / geofence checks are unchanged and come first: a request is created only for a punch that passed them.

### What the employee sees
- Late days 1–3: the punch is recorded and a warning is shown (toast + punch card):
  1. *"You are late today. Please ensure that you report to the office on time. You have 3 late allowances available per month."*
  2. *"You have already used 2 out of 3 permitted late days this month. Only 1 late allowance remains."*
  3. *"Final Warning: You have used all 3 permitted late allowances for this month. Any further late arrival will require admin approval before your attendance is recorded."*
- 4th and later: *"Late Punch-in Approval Required! … Your attendance will only be recorded after approval."* The punch card shows **Approval pending**. Punch Out is still possible: it is checked by GPS as usual and saved with the request.
- After a refresh, a new login or more attempts the state comes from the server again: still pending, no second request (`LATE_APPROVAL_PENDING`). A GPS-failed photo Punch In is refused as well.
- Approved / rejected: in-app notification (live, and once more on the next visit if the app was closed). A rejected date shows **Not recorded** with the admin's reason and cannot be requested again.
- Dashboard card **Late Punch-in Allowance**: used / 3, remaining, month, progress bar, warning at 3/3, pending requests, late-day history, previous months (← →).

### What the administrator sees
- Admin → **Late Punch-in Approvals** (live count badge + toast for new requests): Employee Name, Employee ID, Office Location, Date, Requested Punch-in Time, Total Late Days Used This Month, Request Status, **Approve / Reject**. Filters: status, month, search.
- **Approve** records the Punch In at the **original request time** (and the saved Punch Out) with the GPS evidence. The approval time, admin and optional note are stored separately on the request. Approval is refused if the date already has attendance.
- **Reject** records nothing; the time, admin and optional reason are stored. A request can be decided only once, and an admin cannot decide their own request.
- Both are in the audit log (`late_punch_request` approve / reject). An approval also creates the normal attendance audit entry. GPS-failed photo requests show *"Late … · beyond allowance"* when they are late.

### Database (`supabase/migrations/20261219000000_late_punch_control.sql`)
- New table `late_punch_requests`: one row per employee per date (unique), with `late_month` (year + month), `requested_at` (original time), minutes late, late days already used, GPS evidence, saved Punch Out and the decision (`decided_by`, `decided_by_name`, `decided_at`, `decision_reason`). A trigger keeps the employee, date and time fixed, and a decided request final. Employees read their own rows, admins all; nobody writes directly.
- Functions: `record_punch` (same checks + late control), `submit_attendance_request` (same + late control), `admin_decide_late_request` (admin), `my_late_punch_summary` (employee), `admin_late_punch_requests` (admin), and the rule helpers `is_late_punch_in`, `punch_in_minutes_late`, `late_allowance_per_month`, `late_days_used`. View `late_punch_days`: late history by year / month.
- The per-employee lock already used by `record_punch` serialises simultaneous punches and approvals, and the unique keys stop duplicates.
- Existing rows are not changed. The attendance late flag now compares whole minutes (from now on; old rows are not recalculated). `attendance_requests` gains two nullable columns. The audit entity check gains `late_punch_request`.

### Deploy
1. Run all of `supabase/migrations/20261219000000_late_punch_control.sql` in the Supabase SQL Editor (safe to re-run).
2. Then deploy the frontend.
3. Do not re-run older migration files afterwards (for example `20261211000000_…` or `20261218000000_…`): they would put back the previous `record_punch` / `submit_attendance_request` without the late control. If that happens, run this file again.

### One-time notice: all late allowances used (`supabase/migrations/20261220000000_late_allowance_notice.sql`)
- When the file is run (during December 2026), every employee who already has **3 or more late dates in December** gets one in-app notice, *"Important Attendance Notice! You have already used all 3 permitted late punch-in allowances for December. …"*. The count is the same as the late control's (`late_days_used`). Employees with fewer late dates get nothing. Attendance is not changed.
- The notice is shown at the top of the employee dashboard (plus a toast the first time) until the employee taps **I understand**. The server records **seen** (first shown on the dashboard) and **acknowledged**.
- After that, a small red box **Late punch-in limit reached · 3/3** stays at the top of the dashboard for the rest of the month (it cannot be closed): *"You have already used all 3 permitted late punch-in allowances for December. Punch in by 10:15 AM. Your next late punch-in needs admin approval."* It comes from the late summary, so every employee at 3/3 sees it, also without a notice, and it disappears by itself when a new month starts.
- New table `employee_notices`: one notice per employee, kind and month (unique), so it is never sent twice, also when the file is run again. Text and recipient cannot be changed; seen / acknowledged times are kept once set. Employees read their own notices, admins all; nobody writes directly.
- Functions: `my_notices`, `mark_my_notice_seen`, `acknowledge_my_notice` (employee), `admin_employee_notices` (admin). Sending (`send_late_allowance_notices`) is only possible from the SQL Editor, and only during that month.
- Admin → **Late Punch-in Approvals** → card **Late allowance notices**: who got it, late days, sent / seen / acknowledged times.
- The file ends with a result table: every employee, their late days in December and whether the notice was sent.

### Tests
```bash
npm run test:late       # late control: 29 unit + 126 database checks; notice: 23 unit + 80 database checks (PGlite)
npm run test:late:race  # 19 checks with simultaneous requests on a real PostgreSQL
```
