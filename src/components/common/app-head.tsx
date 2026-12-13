// src/components/common/app-head.tsx
import Head from 'next/head';

export function AppHead(): JSX.Element {
  return (
    <Head>
      <title key='title'>Campus Forum - Campus Forum</title>
      <meta key='og:title' property='og:title' content='Campus Forum - Campus Forum' />
      <meta key='og:site_name' property='og:site_name' content='Campus Forum' />
      <meta key='og:type' property='og:type' content='website' />
      <meta key='og:locale' property='og:locale' content='zh_CN' />
      <meta name='application-name' content='Campus Forum' />
      <meta name='apple-mobile-web-app-title' content='Campus Forum' />
      <meta name='apple-mobile-web-app-capable' content='yes' />
      <meta name='color-scheme' content='light dark' />
      <link rel='shortcut icon' href='/favicon.ico?v=4' />
      <link rel='icon' href='/favicon.ico?v=4' sizes='any' />
      <link rel='icon' type='image/svg+xml' href='/favicon.svg?v=4' />
      <link rel='icon' type='image/png' sizes='192x192' href='/logo192.png?v=4' />
      <link rel='icon' type='image/png' sizes='512x512' href='/logo512.png?v=4' />
      <link rel='apple-touch-icon' sizes='192x192' href='/logo192.png?v=4' />
      <link rel='manifest' href='/site.webmanifest?v=4' key='site-manifest' />
    </Head>
  );
}
