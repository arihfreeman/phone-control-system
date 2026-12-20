import React, { useEffect, useMemo, useState } from 'react';
import {
  doc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { auth, db, FUNCTIONS_BASE_URL } from '../firebase';
import { AppGroupDoc, AppPolicyDoc, DeviceDoc, GlobalRulesDoc } from '../types';
import { Toggle } from './Toggle';

interface ControlTabProps {
  adminUid: string;
  devices: DeviceDoc[];
  selectedDeviceId: string | null;
  onSelectDevice: (deviceId: string) => void;
  device: DeviceDoc | null;
  apps: AppPolicyDoc[];
  groups: AppGroupDoc[];
  rules: GlobalRulesDoc;
  onNotify: (msg: string) => void;
}

type AppFilter = 'all' | 'restricted' | 'allowed';

function pad2(n: number): string {
  return String(Math.max(0, Math.min(59, Math.floor(n)))).padStart(2, '0');
}

function parseTime(value: string): { hour: number; minute: number } {
  const [hStr, mStr] = value.split(':');
  return {
    hour: Math.max(0, Math.min(23, Number(hStr) || 0)),
    minute: Math.max(0, Math.min(59, Number(mStr) || 0)),
  };
}

function formatTimeLeft(untilMs: number, nowMs: number): string {
  const diffMin = Math.ceil((untilMs - nowMs) / 60_000);
  if (diffMin <= 0) return '';
  if (diffMin >= 60) {
    const hrs = Math.floor(diffMin / 60);
    const rem = diffMin % 60;
    return rem > 0 ? `${hrs}h ${rem}m left` : `${hrs}h left`;
  }
  return `${diffMin}m left`;
}

export const ControlTab: React.FC<ControlTabProps> = ({
  adminUid,
  devices,
  selectedDeviceId,
  onSelectDevice,
  device,
  apps,
  groups,
  rules,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [customCategory, setCustomCategory] = useState('');
  const [appFilter, setAppFilter] = useState<AppFilter>('all');
  const [expandedPkg, setExpandedPkg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  const [domainsText, setDomainsText] = useState('');
  const [wordsText, setWordsText] = useState('');
  const [savingFilter, setSavingFilter] = useState(false);

  // Real 6-digit pairing claim state
  const [showPairBox, setShowPairBox] = useState(false);
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairCategoryInput, setPairCategoryInput] = useState('Family');
  const [pairBusy, setPairBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setDomainsText((rules.allowedDomains || []).join('\n'));
  }, [rules.allowedDomains]);

  useEffect(() => {
    setWordsText((rules.blockedWords || []).join('\n'));
  }, [rules.blockedWords]);

  const categories = useMemo(() => {
    const base = new Set<string>(['All', 'Family', 'Students', 'Team', 'Unassigned']);
    devices.forEach((d) => {
      if (d.category) base.add(d.category);
    });
    return Array.from(base);
  }, [devices]);

  const visibleDevices = useMemo(() => {
    if (selectedCategory === 'All') return devices;
    return devices.filter((d) => (d.category || 'Unassigned') === selectedCategory);
  }, [devices, selectedCategory]);

  const filteredApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return apps
      .filter((a) => {
        const isTimedOut = (a.timeoutUntil?.toMillis() ?? 0) > nowMs;
        const isSelfLocked = (a.selfLockUntil?.toMillis() ?? 0) > nowMs;
        const isRestricted =
          a.blocked || isTimedOut || isSelfLocked || a.dailyLimitMinutes > 0 || a.scheduleEnabled;
        if (appFilter === 'restricted') return isRestricted;
        if (appFilter === 'allowed') return !a.blocked && !isTimedOut && !isSelfLocked;
        return true;
      })
      .filter(
        (a) =>
          !q ||
          a.appName.toLowerCase().includes(q) ||
          a.packageName.toLowerCase().includes(q)
      )
      .sort((a, b) => a.appName.localeCompare(b.appName));
  }, [apps, search, appFilter, nowMs]);

  async function handleClaimPairingCode(e: React.FormEvent) {
    e.preventDefault();
    setActionError(null);
    const cleanCode = pairCodeInput.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setActionError('Enter the 6-digit code shown on the Android phone.');
      return;
    }

    setPairBusy(true);
    try {
      const idToken = await auth.currentUser?.getIdToken(true);
      if (!idToken) throw new Error('Sign in again to pair a phone.');

      const res = await fetch(`${FUNCTIONS_BASE_URL}/claimPairingCode`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          code: cleanCode,
          category: pairCategoryInput.trim() || 'Unassigned',
        }),
      });

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Pairing failed (HTTP ${res.status})`);
      }

      setPairCodeInput('');
      setShowPairBox(false);
      if (body.deviceId) onSelectDevice(body.deviceId);
      onNotify(`Paired ${body.ownerName || 'Android phone'}.`);
    } catch (err: unknown) {
      setActionError((err as Error).message || 'Pairing failed.');
    } finally {
      setPairBusy(false);
    }
  }

  async function assignCategory(targetDevice: DeviceDoc, category: string) {
    const clean = category.trim().slice(0, 50);
    if (!clean) return;
    setActionError(null);
    try {
      await updateDoc(doc(db, 'devices', targetDevice.deviceId), { category: clean });
      onNotify(`Moved ${targetDevice.ownerName || targetDevice.name} to ${clean}.`);
    } catch (err: unknown) {
      setActionError(`Could not update category: ${(err as Error).message}`);
    }
  }

  async function updateApp(packageName: string, patch: Partial<AppPolicyDoc>) {
    if (!device) return;
    setActionError(null);
    try {
      await updateDoc(doc(db, 'devices', device.deviceId, 'apps', packageName), {
        ...patch,
        updatedAt: serverTimestamp(),
      });
    } catch (err: unknown) {
      setActionError(`Rule update failed: ${(err as Error).message}`);
    }
  }

  async function setAppTimeout(app: AppPolicyDoc, minutes: number | 'today' | null) {
    if (minutes === null) {
      await updateApp(app.packageName, { timeoutUntil: null, selfLockUntil: null });
      onNotify(`Unlocked ${app.appName}.`);
      return;
    }

    let untilMs: number;
    if (minutes === 'today') {
      const end = new Date();
      end.setHours(23, 59, 59, 999);
      untilMs = Math.max(end.getTime(), Date.now() + 60 * 60 * 1000);
    } else {
      untilMs = Date.now() + minutes * 60 * 1000;
    }

    const patch: Partial<AppPolicyDoc> = {
      timeoutUntil: Timestamp.fromMillis(untilMs),
      isNewPending: false,
    };
    if ((app.selfLockUntil?.toMillis() ?? 0) > nowMs) {
      patch.selfLockUntil = Timestamp.fromMillis(untilMs);
    }
    await updateApp(app.packageName, patch);
    onNotify(`Updated timer for ${app.appName}.`);
  }

  async function setGroupLock(group: AppGroupDoc, minutes: number | null) {
    if (!device) return;
    setActionError(null);
    try {
      const ref = doc(db, 'devices', device.deviceId, 'groups', group.groupId);
      if (minutes === null) {
        await updateDoc(ref, {
          lockedUntil: null,
          lockedBy: null,
          updatedAt: serverTimestamp(),
        });
        onNotify(`Unlocked group ${group.name}.`);
      } else {
        const untilMs = Date.now() + minutes * 60 * 1000;
        await updateDoc(ref, {
          lockedUntil: Timestamp.fromMillis(untilMs),
          lockedBy: 'admin',
          updatedAt: serverTimestamp(),
        });
        onNotify(`Locked group ${group.name} for ${minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`}.`);
      }
    } catch (err: unknown) {
      setActionError(`Group update failed: ${(err as Error).message}`);
    }
  }

  async function updateGlobalRules(patch: Partial<GlobalRulesDoc>) {
    if (!device) return;
    setActionError(null);
    try {
      await setDoc(
        doc(db, 'devices', device.deviceId, 'config', 'rules'),
        {
          ...rules,
          ...patch,
          updatedAt: serverTimestamp(),
          updatedBy: adminUid,
        },
        { merge: true }
      );
    } catch (err: unknown) {
      setActionError(`Could not save rules: ${(err as Error).message}`);
    }
  }

  async function saveFilters() {
    if (!device) return;
    setSavingFilter(true);
    setActionError(null);
    try {
      const allowedDomains = domainsText
        .split('\n')
        .map((s) =>
          s
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, '')
            .replace(/^www\./, '')
            .replace(/\/.*$/, '')
        )
        .filter(Boolean);
      const blockedWords = wordsText
        .split('\n')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      await updateGlobalRules({
        allowedDomains: Array.from(new Set(allowedDomains)),
        blockedWords: Array.from(new Set(blockedWords)),
      });
      onNotify('Website whitelist saved and pushed to phone.');
    } catch (err: unknown) {
      setActionError(`Could not save whitelist: ${(err as Error).message}`);
    } finally {
      setSavingFilter(false);
    }
  }

  function summarizeApp(app: AppPolicyDoc): string {
    if (app.alwaysAllowed) return 'Always Allowed';
    const parts: string[] = [];
    const selfMs = app.selfLockUntil?.toMillis() ?? 0;
    const timeoutMs = app.timeoutUntil?.toMillis() ?? 0;
    if (selfMs > nowMs) parts.push(`Self-Locked · ${formatTimeLeft(selfMs, nowMs)}`);
    if (app.blocked) parts.push('Blocked');
    if (timeoutMs > nowMs) parts.push(`Timed out · ${formatTimeLeft(timeoutMs, nowMs)}`);
    if (app.dailyLimitMinutes > 0) {
      parts.push(`${app.usedTodayMinutes || 0}/${app.dailyLimitMinutes}m today`);
    }
    if (app.scheduleEnabled) {
      parts.push(
        `Locked ${pad2(app.blockedStartHour)}:${pad2(app.blockedStartMinute)}–${pad2(app.blockedEndHour)}:${pad2(app.blockedEndMinute)}`
      );
    }
    return parts.length > 0 ? parts.join(' · ') : app.category || 'Allowed';
  }

  return (
    <>
      {actionError && <div className="notice">{actionError}</div>}

      {/* People & Real Pairing Section */}
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">People ({devices.length})</h2>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              setShowPairBox((v) => !v);
              setActionError(null);
            }}
          >
            {showPairBox ? 'Close' : '+ Pair Phone'}
          </button>
        </div>

        {(showPairBox || devices.length === 0) && (
          <form className="card" onSubmit={handleClaimPairingCode}>
            <div className="section-title">
              {devices.length === 0 ? 'No Phones Paired Yet' : 'Pair a New Android Phone'}
            </div>
            <p className="row-sub">
              Open Phone Control on the Android phone, create an account with Name and Password, then enter the 6-digit pairing code shown on the phone.
            </p>
            <div className="field-group">
              <label className="field-label" htmlFor="pair-code-input">
                6-Digit Pairing Code
              </label>
              <input
                id="pair-code-input"
                className="input mono"
                maxLength={6}
                inputMode="numeric"
                placeholder="123456"
                value={pairCodeInput}
                onChange={(e) => setPairCodeInput(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="pair-cat-input">
                Category
              </label>
              <input
                id="pair-cat-input"
                className="input"
                placeholder="Family"
                value={pairCategoryInput}
                onChange={(e) => setPairCategoryInput(e.target.value)}
              />
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={pairBusy || pairCodeInput.length !== 6}
            >
              {pairBusy ? 'Pairing...' : 'Pair Phone'}
            </button>
          </form>
        )}

        {devices.length > 0 && (
          <>
            <div className="btn-row">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`btn btn-small ${selectedCategory === cat ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="list">
              {visibleDevices.map((d) => {
                const isSelected = d.deviceId === selectedDeviceId;
                const displayName = d.ownerName || d.name;
                return (
                  <div
                    key={d.deviceId}
                    className="row row-clickable"
                    style={{
                      padding: '14px 12px',
                      background: isSelected ? 'var(--surface)' : 'transparent',
                      borderLeft: isSelected ? '2px solid var(--text)' : '2px solid transparent',
                    }}
                    onClick={() => onSelectDevice(d.deviceId)}
                  >
                    <div className="row-main">
                      <div className="row-info">
                        <div className="row-title">{displayName}</div>
                        <div className="row-sub">{d.category || 'Unassigned'}</div>
                      </div>
                      <span className="row-sub mono">
                        {d.status === 'online' ? `${d.batteryLevel}%` : d.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {device && (
          <div className="card" style={{ gap: 10, padding: 14 }}>
            <div className="field-label">
              Category for {device.ownerName || device.name}
            </div>
            <div className="btn-row">
              {['Family', 'Students', 'Team', 'Unassigned'].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`btn btn-small ${
                    (device.category || 'Unassigned') === cat ? 'btn-primary' : ''
                  }`}
                  onClick={() => assignCategory(device, cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                style={{ padding: '8px 10px', fontSize: 13 }}
                placeholder="Custom category..."
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  if (customCategory.trim()) {
                    assignCategory(device, customCategory);
                    setCustomCategory('');
                  }
                }}
              >
                Set
              </button>
            </div>
          </div>
        )}
      </section>

      {device && (
        <>
          {/* 1-Click App Groups (Auto-Groups + Custom Groups + Early Unlock / Timer Change) */}
          <section className="section">
            <h2 className="section-title">App Groups ({groups.length})</h2>
            {groups.length === 0 ? (
              <p className="row-sub">App groups will appear once the phone syncs its installed apps.</p>
            ) : (
              <div className="list">
                {groups.map((grp) => {
                  const lockMs = grp.lockedUntil?.toMillis() ?? 0;
                  const isLocked = lockMs > nowMs;
                  return (
                    <div key={grp.groupId} className="row">
                      <div className="row-main">
                        <div className="row-info">
                          <div className="row-title">{grp.name}</div>
                          <div className="row-sub">
                            {grp.packages.length} apps ·{' '}
                            {isLocked
                              ? `Locked (${formatTimeLeft(lockMs, nowMs)})`
                              : grp.isAutoGroup
                              ? 'Auto group'
                              : 'Custom group'}
                          </div>
                        </div>
                        {isLocked && (
                          <button
                            type="button"
                            className="btn btn-primary btn-small"
                            onClick={() => setGroupLock(grp, null)}
                          >
                            Unlock Early
                          </button>
                        )}
                      </div>
                      <div className="btn-row">
                        {[15, 30, 60, 120].map((m) => (
                          <button
                            key={m}
                            type="button"
                            className="btn btn-small"
                            onClick={() => setGroupLock(grp, m)}
                          >
                            {isLocked ? 'Set ' : 'Lock '}
                            {m >= 60 ? `${m / 60}h` : `${m}m`}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* All User-Installed Phone Apps (System Apps Hidden) */}
          <section className="section">
            <div className="section-header">
              <h2 className="section-title">User Apps ({filteredApps.length})</h2>
            </div>

            <input
              type="search"
              className="input"
              placeholder="Search apps..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <div className="btn-row">
              {(
                [
                  ['all', 'All'],
                  ['restricted', 'Locked / Timed Out'],
                  ['allowed', 'Allowed'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`btn btn-small ${appFilter === key ? 'btn-primary' : ''}`}
                  onClick={() => setAppFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {filteredApps.length === 0 ? (
              <p className="row-sub">No user apps synced yet.</p>
            ) : (
              <div className="list">
                {filteredApps.map((app) => {
                  const isOpen = expandedPkg === app.packageName;
                  const selfMs = app.selfLockUntil?.toMillis() ?? 0;
                  const timeoutMs = app.timeoutUntil?.toMillis() ?? 0;
                  const activeLockMs = Math.max(selfMs, timeoutMs);
                  const isTimed = activeLockMs > nowMs;

                  return (
                    <div key={app.packageName} className="row">
                      <div
                        className="row-main row-clickable"
                        onClick={() => setExpandedPkg(isOpen ? null : app.packageName)}
                      >
                        <div className="row-info">
                          <div className="row-title">{app.appName}</div>
                          <div className="row-sub">{summarizeApp(app)}</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          {isTimed && (
                            <button
                              type="button"
                              className="btn btn-primary btn-small"
                              onClick={(e) => {
                                e.stopPropagation();
                                setAppTimeout(app, null);
                              }}
                            >
                              Unlock
                            </button>
                          )}
                          <Toggle
                            label={`Block ${app.appName}`}
                            checked={app.blocked}
                            disabled={app.alwaysAllowed}
                            onChange={(next) =>
                              updateApp(app.packageName, {
                                blocked: next,
                                isNewPending: false,
                              })
                            }
                          />
                        </div>
                      </div>

                      {isOpen && (
                        <div className="app-detail">
                          <div className="row-sub mono">{app.packageName}</div>

                          <div className="row-main">
                            <span>Block right away</span>
                            <Toggle
                              label={`Instant block ${app.appName}`}
                              checked={app.blocked}
                              disabled={app.alwaysAllowed}
                              onChange={(next) =>
                                updateApp(app.packageName, { blocked: next })
                              }
                            />
                          </div>

                          {!app.alwaysAllowed && (
                            <div className="field-group">
                              <label className="field-label">
                                Timer / Self-Lock
                                {isTimed ? ` · Active (${formatTimeLeft(activeLockMs, nowMs)})` : ''}
                              </label>
                              <div className="btn-row">
                                {([15, 30, 60, 120] as const).map((m) => (
                                  <button
                                    key={m}
                                    type="button"
                                    className="btn btn-small"
                                    onClick={() => setAppTimeout(app, m)}
                                  >
                                    {m >= 60 ? `${m / 60}h` : `${m}m`}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  className="btn btn-small"
                                  onClick={() => setAppTimeout(app, 'today')}
                                >
                                  Today
                                </button>
                                {isTimed && (
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-small"
                                    onClick={() => setAppTimeout(app, null)}
                                  >
                                    Unlock Early
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          <div className="row-main">
                            <span>Always allowed</span>
                            <Toggle
                              label={`Always allow ${app.appName}`}
                              checked={app.alwaysAllowed}
                              onChange={(next) =>
                                updateApp(app.packageName, {
                                  alwaysAllowed: next,
                                  blocked: next ? false : app.blocked,
                                  timeoutUntil: next ? null : app.timeoutUntil ?? null,
                                  selfLockUntil: next ? null : app.selfLockUntil ?? null,
                                  isNewPending: false,
                                })
                              }
                            />
                          </div>

                          {!app.alwaysAllowed && (
                            <>
                              <div className="field-group">
                                <label className="field-label">
                                  Daily minutes (0 = unlimited) · Used today: {app.usedTodayMinutes || 0}m
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  max={1440}
                                  className="input"
                                  value={app.dailyLimitMinutes || 0}
                                  onChange={(e) =>
                                    updateApp(app.packageName, {
                                      dailyLimitMinutes: Math.max(0, Number(e.target.value) || 0),
                                    })
                                  }
                                />
                                <div className="btn-row">
                                  {[0, 15, 30, 60, 120].map((mins) => (
                                    <button
                                      key={mins}
                                      type="button"
                                      className={`btn btn-small ${
                                        (app.dailyLimitMinutes || 0) === mins ? 'btn-primary' : ''
                                      }`}
                                      onClick={() =>
                                        updateApp(app.packageName, {
                                          dailyLimitMinutes: mins,
                                        })
                                      }
                                    >
                                      {mins === 0 ? 'Off' : `${mins}m`}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="row-main">
                                <span>Block on set hours</span>
                                <Toggle
                                  label={`Schedule block ${app.appName}`}
                                  checked={Boolean(app.scheduleEnabled)}
                                  onChange={(next) =>
                                    updateApp(app.packageName, {
                                      scheduleEnabled: next,
                                    })
                                  }
                                />
                              </div>

                              {app.scheduleEnabled && (
                                <div className="inline-pair">
                                  <div className="field-group">
                                    <label className="field-label">Block From</label>
                                    <input
                                      type="time"
                                      className="input"
                                      value={`${pad2(app.blockedStartHour)}:${pad2(app.blockedStartMinute)}`}
                                      onChange={(e) => {
                                        const { hour, minute } = parseTime(e.target.value);
                                        updateApp(app.packageName, {
                                          blockedStartHour: hour,
                                          blockedStartMinute: minute,
                                        });
                                      }}
                                    />
                                  </div>
                                  <div className="field-group">
                                    <label className="field-label">Block Until</label>
                                    <input
                                      type="time"
                                      className="input"
                                      value={`${pad2(app.blockedEndHour)}:${pad2(app.blockedEndMinute)}`}
                                      onChange={(e) => {
                                        const { hour, minute } = parseTime(e.target.value);
                                        updateApp(app.packageName, {
                                          blockedEndHour: hour,
                                          blockedEndMinute: minute,
                                        });
                                      }}
                                    />
                                  </div>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Browser Whitelist & Word Filter */}
          <section className="section">
            <h2 className="section-title">Browser Whitelist & Word Filter</h2>

            <div className="list">
              <div className="row">
                <div className="row-main">
                  <div className="row-info">
                    <div className="row-title">Block adult sites</div>
                    <div className="row-sub">Family DNS + built-in blocklist</div>
                  </div>
                  <Toggle
                    label="Block adult sites"
                    checked={rules.blockAdultSites}
                    onChange={(next) => updateGlobalRules({ blockAdultSites: next })}
                  />
                </div>
              </div>

              <div className="row">
                <div className="row-main">
                  <div className="row-info">
                    <div className="row-title">Auto-lock newly installed apps</div>
                    <div className="row-sub">Off by default until enabled here</div>
                  </div>
                  <Toggle
                    label="Auto-lock new apps"
                    checked={rules.autoLockNewApps}
                    onChange={(next) => updateGlobalRules({ autoLockNewApps: next })}
                  />
                </div>
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="allowed-domains">
                Allowed websites — whitelist only (one domain per line)
              </label>
              <textarea
                id="allowed-domains"
                className="textarea"
                placeholder={'wikipedia.org\nkhanacademy.org'}
                value={domainsText}
                onChange={(e) => setDomainsText(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="blocked-words">
                Blocked words (one per line)
              </label>
              <textarea
                id="blocked-words"
                className="textarea"
                placeholder={'proxy\nvpn'}
                value={wordsText}
                onChange={(e) => setWordsText(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="btn btn-primary"
              disabled={savingFilter}
              onClick={saveFilters}
            >
              {savingFilter ? 'Saving...' : 'Save Whitelist & Filter'}
            </button>
          </section>
        </>
      )}
    </>
  );
};
