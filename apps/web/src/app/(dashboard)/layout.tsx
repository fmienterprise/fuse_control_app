'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';
import { AuthUser } from '@fuse/shared-types';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);

  useEffect(() => {
    // Validar sesión real en la API
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => {
        if (!res.ok) {
          router.replace('/sign-in');
          return null;
        }
        return res.json();
      })
      .then((data) => {
        if (data?.user) {
          setUser(data.user);
        } else {
          router.replace('/sign-in');
        }
      })
      .catch(() => {
        router.replace('/sign-in');
      })
      .finally(() => {
        setIsCheckingAuth(false);
      });
  }, [router]);

  if (isCheckingAuth || !user) {
    return (
      <div className="min-h-screen bg-[#F7F8F8] flex items-center justify-center font-sans text-xs text-neutral-500">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin text-black" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
          </svg>
          <span>Verificando credenciales de sesión...</span>
        </div>
      </div>
    );
  }

  return <AppShell user={user}>{children}</AppShell>;
}
