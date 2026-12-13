// src/types/firebase.d.ts - 移除外部 Firebase 后的兼容类型声明（保障存量组件编译安全）
declare module 'firebase/firestore' {
  export type DocumentReference<T = any> = { id: string; __type?: T; [key: string]: any };
  export type CollectionReference<T = any> = { id: string; __type?: T; withConverter: any; [key: string]: any };
  export type Query<T = any> = { __type?: T; [key: string]: any };
  export type QueryConstraint = any;
  export type WithFieldValue<T = any> = any;
  export type Timestamp = { toDate: () => Date; toMillis?: () => number };
  export type FirestoreDataConverter<T = any> = any;
  export type Firestore = any;

  export type QueryDocumentSnapshot<T = any> = {
    id: string;
    data: (options?: any) => T;
    [key: string]: any;
  };

  export type QuerySnapshot<T = any> = {
    docs: QueryDocumentSnapshot<T>[];
    empty: boolean;
  };

  export type DocumentSnapshot<T = any> = {
    exists: () => boolean;
    data: (options?: any) => T;
    id: string;
  };

  export const documentId: any;
  export function doc<T = any>(...args: any[]): DocumentReference<T>;
  export function collection<T = any>(...args: any[]): CollectionReference<T>;
  export function query<T = any>(query: any, ...queryConstraints: any[]): Query<T>;
  export function where(...args: any[]): QueryConstraint;
  export function orderBy(...args: any[]): QueryConstraint;
  export function limit(...args: any[]): QueryConstraint;
  export function getDoc<T = any>(...args: any[]): Promise<DocumentSnapshot<T>>;
  export function getDocs<T = any>(...args: any[]): Promise<QuerySnapshot<T>>;
  export function setDoc(...args: any[]): Promise<void>;
  export function updateDoc(...args: any[]): Promise<void>;
  export function deleteDoc(...args: any[]): Promise<void>;
  export function addDoc(...args: any[]): Promise<any>;
  export function onSnapshot<T = any>(
    ref: DocumentReference<T>,
    observer: (snapshot: DocumentSnapshot<T>) => void,
    onError?: (error: any) => void
  ): () => void;
  export function onSnapshot<T = any>(
    ref: Query<T> | CollectionReference<T> | any,
    observer: (snapshot: QuerySnapshot<T>) => void,
    onError?: (error: any) => void
  ): () => void;
  export function serverTimestamp(): any;
  export function increment(n: number): any;
  export function writeBatch(...args: any[]): any;
  export function arrayUnion(...args: any[]): any;
  export function arrayRemove(...args: any[]): any;
  export function getCountFromServer(...args: any[]): Promise<{ data: () => { count: number } }>;
  export function refEqual(...args: any[]): boolean;
  export function queryEqual(...args: any[]): boolean;
}

declare module 'firebase/auth' {
  export const getAuth: any;
  export const signInWithPopup: any;
  export const GoogleAuthProvider: any;
  export const onAuthStateChanged: any;
  export const signOut: any;
  export const connectAuthEmulator: any;
  export type Auth = any;
  export type User = any;
}

declare module 'firebase/storage' {
  export const getStorage: any;
  export const ref: any;
  export const uploadBytesResumable: any;
  export const getDownloadURL: any;
  export const connectStorageEmulator: any;
  export type FirebaseStorage = any;
}

declare module 'firebase/app' {
  export const initializeApp: any;
  export type FirebaseApp = any;
}

declare module 'firebase/functions' {
  export const getFunctions: any;
  export const connectFunctionsEmulator: any;
  export type Functions = any;
}
