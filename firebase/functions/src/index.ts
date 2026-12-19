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
 * Self-registration endpoint for a filtered Android phone user:
 * Creates a Firebase Auth account (Email + Password) with Name & Phone Number,
 * assigns custom claims { role: 'device', deviceId }, attaches the phone to the admin dashboard,
 * and returns a customToken so the phone stays signed in permanently.
 */
export const registerFilteredUser = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const phoneNumber = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : null;
  const appVersion = typeof req.body?.appVersion === 'string' ? req.body.appVersion.trim() : '1.0.0';

  if (name.length < 1 || name.length > 100) {
    res.status(400).json({ error: 'Please enter a valid name.' });
    return;
  }
  if (phoneNumber.length < 5 || phoneNumber.length > 32) {
    res.status(400).json({ error: 'Please enter a valid phone number.' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }

  try {
    // Attach to the primary admin account (admins collection or DEFAULT_ADMIN_UID env)
    let adminUid = process.env.DEFAULT_ADMIN_UID || '';
    if (!adminUid) {
      const adminsSnap = await db.collection('admins').limit(1).get();
      if (adminsSnap.empty) {
        res.status(503).json({ error: 'Admin account not initialized yet.' });
        return;
      }
      adminUid = adminsSnap.docs[0].id;
    }

    const userRecord = await admin.auth().createUser({
      email,
      password,
      displayName: name,
    });

    const deviceId = `dev_${crypto.randomUUID().replace(/-/g, '')}`;
    await admin.auth().setCustomUserClaims(userRecord.uid, {
      role: 'device',
      deviceId,
    });

    const nowTs = admin.firestore.FieldValue.serverTimestamp();
    const deviceRef = db.collection('devices').doc(deviceId);
    const batch = db.batch();

    batch.set(deviceRef, {
      deviceId,
      name: `${name}'s Phone`,
      ownerUid: userRecord.uid,
      ownerName: name,
      ownerPhone: phoneNumber,
      ownerEmail: email,
      category: 'Unassigned',
      adminUid,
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

    batch.set(deviceRef.collection('config').doc('rules'), {
      allowedDomains: [],
      blockedWords: [],
      blockAdultSites: true,
      blockPlayStore: true,
      blockApkInstalls: true,
      autoLockNewApps: true,
      alwaysAllowedPackages: [],
      updatedAt: nowTs,
      updatedBy: adminUid,
    });

    await batch.commit();

    res.status(200).json({
      deviceId,
      deviceName: `${name}'s Phone`,
      ownerName: name,
      serverTimeMs: Date.now(),
    });
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/email-already-exists') {
      res.status(409).json({ error: 'An account with this email already exists. Use Sign In.' });
      return;
    }
    logger.error('registerFilteredUser error', err);
    res.status(500).json({ error: 'Failed to create account.' });
  }
});

/**
 * Pairs an Android device using a 6-digit admin-generated pairing code.
 * Returns a Firebase Custom Auth Token scoped strictly to { role: 'device', deviceId }.
 * Admin email/password is NEVER entered on the controlled phone.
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

  const codeRef = db.collection('pairingCodes').doc(code);

  try {
    const result = await db.runTransaction(async (tx) => {
      const codeSnap = await tx.get(codeRef);
      if (!codeSnap.exists) {
        throw new Error('NOT_FOUND');
      }
      const data = codeSnap.data()!;
      if (data.used === true) {
        throw new Error('ALREADY_USED');
      }
      const expiresAt = data.expiresAt?.toMillis?.() ?? 0;
      if (Date.now() > expiresAt) {
        throw new Error('EXPIRED');
      }

      const deviceId: string = data.deviceId;
      const adminUid: string = data.adminUid;
      const deviceName: string = data.deviceName || 'Controlled Phone';
      const nowTs = admin.firestore.FieldValue.serverTimestamp();

      tx.update(codeRef, { used: true, usedAt: nowTs });

      const deviceRef = db.collection('devices').doc(deviceId);
      tx.set(
        deviceRef,
        {
          deviceId,
          name: deviceName,
          adminUid,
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
          blockPlayStore: true,
          blockApkInstalls: true,
          autoLockNewApps: true,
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

  // Reset offline tracking when a fresh heartbeat arrives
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

  // Server-side permission drop detection (in addition to phone-side tamper reporting)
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
    const adminUid: string = deviceData.adminUid;

    // Enforce 10-minute cooldown server-side for the same package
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
      logger.info('Auto-denied spam request within 10-minute cooldown', {
        deviceId,
        requestId,
        packageName: reqData.packageName,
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
    const projectId = process.env.GCLOUD_PROJECT || admin.app().options.projectId || '';
    const actionEndpoint = projectId
      ? `https://${region}-${projectId}.cloudfunctions.net/handleNotificationAction`
      : '';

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
        // Ensure at least 60 minutes if requested late in UTC day; local day end handled cleanly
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
      const fcmToken = deviceSnap.data()?.fcmToken;
      await sendSilentWakeToDevice(fcmToken, {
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
 * Wake phone immediately whenever admin edits global rules or app policies.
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

    // Only wake device if admin policy fields changed (not usage counter updates from device)
    const beforeTimeout = before.timeoutUntil?.toMillis?.() ?? 0;
    const afterTimeout = after.timeoutUntil?.toMillis?.() ?? 0;
    const policyChanged =
      before.blocked !== after.blocked ||
      beforeTimeout !== afterTimeout ||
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

/**
 * Scheduled every 5 minutes:
 * 1. Checks if 3 pings in a row are missed (15+ minutes) -> logs offline_gap & alerts admin.
 * 2. Sends a silent FCM data-only check -> if token is unregistered, logs app_unregistered & alerts admin.
 */
export const checkDeviceHealth = onSchedule('every 5 minutes', async () => {
  const nowMs = Date.now();
  const devicesSnap = await db.collection('devices').get();

  for (const doc of devicesSnap.docs) {
    const device = doc.data();
    const deviceRef = doc.ref;
    const lastPingMs: number = device.lastPingAt?.toMillis?.() ?? 0;
    const elapsedMs = nowMs - lastPingMs;
    const missedCount = Math.floor(elapsedMs / PING_INTERVAL_MS);

    // 1. Check for 3 consecutive missed pings (15 minutes)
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

    // 2. Silent FCM check to detect app uninstall / cleared app data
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
