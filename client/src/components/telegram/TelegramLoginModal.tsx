/**
 * Telegram Login / Standalone Desktop Browser Auth Modal
 * Worker 1 Owned: Shell & Design System
 */

import React, { useState, FC } from 'react';
import { Send, ExternalLink, QrCode, Terminal, Sparkles } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';

export interface TelegramLoginModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// Strictly require Vite development mode (`import.meta.env.DEV === true`)
// AND explicit development flag (`VITE_ENABLE_DEV_LOGIN === 'true'`).
// In production builds (`import.meta.env.DEV === false`), this is statically null
// and completely eliminated from the production bundle along with all dev strings.
const DevLoginPanel =
  import.meta.env.DEV && import.meta.env.VITE_ENABLE_DEV_LOGIN === 'true'
    ? React.lazy(() => import('./DevLoginPanel').then((m) => ({ default: m.DevLoginPanel })))
    : null;

export const TelegramLoginModal: FC<TelegramLoginModalProps> = ({ isOpen, onClose }) => {
  const [activeTab, setActiveTab] = useState<'telegram' | 'dev'>('telegram');

  const botUsername = import.meta.env.VITE_TELEGRAM_BOT_NAME || 'AfterhoursMusicBot';
  const telegramDeepLink = `https://t.me/${botUsername}/app`;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2">
          <Send className="w-5 h-5 text-accent" />
          <span>Connect to Afterhours</span>
        </div>
      }
      size="md"
    >
      {/* Dev Switcher Header Tab if in Development Mode */}
      {DevLoginPanel && (
        <div className="flex rounded-lg bg-midnight-950 p-1 mb-4 border border-white/5">
          <button
            onClick={() => setActiveTab('telegram')}
            className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${
              activeTab === 'telegram'
                ? 'bg-midnight-800 text-white shadow-sm'
                : 'text-primary-secondary hover:text-white'
            }`}
          >
            Telegram App
          </button>
          <button
            onClick={() => setActiveTab('dev')}
            className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'dev'
                ? 'bg-accent/20 text-accent border border-accent/30 shadow-sm font-semibold'
                : 'text-primary-secondary hover:text-white'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Dev Bypass</span>
          </button>
        </div>
      )}

      {DevLoginPanel && activeTab === 'dev' ? (
        <React.Suspense fallback={<div className="p-4 text-center text-xs text-primary-muted">Loading dev tools...</div>}>
          <DevLoginPanel onClose={onClose} />
        </React.Suspense>
      ) : (
        <div className="space-y-5 text-center">
          <p className="text-sm text-primary-secondary leading-relaxed">
            Afterhours is engineered primarily as a high-fidelity <strong>Telegram Mini App</strong>.
            Scan the QR code or click below to launch the Mini App directly in Telegram.
          </p>

          {/* QR Code Presentation Box */}
          <div className="inline-flex flex-col items-center justify-center p-5 rounded-2xl bg-midnight-950 border border-white/10 shadow-inner">
            <div className="w-44 h-44 rounded-xl bg-white p-3 flex flex-col items-center justify-center shadow-lg">
              {/* High-contrast QR representation */}
              <div className="w-full h-full flex flex-col items-center justify-center border-4 border-dashed border-gray-900 rounded-lg text-gray-900">
                <QrCode className="w-16 h-16 mb-2" />
                <span className="text-[11px] font-mono font-bold tracking-wider">SCAN IN TELEGRAM</span>
              </div>
            </div>
            <span className="mt-3 text-xs text-primary-muted font-mono">@{botUsername}</span>
          </div>

          <div className="pt-2">
            <a
              href={telegramDeepLink}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-block"
            >
              <Button
                variant="primary"
                size="lg"
                className="w-full"
                rightIcon={<ExternalLink className="w-4 h-4 ml-1" />}
              >
                Launch in Telegram
              </Button>
            </a>
          </div>

          <div className="p-3 rounded-lg bg-midnight-950/60 border border-white/5 text-xs text-primary-muted">
            <div className="flex items-center justify-center gap-1.5 mb-1 text-primary-secondary font-medium">
              <Sparkles className="w-3.5 h-3.5 text-accent" />
              <span>Desktop Browser Login Coming in M6</span>
            </div>
            Direct desktop sign-in via Telegram Login Widget & QR authentication will arrive in Milestone 6.
          </div>
        </div>
      )}
    </Modal>
  );
};

export default TelegramLoginModal;
