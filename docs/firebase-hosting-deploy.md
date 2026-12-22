# Automatic Firebase Hosting deployment

The GitHub Actions workflow builds and deploys the static SPA to Firebase Hosting when `main` or `arena/1dbd0e85-timetable` is pushed. It deploys Hosting only; it does not deploy or modify Firestore rules or data. The Firebase project stays on Spark/free hosting—this workflow does not enable billing.

## One-time setup: allow GitHub Actions to deploy

The workflow expects a repository Actions secret named `FIREBASE_SERVICE_ACCOUNT`. Until it is configured, CI still runs typecheck, tests, and the Firebase static build, but skips the live deployment and reports a warning.

1. In Google Cloud Console for project `timetable-86c1f`, create or select a dedicated service account for GitHub Hosting deployments.
2. Grant it the **Firebase Hosting Admin** and **Firebase Rules Admin** roles. These are needed because the workflow deploys Hosting and Firestore rules together; do not grant broader project-owner permissions.
3. Create a JSON key for that service account and download it securely.
4. In GitHub, open `styleforge79-max/timetable` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
5. Name the secret `FIREBASE_SERVICE_ACCOUNT` and paste the complete JSON key as its value. Save it; never commit the key or send it in chat.
6. Delete the downloaded key file after the GitHub secret is saved, and revoke/rotate the key if it is ever exposed.

After the secret is present, push to `main` or `arena/1dbd0e85-timetable`, or run the workflow manually from GitHub Actions. Each successful run deploys the generated `dist/client` to the project's live Firebase Hosting site.

## Firestore rules deploy with Hosting

The workflow deploys `firestore.rules` first, then Hosting. If the rules step fails, the Hosting deploy is skipped. This is required for proxy committee permissions, published timetable reads, and dated proxy schedule sharing. Rules deployments change who can read and write Firestore, so review rule changes before merging or pushing them to the live branches.
