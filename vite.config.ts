import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/** Builds the 3D view into one HTML file with everything inside, because Claude blocks outside loading. */
export default defineConfig({
  root: "src/view",
  plugins: [viteSingleFile()],
  build: { outDir: "../../dist/view", emptyOutDir: true, target: "es2022" },
});
