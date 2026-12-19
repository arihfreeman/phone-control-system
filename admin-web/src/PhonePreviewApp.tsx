import React, { useEffect, useState } from 'react';
import {
  createInitialRules,
  createStandardApps,
  DemoSystemState,
  evaluateDemoApp,
  evaluateDemoWebsite,
  getSavedPhoneSessionPersonId,
  INSTALLABLE_DEMO_APPS,
  loadDemoState,
  saveDemoState,
  setSavedPhoneSessionPersonId,
  SyncedPersonDevice,
  SyncedPhoneApp,
} from './demoStore';

type PhoneScreen = 'auth' | 'home' | 'blocked' | 'open_app' | 'setup';

interface ActiveBlockOverlay {
  packageName: string;
  appName: string;
  reasonTitle: string;
  reasonDetail: string;
  allowRequest: boolean;
}

export const PhonePreviewApp: React.FC<{
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}> = ({ theme, onToggleTheme }) => {
  const [state, setState] = useState<DemoSystemState>(() => loadDemoState());
  const [nowMs, setNowMs] = useState(Date.now());

  const [signedInPersonId, setSignedInPersonId] = useState<string | null>(() => {
    const saved = getSavedPhoneSessionPersonId();
    const initial = loadDemoState();
    return saved && initial.people.some((p) => p.id === saved) ? saved : null;
  });

  const [screen, setScreen] = useState<PhoneScreen>(() => {
    const saved = getSavedPhoneSessionPersonId();
    const initial = loadDemoState();
    return saved && initial.people.some((p) => p.id === saved) ? 'home' : 'auth';
  });

  // Simple Name + Password signup/signin only
  const [authModeSignIn, setAuthModeSignIn] = useState(false);
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeBlock, setActiveBlock] = useState<ActiveBlockOverlay | null>(null);
  const [openedApp, setOpenedApp] = useState<SyncedPhoneApp | null>(null);

  const [showRequestForm, setShowRequestForm] = useState(false);
  const [selectedOption, setSelectedOption] = useState<number>(15);
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [cooldownByKey, setCooldownByKey] = useState<Record<string, boolean>>({});

  const [perms, setPerms] = useState({
    accessibility: true,
    usageAccess: true,
    overlay: true,
    vpn: true,
    battery: true,
  });
  const [homeNotice, setHomeNotice] = useState<string | null>(null);
  const [browserInput, setBrowserInput] = useState('');
  const [browserResult, setBrowserResult] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onStorage = () => setState(loadDemoState());
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const currentPerson: SyncedPersonDevice | null =
    state.people.find((p) => p.id === signedInPersonId) || null;

  function commit(updater: (prev: DemoSystemState) => DemoSystemState) {
    setState((prev) => {
      const next = updater(prev);
      saveDemoState(next);
      return next;
    });
  }

  function handlePhoneAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);

    const cleanName = fullName.trim();
    if (!cleanName || password.length < 6) {
      setAuthError('Enter your name and a password (6+ characters).');
      return;
    }

    if (authModeSignIn) {
      const match = state.people.find(
        (p) => p.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (!match) {
        setAuthError('Name not found. Tap Create Account.');
        return;
      }
      setSavedPhoneSessionPersonId(match.id);
      setSignedInPersonId(match.id);
      setScreen('home');
      return;
    }

    const newPersonId = `person-${Date.now()}`;
    const newPerson: SyncedPersonDevice = {
      id: newPersonId,
      name: cleanName,
      category: 'Unassigned',
      status: 'online',
      lastCheckIn: 'Just now',
      batteryLevel: 95,
      deviceOwnerActive: false,
      permissions: { accessibility: true, usageAccess: true, vpn: true, overlay: true },
      apps: createStandardApps(Date.now(), { tiktokNew: true }),
      rules: createInitialRules(),
    };

    commit((prev) => ({
      ...prev,
      people: [newPerson, ...prev.people],
    }));

    setSavedPhoneSessionPersonId(newPersonId);
    setSignedInPersonId(newPersonId);
    setScreen('home');
    setHomeNotice(`Signed in as ${newPerson.name}.`);
  }

  function handleTapPhoneApp(app: SyncedPhoneApp) {
    if (!currentPerson) return;
    const status = evaluateDemoApp(currentPerson.id, app, state.grants, nowMs);
    setShowRequestForm(false);
    setFeedback(null);
    setNote('');

    if (!status.allowed) {
      setActiveBlock({
        packageName: app.packageName,
        appName: app.appName,
        reasonTitle: status.reasonTitle,
        reasonDetail: status.reasonDetail,
        allowRequest: true,
      });
      setScreen('blocked');
    } else {
      setOpenedApp(app);
      setScreen('open_app');
    }
  }

  function testBrowserUrl(rawUrl: string) {
    if (!currentPerson) return;
    const clean = rawUrl.trim();
    if (!clean) return;
    const verdict = evaluateDemoWebsite(clean, currentPerson.rules);
    if (verdict.allowed) {
      setBrowserResult(`Allowed: ${verdict.host}`);
    } else {
      setBrowserResult(null);
      setActiveBlock({
        packageName: 'com.android.chrome',
        appName: 'Browser',
        reasonTitle: 'Site Not Whitelisted',
        reasonDetail: verdict.reason,
        allowRequest: false,
      });
      setShowRequestForm(false);
      setFeedback(null);
      setScreen('blocked');
    }
  }

  function simulateInstallNewApp() {
    if (!currentPerson) return;
    const existingPkgs = new Set(currentPerson.apps.map((a) => a.packageName));
    const candidate = INSTALLABLE_DEMO_APPS.find((c) => !existingPkgs.has(c.packageName));
    if (!candidate) return;

    const newApp: SyncedPhoneApp = {
      packageName: candidate.packageName,
      appName: candidate.appName,
      category: candidate.category,
      isAlwaysAllowedSystem: false,
      isNewPending: currentPerson.rules.autoLockNewApps,
      blocked: currentPerson.rules.autoLockNewApps,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 0,
      scheduleEnabled: false,
      blockedStartHour: 22,
      blockedStartMinute: 0,
      blockedEndHour: 7,
      blockedEndMinute: 0,
    };

    commit((prev) => ({
      ...prev,
      people: prev.people.map((p) =>
        p.id === currentPerson.id ? { ...p, apps: [newApp, ...p.apps] } : p
      ),
      events: [
        {
          eventId: `ev-${Date.now()}`,
          personId: currentPerson.id,
          personName: currentPerson.name,
          type: 'new_app_installed',
          detail: `New app installed and auto-locked: ${candidate.appName}`,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
        ...prev.events,
      ],
    }));
    setHomeNotice(`Installed ${candidate.appName} (auto-locked).`);
  }

  function sendRequest() {
    if (!currentPerson || !activeBlock) return;
    const cdKey = `${currentPerson.id}:${activeBlock.packageName}`;
    if (cooldownByKey[cdKey]) return;

    setCooldownByKey((prev) => ({ ...prev, [cdKey]: true }));
    setShowRequestForm(false);
    const label = selectedOption === 0 ? 'Day Pass' : `${selectedOption}m`;

    commit((prev) => ({
      ...prev,
      requests: [
        {
          requestId: `req-${Date.now()}`,
          personId: currentPerson.id,
          personName: currentPerson.name,
          personCategory: currentPerson.category,
          packageName: activeBlock.packageName,
          appName: activeBlock.appName,
          requestType: selectedOption === 0 ? 'day_pass' : 'minutes',
          requestedMinutes: selectedOption,
          note: note.trim(),
          status: 'pending',
          timeLabel: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
        ...prev.requests,
      ],
    }));

    setFeedback(`Request sent (${label}).`);
    setNote('');
  }

  const inCooldown =
    currentPerson && activeBlock
      ? Boolean(cooldownByKey[`${currentPerson.id}:${activeBlock.packageName}`])
      : false;

  return (
    <div
      style={{
        minHeight: '100dvh',
        background: 'var(--bg)',
        color: 'var(--text)',
        padding: '24px 16px 48px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 20,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 390,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '1px solid var(--border)',
          paddingBottom: 14,
        }}
      >
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          {currentPerson ? (
            <>
              <button
                type="button"
                className="text-btn"
                style={{
                  color: screen !== 'setup' ? 'var(--text)' : 'var(--text-muted)',
                  fontWeight: screen !== 'setup' ? 600 : 400,
                }}
                onClick={() => setScreen('home')}
              >
                Apps
              </button>
              <button
                type="button"
                className="text-btn"
                style={{
                  color: screen === 'setup' ? 'var(--text)' : 'var(--text-muted)',
                  fontWeight: screen === 'setup' ? 600 : 400,
                }}
                onClick={() => setScreen('setup')}
              >
                Setup
              </button>
            </>
          ) : (
            <span className="row-sub">Android Phone</span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <button type="button" className="text-btn" onClick={onToggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <a href="/" className="text-btn" style={{ textDecoration: 'none' }}>
            Admin
          </a>
        </div>
      </div>

      {/* Android Phone Frame */}
      <div
        style={{
          width: '100%',
          maxWidth: 390,
          minHeight: 700,
          border: '1px solid var(--border-strong)',
          background: 'var(--bg)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* SCREEN 0: Ultra-Simple Name + Password Sign Up / Sign In */}
        {screen === 'auth' && (
          <div
            style={{
              flex: 1,
              padding: 28,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              gap: 22,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <img src="/favicon.svg" alt="" width={28} height={28} />
              <div style={{ fontSize: 22, fontWeight: 600 }}>Phone Control</div>
            </div>

            <div className="section-header">
              <div className="section-title">
                {authModeSignIn ? 'Sign In' : 'Create Account'}
              </div>
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setAuthModeSignIn(!authModeSignIn);
                  setAuthError(null);
                }}
              >
                {authModeSignIn ? 'Create Account' : 'Sign In'}
              </button>
            </div>

            <p className="row-sub">
              {authModeSignIn
                ? 'Enter your name and password. Stays signed in.'
                : 'Enter your name and password once. Stays signed in.'}
            </p>

            <form className="login-form" onSubmit={handlePhoneAuthSubmit}>
              <div className="field-group">
                <label className="field-label">Name</label>
                <input
                  className="input"
                  required
                  placeholder="Your name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label className="field-label">Password</label>
                <input
                  className="input"
                  type="password"
                  required
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              {authError && <div className="notice">{authError}</div>}

              <button type="submit" className="btn btn-primary">
                {authModeSignIn ? 'Sign In' : 'Create Account'}
              </button>
            </form>
          </div>
        )}

        {/* SCREEN 1: Installed Apps + Browser Whitelist */}
        {screen === 'home' && currentPerson && (
          <div
            style={{
              flex: 1,
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            <div className="section-header">
              <div style={{ fontSize: 18, fontWeight: 600 }}>{currentPerson.name}</div>
              <button type="button" className="btn btn-small" onClick={simulateInstallNewApp}>
                + Install App
              </button>
            </div>

            {homeNotice && <div className="notice">{homeNotice}</div>}

            <div className="list">
              {currentPerson.apps.map((app) => {
                const status = evaluateDemoApp(currentPerson.id, app, state.grants, nowMs);
                return (
                  <div
                    key={app.packageName}
                    className="row row-clickable"
                    style={{ padding: '13px 0' }}
                    onClick={() => handleTapPhoneApp(app)}
                  >
                    <div className="row-main">
                      <div className="row-title">{app.appName}</div>
                      <span
                        className="mono"
                        style={{
                          fontSize: 12,
                          color: status.allowed ? 'var(--text-muted)' : 'var(--text)',
                          border: status.allowed ? 'none' : '1px solid var(--border-strong)',
                          padding: status.allowed ? 0 : '3px 8px',
                        }}
                      >
                        {status.badge}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="section" style={{ gap: 10 }}>
              <div className="section-title">Browser</div>
              <form
                style={{ display: 'flex', gap: 8 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  testBrowserUrl(browserInput);
                }}
              >
                <input
                  className="input"
                  style={{ padding: '9px 12px', fontSize: 14 }}
                  placeholder="Enter a website..."
                  value={browserInput}
                  onChange={(e) => setBrowserInput(e.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-small">
                  Go
                </button>
              </form>
              {browserResult && <div className="notice">{browserResult}</div>}
            </div>
          </div>
        )}

        {/* SCREEN 2: Allowed App Opened */}
        {screen === 'open_app' && openedApp && currentPerson && (
          <div
            style={{
              flex: 1,
              padding: '32px 26px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              gap: 14,
            }}
          >
            <h1 style={{ fontSize: 28, fontWeight: 600 }}>{openedApp.appName}</h1>
            <p className="row-sub">
              {evaluateDemoApp(currentPerson.id, openedApp, state.grants, nowMs).badge}
            </p>
            <div style={{ height: 18 }} />
            <button type="button" className="btn" onClick={() => setScreen('home')}>
              Back
            </button>
          </div>
        )}

        {/* SCREEN 3: Blocked Screen */}
        {screen === 'blocked' && activeBlock && (
          <div
            style={{
              flex: 1,
              padding: '32px 26px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
            }}
          >
            <h1 style={{ fontSize: 28, fontWeight: 600, marginBottom: 10 }}>
              {activeBlock.reasonTitle}
            </h1>
            <div style={{ fontSize: 18, marginBottom: 8 }}>{activeBlock.appName}</div>
            <p style={{ fontSize: 15, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              {activeBlock.reasonDetail}
            </p>

            <div style={{ height: 32 }} />

            {feedback && (
              <div className="notice" style={{ marginBottom: 20 }}>
                {feedback}
              </div>
            )}

            {activeBlock.allowRequest && (
              <>
                {!showRequestForm ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={inCooldown}
                    style={{ width: '100%', padding: '14px 16px' }}
                    onClick={() => setShowRequestForm(true)}
                  >
                    {inCooldown ? 'Ask Again in 10m' : 'Ask for Time'}
                  </button>
                ) : (
                  <div className="card" style={{ gap: 16 }}>
                    <div className="field-label">Choose time</div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, 1fr)',
                        gap: 8,
                      }}
                    >
                      {[5, 15, 30, 60].map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`btn btn-small ${
                            selectedOption === m ? 'btn-primary' : ''
                          }`}
                          style={{ padding: '11px 0' }}
                          onClick={() => setSelectedOption(m)}
                        >
                          {m}m
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      className={`btn btn-small ${
                        selectedOption === 0 ? 'btn-primary' : ''
                      }`}
                      style={{ width: '100%', padding: '11px 0' }}
                      onClick={() => setSelectedOption(0)}
                    >
                      Day Pass
                    </button>

                    <div className="field-group">
                      <label className="field-label" htmlFor="phone-note">
                        Short note (optional)
                      </label>
                      <input
                        id="phone-note"
                        className="input"
                        maxLength={200}
                        placeholder="Note..."
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ width: '100%', padding: '14px 16px' }}
                      onClick={sendRequest}
                    >
                      Send Request
                    </button>
                  </div>
                )}
              </>
            )}

            <button
              type="button"
              className="text-btn"
              style={{ marginTop: 28, alignSelf: 'center', fontSize: 15 }}
              onClick={() => {
                setShowRequestForm(false);
                setScreen('home');
              }}
            >
              Close
            </button>
          </div>
        )}

        {/* SCREEN 4: Setup Checklist */}
        {screen === 'setup' && currentPerson && (
          <div
            style={{
              flex: 1,
              padding: 22,
              display: 'flex',
              flexDirection: 'column',
              gap: 20,
            }}
          >
            <div className="card">
              <div className="section-title">Active</div>
              <div style={{ fontSize: 18, fontWeight: 500 }}>{currentPerson.name}</div>
              <p className="row-sub">Signed in permanently.</p>
            </div>

            <div className="section" style={{ gap: 10 }}>
              <div className="section-title">Permissions</div>
              {[
                { key: 'accessibility' as const, title: 'Accessibility' },
                { key: 'usageAccess' as const, title: 'Usage Access' },
                { key: 'overlay' as const, title: 'Display Over Apps' },
                { key: 'vpn' as const, title: 'Local VPN Filter' },
                { key: 'battery' as const, title: 'Unrestricted Battery' },
              ].map((item) => {
                const on = perms[item.key];
                return (
                  <div
                    key={item.key}
                    onClick={() => setPerms((prev) => ({ ...prev, [item.key]: !prev[item.key] }))}
                    style={{
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      padding: 14,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ fontSize: 15 }}>{item.title}</span>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: on ? 'var(--text-muted)' : 'var(--text)',
                      }}
                    >
                      {on ? 'ON' : 'ENABLE'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
