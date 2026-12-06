import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-md font-medium text-xs transition active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50 select-none cursor-pointer',
  {
    variants: {
      variant: {
        primary: 'bg-black hover:bg-neutral-800 text-white shadow-sm',
        secondary: 'bg-white hover:bg-neutral-50 text-neutral-800 border border-neutral-300 shadow-2xs',
        sync: 'bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm',
        destructive: 'bg-red-600 hover:bg-red-700 text-white font-semibold shadow-sm',
        ghost: 'text-neutral-600 hover:text-black hover:bg-neutral-100',
        amber: 'bg-amber-600 hover:bg-amber-700 text-white font-semibold shadow-sm',
      },
      size: {
        default: 'min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 py-1.5',
        sm: 'min-h-[36px] sm:min-h-0 sm:h-7 px-2.5 text-xs sm:text-[11px]',
        lg: 'min-h-[44px] sm:h-10 px-5 text-sm',
        icon: 'min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-8 sm:w-8 p-0',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  isLoading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, isLoading, children, disabled, ...props }, ref) => {
    return (
      <button
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={disabled || isLoading}
        {...props}
      >
        {isLoading && (
          <svg className="w-3.5 h-3.5 animate-spin text-current" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
          </svg>
        )}
        {children}
      </button>
    );
  },
);
Button.displayName = 'Button';
