/** @type {import('next').NextConfig} */
const nextConfig = {
  // The UI is static files served next to CTFd; there is no server of our own.
  output: "export",
  images: {
    unoptimized: true,
  },
}

export default nextConfig
