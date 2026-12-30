import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

const { Pool: PgPool } = pg;

const PG_HOST = process.env.PG_HOST || '';
const PG_PORT = Number(process.env.PG_PORT || 5432);
const PG_USER = process.env.PG_USER || 'blacknet';
const PG_PASSWORD = process.env.PG_PASSWORD || '';
const PG_DATABASE = process.env.PG_DATABASE || 'blacknet';

let pool: Pool | null = null;
let pgReady = false;
let writeQueue: Promise<void> = Promise.resolve();

export function isPgConfigured(): boolean {
  return Boolean(PG_HOST && PG_DATABASE && PG_USER && PG_PASSWORD);
}

export function isPgActive(): boolean {
  return pgReady;
}

function getPool(): Pool {
  if (!pool) {
    pool = new PgPool({
      host: PG_HOST,
      port: Number.isFinite(PG_PORT) ? PG_PORT : 5432,
      user: PG_USER,
      password: PG_PASSWORD,
      database: PG_DATABASE,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: true } : false,
    });
    pool.on('error', (err) => {
      console.error('[blacknet.ge] PostgreSQL pool error:', err.message);
    });
  }
  return pool;
}

async function ensureSchema(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data JSONB NOT NULL,
      admin_claimed BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL,
      password_hash TEXT,
      telegram_handle TEXT,
      telegram_chat_id TEXT,
      balance_usdt NUMERIC(18, 2) NOT NULL DEFAULT 0,
      collateral_usdt NUMERIC(18, 2) NOT NULL DEFAULT 0,
      active_exposure_usdt NUMERIC(18, 2) NOT NULL DEFAULT 0,
      reputation JSONB NOT NULL,
      is_banned BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      price_usdt NUMERIC(18, 2) NOT NULL,
      drop_type TEXT NOT NULL,
      city TEXT NOT NULL,
      district TEXT NOT NULL,
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION,
      seller_id TEXT NOT NULL,
      seller_name TEXT NOT NULL,
      seller_rating NUMERIC(4, 2) NOT NULL DEFAULT 5.0,
      seller_trust_score INTEGER NOT NULL DEFAULT 100,
      seller_collateral NUMERIC(18, 2) NOT NULL DEFAULT 0,
      prep_time_minutes INTEGER NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 0,
      image_url TEXT NOT NULL DEFAULT '',
      encrypted_dead_drop JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      product_title TEXT NOT NULL,
      product_price_usdt NUMERIC(18, 2) NOT NULL,
      drop_type TEXT NOT NULL,
      city TEXT NOT NULL,
      district TEXT NOT NULL,
      target_lat DOUBLE PRECISION,
      target_lng DOUBLE PRECISION,
      buyer_id TEXT NOT NULL,
      buyer_name TEXT NOT NULL,
      seller_id TEXT NOT NULL,
      seller_name TEXT NOT NULL,
      escrow_status TEXT NOT NULL,
      platform_fee_usdt NUMERIC(18, 2) NOT NULL,
      seller_net_usdt NUMERIC(18, 2) NOT NULL,
      prep_deadline TEXT,
      drop_delivered_at TEXT,
      auto_confirm_deadline TEXT,
      encrypted_coordinates JSONB,
      buyer_notes TEXT,
      dispute_reason TEXT,
      dispute_opened_at TEXT,
      dispute_resolution_notes TEXT,
      dispute_winner TEXT,
      buyer_rating_given INTEGER,
      buyer_feedback TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS deposits (
      id TEXT PRIMARY KEY,
      buyer_id TEXT NOT NULL,
      buyer_name TEXT NOT NULL,
      financier_id TEXT NOT NULL,
      financier_name TEXT NOT NULL,
      amount_try NUMERIC(18, 2) NOT NULL,
      amount_usdt NUMERIC(18, 2) NOT NULL,
      commission_rate NUMERIC(6, 3) NOT NULL DEFAULT 0,
      fee_amount_try NUMERIC(18, 2) NOT NULL DEFAULT 0,
      bank_name TEXT NOT NULL DEFAULT '',
      reference_code TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      encrypted_iban JSONB,
      iban_provided_at TEXT,
      receipt_note TEXT,
      receipt_file_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE deposits ADD COLUMN IF NOT EXISTS encrypted_iban JSONB;
    ALTER TABLE deposits ADD COLUMN IF NOT EXISTS iban_provided_at TEXT;

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      details TEXT NOT NULL,
      type TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS telegram_links (
      code TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at BIGINT NOT NULL
    );
  `);
}

async function writeStateTransactional(client: PoolClient, state: any): Promise<void> {
  await client.query(
    `INSERT INTO app_settings (id, data, admin_claimed, updated_at)
     VALUES (1, $1::jsonb, $2, NOW())
     ON CONFLICT (id) DO UPDATE
     SET data = EXCLUDED.data, admin_claimed = EXCLUDED.admin_claimed, updated_at = NOW()`,
    [JSON.stringify(state.settings || {}), Boolean(state.adminClaimed)]
  );

  const users: any[] = Array.isArray(state.users) ? state.users : [];
  for (const u of users) {
    await client.query(
      `INSERT INTO users (id, username, email, role, password_hash, telegram_handle, telegram_chat_id, balance_usdt, collateral_usdt, active_exposure_usdt, reputation, is_banned)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
       ON CONFLICT (id) DO UPDATE SET
         username = EXCLUDED.username,
         email = EXCLUDED.email,
         role = EXCLUDED.role,
         password_hash = EXCLUDED.password_hash,
         telegram_handle = EXCLUDED.telegram_handle,
         telegram_chat_id = EXCLUDED.telegram_chat_id,
         balance_usdt = EXCLUDED.balance_usdt,
         collateral_usdt = EXCLUDED.collateral_usdt,
         active_exposure_usdt = EXCLUDED.active_exposure_usdt,
         reputation = EXCLUDED.reputation,
         is_banned = EXCLUDED.is_banned`,
      [
        u.id,
        u.username,
        u.email,
        u.role,
        u.passwordHash ?? null,
        u.telegramHandle ?? null,
        u.telegramChatId ?? null,
        Number(u.balanceUSDT || 0),
        Number(u.collateralUSDT || 0),
        Number(u.activeExposureUSDT || 0),
        JSON.stringify(u.reputation || {}),
        Boolean(u.isBanned),
      ]
    );
  }

  const products: any[] = Array.isArray(state.products) ? state.products : [];
  for (const p of products) {
    await client.query(
      `INSERT INTO products (id, title, category, description, price_usdt, drop_type, city, district, lat, lng, seller_id, seller_name, seller_rating, seller_trust_score, seller_collateral, prep_time_minutes, stock, image_url, encrypted_dead_drop, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         category = EXCLUDED.category,
         description = EXCLUDED.description,
         price_usdt = EXCLUDED.price_usdt,
         drop_type = EXCLUDED.drop_type,
         city = EXCLUDED.city,
         district = EXCLUDED.district,
         lat = EXCLUDED.lat,
         lng = EXCLUDED.lng,
         seller_rating = EXCLUDED.seller_rating,
         seller_trust_score = EXCLUDED.seller_trust_score,
         seller_collateral = EXCLUDED.seller_collateral,
         prep_time_minutes = EXCLUDED.prep_time_minutes,
         stock = EXCLUDED.stock,
         image_url = EXCLUDED.image_url,
         encrypted_dead_drop = EXCLUDED.encrypted_dead_drop`,
      [
        p.id,
        p.title,
        p.category,
        p.description,
        Number(p.priceUSDT || 0),
        p.dropType,
        p.city,
        p.district,
        p.lat ?? null,
        p.lng ?? null,
        p.sellerId,
        p.sellerName,
        Number(p.sellerRating ?? 5),
        Number(p.sellerTrustScore ?? 100),
        Number(p.sellerCollateral ?? 0),
        Number(p.prepTimeMinutes ?? 0),
        Number(p.stock ?? 0),
        p.imageUrl || '',
        p.encryptedDeadDrop ? JSON.stringify(p.encryptedDeadDrop) : null,
        p.createdAt || new Date().toISOString(),
      ]
    );
  }

  const orders: any[] = Array.isArray(state.orders) ? state.orders : [];
  for (const o of orders) {
    await client.query(
      `INSERT INTO orders (id, product_id, product_title, product_price_usdt, drop_type, city, district, target_lat, target_lng, buyer_id, buyer_name, seller_id, seller_name, escrow_status, platform_fee_usdt, seller_net_usdt, prep_deadline, drop_delivered_at, auto_confirm_deadline, encrypted_coordinates, buyer_notes, dispute_reason, dispute_opened_at, dispute_resolution_notes, dispute_winner, buyer_rating_given, buyer_feedback, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22,$23,$24,$25,$26,$27,$28)
       ON CONFLICT (id) DO UPDATE SET
         escrow_status = EXCLUDED.escrow_status,
         prep_deadline = EXCLUDED.prep_deadline,
         drop_delivered_at = EXCLUDED.drop_delivered_at,
         auto_confirm_deadline = EXCLUDED.auto_confirm_deadline,
         encrypted_coordinates = EXCLUDED.encrypted_coordinates,
         buyer_notes = EXCLUDED.buyer_notes,
         dispute_reason = EXCLUDED.dispute_reason,
         dispute_opened_at = EXCLUDED.dispute_opened_at,
         dispute_resolution_notes = EXCLUDED.dispute_resolution_notes,
         dispute_winner = EXCLUDED.dispute_winner,
         buyer_rating_given = EXCLUDED.buyer_rating_given,
         buyer_feedback = EXCLUDED.buyer_feedback`,
      [
        o.id,
        o.productId,
        o.productTitle,
        Number(o.productPriceUSDT || 0),
        o.dropType,
        o.city,
        o.district,
        o.targetLat ?? null,
        o.targetLng ?? null,
        o.buyerId,
        o.buyerName,
        o.sellerId,
        o.sellerName,
        o.escrowStatus,
        Number(o.platformFeeUSDT || 0),
        Number(o.sellerNetUSDT || 0),
        o.prepDeadline ?? null,
        o.dropDeliveredAt ?? null,
        o.autoConfirmDeadline ?? null,
        o.encryptedCoordinates ? JSON.stringify(o.encryptedCoordinates) : null,
        o.buyerNotes ?? null,
        o.disputeReason ?? null,
        o.disputeOpenedAt ?? null,
        o.disputeResolutionNotes ?? null,
        o.disputeWinner ?? null,
        o.buyerRatingGiven ?? null,
        o.buyerFeedback ?? null,
        o.createdAt || new Date().toISOString(),
      ]
    );
  }

  const deposits: any[] = Array.isArray(state.deposits) ? state.deposits : [];
  for (const d of deposits) {
    await client.query(
      `INSERT INTO deposits (id, buyer_id, buyer_name, financier_id, financier_name, amount_try, amount_usdt, commission_rate, fee_amount_try, bank_name, reference_code, status, encrypted_iban, iban_provided_at, receipt_note, receipt_file_name, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         encrypted_iban = EXCLUDED.encrypted_iban,
         iban_provided_at = EXCLUDED.iban_provided_at,
         receipt_note = EXCLUDED.receipt_note,
         receipt_file_name = EXCLUDED.receipt_file_name`,
      [
        d.id,
        d.buyerId,
        d.buyerName,
        d.financierId,
        d.financierName,
        Number(d.amountTRY || 0),
        Number(d.amountUSDT || 0),
        Number(d.commissionRate || 0),
        Number(d.feeAmountTRY || 0),
        d.bankName || '',
        d.referenceCode || '',
        d.status,
        d.encryptedIban ? JSON.stringify(d.encryptedIban) : null,
        d.ibanProvidedAt ?? null,
        d.receiptNote ?? null,
        d.receiptFileName ?? null,
        d.createdAt || new Date().toISOString(),
      ]
    );
  }

  const logs: any[] = Array.isArray(state.auditLogs) ? state.auditLogs.slice(0, 200) : [];
  for (const l of logs) {
    await client.query(
      `INSERT INTO audit_logs (id, timestamp, action, actor, details, type)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO NOTHING`,
      [l.id, l.timestamp || new Date().toISOString(), l.action, l.actor, l.details, l.type || 'system']
    );
  }

  const links: any[] = Array.isArray(state.telegramLinks) ? state.telegramLinks : [];
  await client.query('DELETE FROM telegram_links');
  for (const tl of links) {
    await client.query(
      `INSERT INTO telegram_links (code, user_id, expires_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (code) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at`,
      [tl.code, tl.userId, Number(tl.expiresAt)]
    );
  }
}

async function readStateFromPg(client: PoolClient): Promise<any | null> {
  const settingsRes = await client.query('SELECT data, admin_claimed FROM app_settings WHERE id = 1');
  if (settingsRes.rows.length === 0) return null;

  const usersRes = await client.query('SELECT * FROM users ORDER BY created_at ASC');
  const productsRes = await client.query('SELECT * FROM products ORDER BY created_at DESC');
  const ordersRes = await client.query('SELECT * FROM orders ORDER BY created_at DESC');
  const depositsRes = await client.query('SELECT * FROM deposits ORDER BY created_at DESC');
  const logsRes = await client.query('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 200');
  const linksRes = await client.query('SELECT * FROM telegram_links');

  return {
    settings: settingsRes.rows[0].data,
    adminClaimed: Boolean(settingsRes.rows[0].admin_claimed),
    users: usersRes.rows.map((r) => ({
      id: r.id,
      username: r.username,
      email: r.email,
      role: r.role,
      passwordHash: r.password_hash ?? undefined,
      telegramHandle: r.telegram_handle ?? undefined,
      telegramChatId: r.telegram_chat_id ?? undefined,
      balanceUSDT: Number(r.balance_usdt),
      collateralUSDT: Number(r.collateral_usdt),
      activeExposureUSDT: Number(r.active_exposure_usdt),
      reputation: r.reputation,
      isBanned: Boolean(r.is_banned),
    })),
    products: productsRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      description: r.description,
      priceUSDT: Number(r.price_usdt),
      dropType: r.drop_type,
      city: r.city,
      district: r.district,
      lat: r.lat !== null ? Number(r.lat) : undefined,
      lng: r.lng !== null ? Number(r.lng) : undefined,
      sellerId: r.seller_id,
      sellerName: r.seller_name,
      sellerRating: Number(r.seller_rating),
      sellerTrustScore: Number(r.seller_trust_score),
      sellerCollateral: Number(r.seller_collateral),
      prepTimeMinutes: Number(r.prep_time_minutes),
      stock: Number(r.stock),
      imageUrl: r.image_url,
      encryptedDeadDrop: r.encrypted_dead_drop ?? undefined,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    })),
    orders: ordersRes.rows.map((r) => ({
      id: r.id,
      productId: r.product_id,
      productTitle: r.product_title,
      productPriceUSDT: Number(r.product_price_usdt),
      dropType: r.drop_type,
      city: r.city,
      district: r.district,
      targetLat: r.target_lat !== null ? Number(r.target_lat) : undefined,
      targetLng: r.target_lng !== null ? Number(r.target_lng) : undefined,
      buyerId: r.buyer_id,
      buyerName: r.buyer_name,
      sellerId: r.seller_id,
      sellerName: r.seller_name,
      escrowStatus: r.escrow_status,
      platformFeeUSDT: Number(r.platform_fee_usdt),
      sellerNetUSDT: Number(r.seller_net_usdt),
      prepDeadline: r.prep_deadline ?? undefined,
      dropDeliveredAt: r.drop_delivered_at ?? undefined,
      autoConfirmDeadline: r.auto_confirm_deadline ?? undefined,
      encryptedCoordinates: r.encrypted_coordinates ?? undefined,
      buyerNotes: r.buyer_notes ?? undefined,
      disputeReason: r.dispute_reason ?? undefined,
      disputeOpenedAt: r.dispute_opened_at ?? undefined,
      disputeResolutionNotes: r.dispute_resolution_notes ?? undefined,
      disputeWinner: r.dispute_winner ?? undefined,
      buyerRatingGiven: r.buyer_rating_given !== null ? Number(r.buyer_rating_given) : undefined,
      buyerFeedback: r.buyer_feedback ?? undefined,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    })),
    deposits: depositsRes.rows.map((r) => ({
      id: r.id,
      buyerId: r.buyer_id,
      buyerName: r.buyer_name,
      financierId: r.financier_id,
      financierName: r.financier_name,
      amountTRY: Number(r.amount_try),
      amountUSDT: Number(r.amount_usdt),
      commissionRate: Number(r.commission_rate),
      feeAmountTRY: Number(r.fee_amount_try),
      bankName: r.bank_name,
      referenceCode: r.reference_code,
      status: r.status,
      encryptedIban: r.encrypted_iban ?? undefined,
      ibanProvidedAt: r.iban_provided_at ?? undefined,
      receiptNote: r.receipt_note ?? undefined,
      receiptFileName: r.receipt_file_name ?? undefined,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    })),
    auditLogs: logsRes.rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp instanceof Date ? r.timestamp.toISOString() : String(r.timestamp),
      action: r.action,
      actor: r.actor,
      details: r.details,
      type: r.type,
    })),
    telegramLinks: linksRes.rows.map((r) => ({
      code: r.code,
      userId: r.user_id,
      expiresAt: Number(r.expires_at),
    })),
  };
}

export async function initPostgres<T>(fallbackState: T): Promise<T> {
  if (!isPgConfigured()) {
    return fallbackState;
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await ensureSchema(client);
    const existing = await readStateFromPg(client);
    if (existing) {
      await client.query('COMMIT');
      pgReady = true;
      console.log('[blacknet.ge] PostgreSQL connected and state loaded.');
      return existing as T;
    }
    // Migrate existing file DB state into PostgreSQL automatically on first boot
    await writeStateTransactional(client, fallbackState);
    await client.query('COMMIT');
    pgReady = true;
    console.log('[blacknet.ge] PostgreSQL schema initialized and existing data migrated.');
    return fallbackState;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function queueSyncToPostgres(state: unknown): void {
  if (!pgReady || !isPgConfigured()) return;
  const snapshot = JSON.parse(JSON.stringify(state));
  writeQueue = writeQueue
    .then(async () => {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        await writeStateTransactional(client, snapshot);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[blacknet.ge] PostgreSQL sync failed:', err instanceof Error ? err.message : 'unknown');
      } finally {
        client.release();
      }
    })
    .catch(() => {});
}
