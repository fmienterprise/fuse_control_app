import { test, expect, Page } from '@playwright/test';
import path from 'path';

const SCREENSHOT_DIR = path.resolve(__dirname, '../../../../pruebas/mobile-responsive');

async function assertNoHorizontalScroll(page: Page, pageName: string) {
  const hasHorizontalScroll = await page.evaluate(() => {
    return document.documentElement.scrollWidth > window.innerWidth ||
           document.body.scrollWidth > window.innerWidth;
  });
  expect(hasHorizontalScroll, `Página ${pageName} tiene scroll horizontal inesperado en viewport ${page.viewportSize()?.width}px`).toBeFalsy();
}

test.describe('Responsive Mobile (iPhone SE 375x667 & iPhone 12 390x844)', () => {
  const viewports = [
    { name: 'iPhone-SE-375x667', width: 375, height: 667 },
    { name: 'iPhone-12-390x844', width: 390, height: 844 },
  ];

  for (const vp of viewports) {
    test.describe(`Viewport: ${vp.name}`, () => {
      test.use({
        viewport: { width: vp.width, height: vp.height },
        isMobile: true,
        hasTouch: true,
      });

      test('1. Login responsive: inputs touch-friendly, sin overflow horizontal', async ({ page }) => {
        await page.goto('/sign-in');
        await page.waitForLoadState('networkidle');

        // Verificar título
        await expect(page.locator('h1')).toHaveText('FUSE Control App');

        // Validar tamaño táctil del input y botón (>= 44px)
        const emailBox = await page.locator('#email').boundingBox();
        const buttonBox = await page.getByRole('button', { name: /Iniciar Sesión/i }).boundingBox();

        expect(emailBox?.height).toBeGreaterThanOrEqual(44);
        expect(buttonBox?.height).toBeGreaterThanOrEqual(44);

        // Validar ausencia de scroll horizontal
        await assertNoHorizontalScroll(page, 'sign-in');

        // Captura de pantalla
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `01-sign-in-${vp.name}.png`),
          fullPage: true,
        });

        // Iniciar sesión para los siguientes tests
        await page.locator('#email').fill('samir@fuseapprl.com');
        await page.locator('#password').fill('FuseSamir2026!');
        await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
        await page.waitForURL('**/overview', { timeout: 10000 });
      });

      test('2. Overview: topbar, bottom nav, hamburger drawer y sin overflow', async ({ page }) => {
        // Iniciar sesión
        await page.goto('/sign-in');
        await page.locator('#email').fill('samir@fuseapprl.com');
        await page.locator('#password').fill('FuseSamir2026!');
        await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
        await page.waitForURL('**/overview', { timeout: 10000 });
        await page.waitForLoadState('networkidle');

        // Bottom nav debe ser visible
        const bottomNav = page.locator('nav[aria-label="Navegación móvil inferior"]');
        await expect(bottomNav).toBeVisible();

        // Topbar debe tener botón hamburger visible
        const hamburgerBtn = page.getByRole('button', { name: 'Abrir navegación principal' });
        await expect(hamburgerBtn).toBeVisible();
        const hamburgerBox = await hamburgerBtn.boundingBox();
        expect(hamburgerBox?.width).toBeGreaterThanOrEqual(40);
        expect(hamburgerBox?.height).toBeGreaterThanOrEqual(40);

        // Sidebar de escritorio debe estar oculta
        const desktopSidebar = page.locator('aside.w-64');
        await expect(desktopSidebar).not.toBeVisible();

        // Validar ausencia de scroll horizontal
        await assertNoHorizontalScroll(page, 'overview');

        // Captura de pantalla de overview
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `02-overview-${vp.name}.png`),
        });

        // Abrir drawer con hamburger
        await hamburgerBtn.click();
        const mobileDrawer = page.locator('div[role="dialog"][aria-label="Menú principal"]');
        await expect(mobileDrawer).toBeVisible();

        // Captura de pantalla del drawer abierto
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `03-mobile-drawer-${vp.name}.png`),
        });

        // Cerrar drawer
        const closeBtn = page.getByRole('button', { name: 'Cerrar navegación' });
        await closeBtn.click();
        await expect(mobileDrawer).not.toBeVisible();
      });

      test('3. Sales: tarjetas apiladas en móvil, botones touch y sin overflow', async ({ page }) => {
        await page.goto('/sign-in');
        await page.locator('#email').fill('samir@fuseapprl.com');
        await page.locator('#password').fill('FuseSamir2026!');
        await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
        await page.waitForURL('**/overview', { timeout: 10000 });

        await page.goto('/sales');
        await page.waitForLoadState('networkidle');

        // Desktop table debe estar oculta
        const desktopTable = page.locator('.hidden.md\\:block table');
        await expect(desktopTable).not.toBeVisible();

        // Mobile cards deben estar presentes
        const mobileCards = page.locator('.md\\:hidden .bg-white.rounded-xl');
        if (await mobileCards.count() > 0) {
          const firstCard = mobileCards.first();
          await expect(firstCard).toBeVisible();

          // Botón "Ver Pedido" con touch target >= 44px
          const verBtn = firstCard.getByRole('button', { name: 'Ver Pedido' });
          if (await verBtn.isVisible()) {
            const btnBox = await verBtn.boundingBox();
            expect(btnBox?.height).toBeGreaterThanOrEqual(44);
          }
        }

        // Sin scroll horizontal
        await assertNoHorizontalScroll(page, 'sales');

        // Captura de pantalla
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `04-sales-${vp.name}.png`),
        });
      });

      test('4. Inventory: tarjetas móviles, FAB flotante y Drawer ManagePanel', async ({ page }) => {
        await page.goto('/sign-in');
        await page.locator('#email').fill('samir@fuseapprl.com');
        await page.locator('#password').fill('FuseSamir2026!');
        await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
        await page.waitForURL('**/overview', { timeout: 10000 });

        await page.goto('/inventory');
        await page.waitForLoadState('networkidle');

        // Desktop table oculta
        const desktopTable = page.locator('.hidden.md\\:block table');
        await expect(desktopTable).not.toBeVisible();

        // Mobile cards deben existir
        const manageButtons = page.locator('button:has-text("Gestionar Prenda y Stock")');
        if (await manageButtons.count() > 0) {
          const firstManageBtn = manageButtons.first();
          await expect(firstManageBtn).toBeVisible();
          const btnBox = await firstManageBtn.boundingBox();
          expect(btnBox?.height).toBeGreaterThanOrEqual(44);

          // Clic para abrir el drawer de gestión
          await firstManageBtn.click();
          const manageDrawer = page.locator('div[role="dialog"][aria-label="Panel de gestión de stock"]');
          await expect(manageDrawer).toBeVisible();

          // Captura con Drawer de ManagePanel abierto
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, `05-inventory-drawer-${vp.name}.png`),
          });

          // Cerrar con tecla Escape
          await page.keyboard.press('Escape');
          await expect(manageDrawer).not.toBeVisible();
        }

        // Floating Action Button (FAB) visible
        const fab = page.locator('button[data-testid="inventory-mobile-fab"]');
        await expect(fab).toBeVisible();

        // Sin scroll horizontal
        await assertNoHorizontalScroll(page, 'inventory');

        // Captura de pantalla de la lista
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `06-inventory-list-${vp.name}.png`),
        });
      });

      test('5. Mappings: tarjetas móviles y Drawer MappingsManagePanel', async ({ page }) => {
        await page.goto('/sign-in');
        await page.locator('#email').fill('samir@fuseapprl.com');
        await page.locator('#password').fill('FuseSamir2026!');
        await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
        await page.waitForURL('**/overview', { timeout: 10000 });

        await page.goto('/mappings');
        await page.waitForLoadState('networkidle');

        // Desktop table oculta
        const desktopTable = page.locator('.hidden.md\\:block table');
        await expect(desktopTable).not.toBeVisible();

        // Mobile cards deben existir
        const manageButtons = page.locator('button:has-text("Gestionar Homologación")');
        if (await manageButtons.count() > 0) {
          const firstBtn = manageButtons.first();
          await expect(firstBtn).toBeVisible();

          // Clic para abrir drawer
          await firstBtn.click();
          const manageDrawer = page.locator('div[role="dialog"][aria-label="Panel de homologación de códigos"]');
          await expect(manageDrawer).toBeVisible();

          // Captura con Drawer de homologación abierto
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, `07-mappings-drawer-${vp.name}.png`),
          });

          // Cerrar con el botón X
          const closeBtn = page.getByRole('button', { name: 'Cerrar panel de homologación' });
          await closeBtn.click();
          await expect(manageDrawer).not.toBeVisible();
        }

        // Sin scroll horizontal
        await assertNoHorizontalScroll(page, 'mappings');

        // Captura de pantalla
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `08-mappings-list-${vp.name}.png`),
        });
      });

      test('6. Sales View: detalle responsive sin desborde horizontal', async ({ page }) => {
        await page.goto('/sign-in');
        await page.locator('#email').fill('samir@fuseapprl.com');
        await page.locator('#password').fill('FuseSamir2026!');
        await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
        await page.waitForURL('**/overview', { timeout: 10000 });

        // Ir a /sales y abrir el primer pedido
        await page.goto('/sales');
        await page.waitForLoadState('networkidle');

        const verBtn = page.getByRole('button', { name: 'Ver Pedido' }).first();
        if (await verBtn.isVisible()) {
          await verBtn.click();
          await page.waitForURL('**/sales/view**', { timeout: 10000 });
          await page.waitForLoadState('networkidle');

          // Sin scroll horizontal
          await assertNoHorizontalScroll(page, 'sales-view');

          // Captura de pantalla
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, `09-sales-view-${vp.name}.png`),
          });
        }
      });
    });
  }
});
