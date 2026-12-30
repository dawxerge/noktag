import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initPostgres, isPgActive, queueSyncToPostgres } from './server-pg.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Security headers (never set X-Frame-Options so iframe previews continue to work)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// Strict origin check for CORS on API routes (no wildcard on authenticated endpoints)
const ALLOWED_ORIGINS = new Set(
  (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
);

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = '';
    }
    if (ALLOWED_ORIGINS.has(origin) || (originHost && originHost === host)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Configuration from environment (no hardcoded secrets)
const PORT = Number(process.env.PORT || 3000);
const DOMAIN = 'blacknet.ge';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const DROP_ENCRYPTION_RAW = process.env.DROP_ENCRYPTION_KEY || '';
const ENCRYPTION_CONFIGURED = DROP_ENCRYPTION_RAW.length >= 16;
const ENCRYPTION_KEY = crypto
  .createHash('sha256')
  .update(ENCRYPTION_CONFIGURED ? DROP_ENCRYPTION_RAW : SESSION_SECRET)
  .digest();
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';
const ADMIN_PASSCODE_ENV = process.env.ADMIN_PASSCODE || '';
const TRONGRID_API_KEY = process.env.TRONGRID_API_KEY || '';
const APP_URL = process.env.APP_URL || `https://${DOMAIN}`;

// Confined persistent data directory
const DATA_DIR = path.resolve(__dirname, 'data');
const DB_FILE = path.resolve(DATA_DIR, 'blacknet-db.json');
if (!DB_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid DB file path configuration.');
}

// Types for server-side database
type UserRole = 'customer' | 'seller' | 'financier' | 'admin';

interface EncryptedPayload {
  iv: string;
  tag: string;
  data: string;
}

interface DbUser {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  passwordHash?: string;
  telegramHandle?: string;
  telegramChatId?: string;
  balanceUSDT: number;
  collateralUSDT: number;
  activeExposureUSDT: number;
  reputation: {
    rating: number;
    totalTrades: number;
    completedTrades: number;
    disputeCount: number;
    disputeLossCount: number;
    trustScore: number;
    memberSince: string;
    isVerified: boolean;
  };
  isBanned?: boolean;
}

interface DbDropCoordinates {
  city: string;
  district: string;
  lat?: number;
  lng?: number;
  addressHint: string;
  stealthInstructions: string;
  photoUrl?: string;
  revealedAt?: string;
}

interface DbProduct {
  id: string;
  title: string;
  category: string;
  description: string;
  priceUSDT: number;
  dropType: 'dead_drop' | 'live_drop';
  city: string;
  district: string;
  lat?: number;
  lng?: number;
  sellerId: string;
  sellerName: string;
  sellerRating: number;
  sellerTrustScore: number;
  sellerCollateral: number;
  prepTimeMinutes: number;
  stock: number;
  imageUrl: string;
  createdAt: string;
  encryptedDeadDrop?: EncryptedPayload;
}

interface DbOrder {
  id: string;
  productId: string;
  productTitle: string;
  productPriceUSDT: number;
  dropType: 'dead_drop' | 'live_drop';
  city: string;
  district: string;
  targetLat?: number;
  targetLng?: number;
  buyerId: string;
  buyerName: string;
  sellerId: string;
  sellerName: string;
  escrowStatus: string;
  platformFeeUSDT: number;
  sellerNetUSDT: number;
  createdAt: string;
  prepDeadline?: string;
  dropDeliveredAt?: string;
  autoConfirmDeadline?: string;
  encryptedCoordinates?: EncryptedPayload;
  buyerNotes?: string;
  disputeReason?: string;
  disputeOpenedAt?: string;
  disputeResolutionNotes?: string;
  disputeWinner?: 'buyer' | 'seller' | 'split';
  buyerRatingGiven?: number;
  buyerFeedback?: string;
}

interface DbDeposit {
  id: string;
  buyerId: string;
  buyerName: string;
  financierId: string;
  financierName: string;
  amountTRY: number;
  amountUSDT: number;
  commissionRate: number;
  feeAmountTRY: number;
  bankName: string;
  referenceCode: string;
  status: 'awaiting_iban' | 'pending_payment' | 'receipt_uploaded' | 'verified_credited' | 'disputed' | 'cancelled';
  encryptedIban?: EncryptedPayload;
  ibanProvidedAt?: string;
  createdAt: string;
  receiptNote?: string;
  receiptFileName?: string;
}

interface DbAuditLog {
  id: string;
  timestamp: string;
  action: string;
  actor: string;
  details: string;
  type: 'escrow' | 'collateral' | 'dispute' | 'fiat' | 'system' | 'crypto';
}

interface DbTelegramLink {
  code: string;
  userId: string;
  expiresAt: number;
}

interface DbState {
  settings: {
    platformName: string;
    domain: string;
    platformFeePercent: number;
    autoConfirmHours: number;
    minSellerCollateralUSDT: number;
    minFinancierCollateralUSDT: number;
    liveDropMaxPrepTimeHours: number;
    telegramBotUsername: string;
    emergencyMaintenance?: boolean;
  };
  users: DbUser[];
  products: DbProduct[];
  orders: DbOrder[];
  deposits: DbDeposit[];
  auditLogs: DbAuditLog[];
  telegramLinks: DbTelegramLink[];
  adminClaimed: boolean;
}

// Crypto helpers: AES-256-GCM encryption for drop coordinates
function encryptJson(value: unknown): EncryptedPayload {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptJson<T>(payload: EncryptedPayload): T | null {
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      ENCRYPTION_KEY,
      Buffer.from(payload.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.data, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString('utf8')) as T;
  } catch {
    return null;
  }
}

// Password hashing via scrypt
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Stateless HMAC-signed Bearer token helpers
interface SessionPayload {
  sub: string;
  role: UserRole;
  exp: number;
}

function signSessionToken(payload: SessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.sub || !parsed.role || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

// Haversine geofence calculation
function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// Seed initial database state safely (no plaintext passwords!)
function createSeedState(): DbState {
  return {
    settings: {
      platformName: 'blacknet.ge',
      domain: DOMAIN,
      platformFeePercent: 3.0,
      autoConfirmHours: 24,
      minSellerCollateralUSDT: 200,
      minFinancierCollateralUSDT: 500,
      liveDropMaxPrepTimeHours: 6,
      telegramBotUsername: '@BlacknetEscrowBot',
    },
    users: [
      {
        id: 'user-admin-1',
        username: 'blacknet_ChiefAdmin',
        email: 'admin@blacknet.ge',
        role: 'admin',
        telegramHandle: '@blacknet_security',
        balanceUSDT: 0,
        collateralUSDT: 0,
        activeExposureUSDT: 0,
        reputation: {
          rating: 5.0,
          totalTrades: 0,
          completedTrades: 0,
          disputeCount: 0,
          disputeLossCount: 0,
          trustScore: 100,
          memberSince: new Date().toISOString().slice(0, 10),
          isVerified: true,
        },
      },
      {
        id: 'user-seller-1',
        username: 'StealthNode_TR',
        email: 'stealth@blacknet.ge',
        role: 'seller',
        balanceUSDT: 850,
        collateralUSDT: 1500,
        activeExposureUSDT: 0,
        reputation: {
          rating: 4.95,
          totalTrades: 142,
          completedTrades: 139,
          disputeCount: 3,
          disputeLossCount: 0,
          trustScore: 99,
          memberSince: '2024-03-01',
          isVerified: true,
        },
      },
      {
        id: 'user-financier-1',
        username: 'Atlas_P2P_Finans',
        email: 'atlas@blacknet.ge',
        role: 'financier',
        balanceUSDT: 240,
        collateralUSDT: 3000,
        activeExposureUSDT: 0,
        reputation: {
          rating: 4.98,
          totalTrades: 320,
          completedTrades: 318,
          disputeCount: 2,
          disputeLossCount: 0,
          trustScore: 99,
          memberSince: '2024-01-10',
          isVerified: true,
        },
      },
    ],
    products: [
      {
        id: 'prod-dead-1',
        title: 'Ledger Nano X Şifreli Donanım Cüzdanı (Hazır Zula)',
        category: 'Güvenlik Donanımı',
        description:
          'Sıfır jelatinli kutusunda, mühürlü manyetik kapsül içerisinde. Ödeme escrow kilidine geçtiğinde koordinatlar şifreli kanaldan açılır.',
        priceUSDT: 145,
        dropType: 'dead_drop',
        city: 'İstanbul',
        district: 'Beşiktaş / Bebek Parkı',
        lat: 41.0772,
        lng: 29.0435,
        sellerId: 'user-seller-1',
        sellerName: 'StealthNode_TR',
        sellerRating: 4.95,
        sellerTrustScore: 99,
        sellerCollateral: 1500,
        prepTimeMinutes: 0,
        stock: 2,
        imageUrl: '/src/assets/images/hardware_crypto_vault_1790756006474.jpg',
        createdAt: new Date().toISOString(),
        encryptedDeadDrop: encryptJson({
          city: 'İstanbul',
          district: 'Beşiktaş',
          lat: 41.0772,
          lng: 29.0435,
          addressHint: 'Bebek Parkı girişi, sol taraftaki taş surun 3. kemerinin alt oyuğu.',
          stealthInstructions: 'Siyah manyetik su geçirmez kutu taşın altına tutturulmuştur.',
        }),
      },
      {
        id: 'prod-live-1',
        title: 'YubiKey 5C NFC Güvenlik Anahtarı (Canlı Zula)',
        category: 'Siber Güvenlik',
        description:
          'Sipariş sonrası 75 dakika içinde seçtiğiniz bölgeye 3 km geofence sınırları dahilinde bırakılır.',
        priceUSDT: 85,
        dropType: 'live_drop',
        city: 'İstanbul',
        district: 'Kadıköy / Moda',
        lat: 40.9875,
        lng: 29.0258,
        sellerId: 'user-seller-1',
        sellerName: 'StealthNode_TR',
        sellerRating: 4.95,
        sellerTrustScore: 99,
        sellerCollateral: 1500,
        prepTimeMinutes: 75,
        stock: 5,
        imageUrl: '/src/assets/images/live_drop_covert_1790755995390.jpg',
        createdAt: new Date().toISOString(),
      },
    ],
    orders: [],
    deposits: [],
    auditLogs: [
      {
        id: 'log-init',
        timestamp: new Date().toISOString(),
        action: 'Sistem Başlatıldı',
        actor: 'blacknet.ge Core',
        details: 'Sunucu veritabanı oluşturuldu. Canlı işlemler aktif.',
        type: 'system',
      },
    ],
    telegramLinks: [],
    adminClaimed: false,
  };
}

function loadDb(): DbState {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const seeded = createSeedState();
    saveDb(seeded);
    return seeded;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    return JSON.parse(raw) as DbState;
  } catch {
    const seeded = createSeedState();
    saveDb(seeded);
    return seeded;
  }
}

function saveDb(state: DbState): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = path.resolve(DATA_DIR, `blacknet-db.${process.pid}.${Date.now()}.tmp`);
  if (!tmpFile.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid temp DB path.');
  }
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, DB_FILE);
  queueSyncToPostgres(state);
}

let db: DbState = loadDb();

function sanitizeUser(u: DbUser) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    role: u.role,
    telegramHandle: u.telegramHandle,
    telegramLinked: Boolean(u.telegramChatId),
    balanceUSDT: u.balanceUSDT,
    collateralUSDT: u.collateralUSDT,
    activeExposureUSDT: u.activeExposureUSDT,
    reputation: u.reputation,
    isBanned: u.isBanned,
  };
}

function logAudit(
  action: string,
  actor: string,
  details: string,
  type: DbAuditLog['type']
) {
  db.auditLogs.unshift({
    id: `log-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: new Date().toISOString(),
    action,
    actor,
    details,
    type,
  });
  if (db.auditLogs.length > 500) {
    db.auditLogs = db.auditLogs.slice(0, 500);
  }
}

function escapeTgHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function telegramApiCall(
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; result?: any; description?: string; error?: string }> {
  if (!TELEGRAM_BOT_TOKEN) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN sunucuda tanımlı değil.' };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = (await resp.json().catch(() => null)) as any;
    if (!resp.ok || (data && data.ok === false)) {
      return {
        ok: false,
        description: typeof data?.description === 'string' ? data.description : undefined,
        error: `Telegram API hata kodu: ${resp.status}${data?.description ? ` (${data.description})` : ''}`,
      };
    }
    return { ok: true, result: data?.result };
  } catch {
    return { ok: false, error: 'Telegram sunucusuna ulaşılamadı.' };
  }
}

async function sendTelegramMessage(
  chatId: string,
  text: string,
  replyMarkup?: Record<string, unknown>
): Promise<{ ok: boolean; error?: string }> {
  if (!/^-?\d+$/.test(chatId)) {
    return { ok: false, error: 'Geçersiz chat ID.' };
  }
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  const res = await telegramApiCall('sendMessage', payload);
  if (!res.ok) {
    // Fallback without parse_mode so messages are never silently dropped on formatting edge cases
    const plainPayload: Record<string, unknown> = {
      chat_id: chatId,
      text: text.replace(/<[^>]+>/g, ''),
      disable_web_page_preview: true,
    };
    if (replyMarkup) plainPayload.reply_markup = replyMarkup;
    return telegramApiCall('sendMessage', plainPayload);
  }
  return { ok: true };
}

function getMainTelegramKeyboard() {
  const baseUrl = APP_URL.startsWith('https://') ? APP_URL.replace(/\/+$/, '') : `https://${db.settings.domain}`;
  return {
    inline_keyboard: [
      [
        { text: '🛒 İlanlar', callback_data: 'cmd:market' },
        { text: '📦 Siparişlerim', callback_data: 'cmd:orders' },
      ],
      [
        { text: '💳 Cüzdanım', callback_data: 'cmd:wallet' },
        { text: '🏦 Finansçılar', callback_data: 'cmd:financiers' },
      ],
      [{ text: '🌐 blacknet.ge Web Paneli', url: baseUrl }],
    ],
  };
}

async function handleTelegramBotCommand(chatId: string, rawText: string, fromUsername?: string) {
  const text = rawText.trim();
  const linkedUser = db.users.find((u) => u.telegramChatId === chatId);
  const baseUrl = APP_URL.startsWith('https://') ? APP_URL.replace(/\/+$/, '') : `https://${db.settings.domain}`;
  const kb = getMainTelegramKeyboard();

  // Deep-link account pairing: /start BN-XXXXXXXX
  if (text.startsWith('/start ')) {
    const code = text.slice(7).trim();
    const link = db.telegramLinks.find((l) => l.code === code && l.expiresAt > Date.now());
    if (link) {
      const user = db.users.find((u) => u.id === link.userId);
      if (user) {
        user.telegramChatId = chatId;
        if (fromUsername) {
          user.telegramHandle = `@${fromUsername}`;
        }
        db.telegramLinks = db.telegramLinks.filter((l) => l.code !== code);
        logAudit('Telegram Bağlandı', user.username, 'Hesap Telegram bildirimleri ile eşleştirildi.', 'system');
        saveDb(db);
        await sendTelegramMessage(
          chatId,
          `✅ <b>blacknet.ge</b> hesabınız (<b>${escapeTgHtml(user.username)}</b>) başarıyla bağlandı!\n\nAşağıdaki menüden işlemlerinizi yönetebilirsiniz.`,
          kb
        );
        return;
      }
    }
    await sendTelegramMessage(
      chatId,
      `⚠️ Bağlantı kodu geçersiz veya süresi dolmuş.\nWeb panelinden yeni bir bağlantı kodu oluşturabilirsiniz: ${escapeTgHtml(baseUrl)}`,
      kb
    );
    return;
  }

  const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@[a-z0-9_]+$/i, '');

  if (cmd === '/start' || cmd === '/menu' || cmd === 'cmd:menu') {
    const statusLine = linkedUser
      ? `✅ Bağlı Hesap: <b>${escapeTgHtml(linkedUser.username)}</b> (${escapeTgHtml(linkedUser.role.toUpperCase())})`
      : `ℹ️ Hesabınız henüz bağlı değil. Web panelinden giriş yapıp Telegram bağlantısı kurabilirsiniz.`;
    await sendTelegramMessage(
      chatId,
      `🛡️ <b>blacknet.ge Escrow & Drop Botu</b>\n\n${statusLine}\n\nKomisyon: <b>%${db.settings.platformFeePercent}</b> • Oto-Onay: <b>${db.settings.autoConfirmHours} saat</b>\n\nBir işlem seçin:`,
      kb
    );
    return;
  }

  if (cmd === '/market' || cmd === 'cmd:market') {
    if (db.products.length === 0) {
      await sendTelegramMessage(chatId, '🛒 Şu anda aktif ilan bulunmuyor.', kb);
      return;
    }
    const items = db.products.slice(0, 8).map((p, idx) => {
      const dropLabel = p.dropType === 'dead_drop' ? 'Hazır Zula' : 'Canlı Zula';
      return `${idx + 1}. <b>${escapeTgHtml(p.title)}</b>\n   💰 ${p.priceUSDT} USDT • 📍 ${escapeTgHtml(p.city)} / ${escapeTgHtml(p.district)} • ${dropLabel}`;
    });
    await sendTelegramMessage(
      chatId,
      `🛒 <b>Aktif İlanlar (${db.products.length})</b>\n\n${items.join('\n\n')}\n\nSipariş vermek için web panelini açın.`,
      kb
    );
    return;
  }

  if (cmd === '/siparisler' || cmd === 'cmd:orders') {
    if (!linkedUser) {
      await sendTelegramMessage(chatId, '🔒 Siparişlerinizi görmek için önce web panelinden Telegram hesabınızı bağlayın.', kb);
      return;
    }
    const userOrders = db.orders.filter((o) => o.buyerId === linkedUser.id || o.sellerId === linkedUser.id).slice(0, 8);
    if (userOrders.length === 0) {
      await sendTelegramMessage(chatId, '📦 Henüz kayıtlı siparişiniz bulunmuyor.', kb);
      return;
    }
    const lines = userOrders.map(
      (o) => `• <b>#${escapeTgHtml(o.id)}</b> — ${escapeTgHtml(o.productTitle)}\n  ${o.productPriceUSDT} USDT • Durum: <code>${escapeTgHtml(o.escrowStatus)}</code>`
    );
    await sendTelegramMessage(chatId, `📦 <b>Siparişleriniz (${userOrders.length})</b>\n\n${lines.join('\n\n')}`, kb);
    return;
  }

  if (cmd === '/cuzdan' || cmd === '/bakiye' || cmd === 'cmd:wallet') {
    if (!linkedUser) {
      await sendTelegramMessage(chatId, '🔒 Cüzdan bilginizi görmek için önce web panelinden Telegram hesabınızı bağlayın.', kb);
      return;
    }
    await sendTelegramMessage(
      chatId,
      `💳 <b>Cüzdan Özeti (${escapeTgHtml(linkedUser.username)})</b>\n\nKullanılabilir Bakiye: <b>${linkedUser.balanceUSDT.toFixed(2)} USDT</b>\nKilitli Teminat: <b>${linkedUser.collateralUSDT.toFixed(2)} USDT</b>\nAçık İşlem Riski: <b>${linkedUser.activeExposureUSDT.toFixed(2)} USDT</b>`,
      kb
    );
    return;
  }

  if (cmd === '/finans' || cmd === 'cmd:financiers') {
    const fins = db.users.filter((u) => u.role === 'financier' && !u.isBanned);
    if (fins.length === 0) {
      await sendTelegramMessage(chatId, '🏦 Şu anda aktif finansçı bulunmuyor.', kb);
      return;
    }
    const lines = fins.map((f) => {
      const avail = Math.max(0, Number((f.collateralUSDT - f.activeExposureUSDT).toFixed(2)));
      return `• <b>${escapeTgHtml(f.username)}</b> — Limit: ${avail} USDT • Güven: %${f.reputation.trustScore}`;
    });
    await sendTelegramMessage(chatId, `🏦 <b>Aktif Finansçılar</b>\n\n${lines.join('\n')}`, kb);
    return;
  }

  // Fast IBAN reply state: financier clicked "IBAN Gönder" button in Telegram
  if (cmd === 'cmd:sendiban' || cmd.startsWith('cmd:sendiban:')) {
    const depId = text.split(':')[2] || '';
    if (!linkedUser) {
      await sendTelegramMessage(chatId, '🔒 Önce web panelinden Telegram hesabınızı bağlayın.', kb);
      return;
    }
    const dep = db.deposits.find((d) => d.id === depId);
    if (!dep || (linkedUser.role !== 'admin' && dep.financierId !== linkedUser.id)) {
      await sendTelegramMessage(chatId, '⚠️ Bu talep bulunamadı veya size ait değil.', kb);
      return;
    }
    if (dep.status !== 'awaiting_iban') {
      await sendTelegramMessage(chatId, `ℹ️ #${escapeTgHtml(dep.id)} talebi artık IBAN beklemiyor (durum: <code>${escapeTgHtml(dep.status)}</code>).`, kb);
      return;
    }
    pendingIbanPrompts.set(chatId, { depositId: dep.id, expiresAt: Date.now() + 10 * 60_000 });
    await sendTelegramMessage(
      chatId,
      `🏦 <b>#${escapeTgHtml(dep.id)}</b> (${dep.amountTRY} TRY) için şimdi tek mesajda IBAN ve alıcı adını gönder:\n\n<code>TR000000000000000000000000 | Ad Soyad</code>\n\n<i>(İptal için /menu yazabilirsin.)</i>`
    );
    return;
  }

  if (cmd.startsWith('cmd:approvedep:')) {
    const depId = text.split(':')[2] || '';
    if (!linkedUser) {
      await sendTelegramMessage(chatId, '🔒 Önce web panelinden Telegram hesabınızı bağlayın.', kb);
      return;
    }
    const dep = db.deposits.find((d) => d.id === depId);
    if (!dep || (linkedUser.role !== 'admin' && dep.financierId !== linkedUser.id)) {
      await sendTelegramMessage(chatId, '⚠️ Bu talep bulunamadı veya onay yetkiniz yok.', kb);
      return;
    }
    const approved = await approveDepositCore(dep, linkedUser);
    await sendTelegramMessage(chatId, approved.ok ? `✅ ${escapeTgHtml(approved.message)}` : `⚠️ ${escapeTgHtml(approved.message)}`, kb);
    return;
  }

  // Handle direct /iban <depId> <TR...> | <Owner> OR follow-up reply to pending IBAN prompt
  if (cmd === '/iban' || pendingIbanPrompts.has(chatId)) {
    const prompt = pendingIbanPrompts.get(chatId);
    let targetDepId = '';
    let payloadStr = text;
    if (cmd === '/iban') {
      const rest = text.slice(5).trim();
      const firstSpace = rest.indexOf(' ');
      if (firstSpace > 0) {
        targetDepId = rest.slice(0, firstSpace).trim();
        payloadStr = rest.slice(firstSpace + 1).trim();
      }
    } else if (prompt && prompt.expiresAt > Date.now() && !text.startsWith('/')) {
      targetDepId = prompt.depositId;
    }
    if (targetDepId && linkedUser) {
      const dep = db.deposits.find((d) => d.id === targetDepId);
      if (dep && (linkedUser.role === 'admin' || dep.financierId === linkedUser.id)) {
        const parsed = parseIbanReply(payloadStr);
        if (!parsed) {
          await sendTelegramMessage(
            chatId,
            `⚠️ IBAN biçimi geçersiz. Lütfen şu şekilde gönder:\n<code>TR000000000000000000000000 | Ad Soyad</code>`
          );
          return;
        }
        pendingIbanPrompts.delete(chatId);
        const res = await provideIbanCore(dep, linkedUser, parsed.iban, parsed.ibanOwner);
        await sendTelegramMessage(chatId, res.ok ? `✅ ${escapeTgHtml(res.message)}` : `⚠️ ${escapeTgHtml(res.message)}`, kb);
        return;
      }
    }
  }

  if (cmd === '/yardim' || cmd === '/help' || cmd === 'cmd:help') {
    await sendTelegramMessage(
      chatId,
      `ℹ️ <b>Komutlar</b>\n/menu — Ana menü\n/market — Aktif ilanları listele\n/siparisler — Siparişlerini gör\n/cuzdan — Bakiye ve teminat\n/finans — Aktif finansçılar\n/iban TALEP_ID TR... | Ad Soyad — Hızlı IBAN gönder`,
      kb
    );
    return;
  }

  await sendTelegramMessage(chatId, `Komutu anlayamadım. Ana menü için /menu veya aşağıdaki butonları kullanabilirsin.`, kb);
}

const pendingIbanPrompts = new Map<string, { depositId: string; expiresAt: number }>();

function parseIbanReply(raw: string): { iban: string; ibanOwner: string } | null {
  const parts = raw.split('|');
  const ibanPart = (parts[0] || '').replace(/\s+/g, '').toUpperCase();
  const ownerPart = (parts.slice(1).join(' ') || '').trim();
  if (!/^TR\d{24}$/.test(ibanPart)) return null;
  if (ownerPart.length < 3) return null;
  const formatted = ibanPart.replace(/(.{4})/g, '$1 ').trim();
  return { iban: formatted, ibanOwner: ownerPart.slice(0, 80) };
}

function sanitizeDeposit(d: DbDeposit, revealIban: boolean) {
  const { encryptedIban, ...rest } = d;
  if (revealIban && encryptedIban) {
    const dec = decryptJson<{ iban: string; ibanOwner: string }>(encryptedIban);
    if (dec) {
      return { ...rest, iban: dec.iban, ibanOwner: dec.ibanOwner };
    }
  }
  return rest;
}

async function provideIbanCore(
  dep: DbDeposit,
  actor: DbUser,
  rawIban: string,
  rawOwner: string
): Promise<{ ok: boolean; message: string; deposit?: ReturnType<typeof sanitizeDeposit> }> {
  if (dep.status !== 'awaiting_iban') {
    return { ok: false, message: 'Bu talep artık IBAN beklemiyor.' };
  }
  const normalizedIban = rawIban.replace(/\s+/g, '').toUpperCase();
  const owner = rawOwner.trim();
  if (!/^TR\d{24}$/.test(normalizedIban)) {
    return { ok: false, message: 'Geçerli bir TR IBAN girin (TR + 24 rakam).' };
  }
  if (owner.length < 3) {
    return { ok: false, message: 'Hesap sahibi adını girin.' };
  }
  const formattedIban = normalizedIban.replace(/(.{4})/g, '$1 ').trim();
  dep.encryptedIban = encryptJson({ iban: formattedIban, ibanOwner: owner.slice(0, 80) });
  dep.ibanProvidedAt = new Date().toISOString();
  dep.status = 'pending_payment';
  logAudit('Hızlı IBAN İletildi', actor.username, `#${dep.id} talebi için şifreli IBAN paylaşıldı.`, 'fiat');
  saveDb(db);

  const buyer = db.users.find((u) => u.id === dep.buyerId);
  if (buyer?.telegramChatId) {
    const baseUrl = APP_URL.startsWith('https://') ? APP_URL.replace(/\/+$/, '') : `https://${db.settings.domain}`;
    await sendTelegramMessage(
      buyer.telegramChatId,
      `🏦 <b>IBAN Hazır! (#${escapeTgHtml(dep.id)})</b>\n\nFinansçı: <b>${escapeTgHtml(dep.financierName)}</b>\nTutar: <b>${dep.amountTRY} TRY</b> (➔ ${dep.amountUSDT} USDT)\nAlıcı Adı: <b>${escapeTgHtml(owner.slice(0, 80))}</b>\nIBAN: <code>${escapeTgHtml(formattedIban)}</code>\nAçıklama Kodu (Zorunlu): <code>${escapeTgHtml(dep.referenceCode)}</code>\n\nÖdemeyi yaptıktan sonra web panelinden dekontu gönderin.`,
      { inline_keyboard: [[{ text: '🌐 Dekont Gönder', url: baseUrl }]] }
    );
  }
  return {
    ok: true,
    message: `IBAN müşteriye şifreli olarak iletildi (#${dep.id}).`,
    deposit: sanitizeDeposit(dep, true),
  };
}

async function approveDepositCore(
  dep: DbDeposit,
  actor: DbUser
): Promise<{ ok: boolean; message: string; deposit?: ReturnType<typeof sanitizeDeposit> }> {
  if (dep.status === 'verified_credited') {
    return { ok: false, message: 'Bu talep zaten onaylanmış.' };
  }
  if (dep.status !== 'receipt_uploaded' && dep.status !== 'pending_payment') {
    return { ok: false, message: 'Bu talep onaylanmaya hazır değil.' };
  }
  const buyer = db.users.find((u) => u.id === dep.buyerId);
  const financier = db.users.find((u) => u.id === dep.financierId);
  if (!buyer || !financier) {
    return { ok: false, message: 'Alıcı veya finansçı kaydı bulunamadı.' };
  }
  buyer.balanceUSDT = Number((buyer.balanceUSDT + dep.amountUSDT).toFixed(2));
  financier.activeExposureUSDT = Math.max(0, Number((financier.activeExposureUSDT - dep.amountUSDT).toFixed(2)));
  dep.status = 'verified_credited';
  logAudit('IBAN Ödemesi Onaylandı', actor.username, `#${dep.id}: ${dep.amountUSDT} USDT ${buyer.username} cüzdanına aktarıldı.`, 'fiat');
  saveDb(db);

  if (buyer.telegramChatId) {
    await sendTelegramMessage(
      buyer.telegramChatId,
      `✅ <b>Havale Onaylandı (#${escapeTgHtml(dep.id)})</b>\n\n<b>${dep.amountUSDT} USDT</b> cüzdanınıza aktarıldı.\nGüncel Bakiye: <b>${buyer.balanceUSDT.toFixed(2)} USDT</b>`
    );
  }
  return {
    ok: true,
    message: `${dep.amountUSDT} USDT ${buyer.username} hesabına aktarıldı.`,
    deposit: sanitizeDeposit(dep, true),
  };
}

async function autoConfigureTelegramBot(trigger: string): Promise<{ ok: boolean; webhookUrl?: string; error?: string }> {
  if (!TELEGRAM_BOT_TOKEN) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN tanımlı değil.' };
  }
  const baseUrl = APP_URL.startsWith('https://') ? APP_URL.replace(/\/+$/, '') : `https://${db.settings.domain}`;
  const webhookUrl = `${baseUrl}/api/telegram/webhook`;
  const payload: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ['message', 'callback_query'],
  };
  if (TELEGRAM_WEBHOOK_SECRET) {
    payload.secret_token = TELEGRAM_WEBHOOK_SECRET;
  }
  const whRes = await telegramApiCall('setWebhook', payload);
  if (!whRes.ok) {
    console.warn(`[blacknet.ge] Telegram setWebhook failed (${trigger}):`, whRes.error);
    return { ok: false, error: whRes.error };
  }
  await telegramApiCall('setMyCommands', {
    commands: [
      { command: 'menu', description: 'Ana menüyü aç' },
      { command: 'market', description: 'Aktif ilanları listele' },
      { command: 'siparisler', description: 'Siparişlerimi göster' },
      { command: 'cuzdan', description: 'Bakiye ve teminat özeti' },
      { command: 'finans', description: 'Aktif finansçıları listele' },
      { command: 'yardim', description: 'Komut listesi' },
    ],
  }).catch(() => {});
  console.log(`[blacknet.ge] Telegram webhook registered (${trigger}): ${webhookUrl}`);
  return { ok: true, webhookUrl };
}

// Auth middleware
interface AuthedRequest extends Request {
  user?: DbUser;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Oturum açmanız gerekiyor.' });
    return;
  }
  const token = header.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Geçersiz veya süresi dolmuş oturum.' });
    return;
  }
  const user = db.users.find((u) => u.id === payload.sub);
  if (!user || user.isBanned) {
    res.status(403).json({ error: 'Hesap bulunamadı veya askıya alınmış.' });
    return;
  }
  req.user = user;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ error: 'Bu işlem için yönetici yetkisi gerekiyor.' });
      return;
    }
    next();
  });
}

// Simple in-memory rate limiter for auth endpoints
const authAttempts = new Map<string, { count: number; resetAt: number }>();
function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) return false;
  entry.count += 1;
  return true;
}

function sanitizeImageUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/src/assets/images/dead_drop_capsule_1790755982915.jpg';
  const trimmed = raw.trim();
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
  } catch {
    // ignore invalid URL
  }
  return '/src/assets/images/dead_drop_capsule_1790755982915.jpg';
}

// ========================
// PUBLIC & HEALTH ROUTES
// ========================
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    domain: DOMAIN,
    appUrl: APP_URL,
    persistence: isPgActive() ? 'postgresql' : 'server_file_atomic',
    telegramConfigured: Boolean(TELEGRAM_BOT_TOKEN),
    telegramWebhookSecretConfigured: Boolean(TELEGRAM_WEBHOOK_SECRET),
    encryptionConfigured: ENCRYPTION_CONFIGURED,
    envAdminConfigured: Boolean(ADMIN_PASSCODE_ENV),
    adminClaimed: db.adminClaimed,
    stats: {
      users: db.users.length,
      products: db.products.length,
      orders: db.orders.length,
      deposits: db.deposits.length,
    },
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

app.get('/api/auth/status', (_req: Request, res: Response) => {
  res.json({
    adminClaimed: db.adminClaimed,
    envAdminConfigured: Boolean(ADMIN_PASSCODE_ENV),
    domain: DOMAIN,
  });
});

app.get('/api/public/catalog', (_req: Request, res: Response) => {
  // Never expose deadDropCoordinates publicly
  const publicProducts = db.products.map(({ encryptedDeadDrop: _enc, ...rest }) => rest);
  const publicFinanciers = db.users
    .filter((u) => u.role === 'financier' && !u.isBanned)
    .map((u) => ({
      id: u.id,
      username: u.username,
      collateralUSDT: u.collateralUSDT,
      activeExposureUSDT: u.activeExposureUSDT,
      availableCapacityUSDT: Math.max(0, Number((u.collateralUSDT - u.activeExposureUSDT).toFixed(2))),
      rating: u.reputation.rating,
      trustScore: u.reputation.trustScore,
    }));
  res.json({
    settings: db.settings,
    products: publicProducts,
    financiers: publicFinanciers,
  });
});

// ========================
// AUTH ROUTES
// ========================
app.post('/api/auth/setup-admin', (req: Request, res: Response) => {
  if (!checkAuthRateLimit(req.ip || 'unknown')) {
    res.status(429).json({ error: 'Çok fazla deneme. Lütfen 1 dakika bekleyin.' });
    return;
  }
  if (ADMIN_PASSCODE_ENV) {
    res.status(409).json({ error: 'ADMIN_PASSCODE ortam değişkeni zaten yapılandırılmış.' });
    return;
  }
  if (db.adminClaimed) {
    res.status(409).json({ error: 'Yönetici şifresi daha önce tanımlanmış.' });
    return;
  }
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 10 || password.length > 128) {
    res.status(400).json({ error: 'Yönetici şifresi en az 10 karakter olmalıdır.' });
    return;
  }
  const admin = db.users.find((u) => u.id === 'user-admin-1');
  if (!admin) {
    res.status(500).json({ error: 'Yönetici kaydı bulunamadı.' });
    return;
  }
  admin.passwordHash = hashPassword(password);
  db.adminClaimed = true;
  logAudit('Yönetici Şifresi Tanımlandı', admin.username, 'İlk kurulum yönetici parolası kilitlendi.', 'system');
  saveDb(db);

  const token = signSessionToken({
    sub: admin.id,
    role: admin.role,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  });
  res.json({ token, user: sanitizeUser(admin) });
});

app.post('/api/auth/register', (req: Request, res: Response) => {
  if (!checkAuthRateLimit(req.ip || 'unknown')) {
    res.status(429).json({ error: 'Çok fazla deneme. Lütfen 1 dakika bekleyin.' });
    return;
  }
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const requestedRole = typeof req.body?.role === 'string' ? req.body.role : 'customer';

  if (username.length < 3 || username.length > 32) {
    res.status(400).json({ error: 'Kullanıcı adı 3-32 karakter olmalıdır.' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Şifre en az 8 karakter olmalıdır.' });
    return;
  }
  // Never permit self-registration as admin
  const role: UserRole =
    requestedRole === 'seller' || requestedRole === 'financier' ? requestedRole : 'customer';

  const exists = db.users.some(
    (u) => u.email.toLowerCase() === email || u.username.toLowerCase() === username.toLowerCase()
  );
  if (exists) {
    res.status(409).json({ error: 'Bu e-posta veya kullanıcı adı zaten kayıtlı.' });
    return;
  }

  const newUser: DbUser = {
    id: `usr-${crypto.randomBytes(6).toString('hex')}`,
    username,
    email,
    role,
    passwordHash: hashPassword(password),
    balanceUSDT: 0,
    collateralUSDT: 0,
    activeExposureUSDT: 0,
    reputation: {
      rating: 5.0,
      totalTrades: 0,
      completedTrades: 0,
      disputeCount: 0,
      disputeLossCount: 0,
      trustScore: 100,
      memberSince: new Date().toISOString().slice(0, 10),
      isVerified: false,
    },
  };
  db.users.push(newUser);
  logAudit('Yeni Kayıt', newUser.username, `Rol: ${newUser.role}`, 'system');
  saveDb(db);

  const token = signSessionToken({
    sub: newUser.id,
    role: newUser.role,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  });
  res.status(201).json({ token, user: sanitizeUser(newUser) });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  if (!checkAuthRateLimit(req.ip || 'unknown')) {
    res.status(429).json({ error: 'Çok fazla deneme. Lütfen 1 dakika bekleyin.' });
    return;
  }
  const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!identifier || !password) {
    res.status(400).json({ error: 'Kullanıcı adı/e-posta ve şifre gereklidir.' });
    return;
  }

  const user = db.users.find(
    (u) => u.email.toLowerCase() === identifier || u.username.toLowerCase() === identifier
  );
  if (!user || user.isBanned) {
    res.status(401).json({ error: 'Hatalı giriş bilgileri.' });
    return;
  }

  let valid = false;
  if (user.role === 'admin' && ADMIN_PASSCODE_ENV) {
    valid = safeEqualString(password, ADMIN_PASSCODE_ENV);
  } else if (user.passwordHash) {
    valid = verifyPassword(password, user.passwordHash);
  }

  if (!valid) {
    res.status(401).json({ error: 'Hatalı giriş bilgileri.' });
    return;
  }

  const token = signSessionToken({
    sub: user.id,
    role: user.role,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  });
  res.json({ token, user: sanitizeUser(user) });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json({ user: sanitizeUser(req.user!) });
});

// ========================
// AUTHENTICATED WORKSPACE
// ========================
app.get('/api/my/workspace', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const isAdmin = user.role === 'admin';

  const visibleOrders = db.orders
    .filter((o) => isAdmin || o.buyerId === user.id || o.sellerId === user.id)
    .map(({ encryptedCoordinates, ...rest }) => {
      const canDecrypt =
        encryptedCoordinates &&
        (isAdmin ||
          oCanReveal(rest.escrowStatus, user.id, rest.buyerId, rest.sellerId));
      return {
        ...rest,
        dropCoordinates: canDecrypt ? decryptJson<DbDropCoordinates>(encryptedCoordinates) : undefined,
      };
    });

  const visibleDeposits = db.deposits
    .filter((d) => isAdmin || d.buyerId === user.id || d.financierId === user.id)
    .map((d) => sanitizeDeposit(d, isAdmin || d.buyerId === user.id || d.financierId === user.id));

  res.json({
    user: sanitizeUser(user),
    orders: visibleOrders,
    deposits: visibleDeposits,
    auditLogs: isAdmin ? db.auditLogs.slice(0, 100) : [],
    users: isAdmin ? db.users.map(sanitizeUser) : [],
  });
});

function oCanReveal(status: string, uid: string, buyerId: string, sellerId: string): boolean {
  if (uid === sellerId) return true;
  if (uid === buyerId && ['drop_ready', 'buyer_confirmed', 'released_to_seller', 'disputed'].includes(status)) {
    return true;
  }
  return false;
}

// Create product listing (seller or admin)
app.post('/api/products', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== 'seller' && user.role !== 'admin') {
    res.status(403).json({ error: 'Yalnızca satıcı hesapları ilan açabilir.' });
    return;
  }
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const category = typeof req.body?.category === 'string' ? req.body.category.trim() : 'Güvenlik Donanımı';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const city = typeof req.body?.city === 'string' ? req.body.city.trim() : '';
  const district = typeof req.body?.district === 'string' ? req.body.district.trim() : '';
  const priceUSDT = Number(req.body?.priceUSDT);
  const stock = Number(req.body?.stock ?? 1);
  const dropType = req.body?.dropType === 'live_drop' ? 'live_drop' : 'dead_drop';
  const prepTimeMinutes = dropType === 'live_drop' ? Math.max(15, Math.min(360, Number(req.body?.prepTimeMinutes || 60))) : 0;

  if (title.length < 3 || title.length > 140 || !city || !district) {
    res.status(400).json({ error: 'Başlık, şehir ve semt alanları zorunludur.' });
    return;
  }
  if (!Number.isFinite(priceUSDT) || priceUSDT <= 0 || priceUSDT > 100_000) {
    res.status(400).json({ error: 'Geçersiz ürün fiyatı.' });
    return;
  }
  if (!Number.isInteger(stock) || stock < 1 || stock > 1000) {
    res.status(400).json({ error: 'Geçersiz stok adedi.' });
    return;
  }

  let encryptedDeadDrop: EncryptedPayload | undefined;
  if (dropType === 'dead_drop' && req.body?.deadDropCoordinates) {
    const dc = req.body.deadDropCoordinates;
    encryptedDeadDrop = encryptJson({
      city: typeof dc.city === 'string' ? dc.city.slice(0, 60) : city,
      district: typeof dc.district === 'string' ? dc.district.slice(0, 80) : district,
      lat: Number.isFinite(Number(dc.lat)) ? Number(dc.lat) : undefined,
      lng: Number.isFinite(Number(dc.lng)) ? Number(dc.lng) : undefined,
      addressHint: typeof dc.addressHint === 'string' ? dc.addressHint.slice(0, 400) : '',
      stealthInstructions: typeof dc.stealthInstructions === 'string' ? dc.stealthInstructions.slice(0, 400) : '',
    });
  }

  const product: DbProduct = {
    id: `prod-${crypto.randomBytes(4).toString('hex')}`,
    title,
    category: category.slice(0, 60),
    description: description.slice(0, 1000),
    priceUSDT: Number(priceUSDT.toFixed(2)),
    dropType,
    city: city.slice(0, 60),
    district: district.slice(0, 80),
    lat: Number.isFinite(Number(req.body?.lat)) ? Number(req.body.lat) : undefined,
    lng: Number.isFinite(Number(req.body?.lng)) ? Number(req.body.lng) : undefined,
    sellerId: user.id,
    sellerName: user.username,
    sellerRating: user.reputation.rating,
    sellerTrustScore: user.reputation.trustScore,
    sellerCollateral: user.collateralUSDT,
    prepTimeMinutes,
    stock,
    imageUrl: sanitizeImageUrl(req.body?.imageUrl),
    createdAt: new Date().toISOString(),
    encryptedDeadDrop,
  };
  db.products.unshift(product);
  logAudit('Yeni İlan Eklendi', user.username, `${product.title} (${product.priceUSDT} USDT)`, 'system');
  saveDb(db);

  const { encryptedDeadDrop: _enc, ...publicProduct } = product;
  res.status(201).json({ product: publicProduct });
});

// Create escrow order (server-enforced balance & collateral)
app.post('/api/orders', requireAuth, async (req: AuthedRequest, res: Response) => {
  const buyer = req.user!;
  const productId = typeof req.body?.productId === 'string' ? req.body.productId : '';
  const buyerNotes = typeof req.body?.buyerNotes === 'string' ? req.body.buyerNotes.trim().slice(0, 500) : '';
  const product = db.products.find((p) => p.id === productId);
  if (!product) {
    res.status(404).json({ error: 'Ürün bulunamadı.' });
    return;
  }
  if (product.stock < 1) {
    res.status(409).json({ error: 'Ürün stokta kalmadı.' });
    return;
  }
  const seller = db.users.find((u) => u.id === product.sellerId);
  if (!seller) {
    res.status(404).json({ error: 'Satıcı bulunamadı.' });
    return;
  }
  if (buyer.id === seller.id) {
    res.status(400).json({ error: 'Kendi ilanınızı satın alamazsınız.' });
    return;
  }
  if (buyer.balanceUSDT < product.priceUSDT) {
    res.status(400).json({ error: 'Yetersiz bakiye.' });
    return;
  }
  if (seller.activeExposureUSDT + product.priceUSDT > seller.collateralUSDT) {
    res.status(409).json({ error: 'Satıcının açık teminat limiti yetersiz.' });
    return;
  }

  const fee = Number(((product.priceUSDT * db.settings.platformFeePercent) / 100).toFixed(2));
  const net = Number((product.priceUSDT - fee).toFixed(2));
  const now = new Date();
  const isDead = product.dropType === 'dead_drop';

  const order: DbOrder = {
    id: `ord-${crypto.randomBytes(4).toString('hex')}`,
    productId: product.id,
    productTitle: product.title,
    productPriceUSDT: product.priceUSDT,
    dropType: product.dropType,
    city: product.city,
    district: product.district,
    targetLat: product.lat,
    targetLng: product.lng,
    buyerId: buyer.id,
    buyerName: buyer.username,
    sellerId: seller.id,
    sellerName: seller.username,
    escrowStatus: isDead ? 'drop_ready' : 'preparing_live_drop',
    platformFeeUSDT: fee,
    sellerNetUSDT: net,
    createdAt: now.toISOString(),
    prepDeadline: !isDead ? new Date(now.getTime() + product.prepTimeMinutes * 60_000).toISOString() : undefined,
    dropDeliveredAt: isDead ? now.toISOString() : undefined,
    autoConfirmDeadline: isDead
      ? new Date(now.getTime() + db.settings.autoConfirmHours * 3600_000).toISOString()
      : undefined,
    encryptedCoordinates: isDead ? product.encryptedDeadDrop : undefined,
    buyerNotes: buyerNotes || undefined,
  };

  buyer.balanceUSDT = Number((buyer.balanceUSDT - product.priceUSDT).toFixed(2));
  seller.activeExposureUSDT = Number((seller.activeExposureUSDT + product.priceUSDT).toFixed(2));
  product.stock -= 1;
  db.orders.unshift(order);
  logAudit('Escrow Kilidi', buyer.username, `${order.id}: ${product.priceUSDT} USDT kilitlendi.`, 'escrow');
  saveDb(db);

  if (seller.telegramChatId) {
    void sendTelegramMessage(
      seller.telegramChatId,
      `📦 *blacknet.ge Yeni Sipariş!* #${order.id}\nÜrün: ${product.title}\nTutar: ${product.priceUSDT} USDT`
    );
  }

  const { encryptedCoordinates, ...rest } = order;
  res.status(201).json({
    order: {
      ...rest,
      dropCoordinates:
        isDead && encryptedCoordinates ? decryptJson<DbDropCoordinates>(encryptedCoordinates) : undefined,
    },
  });
});

// Fulfill live drop (seller or admin, 3km geofence check)
app.post('/api/orders/:id/fulfill', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const order = db.orders.find((o) => o.id === req.params.id);
  if (!order) {
    res.status(404).json({ error: 'Sipariş bulunamadı.' });
    return;
  }
  if (order.sellerId !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'Bu siparişi yalnızca satıcısı teslim edebilir.' });
    return;
  }
  if (order.escrowStatus !== 'preparing_live_drop') {
    res.status(409).json({ error: 'Sipariş canlı zula bekleme durumunda değil.' });
    return;
  }

  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  const addressHint = typeof req.body?.addressHint === 'string' ? req.body.addressHint.trim().slice(0, 400) : '';
  const stealthInstructions =
    typeof req.body?.stealthInstructions === 'string' ? req.body.stealthInstructions.trim().slice(0, 400) : '';

  if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(order.targetLat) && Number.isFinite(order.targetLng)) {
    const dist = distanceKm(order.targetLat!, order.targetLng!, lat, lng);
    if (dist > 3.0) {
      res.status(400).json({ error: `Geofence İhlali: Mesafe ${dist.toFixed(2)} km (maksimum 3 km).` });
      return;
    }
  }

  const now = new Date();
  order.encryptedCoordinates = encryptJson({
    city: order.city,
    district: order.district,
    lat: Number.isFinite(lat) ? lat : undefined,
    lng: Number.isFinite(lng) ? lng : undefined,
    addressHint,
    stealthInstructions,
    revealedAt: now.toISOString(),
  });
  order.escrowStatus = 'drop_ready';
  order.dropDeliveredAt = now.toISOString();
  order.autoConfirmDeadline = new Date(now.getTime() + db.settings.autoConfirmHours * 3600_000).toISOString();
  logAudit('Canlı Zula Yüklendi', user.username, `${order.id} koordinatları şifreli olarak kaydedildi.`, 'escrow');
  saveDb(db);

  const buyer = db.users.find((u) => u.id === order.buyerId);
  if (buyer?.telegramChatId) {
    void sendTelegramMessage(
      buyer.telegramChatId,
      `📍 *blacknet.ge Zula Hazır!* #${order.id}\nKoordinatları görüntülemek için panelinize giriş yapın.`
    );
  }
  res.json({ ok: true, orderId: order.id });
});

// Buyer confirms receipt -> release escrow
app.post('/api/orders/:id/confirm', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const order = db.orders.find((o) => o.id === req.params.id);
  if (!order) {
    res.status(404).json({ error: 'Sipariş bulunamadı.' });
    return;
  }
  if (order.buyerId !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'Bu siparişi yalnızca alıcı onaylayabilir.' });
    return;
  }
  if (order.escrowStatus !== 'drop_ready') {
    res.status(409).json({ error: 'Sipariş onay aşamasında değil.' });
    return;
  }

  const rating = Math.max(1, Math.min(5, Number(req.body?.rating || 5)));
  const feedback = typeof req.body?.feedback === 'string' ? req.body.feedback.trim().slice(0, 400) : undefined;
  const seller = db.users.find((u) => u.id === order.sellerId);
  const buyer = db.users.find((u) => u.id === order.buyerId);
  const admin = db.users.find((u) => u.role === 'admin');

  if (seller) {
    const newTotal = seller.reputation.totalTrades + 1;
    const newDone = seller.reputation.completedTrades + 1;
    seller.balanceUSDT = Number((seller.balanceUSDT + order.sellerNetUSDT).toFixed(2));
    seller.activeExposureUSDT = Math.max(0, Number((seller.activeExposureUSDT - order.productPriceUSDT).toFixed(2)));
    seller.reputation.totalTrades = newTotal;
    seller.reputation.completedTrades = newDone;
    seller.reputation.rating = Number(((seller.reputation.rating * (newTotal - 1) + rating) / newTotal).toFixed(2));
    seller.reputation.trustScore = Math.min(100, Math.round((newDone / newTotal) * 100));
  }
  if (buyer) {
    buyer.reputation.totalTrades += 1;
    buyer.reputation.completedTrades += 1;
  }
  if (admin) {
    admin.balanceUSDT = Number((admin.balanceUSDT + order.platformFeeUSDT).toFixed(2));
  }

  order.escrowStatus = 'released_to_seller';
  order.buyerRatingGiven = rating;
  order.buyerFeedback = feedback;
  logAudit('Escrow Serbest Bırakıldı', user.username, `${order.id}: ${order.sellerNetUSDT} USDT satıcıya aktarıldı.`, 'escrow');
  saveDb(db);

  res.json({ ok: true, orderId: order.id });
});

// Admin dispute resolution
// ========================
// JUST-IN-TIME IBAN DEPOSIT ROUTES
// ========================
app.post('/api/deposits', requireAuth, async (req: AuthedRequest, res: Response) => {
  const buyer = req.user!;
  const financierId = typeof req.body?.financierId === 'string' ? req.body.financierId.trim() : '';
  const amountTRY = Number(req.body?.amountTRY);
  const bankName = typeof req.body?.bankName === 'string' ? req.body.bankName.trim().slice(0, 60) : 'FAST / Havale';

  const financier = db.users.find((u) => u.id === financierId && u.role === 'financier' && !u.isBanned);
  if (!financier) {
    res.status(404).json({ error: 'Seçilen finansçı bulunamadı veya aktif değil.' });
    return;
  }
  if (!Number.isFinite(amountTRY) || amountTRY < 100 || amountTRY > 1_000_000) {
    res.status(400).json({ error: 'Geçerli bir TL tutarı girin (min 100 TRY).' });
    return;
  }

  const exchangeRate = 38.5;
  const commissionRate = 4.0;
  const grossUSDT = amountTRY / exchangeRate;
  const feeAmountTRY = Number(((amountTRY * commissionRate) / 100).toFixed(2));
  const netUSDT = Number((grossUSDT * (1 - commissionRate / 100)).toFixed(2));
  const availableUSDT = Math.max(0, financier.collateralUSDT - financier.activeExposureUSDT);

  if (netUSDT <= 0 || netUSDT > availableUSDT) {
    res.status(400).json({
      error: `Finansçının müsait teminat limiti yetersiz (Müsait: ${availableUSDT.toFixed(2)} USDT).`,
    });
    return;
  }

  const dep: DbDeposit = {
    id: `DEP-${crypto.randomInt(10000, 99999)}`,
    buyerId: buyer.id,
    buyerName: buyer.username,
    financierId: financier.id,
    financierName: financier.username,
    amountTRY: Number(amountTRY.toFixed(2)),
    amountUSDT: netUSDT,
    commissionRate,
    feeAmountTRY,
    bankName,
    referenceCode: `BN-${crypto.randomInt(10000, 99999)}`,
    status: 'awaiting_iban',
    createdAt: new Date().toISOString(),
  };

  financier.activeExposureUSDT = Number((financier.activeExposureUSDT + netUSDT).toFixed(2));
  db.deposits.unshift(dep);
  logAudit('IBAN Talebi Açıldı', buyer.username, `#${dep.id} (${dep.amountTRY} TRY ➔ ${dep.amountUSDT} USDT) — finansçıdan IBAN bekleniyor.`, 'fiat');
  saveDb(db);

  // Instant Telegram alert to financier with one-tap "Send IBAN" button
  if (financier.telegramChatId) {
    await sendTelegramMessage(
      financier.telegramChatId,
      `⚡ <b>Yeni Hızlı IBAN Talebi (#${escapeTgHtml(dep.id)})</b>\n\nMüşteri: <b>${escapeTgHtml(buyer.username)}</b>\nTutar: <b>${dep.amountTRY} TRY</b> (➔ ${dep.amountUSDT} USDT bloke edildi)\nBanka Tercihi: <b>${escapeTgHtml(dep.bankName)}</b>\nRef Kodu: <code>${escapeTgHtml(dep.referenceCode)}</code>\n\nAşağıdaki butona basıp tek mesajda IBAN gönderebilirsin:`,
      { inline_keyboard: [[{ text: '🏦 IBAN Gönder', callback_data: `cmd:sendiban:${dep.id}` }]] }
    );
  }

  res.status(201).json({
    ok: true,
    deposit: sanitizeDeposit(dep, false),
    financierTelegramLinked: Boolean(financier.telegramChatId),
  });
});

app.post('/api/deposits/:id/provide-iban', requireAuth, async (req: AuthedRequest, res: Response) => {
  const dep = db.deposits.find((d) => d.id === req.params.id);
  if (!dep) {
    res.status(404).json({ error: 'Talep bulunamadı.' });
    return;
  }
  if (req.user!.role !== 'admin' && dep.financierId !== req.user!.id) {
    res.status(403).json({ error: 'Bu talebe IBAN tanımlama yetkiniz yok.' });
    return;
  }
  const iban = typeof req.body?.iban === 'string' ? req.body.iban : '';
  const ibanOwner = typeof req.body?.ibanOwner === 'string' ? req.body.ibanOwner : '';
  const result = await provideIbanCore(dep, req.user!, iban, ibanOwner);
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/deposits/:id/upload-receipt', requireAuth, async (req: AuthedRequest, res: Response) => {
  const dep = db.deposits.find((d) => d.id === req.params.id);
  if (!dep) {
    res.status(404).json({ error: 'Talep bulunamadı.' });
    return;
  }
  if (req.user!.role !== 'admin' && dep.buyerId !== req.user!.id) {
    res.status(403).json({ error: 'Bu talebe dekont ekleme yetkiniz yok.' });
    return;
  }
  if (dep.status !== 'pending_payment') {
    res.status(400).json({ error: 'Önce finansçıdan IBAN gelmesi gerekiyor.' });
    return;
  }
  dep.receiptFileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 120) : 'dekont.pdf';
  dep.receiptNote = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 240) : '';
  dep.status = 'receipt_uploaded';
  logAudit('Dekont Yüklendi', req.user!.username, `#${dep.id}: ${dep.receiptFileName}`, 'fiat');
  saveDb(db);

  const financier = db.users.find((u) => u.id === dep.financierId);
  if (financier?.telegramChatId) {
    await sendTelegramMessage(
      financier.telegramChatId,
      `📩 <b>Dekont Geldi (#${escapeTgHtml(dep.id)})</b>\n\nMüşteri: <b>${escapeTgHtml(dep.buyerName)}</b>\nTutar: <b>${dep.amountTRY} TRY</b> (➔ ${dep.amountUSDT} USDT)\nRef Kodu: <code>${escapeTgHtml(dep.referenceCode)}</code>\nDekont: ${escapeTgHtml(dep.receiptFileName)}\nNot: ${escapeTgHtml(dep.receiptNote || 'Yok')}\n\nBanka hesabına ulaştıysa tek tıkla onayla:`,
      { inline_keyboard: [[{ text: '✅ Havale Geldi — USDT Aktar', callback_data: `cmd:approvedep:${dep.id}` }]] }
    );
  }
  res.json({ ok: true, deposit: sanitizeDeposit(dep, true) });
});

app.post('/api/deposits/:id/approve', requireAuth, async (req: AuthedRequest, res: Response) => {
  const dep = db.deposits.find((d) => d.id === req.params.id);
  if (!dep) {
    res.status(404).json({ error: 'Talep bulunamadı.' });
    return;
  }
  if (req.user!.role !== 'admin' && dep.financierId !== req.user!.id) {
    res.status(403).json({ error: 'Bu talebi onaylama yetkiniz yok.' });
    return;
  }
  const result = await approveDepositCore(dep, req.user!);
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/admin/disputes/:id/resolve', requireAdmin, (req: AuthedRequest, res: Response) => {
  const order = db.orders.find((o) => o.id === req.params.id);
  if (!order) {
    res.status(404).json({ error: 'Sipariş bulunamadı.' });
    return;
  }
  const winner = req.body?.winner;
  if (winner !== 'buyer' && winner !== 'seller' && winner !== 'split') {
    res.status(400).json({ error: 'Geçersiz hakem kararı.' });
    return;
  }
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 600) : '';
  const buyer = db.users.find((u) => u.id === order.buyerId);
  const seller = db.users.find((u) => u.id === order.sellerId);

  if (winner === 'buyer' && buyer) {
    buyer.balanceUSDT = Number((buyer.balanceUSDT + order.productPriceUSDT).toFixed(2));
    order.escrowStatus = 'refunded_to_buyer';
    if (seller) seller.reputation.disputeLossCount += 1;
  } else if (winner === 'seller' && seller) {
    seller.balanceUSDT = Number((seller.balanceUSDT + order.sellerNetUSDT).toFixed(2));
    order.escrowStatus = 'released_to_seller';
  } else if (winner === 'split') {
    if (buyer) buyer.balanceUSDT = Number((buyer.balanceUSDT + order.productPriceUSDT / 2).toFixed(2));
    if (seller) seller.balanceUSDT = Number((seller.balanceUSDT + order.sellerNetUSDT / 2).toFixed(2));
    order.escrowStatus = 'released_to_seller';
  }
  if (seller) {
    seller.activeExposureUSDT = Math.max(0, Number((seller.activeExposureUSDT - order.productPriceUSDT).toFixed(2)));
  }

  order.disputeWinner = winner;
  order.disputeResolutionNotes = notes;
  logAudit('Hakem Kararı', req.user!.username, `${order.id}: ${winner.toUpperCase()}`, 'dispute');
  saveDb(db);
  res.json({ ok: true });
});

// ========================
// TELEGRAM BOT PROXY & WEBHOOK
// ========================
app.post('/api/telegram/link', requireAuth, (req: AuthedRequest, res: Response) => {
  const code = `BN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  db.telegramLinks = db.telegramLinks.filter((l) => l.expiresAt > Date.now() && l.userId !== req.user!.id);
  db.telegramLinks.push({
    code,
    userId: req.user!.id,
    expiresAt: Date.now() + 10 * 60_000,
  });
  saveDb(db);
  const botHandle = db.settings.telegramBotUsername.replace(/^@/, '');
  res.json({
    code,
    deepLink: `https://t.me/${botHandle}?start=${code}`,
    telegramConfigured: Boolean(TELEGRAM_BOT_TOKEN),
  });
});

app.post('/api/telegram/webhook', async (req: Request, res: Response) => {
  if (TELEGRAM_WEBHOOK_SECRET) {
    const incoming = typeof req.headers['x-telegram-bot-api-secret-token'] === 'string'
      ? req.headers['x-telegram-bot-api-secret-token']
      : '';
    if (!incoming || !safeEqualString(incoming, TELEGRAM_WEBHOOK_SECRET)) {
      res.status(401).json({ error: 'Unauthorized webhook' });
      return;
    }
  }
  if (req.body?.callback_query) {
    const cq = req.body.callback_query;
    const cqId = typeof cq.id === 'string' ? cq.id : '';
    const cqChatId = cq.message?.chat?.id !== undefined ? String(cq.message.chat.id) : '';
    const cqData = typeof cq.data === 'string' ? cq.data : '';
    const cqUsername = typeof cq.from?.username === 'string' ? cq.from.username : undefined;
    if (cqId) {
      void telegramApiCall('answerCallbackQuery', { callback_query_id: cqId });
    }
    if (cqChatId && cqData) {
      await handleTelegramBotCommand(cqChatId, cqData, cqUsername);
    }
    res.json({ ok: true });
    return;
  }

  const msg = req.body?.message;
  const chatId = msg?.chat?.id !== undefined ? String(msg.chat.id) : '';
  const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
  const fromUsername = typeof msg?.from?.username === 'string' ? msg.from.username : undefined;

  if (chatId && text) {
    await handleTelegramBotCommand(chatId, text, fromUsername);
  }
  res.json({ ok: true });
});

app.post('/api/telegram/test', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const targetChatId =
    user.role === 'admin' && typeof req.body?.chatId === 'string' && req.body.chatId.trim()
      ? req.body.chatId.trim()
      : user.telegramChatId || '';

  if (!TELEGRAM_BOT_TOKEN) {
    res.status(503).json({
      ok: false,
      error: 'TELEGRAM_BOT_TOKEN henüz sunucudaki .env dosyasına eklenmemiş.',
    });
    return;
  }
  if (!targetChatId) {
    res.status(400).json({
      ok: false,
      error: 'Önce Telegram hesabınızı bağlayın veya geçerli bir chat ID girin.',
    });
    return;
  }

  const result = await sendTelegramMessage(
    targetChatId,
    `🔔 *blacknet.ge Test Bildirimi*\nKullanıcı: ${user.username}\nDurum: Sunucu bağlantısı aktif.`
  );
  res.status(result.ok ? 200 : 502).json(result);
});

// ========================
// LIVE TRC-20 TX VERIFICATION (TronGrid Fixed Host - No SSRF)
// ========================
app.post('/api/crypto/verify-tx', requireAuth, async (req: AuthedRequest, res: Response) => {
  const txHash = typeof req.body?.txHash === 'string' ? req.body.txHash.trim() : '';
  if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
    res.status(400).json({ ok: false, error: 'Geçerli bir 64 karakterlik hex txHash girin.' });
    return;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (TRONGRID_API_KEY) headers['TRON-PRO-API-KEY'] = TRONGRID_API_KEY;
    const resp = await fetch('https://api.trongrid.io/wallet/gettransactioninfobyid', {
      method: 'POST',
      headers,
      body: JSON.stringify({ value: txHash }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      res.status(502).json({ ok: false, error: `TronGrid yanıt kodu: ${resp.status}` });
      return;
    }
    const data = (await resp.json()) as {
      id?: string;
      blockNumber?: number;
      blockTimeStamp?: number;
      receipt?: { result?: string };
    };
    const found = Boolean(data && data.id);
    res.json({
      ok: true,
      network: 'TRC-20',
      txHash,
      found,
      blockNumber: data.blockNumber,
      result: data.receipt?.result || (found ? 'PENDING' : 'NOT_FOUND'),
    });
  } catch {
    res.status(502).json({ ok: false, error: 'TronGrid ağına bağlanılamadı.' });
  }
});

// ========================
// ADMIN SERVER SETTINGS & OPS (requireAdmin)
// ========================
app.get('/api/admin/settings', requireAdmin, (_req: AuthedRequest, res: Response) => {
  res.json({
    settings: db.settings,
    appUrl: APP_URL,
    nodeVersion: process.version,
    uptimeSeconds: Math.floor(process.uptime()),
    secretStatus: {
      TELEGRAM_BOT_TOKEN: Boolean(TELEGRAM_BOT_TOKEN),
      TELEGRAM_WEBHOOK_SECRET: Boolean(TELEGRAM_WEBHOOK_SECRET),
      DROP_ENCRYPTION_KEY: ENCRYPTION_CONFIGURED,
      ADMIN_PASSCODE: Boolean(ADMIN_PASSCODE_ENV),
      TRONGRID_API_KEY: Boolean(TRONGRID_API_KEY),
    },
    stats: {
      users: db.users.length,
      products: db.products.length,
      orders: db.orders.length,
      deposits: db.deposits.length,
    },
  });
});

app.put('/api/admin/settings', requireAdmin, (req: AuthedRequest, res: Response) => {
  const body = req.body || {};
  const nextPlatformName =
    typeof body.platformName === 'string' && body.platformName.trim().length >= 2
      ? body.platformName.trim().slice(0, 80)
      : db.settings.platformName;
  const nextDomain =
    typeof body.domain === 'string' && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(body.domain.trim())
      ? body.domain.trim().toLowerCase().slice(0, 100)
      : db.settings.domain;
  const fee = Number(body.platformFeePercent);
  const autoConfirm = Number(body.autoConfirmHours);
  const minSeller = Number(body.minSellerCollateralUSDT);
  const minFinancier = Number(body.minFinancierCollateralUSDT);
  const maxPrep = Number(body.liveDropMaxPrepTimeHours);
  const botHandle =
    typeof body.telegramBotUsername === 'string' && body.telegramBotUsername.trim()
      ? (body.telegramBotUsername.trim().startsWith('@')
          ? body.telegramBotUsername.trim()
          : `@${body.telegramBotUsername.trim()}`
        ).slice(0, 64)
      : db.settings.telegramBotUsername;

  if (Number.isFinite(fee) && (fee < 0 || fee > 25)) {
    res.status(400).json({ error: 'Komisyon oranı %0 ile %25 arasında olmalıdır.' });
    return;
  }
  if (Number.isFinite(autoConfirm) && (autoConfirm < 1 || autoConfirm > 168)) {
    res.status(400).json({ error: 'Otomatik onay süresi 1-168 saat arasında olmalıdır.' });
    return;
  }
  if (Number.isFinite(minSeller) && (minSeller < 0 || minSeller > 1_000_000)) {
    res.status(400).json({ error: 'Geçersiz minimum satıcı teminatı.' });
    return;
  }
  if (Number.isFinite(minFinancier) && (minFinancier < 0 || minFinancier > 1_000_000)) {
    res.status(400).json({ error: 'Geçersiz minimum finansçı teminatı.' });
    return;
  }
  if (Number.isFinite(maxPrep) && (maxPrep < 1 || maxPrep > 48)) {
    res.status(400).json({ error: 'Maksimum hazırlık süresi 1-48 saat olmalıdır.' });
    return;
  }

  db.settings = {
    platformName: nextPlatformName,
    domain: nextDomain,
    platformFeePercent: Number.isFinite(fee) ? Number(fee.toFixed(2)) : db.settings.platformFeePercent,
    autoConfirmHours: Number.isFinite(autoConfirm) ? Math.round(autoConfirm) : db.settings.autoConfirmHours,
    minSellerCollateralUSDT: Number.isFinite(minSeller) ? Math.round(minSeller) : db.settings.minSellerCollateralUSDT,
    minFinancierCollateralUSDT: Number.isFinite(minFinancier) ? Math.round(minFinancier) : db.settings.minFinancierCollateralUSDT,
    liveDropMaxPrepTimeHours: Number.isFinite(maxPrep) ? Math.round(maxPrep) : db.settings.liveDropMaxPrepTimeHours,
    telegramBotUsername: botHandle,
    emergencyMaintenance:
      typeof body.emergencyMaintenance === 'boolean'
        ? body.emergencyMaintenance
        : Boolean(db.settings.emergencyMaintenance),
  };

  logAudit('Sunucu Ayarları Güncellendi', req.user!.username, `Domain: ${db.settings.domain}, Komisyon: %${db.settings.platformFeePercent}`, 'system');
  saveDb(db);
  res.json({ ok: true, settings: db.settings });
});

app.get('/api/admin/telegram/status', requireAdmin, async (_req: AuthedRequest, res: Response) => {
  if (!TELEGRAM_BOT_TOKEN) {
    res.json({ configured: false, ok: false, error: 'TELEGRAM_BOT_TOKEN tanımlı değil.' });
    return;
  }
  const [me, wh] = await Promise.all([
    telegramApiCall('getMe', {}),
    telegramApiCall('getWebhookInfo', {}),
  ]);
  res.json({
    configured: true,
    ok: me.ok && wh.ok,
    botUsername: me.result?.username ? `@${me.result.username}` : null,
    webhookUrl: wh.result?.url || '',
    pendingUpdateCount: wh.result?.pending_update_count ?? 0,
    lastErrorMessage: wh.result?.last_error_message || null,
    error: !me.ok ? me.error : !wh.ok ? wh.error : null,
  });
});

app.post('/api/admin/telegram/register-webhook', requireAdmin, async (req: AuthedRequest, res: Response) => {
  const reg = await autoConfigureTelegramBot('admin_panel');
  if (!reg.ok) {
    res.status(TELEGRAM_BOT_TOKEN ? 502 : 503).json({ ok: false, error: reg.error });
    return;
  }
  logAudit('Telegram Webhook Kaydedildi', req.user!.username, `Webhook: ${reg.webhookUrl}`, 'system');
  saveDb(db);
  res.json({ ok: true, webhookUrl: reg.webhookUrl });
});

app.get('/api/admin/backup', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const safeBackup = {
    exportedAt: new Date().toISOString(),
    domain: db.settings.domain,
    settings: db.settings,
    users: db.users.map(sanitizeUser),
    products: db.products.map(({ encryptedDeadDrop: _enc, ...rest }) => rest),
    orders: db.orders.map(({ encryptedCoordinates: _enc, ...rest }) => rest),
    deposits: db.deposits,
    auditLogs: db.auditLogs,
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="blacknet-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(safeBackup, null, 2));
});

// ========================
// SERVE FRONTEND (VITE DEV OR DIST PROD)
// ========================
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  db = await initPostgres(db);
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[blacknet.ge] Server listening on http://0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
    if (isProduction && TELEGRAM_BOT_TOKEN && APP_URL.startsWith('https://')) {
      void autoConfigureTelegramBot('startup');
    }
  });
}

startServer().catch((err) => {
  console.error('[blacknet.ge] Failed to start server:', err);
  process.exit(1);
});
