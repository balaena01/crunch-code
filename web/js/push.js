// Phone notifications, the browser side: server/push.js sends them, web/sw.js shows them.
// Turned on per device in OPTIONS → ALERTS. A device that is looking at the app tells the server so
// (presence), and gets no push while it does. On iPhone this works in the app added to the home screen
// (iOS 16.4+), and the permission prompt has to come straight from a tap.
import { api, getPass, passHeader } from './api.js';

const ID_KEY = 'crunch:push-id';
const myId = () => {
  try {
    return localStorage.getItem(ID_KEY);
  } catch {
    return null;
  }
};
const setId = (id) => {
  try {
    if (id) localStorage.setItem(ID_KEY, id);
    else localStorage.removeItem(ID_KEY);
  } catch {
    // private mode: the device just will not remember it is on
  }
};

export function pushEnv() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return {
    supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    secure: window.isSecureContext,
    ios,
    standalone: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
    permission: 'Notification' in window ? Notification.permission : 'default',
  };
}

export function deviceLabel() {
  const ua = navigator.userAgent;
  const dev = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
  const app = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : 'Safari';
  return `${dev} · ${app}${pushEnv().standalone ? ' (app)' : ''}`;
}

const keyBytes = (b64u) => {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function currentSubscription() {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

// everything the settings page needs: what this browser can do, whether this device is on, all devices
export async function pushState() {
  const env = pushEnv();
  let server = { publicKey: null, devices: [] };
  try {
    server = await api('GET', '/api/push');
  } catch {
    // an older server without notifications
  }
  let id = myId();
  if (id && (!env.supported || !(await currentSubscription().catch(() => null)) || !server.devices.some((d) => d.id === id))) {
    id = null; // the browser or the server dropped it
    setId(null);
  }
  return { ...env, id, devices: server.devices || [], available: !!server.publicKey };
}

// call from a tap
export async function enablePush(events) {
  const perm = await Notification.requestPermission(); // first: iOS only asks when it comes right from the tap
  if (perm !== 'granted') {
    const err = new Error(perm);
    err.permission = perm;
    throw err;
  }
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  const { publicKey } = await api('GET', '/api/push');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const r = await api('POST', '/api/push/subscribe', { subscription: sub.toJSON(), label: deviceLabel(), events });
  setId(r.id);
  sendPresence();
  return r;
}

export async function disablePush() {
  const id = myId();
  const sub = await currentSubscription().catch(() => null);
  if (sub) await sub.unsubscribe().catch(() => {});
  if (id) await api('DELETE', `/api/push/${id}`).catch(() => {});
  setId(null);
}

export const thisDevice = () => myId();

// keepalive: it still goes when the page is closing. Right after the page opens it waits for the page pass first
// (api.js getPass: a change without it is refused)
function sendPresence() {
  const id = myId();
  if (!id) return;
  const visible = document.visibilityState === 'visible';
  const send = () => fetch('/api/push/presence', { method: 'POST', headers: { 'Content-Type': 'application/json', ...passHeader() }, body: JSON.stringify({ id, visible }), keepalive: true }).catch(() => {});
  if (passHeader()['X-Crunch-Pass']) send();
  else getPass().then(send);
}

// "I am on screen" while the app is visible (every 25 s), and "gone" when it is hidden
export function startPushPresence() {
  document.addEventListener('visibilitychange', sendPresence);
  window.addEventListener('pagehide', sendPresence);
  setInterval(() => document.visibilityState === 'visible' && sendPresence(), 25000);
  sendPresence();
}

// a notification tapped while the app is open: open(url) shows its session
export function onNotificationOpen(open) {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'open' && typeof e.data.url === 'string') open(e.data.url);
  });
}
