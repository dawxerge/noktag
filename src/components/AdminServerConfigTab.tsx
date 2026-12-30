import React, { useEffect, useState } from 'react';
import {
  Server,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Lock,
  LogOut,
  Send,
  Download,
  Copy,
  Check,
  Terminal,
  RefreshCw,
  Save,
} from 'lucide-react';
import { useApp } from '../context/AppContext';

interface AdminServerSettings {
  platformName: string;
  domain: string;
  platformFeePercent: number;
  autoConfirmHours: number;
  minSellerCollateralUSDT: number;
  minFinancierCollateralUSDT: number;
  liveDropMaxPrepTimeHours: number;
  telegramBotUsername: string;
  emergencyMaintenance?: boolean;
}

interface SecretStatusMap {
  TELEGRAM_BOT_TOKEN: boolean;
  TELEGRAM_WEBHOOK_SECRET: boolean;
  DROP_ENCRYPTION_KEY: boolean;
  ADMIN_PASSCODE: boolean;
  TRONGRID_API_KEY: boolean;
}

const SECRET_META: { key: keyof SecretStatusMap; label: string; hint: string }[] = [
  { key: 'DROP_ENCRYPTION_KEY', label: 'Zula Şifreleme Anahtarı', hint: 'setup-env.sh otomatik üretir' },
  { key: 'ADMIN_PASSCODE', label: 'Yönetici Giriş Kodu', hint: 'Web panelinde şifre belirleyebilir veya .env ile ezebilirsin' },
  { key: 'TELEGRAM_BOT_TOKEN', label: 'Telegram Bot Token', hint: '@BotFather üzerinden alınır' },
  { key: 'TELEGRAM_WEBHOOK_SECRET', label: 'Telegram Webhook Sırrı', hint: 'setup-env.sh otomatik üretir' },
  { key: 'TRONGRID_API_KEY', label: 'TronGrid API Anahtarı', hint: 'İsteğe bağlı (yüksek TRC-20 limiti için)' },
];

export const AdminServerConfigTab: React.FC = () => {
  const { authToken: ctxToken, currentUser: ctxUser, setAuthSession, refreshServerData } = useApp();
  // Token kept strictly in React memory (never persisted in localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [adminUser, setAdminUser] = useState<{ username: string; email: string; role: string } | null>(null);
  const [authStatus, setAuthStatus] = useState<{ adminClaimed: boolean; envAdminConfigured: boolean } | null>(null);
  const [identifier, setIdentifier] = useState('admin@blacknet.ge');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [form, setForm] = useState<AdminServerSettings>({
    platformName: 'blacknet.ge',
    domain: 'blacknet.ge',
    platformFeePercent: 3,
    autoConfirmHours: 24,
    minSellerCollateralUSDT: 200,
    minFinancierCollateralUSDT: 500,
    liveDropMaxPrepTimeHours: 6,
    telegramBotUsername: '@BlacknetEscrowBot',
    emergencyMaintenance: false,
  });
  const [secretStatus, setSecretStatus] = useState<SecretStatusMap | null>(null);
  const [serverMeta, setServerMeta] = useState<{ appUrl: string; nodeVersion: string; uptimeSeconds: number } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedWizard, setCopiedWizard] = useState(false);

  const wizardCmd = 'chmod +x setup-env.sh && sudo ./setup-env.sh';

  useEffect(() => {
    fetch('/api/auth/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setAuthStatus(d);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (ctxToken && ctxUser.role === 'admin' && !token) {
      setToken(ctxToken);
      setAdminUser({ username: ctxUser.username, email: 'admin@blacknet.ge', role: ctxUser.role });
      void loadSettings(ctxToken);
    }
  }, [ctxToken, ctxUser.role]);

  const loadSettings = async (activeToken: string) => {
    setNotice(null);
    try {
      const resp = await fetch('/api/admin/settings', {
        headers: { Authorization: `Bearer ${activeToken}` },
      });
      const data = await resp.json();
      if (!resp.ok) {
        setNotice({ ok: false, text: data.error || 'Ayarlar yüklenemedi.' });
        return;
      }
      setForm({
        ...data.settings,
        emergencyMaintenance: Boolean(data.settings.emergencyMaintenance),
      });
      setSecretStatus(data.secretStatus);
      setServerMeta({
        appUrl: data.appUrl,
        nodeVersion: data.nodeVersion,
        uptimeSeconds: data.uptimeSeconds,
      });
    } catch {
      setNotice({ ok: false, text: 'Sunucuya bağlanılamadı.' });
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    const isSetupMode = Boolean(authStatus && !authStatus.envAdminConfigured && !authStatus.adminClaimed);
    try {
      const resp = await fetch(isSetupMode ? '/api/auth/setup-admin' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isSetupMode ? { password } : { identifier, password }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setAuthError(data.error || 'Giriş başarısız.');
      } else if (data.user?.role !== 'admin') {
        setAuthError('Bu sayfa yalnızca yönetici hesabı içindir.');
      } else {
        setToken(data.token);
        setAdminUser(data.user);
        setPassword('');
        setAuthStatus((prev) => (prev ? { ...prev, adminClaimed: true } : prev));
        await setAuthSession(data.token, data.user);
        await loadSettings(data.token);
      }
    } catch {
      setAuthError('Sunucuya ulaşılamadı.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSaving(true);
    setNotice(null);
    try {
      const resp = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(form),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setNotice({ ok: false, text: data.error || 'Kaydedilemedi.' });
      } else {
        setForm({ ...data.settings, emergencyMaintenance: Boolean(data.settings.emergencyMaintenance) });
        await refreshServerData(token);
        setNotice({ ok: true, text: 'Ayarlar sunucu veritabanına kalıcı olarak kaydedildi.' });
      }
    } catch {
      setNotice({ ok: false, text: 'Sunucu hatası oluştu.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRegisterWebhook = async () => {
    if (!token) return;
    setNotice(null);
    try {
      const resp = await fetch('/api/admin/telegram/register-webhook', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await resp.json();
      setNotice({
        ok: resp.ok && data.ok,
        text: data.ok ? `Webhook kaydedildi: ${data.webhookUrl}` : data.error || 'Webhook kaydedilemedi.',
      });
    } catch {
      setNotice({ ok: false, text: 'Webhook isteği başarısız.' });
    }
  };

  const handleDownloadBackup = async () => {
    if (!token) return;
    try {
      const resp = await fetch('/api/admin/backup', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) {
        setNotice({ ok: false, text: 'Yedek alınamadı.' });
        return;
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `blacknet-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({ ok: true, text: 'Yedek dosyası indirildi.' });
    } catch {
      setNotice({ ok: false, text: 'Yedek indirme başarısız.' });
    }
  };

  const isSetupMode = Boolean(authStatus && !authStatus.envAdminConfigured && !authStatus.adminClaimed);

  if (!token || !adminUser) {
    return (
      <div className="bg-white dark:bg-[#141720] border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 max-w-lg space-y-4 text-xs">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
              {isSetupMode ? 'İlk Yönetici Şifresini Belirle' : 'Sunucu Yönetim Girişi'}
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {isSetupMode
                ? 'Ayarları web panelinden yönetmek için bir kez yönetici şifrenizi kilitleyin.'
                : 'Canlı sunucu ayarlarını ve durum ekranını açmak için yönetici şifrenizle giriş yapın.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleAuth} className="space-y-3">
          {!isSetupMode && (
            <div className="space-y-1">
              <label className="text-zinc-600 dark:text-zinc-300 font-medium">Yönetici E-posta / Kullanıcı Adı</label>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              />
            </div>
          )}
          <div className="space-y-1">
            <label className="text-zinc-600 dark:text-zinc-300 font-medium">
              {isSetupMode ? 'Yeni Yönetici Şifresi (min 10 karakter)' : 'Yönetici Şifresi'}
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
            />
          </div>
          {authError && <div className="text-rose-500 font-medium">{authError}</div>}
          <button
            type="submit"
            disabled={authBusy}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50"
          >
            {authBusy ? 'Doğrulanıyor...' : isSetupMode ? 'Şifreyi Kilitle ve Aç' : 'Panele Gir'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-xs">
      {/* Top Status Strip */}
      <div className="bg-white dark:bg-[#141720] border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Server className="w-5 h-5 text-emerald-500" />
          <div>
            <div className="font-bold text-zinc-900 dark:text-zinc-100">
              {form.domain} • Canlı Yönetim Oturumu ({adminUser.username})
            </div>
            <div className="text-[11px] text-zinc-500 font-mono">
              {serverMeta ? `${serverMeta.appUrl} • Node ${serverMeta.nodeVersion} • Çalışma: ${serverMeta.uptimeSeconds}s` : 'Bağlandı'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => token && loadSettings(token)}
            className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Yenile
          </button>
          <button
            onClick={handleDownloadBackup}
            className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" /> Yedek (.json)
          </button>
          <button
            onClick={() => {
              setToken(null);
              setAdminUser(null);
            }}
            className="px-3 py-1.5 rounded-lg text-rose-500 border border-rose-500/30 hover:bg-rose-500/10 flex items-center gap-1"
          >
            <LogOut className="w-3.5 h-3.5" /> Çıkış
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-xl border flex items-center gap-2 ${
            notice.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          <span>{notice.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Editable Non-Secret Settings Form */}
        <form
          onSubmit={handleSave}
          className="lg:col-span-7 bg-white dark:bg-[#141720] border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4"
        >
          <div>
            <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              Platform & Sunucu Değişkenleri (Veritabanına Kaydedilir)
            </h3>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              Dosya düzenlemeden buradan değiştirip kaydedebilirsin; değişiklikler anında aktif olur.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Platform Adı</span>
              <input
                type="text"
                value={form.platformName}
                onChange={(e) => setForm({ ...form, platformName: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Domain</span>
              <input
                type="text"
                value={form.domain}
                onChange={(e) => setForm({ ...form, domain: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Komisyon Oranı (%)</span>
              <input
                type="number"
                step="0.1"
                min="0"
                max="25"
                value={form.platformFeePercent}
                onChange={(e) => setForm({ ...form, platformFeePercent: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Otomatik Onay (Saat)</span>
              <input
                type="number"
                min="1"
                max="168"
                value={form.autoConfirmHours}
                onChange={(e) => setForm({ ...form, autoConfirmHours: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Min Satıcı Teminatı (USDT)</span>
              <input
                type="number"
                min="0"
                step="50"
                value={form.minSellerCollateralUSDT}
                onChange={(e) => setForm({ ...form, minSellerCollateralUSDT: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Min Finansçı Teminatı (USDT)</span>
              <input
                type="number"
                min="0"
                step="50"
                value={form.minFinancierCollateralUSDT}
                onChange={(e) => setForm({ ...form, minFinancierCollateralUSDT: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Max Live Drop Süresi (Saat)</span>
              <input
                type="number"
                min="1"
                max="48"
                value={form.liveDropMaxPrepTimeHours}
                onChange={(e) => setForm({ ...form, liveDropMaxPrepTimeHours: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium">Telegram Bot Kullanıcı Adı</span>
              <input
                type="text"
                value={form.telegramBotUsername}
                onChange={(e) => setForm({ ...form, telegramBotUsername: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700 font-mono"
              />
            </label>
          </div>

          <label className="flex items-center gap-2.5 p-3 rounded-xl bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-700 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(form.emergencyMaintenance)}
              onChange={(e) => setForm({ ...form, emergencyMaintenance: e.target.checked })}
              className="w-4 h-4 accent-amber-500"
            />
            <div>
              <div className="font-semibold text-zinc-900 dark:text-zinc-100">Acil Bakım Modu</div>
              <div className="text-[11px] text-zinc-500">Yeni işlemleri durdurmak istediğinizde işaretleyin.</div>
            </div>
          </label>

          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Kaydediliyor...' : 'Ayarları Sunucuya Kaydet'}
          </button>
        </form>

        {/* Secret Readiness Status & Interactive .env Wizard */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white dark:bg-[#141720] border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
              <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Gizli Anahtar Durumu</h3>
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              API anahtarları güvenlik nedeniyle tarayıcıdan girilmez ve gösterilmez. Aşağıda yalnızca sunucuda tanımlı olup olmadıklarını görebilirsin.
            </p>
            <div className="space-y-2">
              {SECRET_META.map((item) => {
                const ok = Boolean(secretStatus?.[item.key]);
                return (
                  <div
                    key={item.key}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-zinc-50 dark:bg-[#1a1e2a] border border-zinc-200 dark:border-zinc-800"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] font-bold text-zinc-800 dark:text-zinc-200 truncate">
                        {item.key}
                      </div>
                      <div className="text-[10px] text-zinc-500">{item.hint}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold flex-shrink-0 ${
                        ok
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                      }`}
                    >
                      {ok ? 'Tanımlı' : 'Eksik'}
                    </span>
                  </div>
                );
              })}
            </div>
            <button
              onClick={handleRegisterWebhook}
              className="w-full px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center justify-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" /> Telegram Webhook'u Tek Tıkla Kaydet
            </button>
          </div>

          <div className="bg-white dark:bg-[#141720] border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-2.5">
            <div className="font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
              <Terminal className="w-4 h-4 text-emerald-500" />
              Soru-Cevaplı Kurulum Sihirbazı (Ubuntu)
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Değişken isimlerini ezberlemene gerek yok. Sunucunda şu tek komutu çalıştırınca sana sırayla sorar, rastgele güvenlik anahtarlarını kendi üretir ve `.env` dosyasını kaydeder:
            </p>
            <div className="flex items-center justify-between gap-2 bg-zinc-950 text-emerald-400 font-mono text-[11px] px-3 py-2 rounded-lg border border-zinc-800">
              <code className="truncate">{wizardCmd}</code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(wizardCmd).catch(() => {});
                  setCopiedWizard(true);
                  setTimeout(() => setCopiedWizard(false), 1800);
                }}
                className="text-zinc-400 hover:text-white flex-shrink-0"
                title="Komutu kopyala"
              >
                {copiedWizard ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
