# Cloud workspace security and legacy-data migration

Cloud mode now uses Firebase Authentication, an institution workspace, and
`tenantId`-scoped collection queries. Firestore rules in `firestore.rules` are
intended to be deployed together with the cloud-enabled app. Do not deploy these
rules alone before the app and data migration are ready: pre-existing records do
not have a `tenantId` yet and will no longer be readable by the app.

## Local development

`npm run dev` uses browser localStorage by default. It does not connect to or
write to the configured Firebase project. This is deliberate for local review.
To opt into Firebase during development only, set `VITE_USE_FIREBASE=true`;
this should only be done against a non-production Firebase project.

## Backup on the Spark plan without Cloud Storage export

The managed Firestore Import/Export page requires billing and a Cloud Storage
bucket. Do not enable billing just for this migration unless the institution
approves the costs. A local JSON backup can instead use ordinary Firestore reads
through the Admin SDK:

```sh
gcloud auth application-default login
FIREBASE_PROJECT_ID="your-firebase-project-id" npm run backup:firestore
```

The script reads every collection and subcollection in pages, writes private
JSON files and a manifest under the user's home `firestore-backups` folder, and
does not modify Firestore or upload data to Cloud Storage. The signed-in Google
account needs read access to Firestore. Reads are still subject to the project's
Firestore quota. Keep the generated folder private and do not commit or share it.

## New Firebase workspace

1. In Firebase Console, enable **Authentication → Email/Password**.
2. Create the first admin account in the app and create the school/college
   workspace. The workspace ID appears in the app's lower-left sidebar.
3. Create a Firestore backup before changing production security rules.
4. Assign legacy records only after confirming which institution owns them.
   The migration tool defaults to a dry run:

   ```sh
   export FIREBASE_PROJECT_ID="your-firebase-project-id"
   export GOOGLE_APPLICATION_CREDENTIALS="/secure/path/to/admin-service-account.json"
   npm run migrate:tenant -- --tenant-id "workspace-id-from-sidebar"
   ```

5. Review the collection counts. During the approved maintenance window, run
   the migration with the explicit tenant confirmation:

   ```sh
   CONFIRM_FIRESTORE_MIGRATION="workspace-id-from-sidebar" \
     npm run migrate:tenant -- --tenant-id "workspace-id-from-sidebar" --apply
   ```

   The script changes only the allowlisted legacy collections, skips records
   already assigned to a tenant, refuses to reassign records owned by a
   different tenant, and commits at most 400 documents per batch. It does not
   create accounts, choose a tenant, or run automatically.

6. Deploy the new app and `firestore.rules` as one coordinated release. Re-run
   the dry run afterward to identify any unscoped records created by an older
   app instance during the migration window. Never commit service-account files
   or put them in browser-facing `VITE_*` variables.

## Current limitations before production release

- Admins can create one-time, email-bound faculty invitations and share a
  mobile-friendly invite link through WhatsApp or another trusted channel. The
  app does not send email automatically. Invitees must verify their email before
  claiming the invite.
- Faculty accounts can see only their own faculty record, leave requests and
  timetable snapshots. They can update their availability and submit leave
  requests. Admin approval is recorded on the faculty profile, but approved
  leave is not yet automatically applied to weekly generation or proxy plans.
- Password reset is available through Firebase Auth. Plan limits/billing and
  staff-account removal workflows remain to be implemented.
- Firestore rules and invite claiming have not been exercised against the
  Firebase Emulator Suite. This repository contains no production backup.
  Test the rules and migration against a disposable Firebase project before
  any production rollout.
- No cloud account, database, migration, or deployment was changed by the local
  development work.
