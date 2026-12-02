import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_PRODUCTS,
  DEFAULT_RECIPES,
  DEFAULT_TABLES,
  DEFAULT_WEBSITE_SETTINGS,
} from '../src/data/seedDefaults.ts';
import { createApiRouter } from '../src/server/routes/api.ts';
import { collectProjectFiles } from '../src/server/lib/projectExporter.ts';
import { signTableQrToken, verifyTableQrToken } from '../src/server/utils/qrToken.ts';
import { checkProductAvailability } from '../src/shared/availability.ts';
import { computeRecipeDeductions } from '../src/shared/inventory.ts';
import { calculateOrderTotals } from '../src/shared/pricing.ts';
import { findAvailableTablesForSlot, hasReservationConflict } from '../src/shared/reservations.ts';
import { formatBDT, getDhakaDateString, isWithinTimeWindow } from '../src/shared/timezone.ts';
import { TRANSLATIONS } from '../src/shared/i18n.ts';
import type { Coupon, FoodAvailability, Reservation } from '../src/shared/types.ts';

describe('FoodVista Core Business Logic', () => {
  it('evaluates daily food availability with custom Bangla message and Asia/Dhaka time windows', () => {
    const beefBurger = DEFAULT_PRODUCTS.find((p) => p.id === 'prod_beef_burger')!;
    const chickenBurger = DEFAULT_PRODUCTS.find((p) => p.id === 'prod_chicken_burger')!;
    const today = '2026-11-24';

    const availabilityList: FoodAvailability[] = [
      {
        id: `${beefBurger.id}_${today}`,
        productId: beefBurger.id,
        date: today,
        isAvailable: false,
        unavailableMessage: 'আজ Beef Burger পাওয়া যাচ্ছে না।',
        openTime: '11:00',
        closeTime: '23:30',
      },
      {
        id: `${chickenBurger.id}_${today}`,
        productId: chickenBurger.id,
        date: today,
        isAvailable: true,
        unavailableMessage: '',
        openTime: '11:00',
        closeTime: '23:00',
      },
    ];

    const beefRes = checkProductAvailability(beefBurger, availabilityList, today, '14:00');
    expect(beefRes.available).toBe(false);
    expect(beefRes.message).toBe('আজ Beef Burger পাওয়া যাচ্ছে না।');

    const chickenOpen = checkProductAvailability(chickenBurger, availabilityList, today, '14:00');
    expect(chickenOpen.available).toBe(true);

    const chickenAfterHours = checkProductAvailability(chickenBurger, availabilityList, today, '23:45');
    expect(chickenAfterHours.available).toBe(false);
    expect(isWithinTimeWindow('11:00', '23:00', '12:00')).toBe(true);
  });

  it('maintains complete non-empty English and Bangla translation parity', () => {
    const enKeys = Object.keys(TRANSLATIONS.en).sort();
    const bnKeys = Object.keys(TRANSLATIONS.bn).sort();
    expect(bnKeys).toEqual(enKeys);
    for (const key of enKeys) {
      const k = key as keyof typeof TRANSLATIONS.en;
      expect(TRANSLATIONS.en[k].trim().length).toBeGreaterThan(0);
      expect(TRANSLATIONS.bn[k].trim().length).toBeGreaterThan(0);
    }
  });

  it('calculates cart totals, discounts, coupons, and Dhaka delivery fees accurately', () => {
    const chickenBurger = DEFAULT_PRODUCTS.find((p) => p.id === 'prod_chicken_burger')!;
    const coupon: Coupon = {
      id: 'c1',
      code: 'WELCOME10',
      discountType: 'percentage',
      discountValue: 10,
      minOrderValue: 400,
      maxUses: 100,
      usedCount: 0,
      expiresAt: '2028-12-31',
      isActive: true,
    };

    // Discounted unit price for chicken burger is 295; + Double Crunch (+130) + Extra Cheddar Slice (+45) = 470 * 2 = 940
    const res = calculateOrderTotals({
      lines: [
        {
          productId: chickenBurger.id,
          sizeName: 'Double Crunch',
          addons: [{ name: 'Extra Cheddar Slice', price: 45 }],
          quantity: 2,
        },
      ],
      products: DEFAULT_PRODUCTS,
      orderType: 'delivery',
      deliveryArea: 'Banani',
      coupon,
      settings: DEFAULT_WEBSITE_SETTINGS,
      todayDate: '2026-11-24',
    });

    expect(res.subtotal).toBe(940);
    expect(res.discountAmount).toBe(94);
    expect(res.deliveryCharge).toBe(60); // 940 - 94 = 846 < 1500 threshold
    expect(res.totalAmount).toBe(906);
    expect(res.appliedCouponCode).toBe('WELCOME10');
    expect(formatBDT(906)).toContain('৳');
  });

  it('signs, verifies, and revokes cryptographic QR table tokens', () => {
    const signed = signTableQrToken('table_01', 1);
    expect(signed.token.startsWith('fvqr.table_01.1.')).toBe(true);

    const valid = verifyTableQrToken(signed.token, signed.signature, 1);
    expect(valid.valid).toBe(true);
    expect(valid.tableId).toBe('table_01');

    // Tampered token must fail
    const tampered = `${signed.token.slice(0, -4)}dead`;
    const tamperedRes = verifyTableQrToken(tampered, signed.signature, 1);
    expect(tamperedRes.valid).toBe(false);

    // Revoked version (table rotated to v2) must reject v1 QR
    const revokedRes = verifyTableQrToken(signed.token, signed.signature, 2);
    expect(revokedRes.valid).toBe(false);
    expect(revokedRes.reason).toContain('revoked');
  });

  it('detects table reservation conflicts and filters available tables by guest count', () => {
    const existing: Reservation[] = [
      {
        id: 'res_1',
        userId: 'u1',
        customerName: 'Nadia',
        customerPhone: '01711111111',
        date: '2026-12-01',
        timeSlot: '08:00 PM',
        guestCount: 2,
        tableId: 'table_01',
        tableNumber: '01',
        status: 'confirmed',
      },
    ];

    expect(hasReservationConflict(existing, 'table_01', '2026-12-01', '08:00 PM')).toBe(true);
    expect(hasReservationConflict(existing, 'table_01', '2026-12-01', '06:30 PM')).toBe(false);

    const freeFor4 = findAvailableTablesForSlot(
      DEFAULT_TABLES,
      existing,
      '2026-12-01',
      '08:00 PM',
      4,
    );
    expect(freeFor4.some((t) => t.id === 'table_01')).toBe(false);
    expect(freeFor4.every((t) => t.capacity >= 4)).toBe(true);
  });

  it('computes recipe deductions once and prevents duplicate deductions on repeated calls', () => {
    const order = {
      items: [
        {
          productId: 'prod_chicken_burger',
          productName: 'Crispy Chicken Burger',
          imageUrl: '',
          addons: [],
          quantity: 3,
          unitPrice: 295,
          lineTotal: 885,
        },
      ],
      inventoryDeducted: false,
    };

    const firstPass = computeRecipeDeductions(order, DEFAULT_RECIPES);
    expect(firstPass.length).toBeGreaterThan(0);
    const chickenDed = firstPass.find((d) => d.inventoryItemId === 'inv_chicken_breast');
    expect(chickenDed?.quantityToDeduct).toBe(0.54);

    // Duplicate pass after flag flips must deduct zero
    const secondPass = computeRecipeDeductions(
      { ...order, inventoryDeducted: true },
      DEFAULT_RECIPES,
    );
    expect(secondPass).toEqual([]);
  });
});

describe('FoodVista Express API Endpoints', () => {
  let baseUrl = '';
  let server: ReturnType<typeof createServer>;
  let tempStorePath = '';

  beforeAll(async () => {
    tempStorePath = path.join(os.tmpdir(), `foodvista-demo-test-${Date.now()}.json`);
    process.env.DEMO_STORE_PATH = tempStorePath;
    const app = express();
    app.use(express.json());
    const httpServer = createServer(app);
    const io = new SocketIOServer(httpServer);
    app.use('/api/v1', createApiRouter(io));
    server = httpServer;

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.DEMO_STORE_PATH;
    if (tempStorePath) {
      await fs.rm(tempStorePath, { force: true }).catch(() => undefined);
    }
  });

  it('GET /health reports Asia/Dhaka timezone and ok status', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { status: string; timezone: string };
    expect(data.status).toBe('ok');
    expect(data.timezone).toBe('Asia/Dhaka');
  });

  it('POST /media/upload rejects unauthenticated requests with 401', async () => {
    const res = await fetch(`${baseUrl}/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'burger.png',
        mimeType: 'image/png',
        base64Data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      }),
    });
    expect(res.status).toBe(401);
  });

  it('POST /orders/calculate rejects unavailable food items with 409', async () => {
    const today = getDhakaDateString();
    const res = await fetch(`${baseUrl}/orders/calculate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderType: 'delivery',
        deliveryArea: 'Banani',
        lines: [{ productId: 'prod_beef_burger', quantity: 1 }],
        products: DEFAULT_PRODUCTS,
        availabilityList: [
          {
            id: `prod_beef_burger_${today}`,
            productId: 'prod_beef_burger',
            date: today,
            isAvailable: false,
            unavailableMessage: 'আজ Beef Burger পাওয়া যাচ্ছে না।',
            openTime: '00:00',
            closeTime: '23:59',
          },
        ],
        settings: {
          deliveryChargeInsideDhaka: 60,
          deliveryChargeOutsideDhaka: 120,
          freeDeliveryThreshold: 1200,
        },
      }),
    });

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain('আজ Beef Burger পাওয়া যাচ্ছে না।');
  });

  it('POST /table-qr/verify validates authentic token and rejects tampered token', async () => {
    const signed = signTableQrToken('table_02', 3);

    const okRes = await fetch(`${baseUrl}/table-qr/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: signed.token,
        expectedSignature: signed.signature,
        expectedVersion: 3,
      }),
    });
    expect(okRes.status).toBe(200);

    const badRes = await fetch(`${baseUrl}/table-qr/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: signed.token,
        expectedSignature: signed.signature,
        expectedVersion: 4,
      }),
    });
    expect(badRes.status).toBe(403);
  });

  it('POST /payments/webhook verifies HMAC signature', async () => {
    const secret = 'test-webhook-secret';
    process.env.PAYMENT_WEBHOOK_SECRET = secret;
    const payload = { orderId: 'ord_123', status: 'paid' };
    const sig = crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');

    const bad = await fetch(`${baseUrl}/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-foodvista-signature': 'invalid' },
      body: JSON.stringify(payload),
    });
    expect(bad.status).toBe(401);

    const ok = await fetch(`${baseUrl}/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-foodvista-signature': sig },
      body: JSON.stringify(payload),
    });
    expect(ok.status).toBe(200);
  });

  it('allows instant demo sign up with any email/password and enforces password on returning login', async () => {
    const email = 'customer@demo.test';
    const password = 'my-secret-password-99';

    // 1. First sign up succeeds without email verification
    const signupRes = await fetch(`${baseUrl}/demo-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, displayName: 'Karim' }),
    });
    expect(signupRes.status).toBe(201);
    const signupJson = (await signupRes.json()) as {
      token: string;
      user: { uid: string; email: string; displayName: string };
    };
    expect(signupJson.token.startsWith('fvdemo.')).toBe(true);
    expect(signupJson.user.email).toBe(email);
    expect(signupJson.user.displayName).toBe('Karim');

    // 2. Duplicate sign-up attempt for the same email is rejected with 409
    const dupRes = await fetch(`${baseUrl}/demo-auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'another-password' }),
    });
    expect(dupRes.status).toBe(409);

    // 3. Returning login with wrong password fails with 401
    const wrongPassRes = await fetch(`${baseUrl}/demo-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'wrong-password' }),
    });
    expect(wrongPassRes.status).toBe(401);

    // 4. Returning login with exact password succeeds with 200
    const loginRes = await fetch(`${baseUrl}/demo-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(loginRes.status).toBe(200);
    const loginJson = (await loginRes.json()) as { token: string; user: { uid: string } };
    expect(loginJson.token.startsWith('fvdemo.')).toBe(true);

    // 5. Authenticated /demo-auth/me returns profile
    const meRes = await fetch(`${baseUrl}/demo-auth/me`, {
      headers: { Authorization: `Bearer ${loginJson.token}` },
    });
    expect(meRes.status).toBe(200);

    // 6. Demo customer payment verify & order creation works cleanly
    const payRes = await fetch(`${baseUrl}/payments/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginJson.token}`,
      },
      body: JSON.stringify({ method: 'cash', amount: 500 }),
    });
    expect(payRes.status).toBe(200);
  });

  it('collectProjectFiles gathers web files for Foodvista Drive backup while excluding secrets & node_modules', async () => {
    const manifest = await collectProjectFiles();
    expect(manifest.projectName).toBe('Foodvista');
    expect(manifest.totalFiles).toBeGreaterThan(10);

    const paths = manifest.files.map((f) => f.path);
    expect(paths).toContain('package.json');
    expect(paths).toContain('index.html');
    expect(paths).toContain('src/App.tsx');
    expect(paths.some((p) => p.startsWith('node_modules/'))).toBe(false);
    expect(paths.some((p) => p.startsWith('data/'))).toBe(false);
    expect(paths.some((p) => p === '.env' || p === '.env.local')).toBe(false);
  });

  it('GET /project-export/files rejects unauthenticated requests with 401', async () => {
    const res = await fetch(`${baseUrl}/project-export/files`);
    expect(res.status).toBe(401);
  });
});
