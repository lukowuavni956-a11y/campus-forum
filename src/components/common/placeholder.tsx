import { CustomIcon } from '@components/ui/custom-icon';
import { SEO } from './seo';

export function Placeholder(): JSX.Element {
  return (
    <main className='flex min-h-screen items-center justify-center'>
      <SEO
        title='JW'
        description='Campus Forum论坛'
        image='/home.png'
      />
      <i>
        <CustomIcon
          className='h-20 w-20 text-light-primary dark:text-white'
          iconName='TwitterIcon'
        />
      </i>
    </main>
  );
}
