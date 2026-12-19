import * as crypto from 'crypto';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';

export interface AlertPayload {
  title: string;
  body: string;
  tag: string;
  alertType: 'request' | 'tamper' | 'offline';
  data?: Record<string, string>;
}

interface ActionTokenPayload {
  deviceId: string;
  requestId: string;
  adminUid: string;
  exp: number;
}

function getSigningSecret(): string {
  return (
    process.env.ACTION_SIGNING_SECRET ||
    process.env.GCLOUD_PROJECT ||
    'phone-control-local-dev-secret'
  );
}

export function signNotificationActionToken(payload: Omit<ActionTokenPayload, 'exp'>): string {
  const full: ActionTokenPayload = {
    ...payload,
    exp: Date.now() + 24 * 60 * 60 * 1000, // 24 hours
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyNotificationActionToken(token: string): ActionTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as ActionTokenPayload;
    if (!parsed.deviceId || !parsed.requestId || !parsed.adminUid || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function sendOptionalEmail(to: string, subject: string, textBody: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ALERT_FROM_EMAIL || 'Phone Control <alerts@resend.dev>';
  if (!apiKey) {
    logger.info('RESEND_API_KEY not configured; skipping optional email alert.');
    return;
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text: textBody,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      logger.error('Failed to send optional email alert', { status: res.status, errText });
    }
  } catch (err) {
    logger.error('Error sending optional email alert', err);
  }
}

export async function sendAdminAlert(adminUid: string, payload: AlertPayload): Promise<void> {
  const db = admin.firestore();
  const adminRef = db.collection('admins').doc(adminUid);
  const adminSnap = await adminRef.get();
  if (!adminSnap.exists) {
    logger.warn('Admin profile not found for alert', { adminUid });
    return;
  }

  const adminData = adminSnap.data() || {};
  const tokens: string[] = Array.isArray(adminData.fcmTokens) ? adminData.fcmTokens : [];

  // 1. Web Push via FCM
  if (tokens.length > 0) {
    const dataPayload: Record<string, string> = {
      title: payload.title,
      body: payload.body,
      tag: payload.tag,
      alertType: payload.alertType,
      ...(payload.data || {}),
    };

    const response = await admin.messaging().sendEachForMulticast({
      tokens,
      data: dataPayload,
      webpush: {
        headers: {
          Urgency: 'high',
          TTL: '3600',
        },
      },
    });

    const invalidTokens: string[] = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success && resp.error) {
        const code = resp.error.code;
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          invalidTokens.push(tokens[idx]);
        } else {
          logger.warn('Admin web push send error', { code, message: resp.error.message });
        }
      }
    });

    if (invalidTokens.length > 0) {
      await adminRef.update({
        fcmTokens: admin.firestore.FieldValue.arrayRemove(...invalidTokens),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
  }

  // 2. Optional Email Alert
  const emailEnabled = Boolean(adminData.emailAlertsEnabled);
  const alertEmail = typeof adminData.alertEmail === 'string' && adminData.alertEmail.trim()
    ? adminData.alertEmail.trim()
    : (typeof adminData.email === 'string' ? adminData.email.trim() : '');

  if (emailEnabled && alertEmail) {
    await sendOptionalEmail(alertEmail, payload.title, payload.body);
  }
}

export async function sendSilentWakeToDevice(
  deviceFcmToken: string | null | undefined,
  data: Record<string, string>
): Promise<'ok' | 'unregistered' | 'skipped' | 'error'> {
  if (!deviceFcmToken) return 'skipped';

  try {
    await admin.messaging().send({
      token: deviceFcmToken,
      data,
      android: {
        priority: 'high',
        ttl: 300 * 1000,
      },
    });
    return 'ok';
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (
      code === 'messaging/registration-token-not-registered' ||
      code === 'messaging/invalid-registration-token'
    ) {
      return 'unregistered';
    }
    logger.warn('Silent FCM wake error', { code, err });
    return 'error';
  }
}
