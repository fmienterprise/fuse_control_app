import * as React from 'react';
import { cn } from './button';

export interface CheckboxProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, label, id, ...props }, ref) => {
    const checkboxId = id || label?.toLowerCase().replace(/\s+/g, '-');
    return (
      <label className={cn('inline-flex items-center gap-2 cursor-pointer', className)}>
        <input
          type="checkbox"
          ref={ref}
          id={checkboxId}
          className={cn(
            'h-4 w-4 rounded border-neutral-300 text-[#072C2C]',
            'focus:ring-2 focus:ring-[#072C2C] focus:ring-offset-2',
            'transition-colors duration-150',
            'checked:bg-[#072C2C] checked:border-[#072C2C]',
            'disabled:opacity-50 disabled:cursor-not-allowed',
          )}
          {...props}
        />
        {label && (
          <span className="text-xs font-medium text-neutral-700 select-none">
            {label}
          </span>
        )}
      </label>
    );
  },
);
Checkbox.displayName = 'Checkbox';
