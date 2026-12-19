/**
 * One-time Admin Setup Script
 * Creates (or updates) the single Admin Email/Password user and sets custom claim { role: 'admin' }.
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccount.json \
 *   npx ts-node scripts/setup-admin.ts admin@example.com "StrongPassword123!"
 */
import * as admin from 'firebase-admin';

async function main() {
  const email = process.argv[2];
  const password = process.argv[3];

  if (!email || !password || password.length < 8) {
    console.error('Usage: npx ts-node scripts/setup-admin.ts <email> <password (min 8 chars)>');
    process.exit(1);
  }

  admin.initializeApp();
  const auth = admin.auth();
  const db = admin.firestore();

  let userRecord: admin.auth.UserRecord;
  try {
    userRecord = await auth.getUserByEmail(email);
    await auth.updateUser(userRecord.uid, { password });
    console.log(`Updated existing user: ${userRecord.uid}`);
  } catch {
    userRecord = await auth.createUser({ email, password, emailVerified: true });
    console.log(`Created new admin user: ${userRecord.uid}`);
  }

  await auth.setCustomUserClaims(userRecord.uid, { role: 'admin' });
  await db.collection('admins').doc(userRecord.uid).set(
    {
      email,
      alertEmail: email,
      emailAlertsEnabled: false,
      fcmTokens: [],
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  console.log(`Admin role assigned and profile initialized for ${email} (${userRecord.uid}).`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
