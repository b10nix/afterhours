import React, { useState, FormEvent } from 'react';
import { UserCheck } from 'lucide-react';
import { Button } from '../common/Button';
import { useAuthStore } from '../../stores/auth.store';
import { useUiStore } from '../../stores/ui.store';

const DEV_PERSONAS = [
  { name: 'Alice (Host)', username: 'AliceHost', role: 'admin' as const, desc: 'Primary room creator & test streamer' },
  { name: 'Bob (Listener)', username: 'BobListener', role: 'user' as const, desc: 'Realtime audio listener & chat user' },
  { name: 'Dave (Admin)', username: 'dave_admin', role: 'admin' as const, desc: 'Global administrator persona' },
];

export const DevLoginPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { loginWithDev, isLoading } = useAuthStore();
  const showToast = useUiStore((state) => state.showToast);
  const [customUsername, setCustomUsername] = useState('');

  const handleDevLogin = async (username: string, role: 'user' | 'admin' = 'user') => {
    try {
      await loginWithDev(username, role);
      showToast(`Signed in as ${username}`, 'success');
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Login failed', 'error');
    }
  };

  const handleCustomSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!customUsername.trim()) return;
    handleDevLogin(customUsername.trim(), 'user');
  };

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300">
        <strong>Development Environment Active:</strong> Choose a persona below to bypass Telegram Mini App validation and authenticate directly via <code className="font-mono">POST /api/auth/dev</code>.
      </div>

      <div className="space-y-2">
        <label className="text-xs font-semibold text-primary-secondary uppercase tracking-wider">
          Quick Personas
        </label>
        <div className="space-y-2">
          {DEV_PERSONAS.map((p) => (
            <button
              key={p.username}
              disabled={isLoading}
              onClick={() => handleDevLogin(p.username, p.role)}
              className="w-full flex items-center justify-between p-3 rounded-xl bg-midnight-950 hover:bg-midnight-800/80 border border-white/5 hover:border-white/15 transition-all text-left group"
            >
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-accent/20 flex items-center justify-center text-accent">
                  <UserCheck className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-medium text-white group-hover:text-accent transition-colors">
                    {p.name}
                  </div>
                  <div className="text-xs text-primary-muted">{p.desc}</div>
                </div>
              </div>
              <span className="text-xs font-mono text-primary-muted">@{p.username}</span>
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleCustomSubmit} className="pt-2 border-t border-white/5 space-y-2">
        <label htmlFor="custom-username" className="text-xs font-semibold text-primary-secondary uppercase tracking-wider block">
          Custom Dev Username
        </label>
        <div className="flex gap-2">
          <input
            id="custom-username"
            type="text"
            placeholder="e.g. charlie"
            value={customUsername}
            onChange={(e) => setCustomUsername(e.target.value)}
            className="flex-1 h-10 px-3 rounded-lg glass-input text-sm"
          />
          <Button type="submit" variant="secondary" size="md" isLoading={isLoading}>
            Sign In
          </Button>
        </div>
      </form>
    </div>
  );
};
