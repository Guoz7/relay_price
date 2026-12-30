import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api/local-proc": "http://127.0.0.1:8791",
      "/api/v1": "http://127.0.0.1:8788",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Layout 及其常驻组件随入口并行预加载，路由专属组件留给 Rollup 按需拆分。
          if (id.endsWith("/src/components/Layout.tsx")) return "layout";
          if (id.includes("/node_modules/lucide-react/")) return "icons";
          if (id.includes("/node_modules/@radix-ui/")) return "radix";
          if (id.includes("/node_modules/echarts/") || id.includes("/node_modules/zrender/")) return "charts";
          // React 和公共 CJS 互操作代码统一归入底层依赖，避免 vendor 反向依赖 radix。
          if (id.includes("/node_modules/") || id.includes("commonjsHelpers")) return "vendor";
        },
      },
    },
  },
});
