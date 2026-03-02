// maestro-pipeline.config.js — Configuration for maestro-perf-pipeline
// Customize these values for your project.

module.exports = {
  appId: "__APP_ID__",
  deepLinkScheme: "__APP_ID__",

  ios: { device: "iPhone 16 Pro Max" },
  android: { avd: "Pixel_9_Pro" },

  mainFlow: "onboarding/full-onboarding-flow.yaml",
  extraFlows: [],

  minScore: 80,
  fpsThreshold: 50,
  snapshotThreshold: 0.3,

  // Project-specific commands (used by release.sh template)
  buildCommand: {
    ios: "npx expo run:ios --no-bundler",
    android: "npx expo run:android --no-bundler",
  },
  lintCommand: "bun run check",

  // Metro
  metroStartCommand: "npx expo start --no-dev",
  bundleWarmup: true,

  // Release
  reviewer: "",
  releaseLabel: "release",
  versionFiles: ["package.json", "app.json"], // files containing "version" field to bump

  // Paths (relative to maestro dir)
  reportsDir: "reports",
  baselinesDir: "baselines",
};
