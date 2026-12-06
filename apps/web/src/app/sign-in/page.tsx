'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ProblemDetailsBanner } from '@/components/ui/problem-details-banner';
import { Button } from '@/components/ui/button';
import { Lock, Mail, ArrowRight, ShieldCheck } from 'lucide-react';

export default function SignInPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError({
        code: 'VALIDATION_ERROR',
        message: 'Por favor ingrese su correo y contraseña.',
      });
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: email.trim(), password }),
      });

      let data: any = null;
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        try {
          data = await res.json();
        } catch {
          data = null;
        }
      }

      if (!res.ok) {
        if (res.status === 401) {
          setError({
            code: 'CREDENCIALES_INVALIDAS',
            message: 'El correo o la contraseña ingresada no son correctos. Por favor verifique sus datos de acceso.',
          });
          return;
        }

        setError({
          code: 'ERROR_CONEXION',
          message: data?.message || 'El servicio central está iniciando. Por favor intente nuevamente en unos segundos.',
        });
        return;
      }

      router.push('/overview');
    } catch (err: any) {
      setError({
        code: 'ERROR_CONEXION',
        message: 'No se pudo establecer conexión con el servidor. Por favor intente nuevamente en unos segundos.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#F7F8F8]">
      <div />

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="text-center mb-6">
            <div className="w-11 h-11 rounded-xl bg-black text-white flex items-center justify-center font-black text-base mx-auto mb-3 shadow-sm tracking-tighter">
              FC
            </div>
            <h1 className="text-lg font-bold text-neutral-900 tracking-tight">FUSE Control App</h1>
            <p className="text-xs text-neutral-500 mt-0.5">Control Plane de Operaciones</p>
          </div>

          <div className="bg-white border border-neutral-200 rounded-xl p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-neutral-100 text-xs">
              <div className="flex items-center gap-1.5 text-neutral-700 font-medium">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>Acceso Restringido</span>
              </div>
              <span className="text-[10px] font-mono text-neutral-400">v2.0</span>
            </div>

            {error && (
              <ProblemDetailsBanner
                title="Error de Autenticación"
                detail={error.message}
                code={error.code}
                onCancel={() => setError(null)}
              />
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1" htmlFor="email">
                  Correo electrónico
                </label>
                <div className="relative">
                  <input
                    id="email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="usuario@fuseapprl.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-lg pl-10 pr-3 py-2.5 min-h-[44px] text-base md:text-xs text-neutral-900 outline-none transition placeholder-neutral-400"
                  />
                  <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-3.5 md:top-3" />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-neutral-700" htmlFor="password">
                    Contraseña
                  </label>
                </div>
                <div className="relative">
                  <input
                    id="password"
                    type="password"
                    required
                    autoComplete="current-password"
                    placeholder="••••••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-neutral-50 border border-neutral-300 focus:border-black focus:bg-white rounded-lg pl-10 pr-3 py-2.5 min-h-[44px] text-base md:text-xs text-neutral-900 font-mono outline-none transition placeholder-neutral-400"
                  />
                  <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-3.5 md:top-3" />
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full min-h-[44px] text-sm md:text-xs font-semibold mt-2 shadow-sm"
                isLoading={isLoading}
              >
                <span>Iniciar Sesión</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </form>
          </div>
        </div>
      </main>

      <footer className="py-4 text-center text-[11px] text-neutral-400 font-mono">
        © 2026 FUSE Apparel · Todos los derechos reservados
      </footer>
    </div>
  );
}
