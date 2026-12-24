/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  // Set NEXT_PUBLIC_BASE_PATH to /your-repo-name for project pages (e.g. /pinecil-flasher).
  // Leave unset for a user/org page (username.github.io).
  basePath: process.env.NEXT_PUBLIC_BASE_PATH ?? "",
  // The styleguide is app/styleguide/page.dev.tsx, so it exists only in `npm run dev`.
  pageExtensions: process.env.NODE_ENV === "development" ? ["dev.tsx", "tsx", "ts"] : ["tsx", "ts"],
  reactStrictMode: true,
  typedRoutes: true,
  devIndicators: false,
  images: { unoptimized: true }
};

export default nextConfig;
