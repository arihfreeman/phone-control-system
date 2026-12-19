/* eslint-disable no-undef */
/**
 * Firebase Cloud Messaging Web Push Service Worker.
 * Supports instant Request Alerts (with 1-tap Approve / Deny actions),
 * Tamper Alerts, and Deleted / Offline Alerts.
 */

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { data: { title: 'Phone Control', body: event.data.text() } };
  }

  const data = payload.data || payload.notification || {};
  const title = data.title || 'Phone Control Alert';
  const body = data.body || '';
  const tag = data.tag || 'phone-control-alert';
  const alertType = data.alertType || 'info';

  const options = {
    body,
    icon: '/icon-192.png',
    badge: '/favicon-32.png',
    tag,
    renotify: true,
    requireInteraction: alertType === 'request' || alertType === 'tamper' || alertType === 'offline',
    data: {
      alertType,
      deviceId: data.deviceId || '',
      requestId: data.requestId || '',
      actionToken: data.actionToken || '',
      actionEndpoint: data.actionEndpoint || '',
    },
  };

  // Add 1-tap Approve / Deny buttons for incoming time & Day Pass requests
  if (alertType === 'request' && data.actionToken && data.actionEndpoint) {
    options.actions = [
      { action: 'approve', title: 'Approve' },
      { action: 'deny', title: 'Deny' },
    ];
  }

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const data = notification.data || {};
  const clickedAction = event.action; // 'approve', 'deny', or '' (notification body click)

  notification.close();

  if (
    (clickedAction === 'approve' || clickedAction === 'deny') &&
    data.actionToken &&
    data.actionEndpoint
  ) {
    event.waitUntil(
      fetch(data.actionEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: data.actionToken,
          action: clickedAction,
        }),
      })
        .then((res) => {
          const verb = clickedAction === 'approve' ? 'Approved' : 'Denied';
          const statusMsg = res.ok ? `${verb} request.` : `Could not process (${res.status}). Open app.`;
          return self.registration.showNotification('Phone Control', {
            body: statusMsg,
            tag: `ack-${data.requestId || Date.now()}`,
          });
        })
        .catch(() =>
          self.registration.showNotification('Phone Control', {
            body: 'Network error. Open the Admin Website to respond.',
            tag: `err-${data.requestId || Date.now()}`,
          })
        )
    );
    return;
  }

  // Default click: focus existing admin tab or open root
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});
