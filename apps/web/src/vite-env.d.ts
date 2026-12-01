/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Nome exibido da aplicação (branding configurável). */
  readonly VITE_APP_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
