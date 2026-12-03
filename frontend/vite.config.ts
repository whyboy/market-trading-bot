import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 8090,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:8091", "/browser": "http://127.0.0.1:8092" },
  },
});
