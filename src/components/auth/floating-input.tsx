import { useState } from 'react';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import type { ChangeEvent, KeyboardEvent } from 'react';

interface FloatingInputProps {
  id: string;
  label: string;
  type?: 'text' | 'password' | 'date';
  value: string;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  errorMessage?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  placeholder?: string;
}

export function FloatingInput({
  id,
  label,
  type = 'text',
  value,
  onChange,
  onKeyDown,
  errorMessage,
  disabled,
  autoFocus,
  maxLength,
  placeholder
}: FloatingInputProps): JSX.Element {
  const [showPassword, setShowPassword] = useState(false);
  const isPassword = type === 'password';
  const effectiveType = isPassword ? (showPassword ? 'text' : 'password') : type;

  return (
    <div className='flex flex-col gap-1'>
      <div
        className={cn(
          'relative rounded-lg border transition-all duration-200 bg-transparent',
          errorMessage
            ? 'border-accent-red ring-1 ring-inset ring-accent-red'
            : 'border-[#CFD9DE] dark:border-[#333639] focus-within:border-light-primary dark:focus-within:border-white focus-within:ring-1 focus-within:ring-inset focus-within:ring-light-primary dark:focus-within:ring-white'
        )}
      >
        <input
          id={id}
          type={effectiveType}
          value={value}
          onChange={onChange}
          onKeyDown={onKeyDown}
          disabled={disabled}
          autoFocus={autoFocus}
          maxLength={maxLength}
          autoComplete={isPassword ? 'new-password' : 'off'}
          placeholder={placeholder || ' '}
          className={cn(
            'peer w-full bg-transparent px-3.5 pb-2 pt-6 text-base outline-none transition text-light-primary dark:text-dark-primary',
            isPassword ? 'pr-11' : 'pr-3.5'
          )}
        />
        <label
          htmlFor={id}
          className={cn(
            'pointer-events-none absolute left-3.5 transition-all duration-150',
            // 当有输入值或者为 date 格式时，浮动置顶；否则在输入框中央
            value || type === 'date'
              ? 'top-2 text-xs'
              : 'top-4 text-base peer-focus:top-2 peer-focus:text-xs',
            errorMessage
              ? 'text-accent-red'
              : 'text-[#536471] dark:text-[#71767B] peer-focus:text-light-primary dark:peer-focus:text-white'
          )}
        >
          {label}
        </label>

        {isPassword && (
          <button
            type='button'
            className='absolute right-3 top-4 text-[#536471] hover:text-light-primary dark:text-[#71767B] dark:hover:text-white'
            onClick={() => setShowPassword(!showPassword)}
            tabIndex={-1}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
          >
            <HeroIcon
              className='h-5 w-5'
              iconName={showPassword ? 'EyeSlashIcon' : 'EyeIcon'}
            />
          </button>
        )}
      </div>

      {errorMessage && (
        <span className='px-1 text-xs text-accent-red font-medium'>{errorMessage}</span>
      )}
    </div>
  );
}
