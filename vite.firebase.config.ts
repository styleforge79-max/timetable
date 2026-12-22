// Firebase Hosting Spark build: client-rendered SPA with a static fallback.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  vite: {
    server: { allowedHosts: [".e2b.app"] },
  },
  tanstackStart: {
    spa: { enabled: true },
  },
  nitro: false,
});
