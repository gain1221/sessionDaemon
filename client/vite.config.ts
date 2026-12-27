// sessionDae/client/vite.config.ts
//
// 前端构建配置：
//   - 生产产物输出到 client/dist（后端默认 client_dist = server_dir/../client/dist）；
//   - vendor 手动分包（vendor-react / vendor-xterm / vendor-katex / vendor-misc / vendor-pdf）；
//   - 开发服务器把 /api 与 /ws 代理到本地后端（默认 http://127.0.0.1:3000，可用 SESSIONDAE_WEB_PORT 覆盖）。

declare const process: { env: Record<string, string | undefined> };

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backend = `http://127.0.0.1:${process.env.SESSIONDAE_WEB_PORT || process.env.PORT || 3000}`;

export default defineConfig({
  plugins: [react()],
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          const norm = id.replace(/\\/g, "/");
          if (norm.includes("/@xterm/") || norm.includes("/xterm/")) return "vendor-xterm";
          if (norm.includes("/katex/")) return "vendor-katex";
          if (norm.includes("/marked/")) return "vendor-misc";
          if (norm.includes("/pdfjs-dist/")) return "vendor-pdf";
          if (norm.includes("/react/") || norm.includes("/react-dom/") || norm.includes("/scheduler/")) return "vendor-react";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: backend, changeOrigin: false },
      "/ws": { target: backend, ws: true },
      "/node": { target: backend, changeOrigin: false },
    },
  },
});
