import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// La app nueva vive en web/. Se publica como sitio estático (GitHub Pages) con rutas relativas.
export default defineConfig({
  root: fileURLToPath(new URL("./web", import.meta.url)),
  base: "./",
  envDir: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwindcss()],
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  server: { port: 5173, strictPort: true, fs: { allow: [fileURLToPath(new URL(".", import.meta.url))] } },
  build: { outDir: fileURLToPath(new URL("./dist", import.meta.url)), emptyOutDir: true, target: "es2022" }
});
