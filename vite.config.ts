import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const buildVersion = String(packageJson.version || "");

export default defineConfig(({ mode }) => {
  // Vite inlines every VITE_* value, used or not, so a free build must drop the Payment Link itself.
  if (loadEnv(mode, rootDir).VITE_CLASSLOOP_BILLING !== "on") process.env.VITE_STRIPE_PAYMENT_LINK_URL = "";
  return {
    plugins: [react()],
    define: {
      __CLASSLOOP_VERSION__: JSON.stringify(buildVersion),
    },
    build: {
      chunkSizeWarningLimit: 650,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;
            if (id.includes("@supabase")) return "supabase";
            if (id.includes("lucide-react")) return "icons";
            if (id.includes("react")) return "react";
            return "vendor";
          },
        },
      },
    },
  };
});
