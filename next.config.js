require('./polyfill');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  swcMinify: true,
  images: {
    unoptimized: true
  },
  eslint: {
    ignoreDuringBuilds: true
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-XSS-Protection', value: '1; mode=block' }
        ]
      }
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/uploads/:filename',
          destination: '/api/uploads/:filename'
        }
      ]
    };
  },
  webpack: (config, { isServer }) => {
    const path = require('path');
    if (!isServer) {
      config.output.chunkLoadingGlobal = 'webpackChunk_N_E_v3';
    }
    if (isServer) {
      config.externals = [...(config.externals || []), 'better-sqlite3'];
    }
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      'firebase/firestore': path.resolve(__dirname, 'src/lib/local-db/firestore-shim.ts'),
      'firebase/auth': path.resolve(__dirname, 'src/lib/local-db/firestore-shim.ts'),
      'firebase/storage': path.resolve(__dirname, 'src/lib/local-db/firestore-shim.ts'),
      'firebase/functions': path.resolve(__dirname, 'src/lib/local-db/firestore-shim.ts'),
      'firebase/app': path.resolve(__dirname, 'src/lib/local-db/firestore-shim.ts'),
      firebase: path.resolve(__dirname, 'src/lib/local-db/firestore-shim.ts')
    };
    return config;
  }
};

module.exports = nextConfig;
