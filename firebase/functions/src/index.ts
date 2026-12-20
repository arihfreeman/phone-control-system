import * as crypto from 'crypto';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  sendAdminAlert,
  sendSilentWakeToDevice,
  signNotificationActionToken,
  verifyNotificationActionToken,
} from './alerts';

admin.initializeApp();
const db = admin.firestore();

const PING_INTERVAL_MS = 5 * 60 * 1000;
const MISSED_PING_THRESHOLD = 3; // 3 missed pings = 15 minutes
const REQUEST_COOLDOWN_MS = 10 * 60 * 1000; // 1 request per app every 10 minutes
const PAIRING_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutes

function nameToInternalEmail(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return `${slug || 'user'}@phonecontrol.local`;
}

function generateSixDigitCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

async function verifyBearerToken(req: { headers: { authorization?: string } }): Promise<admin.auth.DecodedIdToken | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) return null;
  try {
    return await admin.auth().verifyIdToken(idToken);
  } catch {
    return null;
  }
}

/**
 * Authoritative Server Time endpoint so the phone cannot cheat timers by changing its local clock.
 */
export const getServerTime = onRequest({ cors: true }, (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  const now = Date.now();
  res.status(200).json({
    serverTimeMs: now,
    iso: new Date(now).toISOString(),
  });
});

/**
 * Simple Name + Password registration for a filtered Android phone user:
 * Creates a Firebase Auth account, initializes devices/{deviceId} with paired: false,
 * and immediately generates a real 6-digit pairing code to link with the web dashboard.
 */
export const registerFilteredUser = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : null;
  const appVersion = typeof req.body?.appVersion === 'string' ? req.body.appVersion.trim() : '1.0.0';

  if (name.length < 1 || name.length > 100) {
    res.status(400).json({ error: 'Please enter a valid name.' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }

  const internalEmail = nameToInternalEmail(name);

  try {
    const userRecord = await admin.auth().createUser({
      email: internalEmail,
      password,
      displayName: name,
    });

    const deviceId = `dev_${crypto.randomUUID().replace(/-/g, '')}`;
    await admin.auth().setCustomUserClaims(userRecord.uid, {
      role: 'device',
      deviceId,
    });

    const pairingCode = generateSixDigitCode();
    const nowTs = admin.firestore.FieldValue.serverTimestamp();
    const expiresTs = admin.firestore.Timestamp.fromMillis(Date.now() + PAIRING_CODE_TTL_MS);

    const deviceRef = db.collection('devices').doc(deviceId);
    const codeRef = db.collection('pairingCodes').doc(pairingCode);
    const batch = db.batch();

    batch.set(deviceRef, {
      deviceId,
      name,
      ownerUid: userRecord.uid,
      ownerName: name,
      category: 'Unassigned',
      adminUid: null,
      paired: false,
      pairingCode,
      pairedAt: nowTs,
      status: 'online',
      lastPingAt: nowTs,
      lastServerTimeSyncAt: nowTs,
      consecutiveMissedPings: 0,
      offlineAlertSent: false,
      unregisteredAlertSent: false,
      fcmToken: fcmToken || null,
      batteryLevel: 100,
      isCharging: false,
      deviceOwnerActive: false,
      appVersion,
      permissions: {
        accessibility: false,
        usageAccess: false,
        vpn: false,
        overlay: false,
      },
    });

    batch.set(codeRef, {
      code: pairingCode,
      deviceId,
      ownerName: name,
      deviceName: name,
      adminUid: null,
      used: false,
      expiresAt: expiresTs,
      createdAt: nowTs,
    });

    await batch.commit();

    res.status(200).json({
      deviceId,
      deviceName: name,
      ownerName: name,
      internalEmail,
      pairingCode,
      paired: false,
      serverTimeMs: Date.now(),
    });
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/email-already-exists') {
      res.status(409).json({ error: 'That name is already registered. Use Sign In instead.' });
      return;
    }
    logger.error('registerFilteredUser error', err);
    res.status(500).json({ error: 'Failed to create account. Check network and try again.' });
  }
});

/**
 * Called by a signed-in Android device to generate or refresh a real 6-digit pairing code
 * whenever the phone is not yet paired with the web dashboard.
 */
export const requestPairingCode = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const decoded = await verifyBearerToken(req);
  if (!decoded || decoded.role !== 'device' || typeof decoded.deviceId !== 'string') {
    res.status(401).json({ error: 'Device authentication required.' });
    return;
  }

  const deviceId = decoded.deviceId;
  const deviceRef = db.collection('devices').doc(deviceId);

  try {
    const snap = await deviceRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Device record not found.' });
      return;
    }
    const data = snap.data()!;
    if (data.paired === true && data.adminUid) {
      res.status(200).json({
        deviceId,
        paired: true,
        pairingCode: null,
        serverTimeMs: Date.now(),
      });
      return;
    }

    const pairingCode = generateSixDigitCode();
    const nowTs = admin.firestore.FieldValue.serverTimestamp();
    const expiresTs = admin.firestore.Timestamp.fromMillis(Date.now() + PAIRING_CODE_TTL_MS);
    const ownerName = data.ownerName || data.name || 'Android Phone';

    const batch = db.batch();
    batch.update(deviceRef, {
      pairingCode,
      lastPingAt: nowTs,
    });
    batch.set(db.collection('pairingCodes').doc(pairingCode), {
      code: pairingCode,
      deviceId,
      ownerName,
      deviceName: ownerName,
      adminUid: null,
      used: false,
      expiresAt: expiresTs,
      createdAt: nowTs,
    });
    await batch.commit();

    res.status(200).json({
      deviceId,
      paired: false,
      pairingCode,
      serverTimeMs: Date.now(),
    });
  } catch (err) {
    logger.error('requestPairingCode error', err);
    res.status(500).json({ error: 'Could not generate pairing code.' });
  }
});

/**
 * Called by the Admin on the iPhone Web Dashboard to claim a 6-digit pairing code shown on Android.
 * Immediately sets paired: true and adminUid on devices/{deviceId} and wakes the phone via FCM.
 */
export const claimPairingCode = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const decoded = await verifyBearerToken(req);
  if (!decoded || decoded.role !== 'admin') {
    res.status(403).json({ error: 'Admin authentication required.' });
    return;
  }

  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const category =
    typeof req.body?.category === 'string' && req.body.category.trim().length > 0
      ? req.body.category.trim().slice(0, 50)
      : 'Unassigned';

  if (!/^\d{6}$/.test(code)) {
    res.status(400).json({ error: 'Enter a valid 6-digit pairing code.' });
    return;
  }

  const codeRef = db.collection('pairingCodes').doc(code);

  try {
    const result = await db.runTransaction(async (tx) => {
      const codeSnap = await tx.get(codeRef);
      if (!codeSnap.exists) throw new Error('NOT_FOUND');

      const codeData = codeSnap.data()!;
      if (codeData.used === true) throw new Error('ALREADY_USED');
      const expiresAt = codeData.expiresAt?.toMillis?.() ?? 0;
      if (Date.now() > expiresAt) throw new Error('EXPIRED');

      const deviceId: string = codeData.deviceId;
      if (!deviceId) throw new Error('INVALID_CODE');

      const deviceRef = db.collection('devices').doc(deviceId);
      const deviceSnap = await tx.get(deviceRef);
      if (!deviceSnap.exists) throw new Error('DEVICE_NOT_FOUND');

      const nowTs = admin.firestore.FieldValue.serverTimestamp();
      tx.update(codeRef, {
        used: true,
        usedAt: nowTs,
        adminUid: decoded.uid,
      });

      tx.update(deviceRef, {
        adminUid: decoded.uid,
        paired: true,
        pairingCode: null,
        pairedAt: nowTs,
        category,
        status: 'online',
      });

      const rulesRef = deviceRef.collection('config').doc('rules');
      tx.set(
        rulesRef,
        {
          allowedDomains: [],
          blockedWords: [],
          blockAdultSites: true,
          blockPlayStore: false,
          blockApkInstalls: false,
          autoLockNewApps: false,
          alwaysAllowedPackages: [],
          updatedAt: nowTs,
          updatedBy: decoded.uid,
        },
        { merge: true }
      );

      const fcmToken = deviceSnap.data()?.fcmToken || null;
      const ownerName = deviceSnap.data()?.ownerName || deviceSnap.data()?.name || 'Phone';
      return { deviceId, ownerName, fcmToken };
    });

    await sendSilentWakeToDevice(result.fcmToken, {
      type: 'DEVICE_PAIRED',
      deviceId: result.deviceId,
      serverTimeMs: String(Date.now()),
    });

    res.status(200).json({
      paired: true,
      deviceId: result.deviceId,
      ownerName: result.ownerName,
      serverTimeMs: Date.now(),
    });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Pairing code not found. Check the 6 digits on the Android phone.' });
      return;
    }
    if (msg === 'ALREADY_USED') {
      res.status(409).json({ error: 'This pairing code has already been used.' });
      return;
    }
    if (msg === 'EXPIRED') {
      res.status(410).json({ error: 'Pairing code expired. Tap Refresh Code on the Android phone.' });
      return;
    }
    if (msg === 'DEVICE_NOT_FOUND' || msg === 'INVALID_CODE') {
      res.status(404).json({ error: 'No Android device matches this code.' });
      return;
    }
    logger.error('claimPairingCode error', err);
    res.status(500).json({ error: 'Failed to pair device.' });
  }
});

/**
 * Legacy / reverse pairing: pairs a signed-in Android device using an admin-generated 6-digit code.
 */
export const pairDevice = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : null;
  const appVersion = typeof req.body?.appVersion === 'string' ? req.body.appVersion.trim() : '1.0.0';

  if (!/^\d{6}$/.test(code)) {
    res.status(400).json({ error: 'Invalid 6-digit pairing code' });
    return;
  }

  const decoded = await verifyBearerToken(req);
  const codeRef = db.collection('pairingCodes').doc(code);

  try {
    const result = await db.runTransaction(async (tx) => {
      const codeSnap = await tx.get(codeRef);
      if (!codeSnap.exists) throw new Error('NOT_FOUND');
      const data = codeSnap.data()!;
      if (data.used === true) throw new Error('ALREADY_USED');
      const expiresAt = data.expiresAt?.toMillis?.() ?? 0;
      if (Date.now() > expiresAt) throw new Error('EXPIRED');
      if (!data.adminUid) throw new Error('NOT_ADMIN_CODE');

      const adminUid: string = data.adminUid;
      const deviceId: string =
        decoded?.role === 'device' && typeof decoded.deviceId === 'string'
          ? decoded.deviceId
          : data.deviceId;
      const deviceName: string = data.deviceName || 'Controlled Phone';
      const nowTs = admin.firestore.FieldValue.serverTimestamp();

      tx.update(codeRef, { used: true, usedAt: nowTs, deviceId });

      const deviceRef = db.collection('devices').doc(deviceId);
      tx.set(
        deviceRef,
        {
          deviceId,
          name: deviceName,
          adminUid,
          paired: true,
          pairingCode: null,
          pairedAt: nowTs,
          status: 'online',
          lastPingAt: nowTs,
          lastServerTimeSyncAt: nowTs,
          consecutiveMissedPings: 0,
          offlineAlertSent: false,
          unregisteredAlertSent: false,
          fcmToken: fcmToken || null,
          batteryLevel: 100,
          isCharging: false,
          deviceOwnerActive: false,
          appVersion,
          permissions: {
            accessibility: false,
            usageAccess: false,
            vpn: false,
            overlay: false,
          },
        },
        { merge: true }
      );

      const rulesRef = deviceRef.collection('config').doc('rules');
      tx.set(
        rulesRef,
        {
          allowedDomains: [],
          blockedWords: [],
          blockAdultSites: true,
          blockPlayStore: false,
          blockApkInstalls: false,
          autoLockNewApps: false,
          alwaysAllowedPackages: [],
          updatedAt: nowTs,
          updatedBy: adminUid,
        },
        { merge: true }
      );

      return { deviceId, adminUid, deviceName };
    });

    const customToken = await admin.auth().createCustomToken(`device_${result.deviceId}`, {
      role: 'device',
      deviceId: result.deviceId,
    });

    res.status(200).json({
      customToken,
      deviceId: result.deviceId,
      deviceName: result.deviceName,
      paired: true,
      serverTimeMs: Date.now(),
    });
  } catch (err: unknown) {
    const msg = (err as Error).message;
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Pairing code not found' });
      return;
    }
    if (msg === 'ALREADY_USED') {
      res.status(409).json({ error: 'Pairing code already used' });
      return;
    }
    if (msg === 'EXPIRED') {
      res.status(410).json({ error: 'Pairing code expired' });
      return;
    }
    logger.error('pairDevice error', err);
    res.status(500).json({ error: 'Internal error pairing device' });
  }
});

/**
 * Handles device heartbeat updates:
 * - Resets offline/unregistered alert flags when a fresh ping arrives.
 * - Detects if any of the 4 permissions flipped from true -> false and creates a Tamper event.
 */
export const onDevicePingUpdated = onDocumentUpdated('devices/{deviceId}', async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after) return;

  const deviceId = event.params.deviceId;
  const deviceRef = db.collection('devices').doc(deviceId);

  const beforePing = before.lastPingAt?.toMillis?.() ?? 0;
  const afterPing = after.lastPingAt?.toMillis?.() ?? 0;

  if (afterPing > beforePing) {
    const updates: Record<string, unknown> = {};
    if (after.status !== 'online') updates.status = 'online';
    if ((after.consecutiveMissedPings ?? 0) > 0) updates.consecutiveMissedPings = 0;
    if (after.offlineAlertSent === true) updates.offlineAlertSent = false;
    if (after.unregisteredAlertSent === true && after.fcmToken) updates.unregisteredAlertSent = false;

    if (Object.keys(updates).length > 0) {
      await deviceRef.update(updates);
    }
  }

  // Only alert on permission drop once paired
  if (after.paired !== true || !after.adminUid) return;

  const beforePerms = (before.permissions || {}) as Record<string, boolean>;
  const afterPerms = (after.permissions || {}) as Record<string, boolean>;
  const permLabels: Record<string, string> = {
    accessibility: 'Accessibility',
    usageAccess: 'Usage Access',
    vpn: 'VPN Filter',
    overlay: 'Display Over Apps',
  };

  for (const key of Object.keys(permLabels)) {
    if (beforePerms[key] === true && afterPerms[key] === false) {
      const eventRef = deviceRef.collection('events').doc();
      await eventRef.set({
        eventId: eventRef.id,
        type: 'permission_lost',
        detail: `${permLabels[key]} permission turned off`,
        packageName: null,
        severity: 'critical',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        alertSent: false,
      });
    }
  }
});

/**
 * Instant Request Alert + Server-side 10-minute cooldown enforcement per app.
 */
export const onRequestCreated = onDocumentCreated(
  'devices/{deviceId}/requests/{requestId}',
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const reqData = snap.data();
    const { deviceId, requestId } = event.params;

    const deviceSnap = await db.collection('devices').doc(deviceId).get();
    if (!deviceSnap.exists) return;
    const deviceData = deviceSnap.data()!;
    const adminUid: string | null = deviceData.adminUid || null;
    if (!adminUid) return;

    const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - REQUEST_COOLDOWN_MS);
    const recentSnap = await db
      .collection('devices')
      .doc(deviceId)
      .collection('requests')
      .where('packageName', '==', reqData.packageName)
      .where('createdAt', '>=', cutoff)
      .orderBy('createdAt', 'desc')
      .limit(2)
      .get();

    const otherRecent = recentSnap.docs.find((d) => d.id !== requestId);
    if (otherRecent) {
      await snap.ref.update({
        status: 'denied',
        resolvedAt: admin.firestore.FieldValue.serverTimestamp(),
        resolvedBy: 'cooldown_guard',
      });
      return;
    }

    const amountLabel =
      reqData.requestType === 'day_pass'
        ? 'Day Pass'
        : `${reqData.requestedMinutes} min`;
    const noteSuffix = reqData.note ? ` — "${reqData.note}"` : '';
    const actionToken = signNotificationActionToken({ deviceId, requestId, adminUid });

    const region = process.env.FUNCTION_REGION || 'us-central1';
    const projectId = process.env.GCLOUD_PROJECT || admin.app().options.projectId || 'phone-control-system';
    const actionEndpoint = `https://${region}-${projectId}.cloudfunctions.net/handleNotificationAction`;

    const personLabel = deviceData.ownerName || deviceData.name || 'Phone';
    await sendAdminAlert(adminUid, {
      title: `Time Request (${personLabel}): ${reqData.appName}`,
      body: `Requested ${amountLabel}${noteSuffix}`,
      tag: `request-${requestId}`,
      alertType: 'request',
      data: {
        deviceId,
        requestId,
        packageName: String(reqData.packageName || ''),
        actionToken,
        actionEndpoint,
      },
    });
  }
);

/**
 * When Admin approves a request, write authoritative server-time grant and wake the phone via FCM.
 */
export const onRequestUpdated = onDocumentUpdated(
  'devices/{deviceId}/requests/{requestId}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    if (before.status === 'pending' && after.status === 'approved') {
      const { deviceId, requestId } = event.params;
      const nowMs = Date.now();
      let expiresAtMs: number;

      if (after.requestType === 'day_pass') {
        const endOfDay = new Date(nowMs);
        endOfDay.setUTCHours(23, 59, 59, 999);
        expiresAtMs = Math.max(endOfDay.getTime(), nowMs + 60 * 60 * 1000);
      } else {
        const mins = Number(after.requestedMinutes) || 15;
        expiresAtMs = nowMs + mins * 60 * 1000;
      }

      const expiresTs = admin.firestore.Timestamp.fromMillis(expiresAtMs);
      const deviceRef = db.collection('devices').doc(deviceId);

      await Promise.all([
        deviceRef.collection('grants').doc(after.packageName).set({
          packageName: after.packageName,
          appName: after.appName || after.packageName,
          grantType: after.requestType,
          minutesGranted: after.requestType === 'day_pass' ? 0 : Number(after.requestedMinutes) || 15,
          grantedAt: admin.firestore.FieldValue.serverTimestamp(),
          expiresAt: expiresTs,
          requestId,
          revoked: false,
        }),
        event.data!.after.ref.update({
          expiresAt: expiresTs,
          resolvedAt: after.resolvedAt || admin.firestore.FieldValue.serverTimestamp(),
        }),
      ]);

      const deviceSnap = await deviceRef.get();
      await sendSilentWakeToDevice(deviceSnap.data()?.fcmToken, {
        type: 'GRANT_APPROVED',
        packageName: String(after.packageName),
        expiresAtMs: String(expiresAtMs),
        serverTimeMs: String(nowMs),
      });
    }
  }
);

/**
 * Quick Approve / Deny endpoint invoked directly by the Admin Web Push Service Worker.
 */
export const handleNotificationAction = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const action = req.body?.action === 'approve' ? 'approved' : req.body?.action === 'deny' ? 'denied' : null;
  if (!token || !action) {
    res.status(400).json({ error: 'Missing token or valid action' });
    return;
  }

  const verified = verifyNotificationActionToken(token);
  if (!verified) {
    res.status(403).json({ error: 'Invalid or expired action token' });
    return;
  }

  const reqRef = db
    .collection('devices')
    .doc(verified.deviceId)
    .collection('requests')
    .doc(verified.requestId);

  try {
    const updated = await db.runTransaction(async (tx) => {
      const snap = await tx.get(reqRef);
      if (!snap.exists) return 'not_found';
      if (snap.data()?.status !== 'pending') return 'already_resolved';

      tx.update(reqRef, {
        status: action,
        resolvedAt: admin.firestore.FieldValue.serverTimestamp(),
        resolvedBy: verified.adminUid,
      });
      return 'ok';
    });

    res.status(200).json({ result: updated, action });
  } catch (err) {
    logger.error('handleNotificationAction error', err);
    res.status(500).json({ error: 'Failed to process action' });
  }
});

/**
 * Instant Tamper Alert whenever a permission turns off or a blocked settings screen is opened.
 */
export const onTamperEventCreated = onDocumentCreated(
  'devices/{deviceId}/events/{eventId}',
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const data = snap.data();
    if (data.alertSent === true) return;
    if (data.severity !== 'warning' && data.severity !== 'critical') return;

    const { deviceId } = event.params;
    const deviceSnap = await db.collection('devices').doc(deviceId).get();
    if (!deviceSnap.exists) return;
    const deviceData = deviceSnap.data()!;
    if (!deviceData.adminUid) return;

    const personLabel = deviceData.ownerName || deviceData.name || 'Phone';
    const isOfflineType = data.type === 'offline_gap' || data.type === 'app_unregistered';
    const title = isOfflineType
      ? `Offline / Deleted Alert: ${personLabel}`
      : `Tamper Alert: ${personLabel}`;

    await sendAdminAlert(deviceData.adminUid, {
      title,
      body: String(data.detail || data.type),
      tag: `event-${snap.id}`,
      alertType: isOfflineType ? 'offline' : 'tamper',
      data: {
        deviceId,
        eventId: snap.id,
        eventType: String(data.type || ''),
      },
    });

    await snap.ref.update({ alertSent: true });
  }
);

/**
 * Wake phone immediately whenever admin edits global rules, app policies, self-locks, or groups.
 */
export const onRulesUpdated = onDocumentUpdated('devices/{deviceId}/config/rules', async (event) => {
  const deviceSnap = await db.collection('devices').doc(event.params.deviceId).get();
  await sendSilentWakeToDevice(deviceSnap.data()?.fcmToken, {
    type: 'RULES_UPDATED',
    serverTimeMs: String(Date.now()),
  });
});

export const onAppPolicyUpdated = onDocumentUpdated(
  'devices/{deviceId}/apps/{packageName}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const beforeTimeout = before.timeoutUntil?.toMillis?.() ?? 0;
    const afterTimeout = after.timeoutUntil?.toMillis?.() ?? 0;
    const beforeSelfLock = before.selfLockUntil?.toMillis?.() ?? 0;
    const afterSelfLock = after.selfLockUntil?.toMillis?.() ?? 0;
    const policyChanged =
      before.blocked !== after.blocked ||
      beforeTimeout !== afterTimeout ||
      beforeSelfLock !== afterSelfLock ||
      before.isNewPending !== after.isNewPending ||
      before.alwaysAllowed !== after.alwaysAllowed ||
      before.dailyLimitMinutes !== after.dailyLimitMinutes ||
      before.scheduleEnabled !== after.scheduleEnabled ||
      before.blockedStartHour !== after.blockedStartHour ||
      before.blockedEndHour !== after.blockedEndHour;

    if (!policyChanged) return;

    const deviceSnap = await db.collection('devices').doc(event.params.deviceId).get();
    await sendSilentWakeToDevice(deviceSnap.data()?.fcmToken, {
      type: 'RULES_UPDATED',
      packageName: event.params.packageName,
      serverTimeMs: String(Date.now()),
    });
  }
);

export const onGroupUpdated = onDocumentUpdated(
  'devices/{deviceId}/groups/{groupId}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const beforeLock = before.lockedUntil?.toMillis?.() ?? 0;
    const afterLock = after.lockedUntil?.toMillis?.() ?? 0;
    if (beforeLock === afterLock) return;

    const deviceSnap = await db.collection('devices').doc(event.params.deviceId).get();
    await sendSilentWakeToDevice(deviceSnap.data()?.fcmToken, {
      type: 'RULES_UPDATED',
      groupId: event.params.groupId,
      serverTimeMs: String(Date.now()),
    });
  }
);

/**
 * Scheduled every 5 minutes:
 * Checks paired devices for 3 consecutive missed pings (15+ minutes) & silent FCM delete check.
 */
export const checkDeviceHealth = onSchedule('every 5 minutes', async () => {
  const nowMs = Date.now();
  const devicesSnap = await db.collection('devices').where('paired', '==', true).get();

  for (const doc of devicesSnap.docs) {
    const device = doc.data();
    const deviceRef = doc.ref;
    const lastPingMs: number = device.lastPingAt?.toMillis?.() ?? 0;
    const elapsedMs = nowMs - lastPingMs;
    const missedCount = Math.floor(elapsedMs / PING_INTERVAL_MS);

    if (missedCount >= MISSED_PING_THRESHOLD) {
      const updates: Record<string, unknown> = {
        status: 'offline',
        consecutiveMissedPings: missedCount,
      };

      if (!device.offlineAlertSent) {
        updates.offlineAlertSent = true;
        const minsOffline = Math.round(elapsedMs / 60000);
        const eventRef = deviceRef.collection('events').doc();
        await eventRef.set({
          eventId: eventRef.id,
          type: 'offline_gap',
          detail: `Missed ${missedCount} pings in a row (${minsOffline} minutes since last check-in)`,
          packageName: null,
          severity: 'critical',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          alertSent: false,
        });
      }

      await deviceRef.update(updates);
    }

    if (device.fcmToken && !device.unregisteredAlertSent) {
      const pushResult = await sendSilentWakeToDevice(device.fcmToken, {
        type: 'SILENT_HEALTH_CHECK',
        serverTimeMs: String(nowMs),
      });

      if (pushResult === 'unregistered') {
        await deviceRef.update({
          status: 'unregistered',
          unregisteredAlertSent: true,
        });

        const eventRef = deviceRef.collection('events').doc();
        await eventRef.set({
          eventId: eventRef.id,
          type: 'app_unregistered',
          detail: 'Silent FCM push failed with unregistered token — app may have been deleted or wiped',
          packageName: null,
          severity: 'critical',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          alertSent: false,
        });
      }
    }
  }
});
