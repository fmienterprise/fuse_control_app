import type { Metadata } from 'next';
import '@/styles/seed-tokens.css';

export const metadata: Metadata = {
  title: 'FUSE Control App — Control Plane 24/7',
  description: 'Plataforma de Operaciones FUSE Apparel (Shopify × BSale Lima Norte)',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="es" className="h-full bg-[#F7F8F8]">
      <body className="h-full bg-[#F7F8F8] antialiased text-neutral-900 selection:bg-neutral-900 selection:text-white">
        {children}
      </body>
    </html>
  );
}
