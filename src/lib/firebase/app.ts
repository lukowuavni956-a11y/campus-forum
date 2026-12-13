// src/lib/firebase/app.ts - 移除 Firebase 初始化单例，提供平滑占位以兼容历史残留引用
export const db = {} as any;
export const auth = {} as any;
export const storage = {} as any;
export function getFirebase() {
  return { db, auth, storage, firestore: db, firebaseApp: {} as any, functions: {} as any };
}
