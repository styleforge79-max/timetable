# Firebase Hosting, Firestore rules, and role setup

The GitHub Actions workflow validates and builds the static SPA, deploys `firestore.rules`, and then deploys Firebase Hosting when `main` or `arena/1dbd0e85-timetable` is pushed. The project remains on Firebase Spark/free hosting; this workflow does not enable billing.

## GitHub deployment credential

The workflow expects a repository Actions secret named `FIREBASE_SERVICE_ACCOUNT`. Without it, CI still runs typecheck, tests, and the Firebase build, but skips the live deployment.

1. In Google Cloud project `timetable-86c1f`, use a dedicated GitHub deployment service account.
2. Grant **Firebase Hosting Admin**, **Firebase Rules Admin**, and **Service Usage Viewer**. Enable the Cloud Firestore API in the project if it is not already enabled.
3. Create a JSON key for the service account.
4. In GitHub, open `styleforge79-max/timetable` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
5. Name it `FIREBASE_SERVICE_ACCOUNT` and paste the complete JSON key as the value. Never commit the key or send it in chat. Delete the downloaded key after saving it in GitHub.

Each successful workflow deploys Firestore rules first and Hosting second. If rules deployment fails, Hosting is skipped. The site uses `https://timetable-86c1f.web.app`.

## Access roles

The workspace uses three kinds of access:

- **Platform administrator (you):** cross-college access, can open every college workspace and create new college workspaces. The **Platform dashboard** lists each college with workspace activity counts and allows manual subscription tracking per college.

The existing college and its timetable data remain in their current tenant. Registering a platform-admin document does not move or duplicate that data; it makes the existing account able to list and open all tenant workspaces. Subscription records are stored separately in `platformSubscriptions`, readable/writable only by platform admins. They are manual status/plan notes and do not process payments or enable Firebase billing.

- **College administrator / principal:** full administration inside that college; can assign member roles and link accounts to faculty profiles.
- **Faculty:** only their own timetable, faculty profile, and leave requests. Up to three faculty accounts can additionally receive **Proxy committee** access to review/publish proxy plans. Committee members remain faculty and can still teach and request leave.

A principal or committee member must be linked to a faculty record to use their own teaching timetable and submit leave as faculty. Invitations are accepted against the invited email; the invited user first creates/verifies their account, then an administrator promotes/links them in **Teachers / Faculty**.

## One-time platform-administrator bootstrap

Platform-admin access is deliberately not assignable from the app. The project owner provisions it directly in Firebase Console so a college administrator cannot grant global access to themselves.

1. In Firebase Console → **Authentication → Users**, open the account that should be the platform administrator and copy its **UID**.
2. Open **Firestore Database → Data** and create collection `platformAdmins`.
3. Create a document whose document ID is exactly that UID, with fields:
   - `role` — string: `superadmin`
   - `enabled` — boolean: `true`
4. Refresh the app and sign in with that account. The **Platform dashboard** and college selector should appear; the sidebar can create additional workspaces.

Firestore rules allow the signed-in user to read only their own `platformAdmins/{uid}` record. All client create/update/delete access to this collection is denied. Only a trusted Firebase Console/project-owner action should add or remove platform administrators.

## Create a college and assign roles

1. The platform administrator creates the college workspace.
2. Invite the principal's email and link the invite to the principal's faculty record.
3. After the principal accepts the invite and is listed under **Teachers / Faculty**, set their account role to **College administrator**. Their faculty-profile link is retained so they can teach, see their own schedule, and request leave.
4. Leave other staff as **Faculty**. Tick **Proxy committee** for the two or three faculty members who will review proxy plans; the UI caps the committee at three.

Review rule changes before deploying: Firestore rules control all college data access. No billing upgrade is required for this workflow.
