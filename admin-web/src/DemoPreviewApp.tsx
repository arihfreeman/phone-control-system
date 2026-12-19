import React, { useEffect, useMemo, useState } from 'react';
import { Toggle } from './components/Toggle';
import {
  DemoSystemState,
  formatRemainingMs,
  loadDemoState,
  saveDemoState,
  SyncedPersonDevice,
  SyncedPhoneApp,
  SyncedRequest,
} from './demoStore';

type TabKey = 'control' | 'requests' | 'status';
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

export const DemoPreviewApp: React.FC<{
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  initialSignedIn?: boolean;
}> = ({ theme, onToggleTheme, initialSignedIn = true }) => {
  const [signedIn, setSignedIn] = useState(initialSignedIn);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);

  const [tab, setTab] = useState<TabKey>('control');
  const [state, setState] = useState<DemoSystemState>(() => loadDemoState());
  const [nowMs, setNowMs] = useState(Date.now());

  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedPersonId, setSelectedPersonId] = useState<string>(
    () => loadDemoState().people[0]?.id || ''
  );
  const [customCategory, setCustomCategory] = useState('');

  const [expandedPkg, setExpandedPkg] = useState<string | null>('com.google.android.youtube');
  const [search, setSearch] = useState('');
  const [appFilter, setAppFilter] = useState<AppFilter>('all');

  const [emailAlerts, setEmailAlerts] = useState(false);
  const [alertEmail, setAlertEmail] = useState('resultswillshow@gmail.com');
  const [webPushOn, setWebPushOn] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  // Live cross-tab sync when someone signs up or requests time on ?phone=1
  useEffect(() => {
    const onStorage = () => {
      const latest = loadDemoState();
      setState(latest);
      if (!latest.people.some((p) => p.id === selectedPersonId) && latest.people[0]) {
        setSelectedPersonId(latest.people[0].id);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [selectedPersonId]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All', 'Family', 'Students', 'Team', 'Unassigned']);
    state.people.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set);
  }, [state.people]);

  const visiblePeople = useMemo(() => {
    if (selectedCategory === 'All') return state.people;
    return state.people.filter((p) => (p.category || 'Unassigned') === selectedCategory);
  }, [state.people, selectedCategory]);

  const activePerson: SyncedPersonDevice | null =
    state.people.find((p) => p.id === selectedPersonId) || state.people[0] || null;

  function commit(updater: (prev: DemoSystemState) => DemoSystemState) {
    setState((prev) => {
      const next = updater(prev);
      saveDemoState(next);
      return next;
    });
  }

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3200);
  }

  function updatePerson(personId: string, updater: (p: SyncedPersonDevice) => SyncedPersonDevice) {
    commit((prev) => ({
      ...prev,
      people: prev.people.map((p) => (p.id === personId ? updater(p) : p)),
    }));
  }

  function assignCategory(person: SyncedPersonDevice, nextCategory: string) {
    const clean = nextCategory.trim().slice(0, 50);
    if (!clean) return;
    commit((prev) => ({
      ...prev,
      people: prev.people.map((p) => (p.id === person.id ? { ...p, category: clean } : p)),
      requests: prev.requests.map((r) =>
        r.personId === person.id ? { ...r, personCategory: clean } : r
      ),
    }));
    showToast(`Moved ${person.name} to ${clean}.`);
  }

  function updateApp(pkg: string, patch: Partial<SyncedPhoneApp>) {
    if (!activePerson) return;
    updatePerson(activePerson.id, (p) => ({
      ...p,
      apps: p.apps.map((a) => (a.packageName === pkg ? { ...a, ...patch } : a)),
    }));
  }

  function setAppTimeout(app: SyncedPhoneApp, minutes: number | 'today' | null) {
    if (minutes === null) {
      updateApp(app.packageName, { timeoutUntilMs: null });
      showToast(`Cleared timeout for ${app.appName}.`);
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

    updateApp(app.packageName, {
      timeoutUntilMs: untilMs,
      isNewPending: false,
    });
    const label =
      minutes === 'today'
        ? 'until midnight'
        : `for ${minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`}`;
    showToast(`Timed out ${app.appName} for ${activePerson?.name} ${label}.`);
  }

  function resolveReq(req: SyncedRequest, status: 'approved' | 'denied') {
    commit((prev) => {
      const nextRequests = prev.requests.map((r) =>
        r.requestId === req.requestId ? { ...r, status } : r
      );
      let nextGrants = prev.grants;
      if (status === 'approved') {
        const now = Date.now();
        let expiresAtMs: number;
        if (req.requestType === 'day_pass') {
          const end = new Date(now);
          end.setHours(23, 59, 59, 999);
          expiresAtMs = Math.max(end.getTime(), now + 60 * 60 * 1000);
        } else {
          expiresAtMs = now + (req.requestedMinutes || 15) * 60 * 1000;
        }
        nextGrants = [
          {
            personId: req.personId,
            personName: req.personName,
            packageName: req.packageName,
            appName: req.appName,
            grantType: req.requestType,
            expiresAtMs,
          },
          ...prev.grants.filter(
            (g) => !(g.personId === req.personId && g.packageName === req.packageName)
          ),
        ];
      }
      return { ...prev, requests: nextRequests, grants: nextGrants };
    });
    showToast(
      status === 'approved'
        ? `Approved ${req.appName} for ${req.personName}.`
        : `Denied ${req.appName} for ${req.personName}.`
    );
  }

  if (!signedIn) {
    return (
      <div className="login-wrap">
        <div className="section-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img src="/favicon.svg" alt="" width={28} height={28} />
            <h1 className="login-title">Phone Control</h1>
          </div>
          <button type="button" className="text-btn" onClick={onToggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </div>
        <p className="row-sub">Admin sign in only.</p>
        <form
          className="login-form"
          onSubmit={(e) => {
            e.preventDefault();
            const emailLower = loginEmail.trim().toLowerCase();
            if (
              (emailLower === 'resultswillshow@gmail.com' ||
                emailLower === 'admin@example.com') &&
              loginPassword === 'admin1234'
            ) {
              setLoginError(null);
              setSignedIn(true);
            } else {
              setLoginError('Invalid email or password.');
            }
          }}
        >
          <div className="field-group">
            <label className="field-label" htmlFor="demo-email">
              Email
            </label>
            <input
              id="demo-email"
              className="input"
              type="email"
              required
              value={loginEmail}
              onChange={(e) => setLoginEmail(e.target.value)}
              placeholder="resultswillshow@gmail.com"
            />
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="demo-password">
              Password
            </label>
            <input
              id="demo-password"
              className="input"
              type="password"
              required
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>
          {loginError && <div className="notice">{loginError}</div>}
          <button type="submit" className="btn btn-primary">
            Sign In
          </button>
        </form>
      </div>
    );
  }

  const pendingNew = activePerson ? activePerson.apps.filter((a) => a.isNewPending) : [];
  const allRegularApps = activePerson
    ? activePerson.apps
        .filter((a) => !a.isNewPending)
        .filter((a) => {
          const isTimedOut = Boolean(a.timeoutUntilMs && a.timeoutUntilMs > nowMs);
          const isRestricted =
            a.blocked || isTimedOut || a.dailyLimitMinutes > 0 || a.scheduleEnabled;
          if (appFilter === 'restricted') return isRestricted;
          if (appFilter === 'allowed') return !a.blocked && !isTimedOut;
          return true;
        })
        .filter(
          (a) =>
            !search.trim() ||
            a.appName.toLowerCase().includes(search.toLowerCase()) ||
            a.packageName.toLowerCase().includes(search.toLowerCase())
        )
        .sort((a, b) => a.appName.localeCompare(b.appName))
    : [];

  const filteredRequests = state.requests.filter(
    (r) => selectedCategory === 'All' || r.personCategory === selectedCategory
  );
  const pendingReqs = filteredRequests.filter((r) => r.status === 'pending');
  const totalPendingReqs = state.requests.filter((r) => r.status === 'pending').length;
  const historyReqs = filteredRequests.filter((r) => r.status !== 'pending');
  const activeGrants = state.grants.filter((g) => g.expiresAtMs > nowMs);

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-bar-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <img src="/favicon.svg" alt="" width={22} height={22} />
          <span>Phone Control</span>
        </div>
        <div className="top-bar-actions">
          <a href="/?phone=1" className="text-btn" style={{ textDecoration: 'none' }}>
            Phone Signup
          </a>
          <button type="button" className="text-btn" onClick={onToggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </div>
      </header>

      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button
            type="button"
            className="text-btn"
            style={{ color: 'inherit' }}
            onClick={() => setToast(null)}
          >
            Close
          </button>
        </div>
      )}

      <main className="main-content">
        {/* Shared Category Filter Across All People */}
        <section className="section" style={{ gap: 10 }}>
          <div className="section-header">
            <h2 className="section-title">People & Phones ({state.people.length})</h2>
            <span className="row-sub">Categorized</span>
          </div>

          <div className="btn-row">
            {categories.map((cat) => {
              const count =
                cat === 'All'
                  ? state.people.length
                  : state.people.filter((p) => (p.category || 'Unassigned') === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  className={`btn btn-small ${selectedCategory === cat ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedCategory(cat)}
                >
                  {cat} ({count})
                </button>
              );
            })}
          </div>
        </section>

        {tab === 'control' && (
          <>
            {/* People Roster List */}
            <section className="section">
              {visiblePeople.length === 0 ? (
                <p className="row-sub">No people in this category.</p>
              ) : (
                <div className="list">
                  {visiblePeople.map((person) => {
                    const isSelected = activePerson?.id === person.id;
                    const newCount = person.apps.filter((a) => a.isNewPending).length;
                    const reqCount = state.requests.filter(
                      (r) => r.personId === person.id && r.status === 'pending'
                    ).length;
                    const blockedCount = person.apps.filter(
                      (a) =>
                        a.blocked || Boolean(a.timeoutUntilMs && a.timeoutUntilMs > nowMs)
                    ).length;

                    return (
                      <div
                        key={person.id}
                        className="row row-clickable"
                        style={{
                          padding: '15px 12px',
                          background: isSelected ? 'var(--surface)' : 'transparent',
                          borderLeft: isSelected
                            ? '2px solid var(--text)'
                            : '2px solid transparent',
                        }}
                        onClick={() => setSelectedPersonId(person.id)}
                      >
                        <div className="row-main">
                          <div className="row-info">
                            <div className="row-title">{person.name}</div>
                            <div className="row-sub">
                              {person.category} · {person.phoneNumber}
                            </div>
                            <div className="row-sub mono" style={{ fontSize: 12 }}>
                              {person.email} · {blockedCount} locked
                              {newCount > 0 ? ` · ${newCount} new` : ''}
                              {reqCount > 0 ? ` · ${reqCount} req` : ''}
                            </div>
                          </div>
                          <span className="row-sub mono">
                            {person.status === 'online' ? `${person.batteryLevel}%` : 'Offline'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {activePerson && (
              <>
                {/* Selected Person Category Assignment */}
                <section className="section">
                  <div className="card" style={{ gap: 12, padding: 16 }}>
                    <div className="section-header">
                      <div style={{ fontWeight: 600 }}>{activePerson.name}</div>
                      <span className="row-sub mono">{activePerson.phoneNumber}</span>
                    </div>
                    <div className="field-label">Category</div>
                    <div className="btn-row">
                      {['Family', 'Students', 'Team', 'Unassigned'].map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          className={`btn btn-small ${
                            activePerson.category === cat ? 'btn-primary' : ''
                          }`}
                          onClick={() => assignCategory(activePerson, cat)}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        className="input"
                        style={{ padding: '8px 10px', fontSize: 13 }}
                        placeholder="Add custom category..."
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => {
                          if (customCategory.trim()) {
                            assignCategory(activePerson, customCategory);
                            setCustomCategory('');
                          }
                        }}
                      >
                        Set
                      </button>
                    </div>
                  </div>
                </section>

                {/* Newly Installed Auto-Locked Apps */}
                {pendingNew.length > 0 && (
                  <section className="section">
                    <h2 className="section-title">
                      {activePerson.name} — New Apps Waiting ({pendingNew.length})
                    </h2>
                    <div className="list">
                      {pendingNew.map((app) => (
                        <div key={app.packageName} className="row">
                          <div className="row-info">
                            <div className="row-title">{app.appName}</div>
                            <div className="row-sub mono">{app.packageName}</div>
                          </div>
                          <div className="btn-row-stretch">
                            <button
                              type="button"
                              className="btn btn-primary btn-small"
                              onClick={() => {
                                updateApp(app.packageName, {
                                  isNewPending: false,
                                  blocked: false,
                                });
                                showToast(`Allowed ${app.appName} for ${activePerson.name}.`);
                              }}
                            >
                              Allow App
                            </button>
                            <button
                              type="button"
                              className="btn btn-small"
                              onClick={() => {
                                updateApp(app.packageName, {
                                  isNewPending: false,
                                  blocked: true,
                                });
                                showToast(`Kept ${app.appName} blocked.`);
                              }}
                            >
                              Keep Blocked
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* All Apps Installed On Selected Person's Phone */}
                <section className="section">
                  <div className="section-header">
                    <h2 className="section-title">
                      {activePerson.name}’s Apps ({allRegularApps.length})
                    </h2>
                    <span className="row-sub">Block or timeout</span>
                  </div>

                  <input
                    type="search"
                    className="input"
                    placeholder={`Search ${activePerson.name}'s apps...`}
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

                  <div className="list">
                    {allRegularApps.map((app) => {
                      const isOpen = expandedPkg === app.packageName;
                      const isTimedOut = Boolean(app.timeoutUntilMs && app.timeoutUntilMs > nowMs);
                      const timeoutLeft = isTimedOut
                        ? formatRemainingMs(app.timeoutUntilMs!, nowMs)
                        : '';

                      const summary =
                        app.isAlwaysAllowedSystem || app.alwaysAllowed
                          ? 'Always Allowed'
                          : [
                              app.blocked ? 'Blocked' : null,
                              isTimedOut ? `Timed out · ${timeoutLeft}` : null,
                              app.dailyLimitMinutes > 0
                                ? `${app.usedTodayMinutes}/${app.dailyLimitMinutes}m today`
                                : null,
                              app.scheduleEnabled
                                ? `Locked ${pad2(app.blockedStartHour)}:${pad2(app.blockedStartMinute)}–${pad2(app.blockedEndHour)}:${pad2(app.blockedEndMinute)}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'Allowed';

                      return (
                        <div key={app.packageName} className="row">
                          <div
                            className="row-main row-clickable"
                            onClick={() => setExpandedPkg(isOpen ? null : app.packageName)}
                          >
                            <div className="row-info">
                              <div className="row-title">{app.appName}</div>
                              <div className="row-sub">{summary}</div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              {!app.isAlwaysAllowedSystem && !app.alwaysAllowed && (
                                <button
                                  type="button"
                                  className={`btn btn-small ${isTimedOut ? 'btn-primary' : ''}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedPkg(app.packageName);
                                  }}
                                >
                                  {isTimedOut ? timeoutLeft : 'Timeout'}
                                </button>
                              )}
                              <Toggle
                                label={`Block ${app.appName}`}
                                checked={app.blocked}
                                disabled={app.isAlwaysAllowedSystem || app.alwaysAllowed}
                                onChange={(next) => {
                                  updateApp(app.packageName, { blocked: next });
                                  showToast(
                                    next
                                      ? `Blocked ${app.appName} for ${activePerson.name}.`
                                      : `Unblocked ${app.appName} for ${activePerson.name}.`
                                  );
                                }}
                              />
                            </div>
                          </div>

                          {isOpen && (
                            <div className="app-detail">
                              <div className="row-sub mono">{app.packageName}</div>

                              <div className="row-main">
                                <span>Block right away</span>
                                <Toggle
                                  label="Block right away"
                                  checked={app.blocked}
                                  disabled={app.isAlwaysAllowedSystem || app.alwaysAllowed}
                                  onChange={(next) => updateApp(app.packageName, { blocked: next })}
                                />
                              </div>

                              {!app.isAlwaysAllowedSystem && !app.alwaysAllowed && (
                                <div className="field-group">
                                  <label className="field-label">
                                    Timeout now{isTimedOut ? ` · Active (${timeoutLeft})` : ''}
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
                                  Always allowed{app.isAlwaysAllowedSystem ? ' (Phone / 911)' : ''}
                                </span>
                                <Toggle
                                  label="Always allowed"
                                  checked={app.isAlwaysAllowedSystem || app.alwaysAllowed}
                                  disabled={app.isAlwaysAllowedSystem}
                                  onChange={(next) =>
                                    updateApp(app.packageName, {
                                      alwaysAllowed: next,
                                      blocked: next ? false : app.blocked,
                                      timeoutUntilMs: next ? null : app.timeoutUntilMs,
                                    })
                                  }
                                />
                              </div>

                              {!app.isAlwaysAllowedSystem && !app.alwaysAllowed && (
                                <>
                                  <div className="field-group">
                                    <label className="field-label">
                                      Daily minutes (0 = unlimited) · Used today:{' '}
                                      {app.usedTodayMinutes}m
                                    </label>
                                    <input
                                      type="number"
                                      min={0}
                                      max={1440}
                                      className="input"
                                      value={app.dailyLimitMinutes}
                                      onChange={(e) =>
                                        updateApp(app.packageName, {
                                          dailyLimitMinutes: Math.max(
                                            0,
                                            Number(e.target.value) || 0
                                          ),
                                        })
                                      }
                                    />
                                    <div className="btn-row">
                                      {[0, 15, 30, 60, 120].map((m) => (
                                        <button
                                          key={m}
                                          type="button"
                                          className={`btn btn-small ${
                                            app.dailyLimitMinutes === m ? 'btn-primary' : ''
                                          }`}
                                          onClick={() =>
                                            updateApp(app.packageName, { dailyLimitMinutes: m })
                                          }
                                        >
                                          {m === 0 ? 'Off' : `${m}m`}
                                        </button>
                                      ))}
                                    </div>
                                  </div>

                                  <div className="row-main">
                                    <span>Block on set hours</span>
                                    <Toggle
                                      label="Schedule"
                                      checked={app.scheduleEnabled}
                                      onChange={(next) =>
                                        updateApp(app.packageName, { scheduleEnabled: next })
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
                </section>

                {/* Browser Website Whitelist for Selected Person */}
                <section className="section">
                  <h2 className="section-title">
                    {activePerson.name} — Browser Whitelist & Word Filter
                  </h2>
                  <div className="list">
                    <div className="row">
                      <div className="row-main">
                        <div className="row-info">
                          <div className="row-title">Auto-lock new apps</div>
                          <div className="row-sub">
                            Lock every newly installed app until allowed
                          </div>
                        </div>
                        <Toggle
                          label="Auto-lock new apps"
                          checked={activePerson.rules.autoLockNewApps}
                          onChange={(next) =>
                            updatePerson(activePerson.id, (p) => ({
                              ...p,
                              rules: { ...p.rules, autoLockNewApps: next },
                            }))
                          }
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
                          checked={activePerson.rules.blockPlayStore}
                          onChange={(next) =>
                            updatePerson(activePerson.id, (p) => ({
                              ...p,
                              rules: { ...p.rules, blockPlayStore: next },
                            }))
                          }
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
                          checked={activePerson.rules.blockApkInstalls}
                          onChange={(next) =>
                            updatePerson(activePerson.id, (p) => ({
                              ...p,
                              rules: { ...p.rules, blockApkInstalls: next },
                            }))
                          }
                        />
                      </div>
                    </div>
                  </div>

                  <div className="field-group">
                    <label className="field-label">
                      Allowed websites — whitelist only (one domain per line; all other sites are
                      blocked)
                    </label>
                    <textarea
                      className="textarea"
                      value={activePerson.rules.allowedDomains}
                      onChange={(e) =>
                        updatePerson(activePerson.id, (p) => ({
                          ...p,
                          rules: { ...p.rules, allowedDomains: e.target.value },
                        }))
                      }
                    />
                  </div>

                  <div className="field-group">
                    <label className="field-label">
                      Blocked words (blocked even on allowed sites)
                    </label>
                    <textarea
                      className="textarea"
                      value={activePerson.rules.blockedWords}
                      onChange={(e) =>
                        updatePerson(activePerson.id, (p) => ({
                          ...p,
                          rules: { ...p.rules, blockedWords: e.target.value },
                        }))
                      }
                    />
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      showToast(`Saved website whitelist for ${activePerson.name}.`)
                    }
                  >
                    Save Whitelist & Filter
                  </button>
                </section>
              </>
            )}
          </>
        )}

        {/* TAB 2: UNIFIED REQUESTS ACROSS ALL PEOPLE */}
        {tab === 'requests' && (
          <>
            <section className="section">
              <h2 className="section-title">Pending Requests ({pendingReqs.length})</h2>
              {pendingReqs.length === 0 ? (
                <p className="row-sub">No pending requests in this category.</p>
              ) : (
                <div className="list">
                  {pendingReqs.map((req) => (
                    <div key={req.requestId} className="row">
                      <div className="row-info">
                        <div className="row-sub">
                          {req.personName} · {req.personCategory}
                        </div>
                        <div className="row-title">
                          {req.appName} —{' '}
                          {req.requestType === 'day_pass'
                            ? 'Day Pass'
                            : `${req.requestedMinutes} minutes`}
                        </div>
                        {req.note && <div className="row-sub">“{req.note}”</div>}
                        <div className="row-sub mono">Requested at {req.timeLabel}</div>
                      </div>
                      <div className="btn-row-stretch">
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => resolveReq(req, 'approved')}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => resolveReq(req, 'denied')}
                        >
                          Deny
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {activeGrants.length > 0 && (
              <section className="section">
                <h2 className="section-title">Active Time ({activeGrants.length})</h2>
                <div className="list">
                  {activeGrants.map((g) => (
                    <div key={`${g.personId}-${g.packageName}`} className="row">
                      <div className="row-main">
                        <div className="row-info">
                          <div className="row-title">
                            {g.personName} · {g.appName}
                          </div>
                          <div className="row-sub mono">
                            {g.grantType === 'day_pass' ? 'Day Pass · ' : ''}
                            {formatRemainingMs(g.expiresAtMs, nowMs)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => {
                            commit((prev) => ({
                              ...prev,
                              grants: prev.grants.filter(
                                (x) =>
                                  !(x.personId === g.personId && x.packageName === g.packageName)
                              ),
                            }));
                            showToast(`Locked ${g.appName} for ${g.personName}.`);
                          }}
                        >
                          Lock Now
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="section">
              <h2 className="section-title">History</h2>
              {historyReqs.length === 0 ? (
                <p className="row-sub">No past requests.</p>
              ) : (
                <div className="list">
                  {historyReqs.map((req) => (
                    <div key={req.requestId} className="row">
                      <div className="row-main">
                        <div className="row-info">
                          <div className="row-title">
                            {req.personName} · {req.appName} ·{' '}
                            {req.requestType === 'day_pass'
                              ? 'Day Pass'
                              : `${req.requestedMinutes}m`}
                          </div>
                          {req.note && <div className="row-sub">{req.note}</div>}
                          <div className="row-sub mono">{req.timeLabel}</div>
                        </div>
                        <span className="row-sub" style={{ textTransform: 'capitalize' }}>
                          {req.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* TAB 3: MULTI-PERSON STATUS & TAMPER LOG */}
        {tab === 'status' && (
          <>
            <section className="section">
              <h2 className="section-title">All Phones Health ({visiblePeople.length})</h2>
              <div className="list">
                {visiblePeople.map((person) => {
                  const perms = [
                    { label: 'Acc', ok: person.permissions.accessibility },
                    { label: 'Use', ok: person.permissions.usageAccess },
                    { label: 'VPN', ok: person.permissions.vpn },
                    { label: 'Ovl', ok: person.permissions.overlay },
                  ];
                  return (
                    <div key={person.id} className="row">
                      <div className="row-main">
                        <div className="row-info">
                          <div className="row-title">{person.name}</div>
                          <div className="row-sub">
                            {person.category} · {person.lastCheckIn} · {person.batteryLevel}%
                            {person.deviceOwnerActive ? ' · Device Owner' : ''}
                          </div>
                        </div>
                        <span className="row-sub" style={{ textTransform: 'capitalize' }}>
                          {person.status}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                        {perms.map((pm) => (
                          <div key={pm.label} className="perm-left" style={{ gap: 6 }}>
                            <span
                              className={`status-dot ${
                                pm.ok ? 'status-dot-green' : 'status-dot-red'
                              }`}
                            />
                            <span className="row-sub">{pm.label}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="section">
              <h2 className="section-title">iPhone Alerts</h2>
              <div className="list">
                <div className="row">
                  <div className="row-main">
                    <div className="row-info">
                      <div className="row-title">Web Push Alerts</div>
                      <div className="row-sub">
                        {webPushOn ? 'Enabled on this device' : 'Off'}
                      </div>
                    </div>
                    <Toggle label="Web Push" checked={webPushOn} onChange={setWebPushOn} />
                  </div>
                </div>
                <div className="row">
                  <div className="row-main">
                    <div className="row-info">
                      <div className="row-title">Email Alerts (Optional)</div>
                      <div className="row-sub">Send tamper, offline, and request emails</div>
                    </div>
                    <Toggle label="Email alerts" checked={emailAlerts} onChange={setEmailAlerts} />
                  </div>
                  {emailAlerts && (
                    <div className="btn-row" style={{ marginTop: 4 }}>
                      <input
                        className="input"
                        value={alertEmail}
                        onChange={(e) => setAlertEmail(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => showToast('Alert email saved.')}
                      >
                        Save Email
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="section">
              <h2 className="section-title">Bypass & Tamper Log (All People)</h2>
              <div className="list">
                {state.events.map((ev) => (
                  <div key={ev.eventId} className="row">
                    <div className="row-info">
                      <div className="row-title">
                        {ev.personName} — {ev.detail}
                      </div>
                      <div className="row-sub mono">
                        {ev.type.replace(/_/g, ' ')} · {ev.time}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </main>

      <nav className="tab-bar" aria-label="Admin tabs">
        <div className="tab-bar-inner">
          <button
            type="button"
            className={`tab-btn ${tab === 'control' ? 'active' : ''}`}
            onClick={() => setTab('control')}
          >
            Control
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'requests' ? 'active' : ''}`}
            onClick={() => setTab('requests')}
          >
            Requests
            {totalPendingReqs > 0 && <span className="badge">{totalPendingReqs}</span>}
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'status' ? 'active' : ''}`}
            onClick={() => setTab('status')}
          >
            Status
          </button>
        </div>
      </nav>
    </div>
  );
};
