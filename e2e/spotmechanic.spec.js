import { test, expect } from "@playwright/test";

test.describe("SpotMechanic PWA, Auth UI, Route Guards & Responsive E2E Tests", () => {
  test("renders login portal with DEMO MODE badge, connection pill, and zero console errors", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().includes("ERR_")) errors.push(msg.text());
    });

    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText("DEMO MODE")).toBeVisible();
    await expect(page.getByText("Online")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Login" })).toBeVisible();

    // Switch to registration and verify customer & mechanic role options
    await page.getByRole("link", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Create account" })).toBeVisible();
    await expect(page.locator('select option[value="customer"]')).toHaveCount(1);
    await expect(page.locator('select option[value="mechanic"]')).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Register" })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("protects customer, mechanic, and admin routes from unauthenticated access", async ({ page }) => {
    for (const route of ["/customer", "/mechanic", "/admin"]) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/login$/);
    }
  });

  test("serves valid PWA manifest and service worker without sensitive caching", async ({ request }) => {
    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifest = await manifestRes.json();
    expect(manifest.short_name).toBe("SpotMechanic");
    expect(manifest.display).toBe("standalone");

    const swRes = await request.get("/sw.js");
    expect(swRes.status()).toBe(200);
    const swText = await swRes.text();
    expect(swText).toContain("/api/");
  });

  test("shows offline connection status when network disconnects", async ({ page, context }) => {
    await page.goto("/login");
    await expect(page.getByText("Online")).toBeVisible();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.getByText("Offline")).toBeVisible();
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText("Online")).toBeVisible();
  });

  test("mobile viewport (390x844) renders without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await expect(page.getByRole("button", { name: "Login" })).toBeVisible();
  });

  test("handles geolocation granted and denied contexts cleanly in browser", async ({ browser }) => {
    const grantedCtx = await browser.newContext({
      geolocation: { latitude: 10.7905, longitude: 78.7047 },
      permissions: ["geolocation"],
    });
    const p1 = await grantedCtx.newPage();
    await p1.goto("/login");
    const coords = await p1.evaluate(() => new Promise((res) => {
      navigator.geolocation.getCurrentPosition((pos) => res({ lat: pos.coords.latitude, lng: pos.coords.longitude }));
    }));
    expect(coords.lat).toBeCloseTo(10.7905, 3);
    expect(coords.lng).toBeCloseTo(78.7047, 3);
    await grantedCtx.close();

    const deniedCtx = await browser.newContext({ permissions: [] });
    const p2 = await deniedCtx.newPage();
    await p2.goto("/login");
    const deniedCode = await p2.evaluate(() => new Promise((res) => {
      navigator.geolocation.getCurrentPosition(() => res(0), (err) => res(err.code), { timeout: 2000 });
    }));
    expect(deniedCode).toBeGreaterThan(0);
    await deniedCtx.close();
  });
});
