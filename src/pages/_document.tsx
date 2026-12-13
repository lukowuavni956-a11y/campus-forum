import { Html, Head, Main, NextScript } from 'next/document';

const themeScript = `(function() {
  try {
    var theme = localStorage.getItem('x-campus-theme') || 'system';
    var supportDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = theme === 'dark' || (theme === 'system' && supportDark);
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.documentElement.style.colorScheme = 'dark';
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.style.colorScheme = 'light';
    }
  } catch (e) {}
})();`;

export default function Document(): JSX.Element {
  return (
    <Html lang='zh-CN'>
      <Head>
        <link
          rel='preload'
          href='/fonts/chirp-regular-web.woff2'
          as='font'
          type='font/woff2'
          crossOrigin='anonymous'
        />
        <link
          rel='preload'
          href='/fonts/chirp-bold-web.woff2'
          as='font'
          type='font/woff2'
          crossOrigin='anonymous'
        />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
