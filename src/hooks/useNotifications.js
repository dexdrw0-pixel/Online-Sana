import { useSyncExternalStore } from 'react';

// In-memory notification store.
// For production: replace this module with a fetch from {webhookBaseUrl}/notifications
// and poll on an interval or subscribe via WebSocket. The pushNotification() function
// would then POST to the server instead of appending to a local array.

let nextId = 1;
let notifications = [];
let listeners = [];

function subscribe(listener) {
  listeners.push(listener);
  return () => { listeners = listeners.filter(l => l !== listener); };
}

function getSnapshot() { return notifications; }

function emit() {
  const snap = notifications;
  listeners.forEach(l => l(snap));
}

export function pushNotification(title, description) {
  notifications = [
    { id: `n-${nextId++}`, title, description, time: new Date(), read: false },
    ...notifications,
  ];
  emit();
}

export function markAllRead() {
  notifications = notifications.map(n => ({ ...n, read: true }));
  emit();
}

export function useNotifications() {
  const notifs = useSyncExternalStore(subscribe, getSnapshot);
  return { notifications: notifs, markAllRead };
}
