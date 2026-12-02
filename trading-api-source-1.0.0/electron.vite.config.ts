import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";

const alias = { "@shared": resolve("src/shared") };
const onwarn = (
  warning: { code?: string; id?: string; message?: string },
  defaultHandler: (warning: never) => void,
) => {
  if (
    warning.code === "INVALID_ANNOTATION" &&
    (warning.id?.includes("node_modules") || warning.message?.includes("node_modules"))
  ) {
    return;
  }
  defaultHandler(warning as never);
};

export default defineConfig(({ command }) => ({
  main: {
    resolve: { alias },
    build: {
      emptyOutDir: command !== "serve",
      rollupOptions: {
        onwarn,
        input: {
          index: resolve("src/main/index.ts"),
          backend: resolve("src/backend/index.ts"),
        },
      },
    },
  },
  preload: {
    resolve: { alias },
    build: {
      emptyOutDir: command !== "serve",
      externalizeDeps: false,
      rollupOptions: {
        onwarn,
        output: {
          format: "cjs",
          entryFileNames: "index.cjs",
        },
      },
    },
  },
  renderer: {
    resolve: { alias },
    plugins: [react()],
    build: {
      rollupOptions: {
        onwarn,
      },
    },
    server: {
      host: "127.0.0.1",
      port: 5175,
      strictPort: true,
    },
  },
}));
