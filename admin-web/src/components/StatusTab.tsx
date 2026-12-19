import React, { useEffect, useState } from 'react';
import { arrayUnion, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, requestWebPushToken } from '../firebase';
import { AdminProfileDoc, DeviceDoc, TamperEventDoc } from '../types';
import { Toggle } from './Toggle';

interface StatusTabProps {
  adminUid: string;
  adminProfile: AdminProfileDoc | null;
  device: DeviceDoc | null;
  events: TamperEventDoc[];
  onNotify: (msg: string) => void;
}

function formatRelative(ms: number | null | undefined, nowMs: number): string {
  if (!ms) return 'Never';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const StatusTab: React.FC<StatusTabProps> = ({
  adminUid,
  adminProfile,
  device,
  events,
  onNotify,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  const [pushBusy, setPushBusy] = useState(false);
  const [alertEmail, setAlertEmail] = useState('');

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 10000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setAlertEmail(adminProfile?.alertEmail || adminProfile?.email || '');
  }, [adminProfile?.alertEmail, adminProfile?.email]);

  const hasWebPushToken = (adminProfile?.fcmTokens?.length ?? 0) > 0;

  async function handleEnablePush() {
    setPushBusy(true);
    try {
      const token = await requestWebPushToken();
      await setDoc(
        doc(db, 'admins', adminUid),
        {
          email: adminProfile?.email || alertEmail.trim() || 'admin@example.com',
          alertEmail: adminProfile?.alertEmail ?? null,
          emailAlertsEnabled: Boolean(adminProfile?.emailAlertsEnabled),
          fcmTokens: arrayUnion(token),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      onNotify('Web Push alerts enabled on this device.');
    } catch (err: unknown) {
      onNotify((err as Error).message || 'Could not enable Web Push.');
    } finally {
      setPushBusy(false);
    }
  }

  async function handleEmailToggle(next: boolean) {
    await setDoc(
      doc(db, 'admins', adminUid),
      {
        email: adminProfile?.email || alertEmail.trim() || 'admin@example.com',
        emailAlertsEnabled: next,
        alertEmail: alertEmail.trim() || null,
        fcmTokens: adminProfile?.fcmTokens || [],
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    onNotify(next ? 'Email alerts enabled.' : 'Email alerts turned off.');
  }

  async function saveAlertEmail() {
    await setDoc(
      doc(db, 'admins', adminUid),
      {
        email: adminProfile?.email || alertEmail.trim() || 'admin@example.com',
        emailAlertsEnabled: Boolean(adminProfile?.emailAlertsEnabled),
        alertEmail: alertEmail.trim() || null,
        fcmTokens: adminProfile?.fcmTokens || [],
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    onNotify('Alert email saved.');
  }

  const lastPingMs = device?.lastPingAt?.toMillis() ?? null;
  const perms = device?.permissions || {
    accessibility: false,
    usageAccess: false,
    vpn: false,
    overlay: false,
  };

  const permissionItems = [
    { key: 'accessibility', label: 'Accessibility', ok: perms.accessibility },
    { key: 'usageAccess', label: 'Usage Access', ok: perms.usageAccess },
    { key: 'vpn', label: 'VPN Filter', ok: perms.vpn },
    { key: 'overlay', label: 'Overlay', ok: perms.overlay },
  ];

  return (
    <>
      {/* Health & Last Check-in */}
      <section className="section">
        <h2 className="section-title">Phone Health</h2>
        {!device ? (
          <p className="row-sub">No phone paired yet.</p>
        ) : (
          <div className="list">
            <div className="row">
              <div className="row-main">
                <span>Last check-in</span>
                <span className="mono">
                  {formatRelative(lastPingMs, nowMs)}
                </span>
              </div>
              <div className="row-sub mono">
                {formatDateTime(lastPingMs)}
              </div>
            </div>

            <div className="row">
              <div className="row-main">
                <span>Connection</span>
                <span style={{ textTransform: 'capitalize' }}>
                  {device.status === 'unregistered'
                    ? 'App Unregistered'
                    : device.status}
                </span>
              </div>
            </div>

            <div className="row">
              <div className="row-main">
                <span>Battery</span>
                <span className="mono">
                  {device.batteryLevel}%{device.isCharging ? ' (Charging)' : ''}
                </span>
              </div>
            </div>

            <div className="row">
              <div className="row-main">
                <span>Device Owner Lock</span>
                <span>{device.deviceOwnerActive ? 'Active' : 'Off'}</span>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Permissions — Green/Red Dots */}
      {device && (
        <section className="section">
          <h2 className="section-title">Permissions</h2>
          <div className="list">
            {permissionItems.map((item) => (
              <div key={item.key} className="perm-row">
                <div className="perm-left">
                  <span
                    className={`status-dot ${
                      item.ok ? 'status-dot-green' : 'status-dot-red'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </div>
                <span className="row-sub">{item.ok ? 'On' : 'Off'}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Alerts (Web Push + Optional Email) */}
      <section className="section">
        <h2 className="section-title">Admin Alerts</h2>
        <div className="list">
          <div className="row">
            <div className="row-main">
              <div className="row-info">
                <div className="row-title">Web Push Alerts</div>
                <div className="row-sub">
                  {hasWebPushToken
                    ? `Enabled (${adminProfile?.fcmTokens.length} browser${
                        adminProfile?.fcmTokens.length === 1 ? '' : 's'
                      })`
                    : 'Off — enable for instant Approve/Deny and tamper alerts'}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-small"
                disabled={pushBusy}
                onClick={handleEnablePush}
              >
                {pushBusy ? '...' : hasWebPushToken ? 'Add Browser' : 'Enable'}
              </button>
            </div>
          </div>

          <div className="row">
            <div className="row-main">
              <div className="row-info">
                <div className="row-title">Email Alerts (Optional)</div>
                <div className="row-sub">Send tamper, offline, and request emails</div>
              </div>
              <Toggle
                label="Email alerts"
                checked={Boolean(adminProfile?.emailAlertsEnabled)}
                onChange={handleEmailToggle}
              />
            </div>

            {adminProfile?.emailAlertsEnabled && (
              <div className="btn-row" style={{ marginTop: 4 }}>
                <input
                  type="email"
                  className="input"
                  value={alertEmail}
                  onChange={(e) => setAlertEmail(e.target.value)}
                  placeholder="alerts@example.com"
                />
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={saveAlertEmail}
                >
                  Save Email
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Plain Bypass / Tamper Log */}
      <section className="section">
        <h2 className="section-title">Bypass & Tamper Log</h2>
        {events.length === 0 ? (
          <p className="row-sub">No bypass tries logged.</p>
        ) : (
          <div className="list">
            {events.map((ev) => (
              <div key={ev.eventId} className="row">
                <div className="row-info">
                  <div className="row-title">{ev.detail}</div>
                  <div className="row-sub mono">
                    {ev.type.replace(/_/g, ' ')} · {formatDateTime(ev.createdAt?.toMillis())}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
};
