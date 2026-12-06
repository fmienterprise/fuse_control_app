import { test, expect } from '@playwright/test';

test.describe('FUSE Control App — Suite E2E con Playwright (Auth & Dashboard)', () => {
  test('1. Flujo completo de Login con Samir (Ow) y navegación por el Dashboard', async ({ page }) => {
    // 1. Visitar pantalla de login limpia
    await page.goto('/sign-in');
    await expect(page).toHaveTitle(/FUSE Control App/);

    const heading = page.locator('h1');
    await expect(heading).toHaveText('FUSE Control App');

    // 2. Ingresar credenciales reales de Samir
    await page.locator('#email').fill('samir@fuseapprl.com');
    await page.locator('#password').fill('FuseSamir2026!');

    // 3. Enviar formulario de inicio de sesión
    const submitBtn = page.getByRole('button', { name: /Iniciar Sesión/i });
    await submitBtn.click();

    // 4. Verificar redirección exitosa al panel general /overview
    await page.waitForURL('**/overview', { timeout: 10000 });
    await expect(page.locator('text=Panel General').first()).toBeVisible();
    // Nota: el badge estático «QEF» fue purgado a propósito
    // en 339390a («purge static mocked badges»): se verifica el subtítulo real
    // del Panel General en su lugar (defecto preexistente de la base).
    await expect(page.locator('text=Operaciones FUSE Apparel').first()).toBeVisible();

    // 5. Navegar a /inventory (Stock y Existencias)
    await page.goto('/inventory');
    await expect(page.locator('text=Stock y Existencias').first()).toBeVisible();
    await expect(page.locator('text=Tablero de Disponibilidad por Prenda y Talla')).toBeVisible();

    // 6. Navegar a /mappings (Homologación de SKUs)
    await page.goto('/mappings');
    await expect(page.locator('text=Homologación de SKUs').first()).toBeVisible();
    await expect(page.locator('text=Prendas Homologadas')).toBeVisible();

    // 7. Navegar a /sales (Registro de Ventas)
    await page.goto('/sales');
    await expect(page.locator('text=Registro de Ventas').first()).toBeVisible();

    // 8. Navegar a /campaigns (Campañas y Ofertas)
    await page.goto('/campaigns');
    await expect(page.locator('text=Campañas y Ofertas').first()).toBeVisible();

    // 9. Navegar a /shipping (Gestión de Envíos)
    await page.goto('/shipping');
    await expect(page.locator('text=Gestión de Envíos').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Exportar Manifiesto CSV/i })).toBeVisible();
  });

  test('2. Rechazo de credenciales inválidas y visualización del ProblemDetailsBanner', async ({ page }) => {
    await page.goto('/sign-in');

    await page.locator('#email').fill('samir@fuseapprl.com');
    await page.locator('#password').fill('ContrasenaIncorrecta123!');

    await page.getByRole('button', { name: /Iniciar Sesión/i }).click();

    // Debe mostrar el banner ProblemDetails de error
    const errorBanner = page.locator('text=Error de Autenticación');
    await expect(errorBanner).toBeVisible({ timeout: 5000 });
  });
});
