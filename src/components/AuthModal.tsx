import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { Shield, Lock, Mail, User as UserIcon, X, AlertTriangle, CheckCircle2 } from 'lucide-react';

export const AuthModal: React.FC = () => {
  const {
    authModalOpen,
    authModalMode,
    closeAuthModal,
    login,
    register,
    setupAdmin,
    setActiveView,
  } = useApp();

  const [mode, setMode] = useState<'login' | 'register' | 'setup_admin'>('login');
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'customer' | 'seller' | 'financier'>('customer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<{ adminClaimed: boolean; envAdminConfigured: boolean } | null>(null);

  useEffect(() => {
    if (!authModalOpen) return;
    setMode(authModalMode);
    setError(null);
    setSuccessMsg(null);
    fetch('/api/auth/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setAuthStatus(data);
      })
      .catch(() => {});
  }, [authModalOpen, authModalMode]);

  if (!authModalOpen) return null;

  const canClaimAdmin = Boolean(authStatus && !authStatus.envAdminConfigured && !authStatus.adminClaimed);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccessMsg(null);

    try {
      if (mode === 'setup_admin') {
        const res = await setupAdmin(password);
        if (!res.success) {
          setError(res.message);
        } else {
          setSuccessMsg('Yönetici hesabı oluşturuldu ve oturum açıldı.');
          setPassword('');
          setActiveView('admin_panel');
          setTimeout(() => closeAuthModal(), 500);
        }
      } else if (mode === 'register') {
        const res = await register(username.trim(), email.trim(), password, role);
        if (!res.success) {
          setError(res.message);
        } else {
          setSuccessMsg('Hesabınız oluşturuldu.');
          setPassword('');
          setTimeout(() => closeAuthModal(), 400);
        }
      } else {
        const res = await login(identifier.trim(), password);
        if (!res.success) {
          setError(res.message);
        } else {
          setSuccessMsg('Giriş başarılı.');
          setPassword('');
          setTimeout(() => closeAuthModal(), 350);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-[#11151d] border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center text-white">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                {mode === 'login'
                  ? 'blacknet.ge Giriş'
                  : mode === 'register'
                  ? 'Yeni Hesap Oluştur'
                  : 'İlk Yönetici Şifresini Belirle'}
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Canlı sunucu kimlik doğrulama
              </p>
            </div>
          </div>
          <button
            onClick={closeAuthModal}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-6 pt-4 flex gap-2 text-xs">
          <button
            type="button"
            onClick={() => { setMode('login'); setError(null); }}
            className={`flex-1 py-2 rounded-lg font-semibold border transition-colors ${
              mode === 'login'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-zinc-50 dark:bg-[#171c26] text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700'
            }`}
          >
            Giriş Yap
          </button>
          <button
            type="button"
            onClick={() => { setMode('register'); setError(null); }}
            className={`flex-1 py-2 rounded-lg font-semibold border transition-colors ${
              mode === 'register'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-zinc-50 dark:bg-[#171c26] text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700'
            }`}
          >
            Kayıt Ol
          </button>
          {canClaimAdmin && (
            <button
              type="button"
              onClick={() => { setMode('setup_admin'); setError(null); }}
              className={`px-3 py-2 rounded-lg font-semibold border transition-colors ${
                mode === 'setup_admin'
                  ? 'bg-red-600 text-white border-red-600'
                  : 'bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 border-red-200 dark:border-red-900/60'
              }`}
            >
              Admin
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-3.5 text-xs">
          {mode === 'login' && (
            <div className="space-y-1">
              <label className="font-medium text-zinc-700 dark:text-zinc-300">Kullanıcı adı veya e-posta</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="ornek@blacknet.ge"
                  autoComplete="username"
                  className="w-full pl-9 pr-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#171c26] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          )}

          {mode === 'register' && (
            <>
              <div className="space-y-1">
                <label className="font-medium text-zinc-700 dark:text-zinc-300">Kullanıcı adı</label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={32}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="kullanici_adi"
                    autoComplete="username"
                    className="w-full pl-9 pr-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#171c26] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="font-medium text-zinc-700 dark:text-zinc-300">E-posta</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="sen@ornek.com"
                    autoComplete="email"
                    className="w-full pl-9 pr-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#171c26] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="font-medium text-zinc-700 dark:text-zinc-300">Hesap türü</label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as 'customer' | 'seller' | 'financier')}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#171c26] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="customer">Müşteri (Alıcı)</option>
                  <option value="seller">Satıcı (Teminatlı)</option>
                  <option value="financier">Finansçı (P2P IBAN)</option>
                </select>
              </div>
            </>
          )}

          {mode === 'setup_admin' && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-300 text-[11px] leading-relaxed">
              Sunucuda henüz yönetici şifresi tanımlanmamış. En az 10 karakterli güçlü bir şifre belirle; bu işlem tek seferliktir ve sunucuya kaydedilir.
            </div>
          )}

          <div className="space-y-1">
            <label className="font-medium text-zinc-700 dark:text-zinc-300">
              {mode === 'setup_admin' ? 'Yeni Yönetici Şifresi' : 'Şifre'}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
              <input
                type="password"
                required
                minLength={mode === 'setup_admin' ? 10 : mode === 'register' ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                className="w-full pl-9 pr-3 py-2 rounded-lg bg-zinc-50 dark:bg-[#171c26] border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold transition-colors"
          >
            {busy
              ? 'İşleniyor...'
              : mode === 'login'
              ? 'Giriş Yap'
              : mode === 'register'
              ? 'Hesabı Oluştur'
              : 'Yönetici Şifresini Kaydet'}
          </button>

          <p className="text-[10px] text-center text-zinc-400 dark:text-zinc-500">
            Oturum jetonu tarayıcı belleğinde tutulur; şifreler sunucuda özetlenerek saklanır.
          </p>
        </form>
      </div>
    </div>
  );
};
