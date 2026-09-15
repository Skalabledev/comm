import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emit a self-contained server bundle at .next/standalone, which is the shape
  // deploy/remote-deploy.sh ships to the VPS.
  output: "standalone",

  experimental: {
    serverActions: {
      // The compose form uploads the attachment through a server action. Next's
      // default is 1mb, which is smaller than most PDFs. nginx has
      // client_max_body_size 20m to leave headroom for multipart overhead.
      bodySizeLimit: "15mb",
    },
  },
};

export default nextConfig;
