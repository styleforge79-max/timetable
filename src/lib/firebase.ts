// Firebase config — replace placeholders with your project credentials.
// Compatible with Firebase Hosting.
import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getFirestore, type Firestore } from "firebase/firestore";

export const firebaseConfig = {
  apiKey: "AIzaSyDCyKApczgkrjiOC0J6sxk_LhUK61l9li0",
  authDomain: "timetable-86c1f.firebaseapp.com",
  projectId: "timetable-86c1f",
  storageBucket: "timetable-86c1f.firebasestorage.app",
  messagingSenderId: "587548242822",
  appId: "1:587548242822:web:1fab608baca16b86b8b207",
  measurementId: "G-NNQHR115B7",
};

let app: FirebaseApp | null = null;
let dbInstance: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (typeof window === "undefined") {
    throw new Error("Firebase is client-only in this app");
  }
  if (!app) {
    app = getApps()[0] ?? initializeApp(firebaseConfig);
  }
  return app;
}

export function db(): Firestore {
  if (!dbInstance) dbInstance = getFirestore(getFirebaseApp());
  return dbInstance;
}

export function isFirebaseConfigured(): boolean {
  return !!firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("YOUR_");
}
