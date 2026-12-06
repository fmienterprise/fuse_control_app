import * as React from 'react';
import { cn } from './button';
import { ChevronDown, ChevronUp } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  testId?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ value, onChange, options, placeholder, className, disabled, testId, ...props }, ref) => {
    return (
      <select
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        data-testid={testId}
        className={cn(
          'w-full appearance-none bg-white border border-neutral-300',
          'focus:border-black focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#072C2C]/20',
          'rounded-lg px-3 py-2 text-sm text-neutral-900',
          'disabled:opacity-50 disabled:cursor-not-allowed',
          'transition-colors duration-150',
          className,
        )}
        {...props}
      >
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  },
);
Select.displayName = 'Select';
