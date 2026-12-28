import type { NextConfig } from "next";

const cloudflareBuild = process.env.SYNAPSE_CLOUDFLARE_BUILD === "1";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: !cloudflareBuild,
  partialPrefetching: !cloudflareBuild,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
