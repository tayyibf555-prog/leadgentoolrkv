import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Pin the workspace root: without this Next walks up and picks a stray
  // lockfile outside the project, which breaks output file tracing.
  turbopack: {
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
