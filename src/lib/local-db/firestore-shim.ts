// src/lib/local-db/firestore-shim.ts - 自托管离线 Shim，替代原外部 Firebase SDK

// firestore
export const doc = (...args: any[]) => ({ id: 'shim_id', withConverter: () => ({}) });
export const query = (...args: any[]) => ({});
export const where = (...args: any[]) => ({});
export const orderBy = (...args: any[]) => ({});
export const limit = (...args: any[]) => ({});
export const getDoc = async (...args: any[]) => ({ exists: () => false, data: () => ({}), id: 'shim_id' });
export const getDocs = async (...args: any[]) => ({ docs: [], empty: true });
export const setDoc = async (...args: any[]) => {};
export const updateDoc = async (...args: any[]) => {};
export const deleteDoc = async (...args: any[]) => {};
export const addDoc = async (...args: any[]) => ({ id: 'shim_id' });
export const onSnapshot = (_target: any, callback?: any) => {
  if (typeof callback === 'function') {
    setTimeout(() => {
      try {
        callback({
          docs: [],
          empty: true,
          exists: () => false,
          data: () => undefined
        });
      } catch {}
    }, 0);
  }
  return () => {};
};
export const serverTimestamp = () => Date.now();
export const increment = (n: number) => n;
export const writeBatch = () => ({ set: () => {}, update: () => {}, delete: () => {}, commit: async () => {} });
export const arrayUnion = (...args: any[]) => args;
export const arrayRemove = (...args: any[]) => args;
export const getCountFromServer = async () => ({ data: () => ({ count: 0 }) });
export const collection = (...args: any[]) => ({ withConverter: () => ({}) });
export const refEqual = () => true;
export const queryEqual = () => true;
export const documentId = () => 'id';

// auth
export const getAuth = () => ({});
export const signInWithPopup = async () => { throw new Error('Firebase Auth is decommissioned. Please use campus account login.'); };
export const GoogleAuthProvider = class {};
export const onAuthStateChanged = (...args: any[]) => () => {};
export const signOut = async () => {};
export const connectAuthEmulator = () => {};

// storage
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: () => {} });
export const getDownloadURL = async () => '';
export const connectStorageEmulator = () => {};

// app
export const initializeApp = () => ({});

// functions
export const getFunctions = () => ({});
export const connectFunctionsEmulator = () => {};
