import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, listenForegroundMessages } from './firebase';
import {
  ActiveGrantDoc,
  AdminProfileDoc,
  AppGroupDoc,
  AppPolicyDoc,
  DeviceDoc,
  GlobalRulesDoc,
  TamperEventDoc,
  TimeRequestDoc,
} from './types';
import { LoginView } from './components/LoginView';
import { ControlTab } from './components/ControlTab';
import { RequestsTab } from './components/RequestsTab';
import { StatusTab } from './components/StatusTab';

type TabKey = 'control' | 'requests' | 'status';

const DEFAULT_RULES: GlobalRulesDoc = {
  allowedDomains: [],
  blockedWords: [],
  blockAdultSites: true,
  blockPlayStore: false,
  blockApkInstalls: false,
  autoLockNewApps: false,
  alwaysAllowedPackages: [],
};

export const App: React.FC = () => {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('pc_theme') as 'dark' | 'light') || 'dark';
  });
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('control');

  const [adminProfile, setAdminProfile] = useState<AdminProfileDoc | null>(null);
  const [devices, setDevices] = useState<DeviceDoc[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);

  const [apps, setApps] = useState<AppPolicyDoc[]>([]);
  const [groups, setGroups] = useState<AppGroupDoc[]>([]);
  const [rules, setRules] = useState<GlobalRulesDoc>(DEFAULT_RULES);
  const [requests, setRequests] = useState<TimeRequestDoc[]>([]);
  const [grants, setGrants] = useState<ActiveGrantDoc[]>([]);
  const [events, setEvents] = useState<TamperEventDoc[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pc_theme', theme);
  }, [theme]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      if (u) {
        try {
          const token = await u.getIdTokenResult();
          if (token.claims.role === 'admin') {
            setUser(u);
          } else {
            await signOut(auth);
            setUser(null);
          }
        } catch {
          setUser(null);
        }
      } else {
        setUser(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!user) return;
    let cleanup: (() => void) | null = null;
    listenForegroundMessages((title, body) => {
      showToast(`${title}${body ? ` — ${body}` : ''}`);
    }).then((unsub) => {
      cleanup = unsub;
    });
    return () => {
      if (cleanup) cleanup();
    };
  }, [user]);

  // Listen to admin profile & real paired devices in real time
  useEffect(() => {
    if (!user) return;
    setSyncError(null);

    const unsubAdmin = onSnapshot(
      doc(db, 'admins', user.uid),
      (snap) => {
        if (snap.exists()) {
          setAdminProfile(snap.data() as AdminProfileDoc);
        }
      },
      (err) => setSyncError(`Admin sync error: ${err.message}`)
    );

    const devicesQ = query(
      collection(db, 'devices'),
      where('adminUid', '==', user.uid)
    );
    const unsubDevices = onSnapshot(
      devicesQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          ...(d.data() as DeviceDoc),
          deviceId: d.id,
        }));
        setDevices(list);
        setSelectedDeviceId((prev) => {
          if (prev && list.some((d) => d.deviceId === prev)) return prev;
          return list[0]?.deviceId ?? null;
        });
      },
      (err) => setSyncError(`Device list error: ${err.message}`)
    );

    return () => {
      unsubAdmin();
      unsubDevices();
    };
  }, [user]);

  // Listen to active device subcollections (rules, apps, groups, requests, grants, events)
  useEffect(() => {
    if (!selectedDeviceId) {
      setApps([]);
      setGroups([]);
      setRules(DEFAULT_RULES);
      setRequests([]);
      setGrants([]);
      setEvents([]);
      return;
    }

    const onErr = (label: string) => (err: Error) => {
      setSyncError(`${label} sync failed: ${err.message}`);
    };

    const unsubRules = onSnapshot(
      doc(db, 'devices', selectedDeviceId, 'config', 'rules'),
      (snap) => {
        if (snap.exists()) {
          setRules({ ...DEFAULT_RULES, ...(snap.data() as Partial<GlobalRulesDoc>) });
        } else {
          setRules(DEFAULT_RULES);
        }
      },
      onErr('Rules')
    );

    const unsubApps = onSnapshot(
      collection(db, 'devices', selectedDeviceId, 'apps'),
      (snap) => {
        setApps(
          snap.docs
            .map((d) => ({ ...(d.data() as AppPolicyDoc), packageName: d.id }))
            .filter((a) => !a.isSystemApp && !a.isAlwaysAllowedSystem)
        );
      },
      onErr('Apps')
    );

    const unsubGroups = onSnapshot(
      collection(db, 'devices', selectedDeviceId, 'groups'),
      (snap) => {
        setGroups(
          snap.docs
            .map((d) => ({ ...(d.data() as AppGroupDoc), groupId: d.id }))
            .sort((a, b) => Number(b.isAutoGroup) - Number(a.isAutoGroup) || a.name.localeCompare(b.name))
        );
      },
      onErr('Groups')
    );

    const reqQ = query(
      collection(db, 'devices', selectedDeviceId, 'requests'),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const unsubRequests = onSnapshot(
      reqQ,
      (snap) => {
        setRequests(
          snap.docs.map((d) => ({
            ...(d.data() as TimeRequestDoc),
            requestId: d.id,
          }))
        );
      },
      onErr('Requests')
    );

    const unsubGrants = onSnapshot(
      collection(db, 'devices', selectedDeviceId, 'grants'),
      (snap) => {
        setGrants(
          snap.docs.map((d) => ({
            ...(d.data() as ActiveGrantDoc),
            packageName: d.id,
          }))
        );
      },
      onErr('Grants')
    );

    const evQ = query(
      collection(db, 'devices', selectedDeviceId, 'events'),
      orderBy('createdAt', 'desc'),
      limit(100)
    );
    const unsubEvents = onSnapshot(
      evQ,
      (snap) => {
        setEvents(
          snap.docs.map((d) => ({
            ...(d.data() as TamperEventDoc),
            eventId: d.id,
          }))
        );
      },
      onErr('Events')
    );

    return () => {
      unsubRules();
      unsubApps();
      unsubGroups();
      unsubRequests();
      unsubGrants();
      unsubEvents();
    };
  }, [selectedDeviceId]);

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 4000);
  }

  function toggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  if (!authReady) {
    return (
      <div className="login-wrap">
        <p className="row-sub">Loading...</p>
      </div>
    );
  }

  if (!user) {
    return <LoginView theme={theme} onToggleTheme={toggleTheme} />;
  }

  const activeDevice = devices.find((d) => d.deviceId === selectedDeviceId) || null;
  const pendingCount = requests.filter((r) => r.status === 'pending').length;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-bar-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <img src="/favicon.svg" alt="" width={22} height={22} />
          <span>{activeDevice?.ownerName || activeDevice?.name || 'Phone Control'}</span>
        </div>
        <div className="top-bar-actions">
          <button type="button" className="text-btn" onClick={toggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <button type="button" className="text-btn" onClick={() => signOut(auth)}>
            Sign Out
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
        {syncError && <div className="notice">{syncError}</div>}

        {activeTab === 'control' && (
          <ControlTab
            adminUid={user.uid}
            devices={devices}
            selectedDeviceId={selectedDeviceId}
            onSelectDevice={setSelectedDeviceId}
            device={activeDevice}
            apps={apps}
            groups={groups}
            rules={rules}
            onNotify={showToast}
          />
        )}

        {activeTab === 'requests' && (
          <RequestsTab
            adminUid={user.uid}
            device={activeDevice}
            requests={requests}
            grants={grants}
            onNotify={showToast}
          />
        )}

        {activeTab === 'status' && (
          <StatusTab
            adminUid={user.uid}
            adminProfile={adminProfile}
            device={activeDevice}
            events={events}
            onNotify={showToast}
          />
        )}
      </main>

      <nav className="tab-bar" aria-label="Admin tabs">
        <div className="tab-bar-inner">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'control' ? 'active' : ''}`}
            onClick={() => setActiveTab('control')}
          >
            Control
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'requests' ? 'active' : ''}`}
            onClick={() => setActiveTab('requests')}
          >
            Requests
            {pendingCount > 0 && <span className="badge">{pendingCount}</span>}
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'status' ? 'active' : ''}`}
            onClick={() => setActiveTab('status')}
          >
            Status
          </button>
        </div>
      </nav>
    </div>
  );
};

export default App;
