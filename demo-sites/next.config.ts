import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Pages read addresses from env at request time; nothing is fetched from the internet.
  poweredByHeader: false,
};

export default nextConfig;
