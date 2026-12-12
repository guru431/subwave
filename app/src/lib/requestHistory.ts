import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const LIMIT = 12;
const storageKey = (base: string) => `subwave.requestHistory.v1.${
  Array.from(base, character => character.codePointAt(0)!.toString(16)).join('_')
}`;
const storage = Platform.OS === 'web' ? AsyncStorage : {
  getItem: SecureStore.getItemAsync,
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  }),
  removeItem: SecureStore.deleteItemAsync,
};
let pending: Promise<unknown> = Promise.resolve();

export async function savedRequests(base: string): Promise<string[]> {
  const raw = await storage.getItem(storageKey(base));
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (Array.isArray(data)) {
      return [...new Set(data.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128))]
        .slice(0, LIMIT);
    }
  } catch { /* Corrupt device storage is an empty history. */ }
  return [];
}

export function updateRequestHistory(base: string, id: string | null): Promise<void> {
  const update = async () => {
    const key = storageKey(base);
    if (id === null) {
      await storage.removeItem(key);
      return;
    }
    const ids = await savedRequests(base);
    await storage.setItem(key, JSON.stringify([id, ...ids.filter(previous => previous !== id)].slice(0, LIMIT)));
  };
  const next = pending.then(update, update);
  pending = next;
  return next;
}
