# Barangay Sta. Lucia — Resident Portal & Admin Panel

This build adds a working resident account system, a service-request tracker, a concern tracker, public announcements, a barangay administrator panel, and an optional **Supabase** cloud backend with real-time notifications.

It supports two modes:

| Mode | When it is used | Data location |
| --- | --- | --- |
| **Local demo** | `js/supabase-config.js` is empty | This browser's `localStorage` |
| **Cloud / multi-device** | A Supabase Project URL and anon key are filled in | The shared Supabase database |

The page design, navigation, colors, fonts, and existing features are unchanged in both modes.

---

## 1. Cloud setup with Supabase

### 1.1 Create the project

1. Create a free project at <https://supabase.com>.
2. Wait for the database to finish provisioning.

### 1.2 Create the tables, security rules, and realtime publication

1. Open **SQL Editor → New query** in the Supabase dashboard.
2. Paste the entire contents of [`supabase/schema.sql`](supabase/schema.sql).
3. Click **Run** once.

The script creates:

- `profiles` — resident and administrator accounts linked to Supabase Auth
- `service_requests` — service requests with reference numbers
- `concerns` — complaints, suggestions, and reports
- `announcements` — public announcements
- `notifications` — admin and resident alerts
- `notification_reads` — per-account read/unread state
- `activity_logs` — registration, submission, and status-change history

It also installs Row Level Security (RLS), triggers that create notifications and activity records, reference-number generation, indexes, and the realtime publication. It is safe to run more than once.

### 1.3 Turn on email/password sign-in

1. Open **Authentication → Providers → Email**.
2. Make sure **Enable Email provider** is on.
3. For the simplest testing flow, turn **Confirm email** off. New residents can then register and log in immediately.
4. If you keep email confirmation on, residents must click the link in their inbox before their first login.

### 1.4 Connect the website

1. Open **Project Settings → API**.
2. Copy the **Project URL** and the **anon public** key.
3. Paste them into [`js/supabase-config.js`](js/supabase-config.js):

```js
global.BSL_SUPABASE = {
  url: "https://YOUR-PROJECT-REF.supabase.co",
  anonKey: "YOUR-ANON-PUBLIC-KEY",
  showConnectionStatus: true
};
```

4. Serve the folder over HTTP. Opening the files directly with `file://` is not supported by Supabase Auth. Any static server works, for example:

```powershell
python -m http.server 8080
```

Then open <http://localhost:8080/>.

> The anon key is designed to be public. **Never** put the `service_role` key in this file or anywhere in the browser. Row Level Security is what protects the data.

### 1.5 Activate the default administrator

The SQL script seeds an administrator profile for:

| Field | Value |
| --- | --- |
| Email | `nikkolai@gmail.com` |
| Name | Nikkolai Pabalate |
| Role | `admin` |

That profile has no login yet. To activate it:

1. Open `login.html` and choose **Create account**.
2. Register with the **same email**, `nikkolai@gmail.com`, and a new password.
3. The database trigger links the new Supabase Auth user to the seeded profile and **keeps the `admin` role**.
4. Log out and log back in. The **Admin panel** link appears in the portal.

Alternatively, create the user in **Authentication → Users**, then set the matching `profiles` row's `auth_user_id` in the Table Editor.

> The local-demo password `Nikkolai2026` is **not** transferred to Supabase. Choose a strong password during sign-up. If email confirmation is enabled, confirm the message sent to that inbox first.

### 1.6 Import records that already exist in this browser

If the site was used in local mode on this computer:

1. Sign in as an administrator in cloud mode.
2. Open the **Admin panel**.
3. Click **Import this browser's records** at the top of **Recent activity**.
4. Confirm the import.

Accounts, requests, concerns, and announcements are copied into Supabase. Existing records are skipped, so the import is safe to retry.

Important limitation: local passwords are PBKDF2 hashes inside this browser and **cannot** be moved into Supabase Auth. Imported residents keep their profiles and history, but each resident must create a Supabase login with the same email address to sign in. Imported accounts without a Supabase login cannot log in yet.

### 1.7 How the cloud mode behaves

- **Same data on every device.** Accounts, requests, concerns, announcements, statuses, notifications, and activity logs live in Supabase.
- **New registration:** the admin dashboard user count, recent activity, notification badge, sound alert, and toast update without a refresh.
- **New request or concern:** the admin receives the resident's name, type, date/time, description, and a clickable record.
- **Status changes:** the resident portal updates automatically through Supabase Realtime.
- **Read state:** marking a notification read/unread is stored per administrator account, so it follows that account across devices.
- **Activity preview:** **Recent activity** shows the five newest items first; **See all** reveals the full feed and **Show less** collapses it again.
- **Notification cleanup:** filter the panel by unread, residents, requests, or concerns; delete one notification, all read notifications, or all notifications. Deletions are per administrator account, so they sync across that admin's devices without hiding notifications from other admins or deleting the related record.
- **Connection status:** the admin panel shows **Live · updates sync automatically** when Realtime is connected. If the connection drops, it shows a reconnecting message and polls every 45 seconds until realtime returns.
- **Offline / network errors:** a readable message is shown instead of silently failing.

---

## 2. Local demo mode (default)

Leave `js/supabase-config.js` empty to keep the original browser-only behaviour.

1. Open `index.html` or `login.html` in a modern browser (Chrome, Edge, Firefox, or Safari).
2. Click **Resident Login** in the header.
3. Choose **Create account**, register, and you will be taken to the resident portal.
4. File a service request from `services.html` or a concern from `concerns.html`.
5. Return to the portal to view submissions, statuses, and barangay responses.

When signed in, the full name, contact number, and address on both forms are filled from the resident account and locked. Visitors without an account see an **Account required** notice and cannot submit.

> If the browser blocks storage when files are opened directly, serve the folder over HTTP. For example, copy the folder into `htdocs` in XAMPP and open `http://localhost/barangay-sta-lucia/`.
>
> Local passwords use PBKDF2 in the browser, which needs a secure browser context. Current Chrome, Edge, Firefox, and Safari support this for local files and localhost.

### Where local data is saved

| Local storage key | Contents |
| --- | --- |
| `bsl.db.v1` | `users`, `requests`, `concerns`, and `announcements` tables plus reference-number counters |
| `bsl.session.v1` | The signed-in account and session expiry |
| `bsl.flash.v1` | Short-lived confirmation messages |
| `bsl.notify.muted.v1` | Whether notification sound is muted in this browser |
| `bsl.cloud.profile.v1` | Cached cloud profile (cloud mode only) |
| `bsl.cloud.imported.v1` | Marks a successful local-to-cloud import |

Local-mode consequences:

- Accounts and records belong to **one browser profile on one device**.
- Clearing site data deletes the accounts and records.
- This is a front-end demonstration database, not a secure multi-user server.
- The admin notification bell shows an empty state in local mode because there is no shared inbox. Real notifications require Supabase.

### Reset the local demo database

Open the browser console on any site page and run:

```js
BSL.resetDatabase();
```

Then reload. In cloud mode this only signs you out; it never deletes cloud data.

### Default local administrator

| Field | Value |
| --- | --- |
| Email | `nikkolai@gmail.com` |
| Password | `Nikkolai2026` |
| Name | Nikkolai Pabalate |
| Mobile number | `09935503423` |
| Address | Barangay Sta. Lucia, Santa Ana, Pampanga |

Sign in at `login.html`. The **Admin panel** button appears on the portal only for administrators. These are demo credentials; change the password before storing real resident information.

---

## 3. What the admin panel can do

- See totals for registered residents, requests, concerns, and items needing attention.
- See a **Recent activity** feed of registrations, submissions, deletions, and status changes. The five newest items appear first, with **See all** and **Show less** controls for the full feed.
- Receive a real-time notification badge, sound alert (with mute), toast, and notification panel for new registrations, requests, and concerns.
- Open a notification to see the resident's name, type, date/time, description, and full submission; click **View record** to jump to it.
- Mark one notification read/unread, or mark all as read. Read state syncs across devices for the same admin account.
- Filter notifications by **All**, **Unread**, **Residents**, **Requests**, or **Concerns**.
- Delete one notification, all read notifications, or all notifications after a confirmation. Cleanup is per admin account: it syncs to that admin's other devices but does not remove the notification for other admins or delete the related record.
- Add, edit, and delete announcements shown on the home page and `announcements.html`.
- View every service request with the resident's name, contact details, address, purpose, and reference number.
- Change a request's status:
  **Pending**, **Under Review**, **Approved**, **In Progress**, **Processing**, **Ready for Pickup**, **Completed**, **Resolved**, or **Rejected**.
- View every concern and change its status:
  **Open**, **Under Review**, **In Review**, **Approved**, **In Progress**, **Resolved**, **Closed**, or **Rejected**.
- Write a response to a concern; the resident sees it in their portal.
- Promote residents to administrators and demote administrators back to residents.
- Import this browser's local records into Supabase (cloud mode only).

The original statuses (`Processing`, `Ready for Pickup`, `Completed`, `In Review`, `Closed`) are kept so existing records continue to work. New statuses map to the existing badge styles without a redesign.

In the portal, a resident can cancel their own service request while it is still **Pending**, or their own concern while it is still **Open**. Cancelling permanently deletes that record, so it disappears from both the resident portal and the admin panel. Once processing starts, it can no longer be cancelled from the portal. Administrators can permanently delete any request or concern from the admin panel.

Safeguards:

- An administrator cannot remove their own administrator access; another administrator must do it.
- The database also prevents removing the last administrator.
- Only administrators can see the Admin panel link, open `admin.html`, update statuses, read all residents, or change roles.
- Row Level Security blocks residents from reading other residents' records or writing admin-only data.

---

## 4. Security model

### Row Level Security

RLS is enabled on every table:

- **Residents** can read and update only their own profile, read their own requests and concerns, create requests/concerns for their own profile, and delete their own records only while still `Pending`/`Open`.
- **Administrators** can read all profiles, requests, concerns, notifications, and activity logs; update statuses and responses; manage announcements; and change roles.
- **Public visitors** can read announcements only.
- **Notifications** are visible to administrators (admin audience) or to the specific resident they belong to.
- **Notification read state** is visible only to its owner.
- **Activity logs** are readable only by administrators.

Database triggers are `security definer`, so residents cannot forge notifications or activity records by calling the API directly.

### Keys

- The browser uses only the **anon public** key.
- The **service_role** key bypasses RLS and must never be placed in frontend files or committed to the repository.
- Keep the Supabase project's Auth settings and database policies under review before storing real personal information.

### Passwords

- Cloud mode delegates password storage to **Supabase Auth**. The site never stores the password itself.
- Local mode stores a PBKDF2-SHA-256 hash with a random 16-byte salt and 150,000 iterations.
- Password rules: at least 8 characters and at least one letter and one number.
- Local sessions expire after 30 days with “Keep me signed in”, or after 12 hours otherwise. Supabase sessions follow the project's Auth settings.

---

## 5. Testing checklist (cloud mode)

Use two browsers, two browser profiles, or one normal window and one private window. Both must open the **same hosted URL** and use the same Supabase project.

1. **Registration visibility**
   - Browser A registers a new resident.
   - Browser B (admin) shows the new resident, an increased **Registered residents** count, a new activity item, and a notification badge **without refreshing**.

2. **Concern notification**
   - Browser A submits a concern.
   - Browser B receives a notification with the resident's name, type, date/time, and description.
   - Open the notification, check the full submission, and click **View record**.

3. **Service request notification**
   - Repeat with a service request.
   - Confirm the dashboard **Service requests** count and **Needs attention** count update immediately.

4. **Status update**
   - Browser B changes the request/concern status.
   - Browser A's portal updates automatically without refreshing.

5. **Read-state sync**
   - Sign in as the same administrator in two browsers.
   - Mark a notification read in one browser; the other updates.
   - Mark it unread and confirm it syncs back.

6. **Activity preview and notification cleanup**
   - Confirm **Recent activity** shows five items and the **See all** button expands the feed; **Show less** collapses it.
   - Filter notifications by **Unread**, **Residents**, **Requests**, and **Concerns**, then return to **All**.
   - Delete one notification and confirm the other admin browser hides it after the realtime update.
   - Use **Delete read** or **Delete all**, confirm the dialog, and refresh to verify the cleanup persists.
   - Check that the related request, concern, or resident still exists; only the notification is removed from that admin's view.

7. **Persistence**
   - Refresh both browsers, close them, reopen them, log out, and log back in.
   - Accounts, submissions, statuses, notifications, and activity remain.

8. **Security spot checks**
   - A resident cannot open `admin.html` (redirected to the portal).
   - A resident cannot see another resident's records in the network response.
   - The `service_role` key does not appear anywhere in the site files.

If a step fails, check the browser console, the Supabase **Logs → API** page, and the **Table Editor** to confirm the rows were written.

---

## 6. Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| “Cannot reach the centralized database” | Check the Project URL/anon key in `js/supabase-config.js`, the internet connection, and whether the Supabase project is paused. |
| “Email not confirmed” | Confirm the email, or turn off **Confirm email** in Supabase Auth settings. |
| “Incorrect email or password” | Use the Supabase Auth password, not the old local-demo password. |
| `relation "public.profiles" does not exist` | Run `supabase/schema.sql` in the SQL Editor. |
| Realtime does not update | Confirm the tables are in the `supabase_realtime` publication (the schema adds them) and that Realtime is enabled for the project. Check the admin **Live** indicator. |
| “You do not have permission to perform this action” | RLS blocked the request. Sign in with the correct role and confirm the policies from `schema.sql` were created. |
| New resident cannot log in after import | Imported local passwords cannot be transferred. The resident must create a Supabase login with the same email. |
| Admin sees an empty bell in local mode | Expected: local mode has no shared notification inbox. Configure Supabase for real notifications. |
| `file://` login fails in cloud mode | Serve the site over HTTP/HTTPS; Supabase Auth does not work reliably from `file://`. |

---

## 7. Files added or changed

| File | Purpose |
| --- | --- |
| `supabase/schema.sql` | Tables, reference numbers, triggers, RLS policies, grants, realtime publication, and seed data |
| `js/supabase-config.js` | Project URL and public anon key (empty by default) |
| `js/vendor/supabase.js` | Supabase JS v2 browser bundle |
| `js/cloud.js` | Supabase adapter that replaces the local data layer when configured |
| `js/db.js` | Local database fallback, status lists, and notification/activity fallbacks |
| `js/auth.js` | Login/registration page behaviour, cloud-aware |
| `js/forms.js` | Async submission for `services.html` and `concerns.html` |
| `js/portal.js` | Resident dashboard, live status refresh, and cancellation |
| `js/admin.js` | Admin dashboard, notification center, recent activity, realtime, and local import |
| `js/announcements.js` | Public announcement lists, detail dialog, and live refresh |
| `js/site.js` | Header account-state label and shared confirmation dialog |
| `admin.html` | Notification bell/panel/dialog, recent activity panel, and live status |
| `styles.css` | Minimal notification, activity, toast, and live-status styling using the existing design tokens |
| `README-PORTAL.md` | This document |

The existing public pages load the same scripts in this order:

```html
<script src="js/vendor/supabase.js"></script>
<script src="js/supabase-config.js"></script>
<script src="js/db.js"></script>
<script src="js/cloud.js"></script>
```

`js/db.js` always provides the original local API. `js/cloud.js` overrides it only when the configuration is valid, so the site continues to work without Supabase credentials.

---

## 8. Data model summary

| Table | Key columns |
| --- | --- |
| `profiles` | `id`, `auth_user_id`, `first_name`, `last_name`, `email`, `phone`, `address`, `role`, `legacy_id` |
| `service_requests` | `id`, `reference_no`, `user_id`, `type`, `purpose`, `contact_number`, `address`, `status`, `admin_response` |
| `concerns` | `id`, `reference_no`, `user_id`, `name`, `contact`, `category`, `subject`, `message`, `status`, `response` |
| `announcements` | `id`, `title`, `category`, `body`, `published_at`, `author_id`, `author_name` |
| `notifications` | `id`, `audience`, `recipient_id`, `type`, `title`, `body`, `record_type`, `record_id` |
| `notification_reads` | `notification_id`, `user_id`, `read_at` |
| `activity_logs` | `id`, `actor_id`, `actor_name`, `action`, `entity_type`, `entity_id`, `description` |

Reference numbers use the format `REQ-YY-NNNNN` and `CON-YY-NNNNN`.

Notification cleanup reuses `notification_reads`: a normal timestamp means the admin has read the notification, while the sentinel value `1970-01-01T00:00:00Z` means that admin dismissed it from their panel. The notification row and other admins' views are unchanged.
