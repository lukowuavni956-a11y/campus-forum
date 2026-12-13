import '@styles/globals.scss';

import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { AuthContextProvider } from '@lib/context/auth-context';
import { ThemeContextProvider } from '@lib/context/theme-context';
import { I18nProvider } from '@lib/i18n';
import { AppHead } from '@components/common/app-head';
import { IpDomainRedirectModal } from '@components/modal/ip-domain-redirect-modal';
import { AiPhoneBindingModal } from '@components/modal/ai-phone-binding-modal';
import { AndroidAppUpdateModal } from '@components/modal/android-app-update-modal';
import type { ReactElement, ReactNode } from 'react';
import type { NextPage } from 'next';
import type { AppProps } from 'next/app';

type NextPageWithLayout = NextPage & {
  getLayout?: (page: ReactElement) => ReactNode;
};

type AppPropsWithLayout = AppProps & {
  Component: NextPageWithLayout;
};

export default function App({
  Component,
  pageProps
}: AppPropsWithLayout): ReactNode {
  const router = useRouter();
  const getLayout = Component.getLayout ?? ((page): ReactNode => page);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'manual';
      }
      // 通知 JW 安卓客户端首帧已完成水合，立即淡出原生启动遮罩
      const notifyNativeReady = () => {
        try {
          (window as unknown as { JWAndroidBridge?: { onAppReady?: () => void } }).JWAndroidBridge?.onAppReady?.();
        } catch {
          // ignore
        }
      };
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(notifyNativeReady);
      } else {
        notifyNativeReady();
      }
    }
    router.beforePopState((state) => {
      state.options.scroll = false;
      return true;
    });
  }, [router]);

  return (
    <>
      <AppHead />
      <AuthContextProvider>
        <ThemeContextProvider>
          <I18nProvider>
            {getLayout(<Component {...pageProps} />)}
            <IpDomainRedirectModal />
            <AiPhoneBindingModal />
            <AndroidAppUpdateModal />
          </I18nProvider>
        </ThemeContextProvider>
      </AuthContextProvider>
    </>
  );
}

