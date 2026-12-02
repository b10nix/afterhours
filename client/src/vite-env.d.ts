/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_DEV_LOGIN?: string;
  readonly VITE_TELEGRAM_BOT_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
