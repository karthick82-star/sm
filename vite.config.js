import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({ plugins: [react()],
  test: { exclude: ["**/node_modules/**", "dist/**", "tests/**", "e2e/**"] },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          firebase: ["firebase/app", "firebase/auth", "firebase/firestore", "firebase/storage", "firebase/functions"],
          leaflet: ["leaflet", "react-leaflet"],
        },
      },
    },
  } });
