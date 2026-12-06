'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface ComboboxOption {
  value: string;
  label: string;
  sublabel?: string;
  searchKey?: string;
}

interface SearchableComboboxProps {
  id?: string;
  testId?: string;
  options: ComboboxOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  loading?: boolean;
  disabled?: boolean;
  maxResults?: number;
  className?: string;
}

function normalizeText(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function SearchableCombobox({
  id,
  testId,
  options,
  value,
  onChange,
  placeholder = 'Seleccionar…',
  searchPlaceholder = 'Escribir para buscar…',
  emptyText = 'Sin coincidencias',
  loading = false,
  disabled = false,
  maxResults = 80,
  className = '',
}: SearchableComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = normalizeText(query);
    if (!q) {
      if (!selectedOption) return options.slice(0, maxResults);
      const rest = options.filter((o) => o.value !== selectedOption.value);
      return [selectedOption, ...rest].slice(0, maxResults);
    }
    const tokens = q.split(' ').filter(Boolean);
    const out: ComboboxOption[] = [];
    for (const opt of options) {
      const hay = opt.searchKey
        ? normalizeText(opt.searchKey)
        : normalizeText(`${opt.label} ${opt.sublabel || ''}`);
      if (tokens.every((t) => hay.includes(t))) {
        out.push(opt);
        if (out.length >= maxResults) break;
      }
    }
    return out;
  }, [options, query, selectedOption, maxResults]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const selectOption = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) =>
        filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[activeIndex]) {
        selectOption(filtered[activeIndex].value);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className={`relative w-full ${className}`}>
      <div className="relative flex items-center">
        <button
          id={id}
          data-testid={testId}
          type="button"
          disabled={disabled || loading}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="h-9 w-full rounded-md border border-black/15 bg-white pl-2.5 pr-8 text-left text-[12px] font-semibold text-[#111827] shadow-sm transition hover:border-[#00D4AA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D4AA] disabled:cursor-not-allowed disabled:opacity-60 flex items-center gap-2"
        >
          <Search size={13} className="shrink-0 text-neutral-400" aria-hidden="true" />
          <span
            className={`truncate flex-1 ${
              selectedOption ? 'text-[#111827] font-bold' : 'text-neutral-500 font-normal'
            }`}
          >
            {loading ? 'Cargando opciones…' : selectedOption ? selectedOption.label : placeholder}
          </span>
        </button>

        {value && !disabled && !loading ? (
          <button
            type="button"
            aria-label="Limpiar selección"
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
              setQuery('');
            }}
            className="absolute right-6 p-0.5 text-neutral-400 hover:text-neutral-700 rounded"
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}

        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`pointer-events-none absolute right-2 text-neutral-500 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </div>

      {open ? (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-[120] mt-1.5 rounded-lg border border-neutral-200 bg-white text-[#111827] shadow-xl overflow-hidden"
        >
          <div className="flex items-center gap-2 border-b border-neutral-100 px-2.5 py-2 bg-neutral-50/70">
            <Search size={13} className="shrink-0 text-neutral-400" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={searchPlaceholder}
              className="w-full bg-transparent text-[12px] text-[#111827] placeholder:text-neutral-400 focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                aria-label="Borrar búsqueda"
                onClick={() => setQuery('')}
                className="text-neutral-400 hover:text-neutral-700"
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div ref={listRef} className="max-h-60 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <p className="px-2.5 py-3 text-center text-[12px] text-neutral-500">{emptyText}</p>
            ) : (
              filtered.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectOption(opt.value)}
                    className={`w-full rounded-md px-2.5 py-1.5 text-left text-[12px] flex items-center gap-2 transition ${
                      isSelected
                        ? 'bg-[#072C2C] text-white font-semibold'
                        : isActive
                          ? 'bg-emerald-50 text-[#072C2C]'
                          : 'text-[#111827] hover:bg-neutral-100'
                    }`}
                  >
                    <Check
                      size={13}
                      aria-hidden="true"
                      className={`shrink-0 ${
                        isSelected ? 'opacity-100 text-[#00D4AA]' : 'opacity-0'
                      }`}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {opt.label}
                      {opt.sublabel ? (
                        <span
                          className={`ml-1.5 text-[11px] font-normal ${
                            isSelected ? 'text-white/75' : 'text-neutral-500'
                          }`}
                        >
                          {opt.sublabel}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
