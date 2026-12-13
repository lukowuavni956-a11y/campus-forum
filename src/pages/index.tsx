import { AuthLayout } from '@components/layout/auth-layout';
import { SEO } from '@components/common/seo';
import { LoginMain } from '@components/login/login-main';
import { LoginFooter } from '@components/login/login-footer';
import { getAuthenticatedUser } from '@server/auth';
import { isComplianceReviewModeEnabled } from '@server/siteGuardSettings';
import type { GetServerSideProps, NextApiRequest } from 'next';
import type { ReactElement, ReactNode } from 'react';

interface LoginPageProps {
  reviewMode: boolean;
}

const FORUM_JSON_LD = [
  {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Campus Forum',
    alternateName: ['Campus Forum - Campus Forum', 'Campus Forum', 'Campus Forum', 'Campus Forum'],
    url: 'https://campus.example.com/',
    inLanguage: 'zh-CN',
    description:
      'Campus Forum（Campus Forum / Campus Forum）— 校园动态交流、表白墙、社团广场、端到端加密私信与实用校园工具一站式社区平台。'
  },
  {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'Campus Forum',
    alternateName: ['Campus Forum', 'Campus Forum'],
    url: 'https://campus.example.com/',
    logo: 'https://campus.example.com/logo512.png'
  }
];

export default function Login({ reviewMode }: LoginPageProps): JSX.Element {
  return (
    <div className='grid min-h-screen grid-rows-[1fr,auto] bg-main-background'>
      <SEO
        title={reviewMode ? 'JW 学习交流空间 · 内部成员登录' : 'Campus Forum - Campus Forum'}
        description={
          reviewMode
            ? 'JW 内部学习与笔记协作空间，请使用已有成员账号登录。'
            : 'Campus Forum（Campus Forum / Campus Forum）— 校园动态交流、表白墙、社团广场、端到端加密私信、Campus Study 与自动续火花一站式校园社区，访问 campus.example.com 即刻加入。'
        }
        keywords={
          reviewMode
            ? undefined
            : 'Campus Forum,校园论坛,校园社区,校园表白墙,校园社区,campus-forum'
        }
        image='/logo512.png'
        canonicalPath='/'
        jsonLd={reviewMode ? undefined : FORUM_JSON_LD}
        noIndex={reviewMode}
      />
      <LoginMain reviewMode={reviewMode} />
      <LoginFooter />
    </div>
  );
}

export const getServerSideProps: GetServerSideProps<LoginPageProps> = async (context) => {
  context.res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
  const session = getAuthenticatedUser(context.req as NextApiRequest, { skipActivityTouch: true });
  if (session && session.uid && session.stage !== 'step1') {
    return {
      redirect: {
        destination: '/home',
        permanent: false
      }
    };
  }
  return {
    props: {
      reviewMode: isComplianceReviewModeEnabled(context.req)
    }
  };
};

Login.getLayout = (page: ReactElement): ReactNode => (
  <AuthLayout>{page}</AuthLayout>
);
