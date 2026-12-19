import React, { useEffect, useMemo, useState } from 'react';
import {
  doc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../firebase';
import { AppPolicyDoc, DeviceDoc, GlobalRulesDoc } from '../types';
import { Toggle } from './Toggle';

interface ControlTabProps {
  adminUid: string;
  devices: DeviceDoc[];
  selectedDeviceId: string | null;
  onSelectDevice: (deviceId: string) => void;
  device: DeviceDoc | null;
  apps: AppPolicyDoc[];
  rules: GlobalRulesDoc;
  onNotify: (msg: string) => void;
}

type AppFilter = 'all' | 'restricted' | 'allowed';

function pad2(n: number): string {
  return String(Math.max(0, Math.min(59, Math.floor(n)))).padStart(2, '0');
}

function parseTime(value: string): { hour: number; minute: number } {
  const [hStr, mStr] = value.split(':');
  const hour = Math.max(0, Math.min(23, Number(hStr) || 0));
  const minute = Math.max(0, Math.min(59, Number(mStr) || 0));
  return { hour, minute };
}

function formatTimeoutLeft(untilMs: number, nowMs: number): string {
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

  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState('Main Phone');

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

  const pendingNewApps = useMemo(
    () => apps.filter((a) => a.isNewPending),
    [apps]
  );

  const filteredApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return apps
      .filter((a) => !a.isNewPending)
      .filter((a) => {
        const isTimedOut = (a.timeoutUntil?.toMillis() ?? 0) > nowMs;
        const isRestricted = a.blocked || isTimedOut || a.dailyLimitMinutes > 0 || a.scheduleEnabled;
        if (appFilter === 'restricted') return isRestricted;
        if (appFilter === 'allowed') return !a.blocked && !isTimedOut;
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

  async function generatePairingCode() {
    setPairingBusy(true);
    try {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const deviceId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

      await setDoc(doc(db, 'pairingCodes', code), {
        code,
        adminUid,
        deviceId,
        deviceName: newDeviceName.trim() || 'Controlled Phone',
        used: false,
        expiresAt: Timestamp.fromMillis(Date.now() + 15 * 60 * 1000),
        createdAt: serverTimestamp(),
      });
      setPairingCode(code);
      onNotify('Pairing code ready (valid for 15 minutes).');
    } catch {
      onNotify('Failed to generate pairing code.');
    } finally {
      setPairingBusy(false);
    }
  }

  async function updateApp(packageName: string, patch: Partial<AppPolicyDoc>) {
    if (!device) return;
    await updateDoc(doc(db, 'devices', device.deviceId, 'apps', packageName), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  }

  async function setAppTimeout(app: AppPolicyDoc, minutes: number | 'today' | null) {
    if (minutes === null) {
      await updateApp(app.packageName, { timeoutUntil: null });
      onNotify(`Cleared timeout for ${app.appName}.`);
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

    await updateApp(app.packageName, {
      timeoutUntil: Timestamp.fromMillis(untilMs),
      isNewPending: false,
    });
    const label = minutes === 'today' ? 'until midnight' : `for ${minutes}m`;
    onNotify(`Timed out ${app.appName} ${label}.`);
  }

  async function updateGlobalRules(patch: Partial<GlobalRulesDoc>) {
    if (!device) return;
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
  }

  async function saveFilters() {
    if (!device) return;
    setSavingFilter(true);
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
    } catch {
      onNotify('Could not save filter.');
    } finally {
      setSavingFilter(false);
    }
  }

  function summarizeApp(app: AppPolicyDoc): string {
    if (app.isAlwaysAllowedSystem || app.alwaysAllowed) return 'Always Allowed';
    const parts: string[] = [];
    if (app.blocked) parts.push('Blocked');
    const timeoutMs = app.timeoutUntil?.toMillis() ?? 0;
    if (timeoutMs > nowMs) {
      parts.push(`Timed out · ${formatTimeoutLeft(timeoutMs, nowMs)}`);
    }
    if (app.dailyLimitMinutes > 0) {
      parts.push(`${app.usedTodayMinutes || 0}/${app.dailyLimitMinutes}m today`);
    }
    if (app.scheduleEnabled) {
      parts.push(
        `Locked ${pad2(app.blockedStartHour)}:${pad2(app.blockedStartMinute)}–${pad2(app.blockedEndHour)}:${pad2(app.blockedEndMinute)}`
      );
    }
    return parts.length > 0 ? parts.join(' · ') : 'Allowed';
  }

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

  async function assignCategory(targetDevice: DeviceDoc, category: string) {
    const clean = category.trim().slice(0, 50);
    if (!clean) return;
    await updateDoc(doc(db, 'devices', targetDevice.deviceId), { category: clean });
    onNotify(`Moved ${targetDevice.ownerName || targetDevice.name} to ${clean}.`);
  }

  return (
    <>
      {/* Categorized People / Filtered Phones Roster */}
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">People & Phones ({devices.length})</h2>
          {!pairingCode && (
            <button
              type="button"
              className="text-btn"
              disabled={pairingBusy}
              onClick={generatePairingCode}
            >
              Pair Code
            </button>
          )}
        </div>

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
                        <div className="row-sub">
                          {d.category || 'Unassigned'}
                          {d.ownerPhone ? ` · ${d.ownerPhone}` : ''}
                          {d.ownerEmail ? ` · ${d.ownerEmail}` : ''}
                        </div>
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

        {!device && !pairingCode && (
          <div className="card">
            <p className="row-sub">
              No phones signed up yet. Install the Android APK on a phone and create an account with Name, Phone Number, Email, and Password — or generate a 6-digit pairing code.
            </p>
            <div className="field-group">
              <label className="field-label" htmlFor="device-name">
                Phone Name
              </label>
              <input
                id="device-name"
                className="input"
                value={newDeviceName}
                onChange={(e) => setNewDeviceName(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={pairingBusy}
              onClick={generatePairingCode}
            >
              {pairingBusy ? 'Creating...' : 'Generate 6-Digit Pairing Code'}
            </button>
          </div>
        )}

        {pairingCode && (
          <div className="card">
            <div className="row-sub">Enter this code on the Android phone (expires in 15 min):</div>
            <div className="pairing-code">{pairingCode}</div>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => setPairingCode(null)}
            >
              Close
            </button>
          </div>
        )}
      </section>

      {device && (
        <>
          {pendingNewApps.length > 0 && (
            <section className="section">
              <div className="section-header">
                <h2 className="section-title">New Apps Waiting ({pendingNewApps.length})</h2>
              </div>
              <div className="list">
                {pendingNewApps.map((app) => (
                  <div key={app.packageName} className="row">
                    <div className="row-main">
                      <div className="row-info">
                        <div className="row-title">{app.appName}</div>
                        <div className="row-sub mono">{app.packageName}</div>
                      </div>
                    </div>
                    <div className="btn-row-stretch">
                      <button
                        type="button"
                        className="btn btn-primary btn-small"
                        onClick={() =>
                          updateApp(app.packageName, {
                            isNewPending: false,
                            blocked: false,
                          })
                        }
                      >
                        Allow App
                      </button>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() =>
                          updateApp(app.packageName, {
                            isNewPending: false,
                            blocked: true,
                          })
                        }
                      >
                        Keep Blocked
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* All Apps Synced From Filtered Phone */}
          <section className="section">
            <div className="section-header">
              <h2 className="section-title">All Phone Apps ({filteredApps.length})</h2>
            </div>

            <input
              type="search"
              className="input"
              placeholder="Search phone apps..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <div className="btn-row">
              {(
                [
                  ['all', 'All'],
                  ['restricted', 'Blocked / Timed Out'],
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
              <p className="row-sub">No matching apps.</p>
            ) : (
              <div className="list">
                {filteredApps.map((app) => {
                  const isOpen = expandedPkg === app.packageName;
                  const isLockedSafe = app.isAlwaysAllowedSystem;
                  const timeoutMs = app.timeoutUntil?.toMillis() ?? 0;
                  const isTimedOut = timeoutMs > nowMs;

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
                          {!isLockedSafe && !app.alwaysAllowed && (
                            <button
                              type="button"
                              className={`btn btn-small ${isTimedOut ? 'btn-primary' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedPkg(app.packageName);
                              }}
                            >
                              {isTimedOut ? formatTimeoutLeft(timeoutMs, nowMs) : 'Timeout'}
                            </button>
                          )}
                          <Toggle
                            label={`Block ${app.appName}`}
                            checked={app.blocked}
                            disabled={isLockedSafe || app.alwaysAllowed}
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
                              disabled={isLockedSafe || app.alwaysAllowed}
                              onChange={(next) =>
                                updateApp(app.packageName, { blocked: next })
                              }
                            />
                          </div>

                          {!isLockedSafe && !app.alwaysAllowed && (
                            <div className="field-group">
                              <label className="field-label">
                                Timeout now
                                {isTimedOut
                                  ? ` · Active (${formatTimeoutLeft(timeoutMs, nowMs)})`
                                  : ''}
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
                                {isTimedOut && (
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-small"
                                    onClick={() => setAppTimeout(app, null)}
                                  >
                                    Clear Timeout
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          <div className="row-main">
                            <span>
                              Always allowed{isLockedSafe ? ' (Phone / 911)' : ''}
                            </span>
                            <Toggle
                              label={`Always allow ${app.appName}`}
                              checked={isLockedSafe || app.alwaysAllowed}
                              disabled={isLockedSafe}
                              onChange={(next) =>
                                updateApp(app.packageName, {
                                  alwaysAllowed: next,
                                  blocked: next ? false : app.blocked,
                                  timeoutUntil: next ? null : app.timeoutUntil ?? null,
                                  isNewPending: false,
                                })
                              }
                            />
                          </div>

                          {!isLockedSafe && !app.alwaysAllowed && (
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

          <section className="section">
            <h2 className="section-title">Browser Whitelist & Word Filter</h2>

            <div className="list">
              <div className="row">
                <div className="row-main">
                  <div className="row-info">
                    <div className="row-title">Block adult sites</div>
                    <div className="row-sub">Built-in domain blocklist + family DNS</div>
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
                    <div className="row-title">Auto-lock new apps</div>
                    <div className="row-sub">Lock every newly installed app until allowed</div>
                  </div>
                  <Toggle
                    label="Auto-lock new apps"
                    checked={rules.autoLockNewApps}
                    onChange={(next) => updateGlobalRules({ autoLockNewApps: next })}
                  />
                </div>
              </div>

              <div className="row">
                <div className="row-main">
                  <div className="row-info">
                    <div className="row-title">Block Play Store</div>
                    <div className="row-sub">Prevent downloading new apps</div>
                  </div>
                  <Toggle
                    label="Block Play Store"
                    checked={rules.blockPlayStore}
                    onChange={(next) => updateGlobalRules({ blockPlayStore: next })}
                  />
                </div>
              </div>

              <div className="row">
                <div className="row-main">
                  <div className="row-info">
                    <div className="row-title">Block APK installs</div>
                    <div className="row-sub">Prevent sideloading packages</div>
                  </div>
                  <Toggle
                    label="Block APK installs"
                    checked={rules.blockApkInstalls}
                    onChange={(next) => updateGlobalRules({ blockApkInstalls: next })}
                  />
                </div>
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="allowed-domains">
                Allowed websites — whitelist only (one domain per line; all other sites are blocked)
              </label>
              <textarea
                id="allowed-domains"
                className="textarea"
                placeholder={'wikipedia.org\nkhanacademy.org\nclassroom.google.com'}
                value={domainsText}
                onChange={(e) => setDomainsText(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="blocked-words">
                Blocked words (blocked even on allowed sites)
              </label>
              <textarea
                id="blocked-words"
                className="textarea"
                placeholder={'proxy\nvpn\nunblock'}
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
