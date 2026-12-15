import type { NextConfig } from "next";

const isGithubPages = process.env.GITHUB_ACTIONS === "true";

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  basePath: isGithubPages ? "/toutpres-unifie" : "",
  assetPrefix: isGithubPages ? "/toutpres-unifie/" : "",
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
