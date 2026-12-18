import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

// Le serveur Rust sert les écrans construits (front/dist) sous /ecrans. En développement, Vite les sert lui-même et
// renvoie l'API au serveur : http://127.0.0.1:5173/ecrans/ (autre serveur : variable STOCKS_API).
export default defineConfig({
  base: "/ecrans/",
  plugins: [vue()],
  server: {
    host: "127.0.0.1",
    proxy: { "/api": process.env.STOCKS_API ?? "http://127.0.0.1:8090" },
  },
  test: { include: ["src/**/*.test.ts"] },
});
