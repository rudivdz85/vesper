/// <reference types="vite/client" />

interface ImportMetaEnv { readonly VITE_VESPER_BASE?: string; readonly VITE_VESPER_TOKEN?: string }

interface Window {
  // Set by the Mac app before the page loads.
  VESPER?: { base: string; token: string };
  // Set by voice.ts; the Mac app calls it with each voice event.
  vesperVoice?: (event: unknown) => void;
  webkit?: { messageHandlers?: { vesper?: { postMessage(message: unknown): Promise<unknown> }; bubble?: { postMessage(message: unknown): void } } };
}
