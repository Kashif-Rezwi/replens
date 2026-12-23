import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/analyze": ["./skills/**/*"],
    "/api/skill": ["./skills/**/*"],
  },
};

export default nextConfig;
