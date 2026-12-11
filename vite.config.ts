import { enhancedImages } from "@sveltejs/enhanced-img";
import tailwindcss from "@tailwindcss/vite";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { readFileSync } from "node:fs";

const replayWebPageVersion: string = JSON.parse(
  readFileSync("node_modules/replaywebpage/package.json", "utf8")
).version;

export default defineConfig(({ mode }) => ({
  define: {
    __REPLAYWEBPAGE_VERSION__: JSON.stringify(replayWebPageVersion)
  },
  plugins: [
    enhancedImages(),
    tailwindcss(),
    sveltekit({
      compilerOptions: {
        // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
        runes: ({ filename }) =>
          filename.split(/[/\\]/).includes("node_modules") ? undefined : true
      },
      adapter: adapter(),
      paths: {
        // Served from harvard-lil.github.io/epa-archive-mirror
        base: mode === "production" ? "/epa-archive-mirror" : "",
        relative: mode !== "production"
      }
    })
  ]
}));
