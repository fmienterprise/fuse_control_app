'use client';

import React from 'react';
import { Sidebar } from './sidebar';
import { BottomNav } from './bottom-nav';
import { MobileNavProvider, useMobileNav } from './mobile-nav-context';
import { AuthUser } from '@fuse/shared-types';

interface AppShellProps {
  user: AuthUser;
  children: React.ReactNode;
}

function MobileSidebarDrawer({ user }: { user: AuthUser }) {
  const { isOpen, close } = useMobileNav();

  if (!isOpen) return null;

  return (
    <div className="md:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Menú principal">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-neutral-900/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
        onClick={close}
        aria-hidden="true"
      />

      {/* Slide-out Drawer */}
      <div className="relative w-72 max-w-[85vw] h-full bg-white shadow-2xl flex flex-col z-10 animate-in slide-in-from-left duration-200">
        <Sidebar user={user} onClose={close} />
      </div>
    </div>
  );
}

function AppShellContent({ user, children }: AppShellProps) {
  return (
    <div className="flex h-screen overflow-hidden bg-op-bg font-sans text-op-text antialiased">
      {/* Desktop static sidebar */}
      <div className="hidden md:flex flex-shrink-0 h-full">
        <Sidebar user={user} />
      </div>

      {/* Mobile drawer */}
      <MobileSidebarDrawer user={user} />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden pb-16 md:pb-0">
          {children}
        </main>

        {/* Mobile bottom navigation bar */}
        <BottomNav />
      </div>
    </div>
  );
}

export function AppShell({ user, children }: AppShellProps) {
  return (
    <MobileNavProvider>
      <AppShellContent user={user}>{children}</AppShellContent>
    </MobileNavProvider>
  );
}
