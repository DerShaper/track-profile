import { defineConfig } from "vite";

// Relative asset paths so the build works both locally and under
// https://<user>.github.io/<repo>/ on GitHub Pages.
export default defineConfig({
  base: "./",
});
