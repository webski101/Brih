import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // Live Kite Passport on a hosted build: ship the kpass binary that
  // scripts/fetch-kpass.sh downloaded with every server route.
  outputFileTracingIncludes: {
    "/*": ["./.kpass-bundle/bin/kpass"],
  },
};

export default nextConfig;
