// src/lib/server/typingStore.ts

export interface TypingEntry {
  uid: string;
  nickname: string;
  updatedAt: number;
}

const TYPING_TTL_MS = 5500;
const ACTIVE_VIEW_TTL_MS = 7000;

type GlobalTypingMap = Map<string, Map<string, TypingEntry>>;
type GlobalActiveViewMap = Map<string, Map<string, number>>;

function getStore(): GlobalTypingMap {
  const g = globalThis as unknown as { __xcampusTypingStore?: GlobalTypingMap };
  if (!g.__xcampusTypingStore) {
    g.__xcampusTypingStore = new Map();
  }
  return g.__xcampusTypingStore;
}

function getActiveViewStore(): GlobalActiveViewMap {
  const g = globalThis as unknown as { __xcampusActiveChatViewStore?: GlobalActiveViewMap };
  if (!g.__xcampusActiveChatViewStore) {
    g.__xcampusActiveChatViewStore = new Map();
  }
  return g.__xcampusActiveChatViewStore;
}

export function setConversationActiveViewer(
  conversationId: string,
  uid: string,
  isViewing: boolean
): void {
  if (!conversationId || !uid) return;
  const store = getActiveViewStore();
  if (!isViewing) {
    const userMap = store.get(uid);
    if (userMap) {
      userMap.delete(conversationId);
      if (userMap.size === 0) {
        store.delete(uid);
      }
    }
    return;
  }

  let userMap = store.get(uid);
  if (!userMap) {
    userMap = new Map();
    store.set(uid, userMap);
  }
  userMap.set(conversationId, Date.now());
}

export function getUserActivelyViewedConversations(uid: string): Set<string> {
  const active = new Set<string>();
  if (!uid) return active;
  const store = getActiveViewStore();
  const userMap = store.get(uid);
  if (!userMap) return active;

  const now = Date.now();
  userMap.forEach((updatedAt, convId) => {
    if (now - updatedAt > ACTIVE_VIEW_TTL_MS) {
      userMap.delete(convId);
      return;
    }
    active.add(convId);
  });

  if (userMap.size === 0) {
    store.delete(uid);
  }
  return active;
}

export function setConversationTyping(
  conversationId: string,
  uid: string,
  nickname: string,
  isTyping: boolean
): void {
  if (!conversationId || !uid) return;
  const store = getStore();

  if (!isTyping) {
    const convMap = store.get(conversationId);
    if (convMap) {
      convMap.delete(uid);
      if (convMap.size === 0) {
        store.delete(conversationId);
      }
    }
    return;
  }

  let convMap = store.get(conversationId);
  if (!convMap) {
    convMap = new Map();
    store.set(conversationId, convMap);
  }
  convMap.set(uid, {
    uid,
    nickname: nickname || '同学',
    updatedAt: Date.now()
  });
}

export function getConversationTypingUsers(
  conversationId: string,
  excludeUid?: string
): Array<{ uid: string; nickname: string }> {
  if (!conversationId) return [];
  const store = getStore();
  const convMap = store.get(conversationId);
  if (!convMap) return [];

  const now = Date.now();
  const active: Array<{ uid: string; nickname: string }> = [];

  convMap.forEach((entry, uid) => {
    if (now - entry.updatedAt > TYPING_TTL_MS) {
      convMap.delete(uid);
      return;
    }
    if (excludeUid && uid === excludeUid) return;
    active.push({ uid: entry.uid, nickname: entry.nickname });
  });

  if (convMap.size === 0) {
    store.delete(conversationId);
  }

  return active;
}
