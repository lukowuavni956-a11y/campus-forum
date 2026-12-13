// src/components/common/seo.tsx
import { useRouter } from 'next/router';
import Head from 'next/head';
import { siteURL } from '@lib/env';

type MainLayoutProps = {
  title: string;
  image?: string;
  description?: string;
  keywords?: string;
  canonicalPath?: string;
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
  noIndex?: boolean;
};

export function SEO({
  title,
  image,
  description,
  keywords,
  canonicalPath,
  jsonLd,
  noIndex
}: MainLayoutProps): JSX.Element {
  const { asPath } = useRouter();
  const cleanPath = (canonicalPath ?? asPath.split('#')[0].split('?')[0]) || '/';
  const canonicalUrl = `${siteURL}${cleanPath === '/' ? '/' : cleanPath}`;
  const resolvedImage = image
    ? /^https?:\/\//i.test(image)
      ? image
      : `${siteURL}${image.startsWith('/') ? image : `/${image}`}`
    : `${siteURL}/logo512.png`;

  return (
    <Head>
      <title key='title'>{title}</title>
      <link key='canonical' rel='canonical' href={canonicalUrl} />
      {noIndex && <meta key='robots' name='robots' content='noindex,nofollow' />}
      {description && <meta key='description' name='description' content={description} />}
      {keywords && <meta key='keywords' name='keywords' content={keywords} />}
      <meta key='og:title' property='og:title' content={title} />
      <meta key='og:site_name' property='og:site_name' content='Campus Forum' />
      <meta key='og:type' property='og:type' content='website' />
      <meta key='og:locale' property='og:locale' content='zh_CN' />
      {description && <meta key='og:description' property='og:description' content={description} />}
      <meta key='og:image' property='og:image' content={resolvedImage} />
      <meta key='og:url' property='og:url' content={canonicalUrl} />
      <meta key='twitter:card' name='twitter:card' content='summary' />
      <meta key='twitter:title' name='twitter:title' content={title} />
      {description && (
        <meta key='twitter:description' name='twitter:description' content={description} />
      )}
      <meta key='twitter:image' name='twitter:image' content={resolvedImage} />
      {jsonLd && (
        <script
          key='json-ld'
          type='application/ld+json'
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
        />
      )}
    </Head>
  );
}
