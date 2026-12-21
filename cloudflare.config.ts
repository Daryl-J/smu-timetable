export default {
  accountId: process.env.CF_ACCOUNT_ID || "YOUR_CLOUDFLARE_ACCOUNT_ID",
  worker: {
    name: process.env.CF_WORKER_NAME || "smu-kb",
    compatibilityDate: "2026-12-11",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/worker.js",
    domains: [process.env.CF_DOMAIN || "kb.example.com"],
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "none",
      runWorkerFirst: ["/api/*"],
    },
    env: {
      DB: {
        type: "d1",
        name: process.env.CF_D1_NAME || "smu-kb-stats",
        id: process.env.CF_D1_ID || "YOUR_D1_DATABASE_ID",
      },
      ASSETS: {
        type: "assets",
      },
    },
  },
};
