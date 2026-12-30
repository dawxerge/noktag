import React, { useEffect, useState } from 'react';
import {
  Server,
  ShieldCheck,
  X,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Send,
  Search,
  LogOut,
  Terminal,
  Copy,
  Check,
} from 'lucide-react';

interface ServerHealth {
  ok: boolean;
  domain: string;
  appUrl: string;
  persistence: string;
  telegramConfigured: boolean;
  telegramWebhookSecretConfigured: boolean;
  encryptionConfigured: boolean;
  envAdminConfigured: boolean;
  adminClaimed: boolean;
  stats: {
    users: number;
    products: number;
    orders: number;
    deposits: number;
  };
  uptimeSeconds: number;
}

interface AuthedUser {
  id: string;
  username: string;
  email: string;
  role: string;
  balanceUSDT: number;
  telegramLinked: boolean;
}

interface ServerStatusModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ServerStatusModal: React.FC<ServerStatusModalProps> = ({ isOpen, onClose }) => {
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);

  // Session token kept strictly in React memory (never persisted in localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [serverUser, setServerUser] = useState<AuthedUser | null>(null);

  const [authMode, setAuthMode] = useState<'login' | 'register' | 'setup_admin'>('login');
  const [identifier, setIdentifier] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authMessage, setAuthMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Live TRC-20 verification
  const [txHash, setTxHash] = useState('');
  const [txResult, setTxResult] = useState<string | null>(null);
  const [verifyingTx, setVerifyingTx] = useState(false);

  // Telegram link & test
  const [tgNotice, setTgNotice] = useState<string | null>(null);
  const [tgLink, setTgLink] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const fetchHealth = async () => {
    setLoadingHealth(true);
    try {
      const resp = await fetch('/api/health');
      if (resp.ok) {
        const data = (await resp.json()) as ServerHealth;
        setHealth(data);
        if (!data.envAdminConfigured && !data.adminClaimed && !token) {
          setAuthMode('setup_admin');
        }
      } else {
        setHealth(null);
      }
    } catch {
      setHealth(null);
    } finally {
      setLoadingHealth(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void fetchHealth();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setAuthMessage(null);
    try {
      let url = '/api/auth/login';
      let body: Record<string, string> = { identifier, password };
      if (authMode === 'register') {
        url = '/api/auth/register';
        body = { username, email, password, role: 'customer' };
      } else if (authMode === 'setup_admin') {
        url = '/api/auth/setup-admin';
        body = { password };
      }
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setAuthMessage({ ok: false, text: data.error || 'İşlem başarısız.' });
      } else {
        setToken(data.token);
        setServerUser(data.user);
        setPassword('');
        setAuthMessage({ ok: true, text: `Bağlandı: ${data.user.username} (${data.user.role})` });
        void fetchHealth();
      }
    } catch {
      setAuthMessage({ ok: false, text: 'Sunucuya ulaşılamadı.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyTx = async () => {
    if (!token) {
      setTxResult('Önce yukarıdan sunucu hesabınıza giriş yapın.');
      return;
    }
    setVerifyingTx(true);
    setTxResult(null);
    try {
      const resp = await fetch('/api/crypto/verify-tx', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ txHash }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setTxResult(`Hata: ${data.error || 'Doğrulanamadı.'}`);
      } else {
        setTxResult(
          data.found
            ? `Blok #${data.blockNumber} — Durum: ${data.result}`
            : 'İşlem TronGrid ağında bulunamadı.'
        );
      }
    } catch {
      setTxResult('Ağ doğrulama isteği başarısız.');
    } finally {
      setVerifyingTx(false);
    }
  };

  const handleCreateTelegramLink = async () => {
    if (!token) return;
    setTgNotice(null);
    try {
      const resp = await fetch('/api/telegram/link', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await resp.json();
      if (resp.ok) {
        setTgLink(data.deepLink);
        setTgNotice(
          data.telegramConfigured
            ? `Bağlantı kodu oluşturuldu: ${data.code}`
            : `Kod: ${data.code} (Canlı mesaj için .env içine TELEGRAM_BOT_TOKEN ekleyin)`
        );
      } else {
        setTgNotice(data.error || 'Kod oluşturulamadı.');
      }
    } catch {
      setTgNotice('Telegram bağlantı isteği başarısız.');
    }
  };

  const handleTestTelegram = async () => {
    if (!token) return;
    setTgNotice(null);
    try {
      const resp = await fetch('/api/telegram/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await resp.json();
      setTgNotice(data.ok ? 'Test mesajı Telegram hesabınıza gönderildi.' : data.error || 'Gönderilemedi.');
    } catch {
      setTgNotice('İstek başarısız.');
    }
  };

  const deployCmd = 'sudo ./deploy-ubuntu.sh admin@blacknet.ge';

  const copyDeployCmd = () => {
    navigator.clipboard.writeText(deployCmd).catch(() => {});
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#11141c] border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl text-zinc-900 dark:text-zinc-100">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 sticky top-0 bg-white dark:bg-[#11141c] z-10">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center">
              <Server className="w-4 h-4 text-emerald-500" />
            </div>
            <div>
              <h2 className="font-bold text-sm">blacknet.ge Canlı Sunucu & Kurulum Merkezi</h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono">
                Hedef: 89.168.113.10 (Ubuntu) • Express + AES-256-GCM + Docker
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 text-xs">
          {/* Live Health Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
              <div className="text-[10px] text-zinc-400 font-mono">API SUNUCUSU</div>
              <div className="mt-1 font-bold flex items-center gap-1.5">
                {loadingHealth ? (
                  <span className="text-zinc-400">Kontrol...</span>
                ) : health?.ok ? (
                  <span className="text-emerald-500 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Çevrimiçi
                  </span>
                ) : (
                  <span className="text-rose-500 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" /> Kapalı
                  </span>
                )}
              </div>
            </div>

            <div className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
              <div className="text-[10px] text-zinc-400 font-mono">ZULA ŞİFRELEME</div>
              <div className="mt-1 font-bold">
                {health?.encryptionConfigured ? (
                  <span className="text-emerald-500">AES-256 Hazır</span>
                ) : (
                  <span className="text-amber-500">Geçici Anahtar</span>
                )}
              </div>
            </div>

            <div className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
              <div className="text-[10px] text-zinc-400 font-mono">TELEGRAM BOT</div>
              <div className="mt-1 font-bold">
                {health?.telegramConfigured ? (
                  <span className="text-emerald-500">Bağlı</span>
                ) : (
                  <span className="text-amber-500">.env Bekliyor</span>
                )}
              </div>
            </div>

            <div className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
              <div className="text-[10px] text-zinc-400 font-mono">KAYITLI VERİ</div>
              <div className="mt-1 font-bold font-mono text-zinc-800 dark:text-zinc-200">
                {health ? `${health.stats.users}U / ${health.stats.orders}S` : '—'}
              </div>
            </div>
          </div>

          {/* Real Auth Section */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-3 bg-zinc-50/60 dark:bg-zinc-900/40">
            <div className="flex items-center justify-between">
              <div className="font-bold flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-emerald-500" />
                <span>Gerçek Sunucu Oturumu (scrypt + Bearer Token)</span>
              </div>
              {serverUser && (
                <button
                  onClick={() => {
                    setToken(null);
                    setServerUser(null);
                    setAuthMessage(null);
                  }}
                  className="text-[11px] text-zinc-500 hover:text-rose-500 flex items-center gap-1"
                >
                  <LogOut className="w-3 h-3" /> Çıkış
                </button>
              )}
            </div>

            {serverUser ? (
              <div className="space-y-3">
                <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between">
                  <div>
                    <div className="font-bold text-emerald-600 dark:text-emerald-400">
                      {serverUser.username} ({serverUser.role.toUpperCase()})
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono">
                      {serverUser.email} • Bakiye: {serverUser.balanceUSDT} USDT
                    </div>
                  </div>
                  <ShieldCheck className="w-5 h-5 text-emerald-500" />
                </div>

                {/* Telegram Account Linking */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={handleCreateTelegramLink}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-medium flex items-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" /> Telegram Eşleştir
                  </button>
                  <button
                    onClick={handleTestTelegram}
                    className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 font-medium"
                  >
                    Test Mesajı Gönder
                  </button>
                  {tgLink && (
                    <a
                      href={tgLink}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-500 underline font-mono text-[11px]"
                    >
                      Bot Linkini Aç
                    </a>
                  )}
                </div>
                {tgNotice && <div className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300">{tgNotice}</div>}

                {/* Live TRC-20 Verification */}
                <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                  <div className="font-semibold text-[11px] text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
                    <Search className="w-3.5 h-3.5 text-emerald-500" />
                    Canlı TronGrid TRC-20 İşlem Doğrulama
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={txHash}
                      onChange={(e) => setTxHash(e.target.value)}
                      placeholder="64 karakterlik TRC-20 txHash..."
                      className="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 font-mono text-[11px]"
                    />
                    <button
                      onClick={handleVerifyTx}
                      disabled={verifyingTx}
                      className="px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-emerald-600 text-white font-semibold disabled:opacity-50"
                    >
                      {verifyingTx ? '...' : 'Doğrula'}
                    </button>
                  </div>
                  {txResult && <div className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">{txResult}</div>}
                </div>
              </div>
            ) : (
              <form onSubmit={handleAuthSubmit} className="space-y-2.5">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAuthMode('login')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium ${
                      authMode === 'login' ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900' : 'text-zinc-500'
                    }`}
                  >
                    Giriş Yap
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthMode('register')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium ${
                      authMode === 'register' ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900' : 'text-zinc-500'
                    }`}
                  >
                    Kayıt Ol
                  </button>
                  {health && !health.envAdminConfigured && !health.adminClaimed && (
                    <button
                      type="button"
                      onClick={() => setAuthMode('setup_admin')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium ${
                        authMode === 'setup_admin'
                          ? 'bg-amber-500 text-zinc-950 font-bold'
                          : 'text-amber-500'
                      }`}
                    >
                      İlk Admin Şifresi Belirle
                    </button>
                  )}
                </div>

                {authMode === 'setup_admin' && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400">
                    İlk kurulum modu: `ADMIN_PASSCODE` henüz .env dosyasında tanımlı olmadığı için yönetici şifrenizi bir kez burada kilitleyebilirsiniz (min 10 karakter).
                  </p>
                )}

                {authMode === 'register' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Kullanıcı adı"
                      className="px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700"
                    />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="E-posta"
                      className="px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700"
                    />
                  </div>
                )}

                {authMode === 'login' && (
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Kullanıcı adı veya e-posta"
                    className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700"
                  />
                )}

                <div className="flex gap-2">
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={authMode === 'setup_admin' ? 'Yeni admin şifresi (min 10 karakter)' : 'Şifre'}
                    className="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50"
                  >
                    {submitting ? '...' : authMode === 'login' ? 'Giriş' : authMode === 'register' ? 'Kaydol' : 'Kilitle'}
                  </button>
                </div>

                {authMessage && (
                  <div className={`text-[11px] font-medium ${authMessage.ok ? 'text-emerald-500' : 'text-rose-500'}`}>
                    {authMessage.text}
                  </div>
                )}
              </form>
            )}
          </div>

          {/* Ubuntu Deployment Quick Commands */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-2.5">
            <div className="font-bold flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-emerald-500" />
              <span>Ubuntu Sunucu Kurulumu (89.168.113.10 → blacknet.ge)</span>
            </div>
            <div className="text-[11px] text-zinc-600 dark:text-zinc-400 space-y-1">
              <div>1. DNS panelinden <strong>A kaydı</strong> ekle: <code className="font-mono text-emerald-500">@</code> ve <code className="font-mono text-emerald-500">www</code> → <code className="font-mono">89.168.113.10</code></div>
              <div>2. Proje dosyalarını sunucuya yükleyip klasörde tek komutu çalıştır:</div>
            </div>
            <div className="flex items-center justify-between gap-2 bg-zinc-950 text-emerald-400 font-mono text-[11px] px-3 py-2 rounded-lg border border-zinc-800">
              <code className="truncate">{deployCmd}</code>
              <button
                onClick={copyDeployCmd}
                className="text-zinc-400 hover:text-white flex-shrink-0 flex items-center gap-1"
                title="Komutu kopyala"
              >
                {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
            <p className="text-[10px] text-zinc-500">
              Güvenlik için SSH şifrenizi veya özel anahtarınızı kimseyle paylaşmayın. Hazırlanan <code className="font-mono">Dockerfile</code>, <code className="font-mono">docker-compose.yml</code>, <code className="font-mono">nginx/blacknet.ge.conf</code> ve <code className="font-mono">deploy-ubuntu.sh</code> dosyalarıyla SSL ve servis kurulumu otomatik yapılır.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
