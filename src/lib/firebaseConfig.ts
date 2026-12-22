// Firebase web configuration is safe to include in the browser. Keep this
// module free of Firebase SDK imports so local preview can avoid loading the
// cloud SDK entirely.
export const firebaseConfig = {
  apiKey: "AIzaSyDCyKApczgkrjiOC0J6sxk_LhUK61l9li0",
  authDomain: "timetable-86c1f.firebaseapp.com",
  projectId: "timetable-86c1f",
  storageBucket: "timetable-86c1f.firebasestorage.app",
  messagingSenderId: "587548242822",
  appId: "1:587548242822:web:1fab608baca16b86b8b207",
  measurementId: "G-NNQHR115B7",
};

export function isFirebaseConfigured(): boolean {
  const hasConfig =
    !!firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("YOUR_");
  // Never connect a local development preview to the production Firestore by
  // default. Opt in explicitly with VITE_USE_FIREBASE=true when needed.
  if (import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE !== "true")
    return false;
  return hasConfig;
}
