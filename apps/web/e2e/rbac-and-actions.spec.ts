import { test, expect, Page } from '@playwright/test';

async function loginAs(page: Page, email: string, pass: string) {
  await page.goto('/sign-in');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(pass);
  await page.getByRole('button', { name: /Iniciar Sesión/i }).click();
  await page.waitForURL('**/overview', { timeout: 10000 });
}

test.describe('FUSE Control App — E2E Roles RBAC & Acciones Operativas (Playwright)', () => {
  test('1. Rol Operador (Op) NO tiene acceso a enlaces de Administración en el Sidebar (RBAC)', async ({ page }) => {
    // Iniciar sesión como Operador de Almacén
    await loginAs(page, 'almacen@fuseapprl.com', 'FuseAlmacen2026!');

    // Verificar que el Operador NO ve el enlace de "Estado del Servidor" ni "Registro de Auditoría"
    const serverLink = page.locator('text=Estado del Servidor');
    await expect(serverLink).toHaveCount(0);

    const auditLink = page.locator('text=Registro de Auditoría');
    await expect(auditLink).toHaveCount(0);
  });
});
