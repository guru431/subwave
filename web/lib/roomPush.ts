'use client';

// Настоящий Web Push: уведомление о важном в чате при ЗАКРЫТОЙ вкладке.
//
// Уведомление страницы (roomNotify.ts) живёт, пока жива вкладка; закрытую
// будит только push-сервис браузера — по подписке, которую хранит комната
// (station/room/push.py). Подписка идёт от того же переключателя «Уведомлять о
// важном»: согласие одно, способов доставки два. Что считается важным, решает
// комната по тем же правилам, что и roomRules.ts.
//
// Недоступный push — не поломка: уведомления страницы работают как прежде,
// поэтому все функции здесь молча возвращают «не вышло», а не бросают.

import { listener } from './listener';

const ROOM = '/room';

export function pushSupported(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window;
}

/** base64url → байты: в таком виде PushManager.subscribe() ждёт ключ сервера. */
export function keyBytes(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Совпадает ли ключ сервера, на который оформлена подписка, с нынешним. */
export function sameKey(current: ArrayBuffer | null | undefined, key: string): boolean {
  // Браузер, не сообщающий ключ подписки, — повод её не трогать, а не снимать
  if (!current) return true;
  const a = new Uint8Array(current);
  const b = keyBytes(key);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function headers(): Record<string, string> {
  const me = listener();
  return {
    'Content-Type': 'application/json',
    'X-Listener-Id': me.id,
    // заголовки по RFC 7230 — latin-1, кириллица в имени едет percent-encoded
    'X-Listener-Name': encodeURIComponent(me.name),
  };
}

// Подписки не стало, а согласие слушателя осталось. WebKit снимает подписку сам
// (за «тихие» push — см. sw.js), а оформить её заново без жеста человека нельзя:
// переподписка при открытии плеера молча не удаётся, и галочка «Уведомлять»
// рисуется включённой при мёртвом push. Состояние модуля, а не ящика:
// переподписку при открытии плеера делает скин, когда ящик ещё закрыт.
let lost = false;
const watchers = new Set<() => void>();

function setLost(value: boolean): void {
  if (lost === value) return;
  lost = value;
  for (const fn of watchers) fn();
}

/** Подписки нет, и браузер отказался её оформить, — ящику пора сказать об этом. */
export function pushLost(): boolean {
  return lost;
}

/** Подписка для useSyncExternalStore: зовёт `fn`, когда pushLost() сменился. */
export function watchPushLost(fn: () => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}

// Отказ самого браузера оформить подписку — WebKit без жеста отвечает
// NotAllowedError. Остальное потерей не считается, плашка «включите заново» там
// не поможет: AbortError — нет push-сервиса (Brave без него) или он не ответил,
// сеть и ответы комнаты (5xx, 429) — временное.
function refused(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === 'NotAllowedError';
}

// Регистрация service worker и ключ комнаты с последней попытки подписаться.
// Потеря ставится только после отказа subscribe(), а до него ключ уже получен, —
// поэтому к показу плашки он здесь всегда, и renewPush не ждёт сети.
let primed: { reg: ServiceWorkerRegistration; key: string } | null = null;
let chatGeneration = 0;
let chatWrite = Promise.resolve(true);

/** Подписаться — или обновить подписку: комната ловит упоминание по имени,
 *  и имя, сменённое после подписки, должно до неё доехать. Потеря — только
 *  отказ браузера при разрешении `granted` и пустом getSubscription(); браузер
 *  без push потерь не знает: у него остаются уведомления страницы. */
export async function enablePush(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  const generation = chatGeneration;
  try {
    const reg = await navigator.serviceWorker.ready;
    const res = await fetch(`${ROOM}/push/key`);
    if (!res.ok) return false;
    const { key } = (await res.json()) as { key: string };
    primed = { reg, key };
    let sub = await reg.pushManager.getSubscription();
    // Подписка на прежний ключ комнаты мертва: push-сервис отвергнет подпись
    // сервера. Её снимают и заводят заново, а не оставляют молча не работать.
    if (sub && !sameKey(sub.options?.applicationServerKey, key)) {
      await sub.unsubscribe();
      sub = null;
    }
    if (!sub) {
      try {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(key),
        });
      } catch (err) {
        if (generation === chatGeneration && refused(err)) setLost(true);
        return false;
      }
    }
    if (generation === chatGeneration) setLost(false);
    return await save(sub, generation);
  } catch {
    return false;
  }
}

/** Переподписка из обработчика нажатия на плашку. WebKit оформляет подписку
 *  только в жесте человека, а ожидание сети между нажатием и subscribe() (ключ
 *  комнаты в enablePush) жест теряет. Поэтому subscribe() — первое же действие,
 *  синхронно в нажатии, на регистрации и ключе из `primed`; в комнату подписка
 *  уходит уже после. Без них — обычный путь. */
export async function renewPush(): Promise<boolean> {
  if (!primed || !pushSupported()) return enablePush();
  const generation = chatGeneration;
  let sub: PushSubscription;
  try {
    sub = await primed.reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(primed.key),
    });
  } catch (err) {
    if (generation === chatGeneration && refused(err)) setLost(true);
    return false;
  }
  if (generation === chatGeneration) setLost(false);
  return save(sub, generation);
}

function writeChatSubscription(write: () => Promise<boolean>): Promise<boolean> {
  chatWrite = chatWrite.then(write).catch(() => false);
  return chatWrite;
}

function save(sub: PushSubscription, generation: number): Promise<boolean> {
  return writeChatSubscription(async () => {
    if (generation !== chatGeneration) return false;
    const saved = await fetch(`${ROOM}/push/subscribe`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ subscription: sub.toJSON() }),
    });
    return saved.ok;
  });
}

export function disablePush(): Promise<boolean> {
  chatGeneration++;
  setLost(false);
  return writeChatSubscription(async () => {
    if (!pushSupported()) return true;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return true;
    const { endpoint } = sub;
    // One browser endpoint can also carry separately authorized request receipts.
    const response = await fetch(`${ROOM}/push/unsubscribe`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ endpoint }),
    });
    return response.ok;
  });
}

/** Separate, explicit consent for one receipt. Does not subscribe to chat. */
export async function watchRequestPush(requestId: string): Promise<boolean> {
  if (!pushSupported()) return false;
  try {
    if (await Notification.requestPermission() !== 'granted') return false;
    const reg = await navigator.serviceWorker.ready;
    const keyReply = await fetch(`${ROOM}/push/key`);
    if (!keyReply.ok) return false;
    const { key } = await keyReply.json();
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options?.applicationServerKey, key)) {
      await sub.unsubscribe();
      sub = null;
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: keyBytes(key),
      });
    }
    const response = await fetch(`${ROOM}/push/request`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ requestId, subscription: sub.toJSON() }),
    });
    return response.ok;
  } catch { return false; }
}

async function requestPushEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription())?.endpoint ?? null;
}

export async function requestPushStatus(requestIds: string[]): Promise<string[] | null> {
  if (!requestIds.length) return [];
  try {
    const endpoint = await requestPushEndpoint();
    if (!endpoint) return [];
    const response = await fetch(`${ROOM}/push/request/status`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ requestIds, endpoint }),
    });
    if (!response.ok) return null;
    const { watching } = await response.json();
    return Array.isArray(watching) ? watching : null;
  } catch { return null; }
}

export async function unwatchRequestPush(requestId: string): Promise<boolean> {
  try {
    const endpoint = await requestPushEndpoint();
    if (!endpoint) return true;
    const response = await fetch(`${ROOM}/push/request/unwatch`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ requestId, endpoint }),
    });
    return response.ok;
  } catch { return false; }
}
