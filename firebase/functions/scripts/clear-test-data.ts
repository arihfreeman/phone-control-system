/**
 * One-time Database Clean Slate Script
 * Clears all existing test devices (recursively), pairingCodes, and non-admin test Auth users
 * from Firebase project `phone-control-system` so the database starts completely empty.
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccountKey.json \
 *   npx ts-node scripts/clear-test-data.ts
 */
import * as admin from 'firebase-admin';

async function deleteCollectionRecursive(ref: admin.firestore.CollectionReference) {
  const snap = await ref.get();
  for (const doc of snap.docs) {
    const subcols = await doc.ref.listCollections();
    for (const sub of subcols) {
      await deleteCollectionRecursive(sub);
    }
    await doc.ref.delete();
  }
}

async function main() {
  admin.initializeApp({ projectId: 'phone-control-system' });
  const db = admin.firestore();
  const auth = admin.auth();

  console.log('Clearing devices/ (and all subcollections)...');
  await deleteCollectionRecursive(db.collection('devices'));

  console.log('Clearing pairingCodes/...');
  await deleteCollectionRecursive(db.collection('pairingCodes'));

  console.log('Removing non-admin test Auth users (role == device)...');
  let pageToken: string | undefined;
  let removedUsers = 0;
  do {
    const res = await auth.listUsers(1000, pageToken);
    for (const user of res.users) {
      const role = user.customClaims?.role;
      if (role !== 'admin') {
        await auth.deleteUser(user.uid);
        removedUsers++;
      }
    }
    pageToken = res.pageToken;
  } while (pageToken);

  console.log(`Clean slate complete. Removed ${removedUsers} non-admin test users.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Clean slate failed:', err);
  process.exit(1);
});
