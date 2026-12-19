import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, Timestamp, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { ActiveGrantDoc, DeviceDoc, TimeRequestDoc } from '../types';

interface RequestsTabProps {
  adminUid: string;
  device: DeviceDoc | null;
  requests: TimeRequestDoc[];
  grants: ActiveGrantDoc[];
  onNotify: (msg: string) => void;
}

function formatTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatRemaining(expiresMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresMs - nowMs) / 1000));
  if (diffSec === 0) return 'Expired';
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m left`;
  if (mins > 0) return `${mins}m ${secs}s left`;
  return `${secs}s left`;
}

export const RequestsTab: React.FC<RequestsTabProps> = ({
  adminUid,
  device,
  requests,
  grants,
  onNotify,
}) => {
  const [nowMs, setNowMs] = useState(Date.now());
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  if (!device) {
    return <p className="row-sub">Pair a phone in the Control tab to receive requests.</p>;
  }

  const pending = requests.filter((r) => r.status === 'pending');
  const history = requests.filter((r) => r.status !== 'pending').slice(0, 30);
  const activeGrants = grants.filter(
    (g) => !g.revoked && g.expiresAt && g.expiresAt.toMillis() > nowMs
  );

  async function resolveRequest(req: TimeRequestDoc, status: 'approved' | 'denied') {
    if (!device) return;
    setBusyId(req.requestId);
    try {
      const nowMs = Date.now();
      let expiresAt: Timestamp | null = null;
      if (status === 'approved') {
        if (req.requestType === 'day_pass') {
          const endOfDay = new Date(nowMs);
          endOfDay.setHours(23, 59, 59, 999);
          expiresAt = Timestamp.fromMillis(
            Math.max(endOfDay.getTime(), nowMs + 60 * 60 * 1000)
          );
        } else {
          const mins = req.requestedMinutes || 15;
          expiresAt = Timestamp.fromMillis(nowMs + mins * 60 * 1000);
        }
      }

      await updateDoc(doc(db, 'devices', device.deviceId, 'requests', req.requestId), {
        status,
        resolvedAt: serverTimestamp(),
        resolvedBy: adminUid,
        expiresAt,
      });
      onNotify(
        status === 'approved'
          ? `Approved ${req.appName}.`
          : `Denied ${req.appName}.`
      );
    } catch {
      onNotify('Failed to update request.');
    } finally {
      setBusyId(null);
    }
  }

  async function revokeGrant(grant: ActiveGrantDoc) {
    if (!device) return;
    await updateDoc(doc(db, 'devices', device.deviceId, 'grants', grant.packageName), {
      revoked: true,
    });
    onNotify(`Locked ${grant.appName}.`);
  }

  return (
    <>
      {/* Pending Requests */}
      <section className="section">
        <h2 className="section-title">Pending ({pending.length})</h2>
        {pending.length === 0 ? (
          <p className="row-sub">No pending requests.</p>
        ) : (
          <div className="list">
            {pending.map((req) => {
              const amount =
                req.requestType === 'day_pass'
                  ? 'Day Pass'
                  : `${req.requestedMinutes} minutes`;
              return (
                <div key={req.requestId} className="row">
                  <div className="row-info">
                    <div className="row-title">
                      {req.appName} — {amount}
                    </div>
                    {req.note && <div className="row-sub">“{req.note}”</div>}
                    <div className="row-sub mono">
                      Requested at {formatTime(req.createdAt?.toMillis())}
                    </div>
                  </div>
                  <div className="btn-row-stretch">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busyId === req.requestId}
                      onClick={() => resolveRequest(req, 'approved')}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busyId === req.requestId}
                      onClick={() => resolveRequest(req, 'denied')}
                    >
                      Deny
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Approved Grants */}
      {activeGrants.length > 0 && (
        <section className="section">
          <h2 className="section-title">Active Time ({activeGrants.length})</h2>
          <div className="list">
            {activeGrants.map((grant) => (
              <div key={grant.packageName} className="row">
                <div className="row-main">
                  <div className="row-info">
                    <div className="row-title">{grant.appName}</div>
                    <div className="row-sub mono">
                      {grant.grantType === 'day_pass' ? 'Day Pass · ' : ''}
                      {grant.expiresAt
                        ? formatRemaining(grant.expiresAt.toMillis(), nowMs)
                        : 'Active'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => revokeGrant(grant)}
                  >
                    Lock Now
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recent History */}
      <section className="section">
        <h2 className="section-title">History</h2>
        {history.length === 0 ? (
          <p className="row-sub">No past requests.</p>
        ) : (
          <div className="list">
            {history.map((req) => {
              const amount =
                req.requestType === 'day_pass'
                  ? 'Day Pass'
                  : `${req.requestedMinutes}m`;
              return (
                <div key={req.requestId} className="row">
                  <div className="row-main">
                    <div className="row-info">
                      <div className="row-title">
                        {req.appName} · {amount}
                      </div>
                      {req.note && <div className="row-sub">{req.note}</div>}
                      <div className="row-sub mono">
                        {formatTime(req.createdAt?.toMillis())}
                      </div>
                    </div>
                    <span className="row-sub" style={{ textTransform: 'capitalize' }}>
                      {req.status}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
};
