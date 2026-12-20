import { messageOf, request } from "./api";

// The Mac app listens on this handler; in a plain browser it is absent and the core's routes stand in.
const native = () => window.webkit?.messageHandlers?.vesper;

// The Mac replies with nothing on success; a failure rejects with an Error holding its sentence
// (WebKit's createError), or a DOMException that may have no message when the handler is gone.
async function ask(handler: NonNullable<ReturnType<typeof native>>, message: object): Promise<void> {
  try {
    await handler.postMessage(message);
  } catch (e) {
    const text = (e as { message?: unknown } | null)?.message;
    throw new Error(typeof text === "string" && text ? text : messageOf(undefined));
  }
}

const askMac = async (message: object) => {
  const handler = native();
  if (!handler) throw new Error(messageOf(undefined)); // a plain browser has no microphone to offer
  await ask(handler, message);
};

// A secret value goes only into the message or the request body: never a log line or an error.
export const bridge = {
  async saveSecret(key: string, value: string): Promise<void> {
    const handler = native();
    if (handler) await ask(handler, { type: "saveSecret", key, value });
    else await request("PUT", `/api/secrets/${encodeURIComponent(key)}`, { value });
  },
  async deleteSecret(key: string): Promise<void> {
    const handler = native();
    if (handler) await ask(handler, { type: "deleteSecret", key });
    else await request("DELETE", `/api/secrets/${encodeURIComponent(key)}`);
  },
  openExternal(url: string): void {
    const handler = native();
    if (handler) handler.postMessage({ type: "openExternal", url });
    else window.open(url, "_blank", "noopener");
  },
  closePanel(): void {
    native()?.postMessage({ type: "closePanel" });
  },
  // The answer is already on screen, so a refusal has nothing to show: it is dropped.
  speak(text: string): void {
    native()?.postMessage({ type: "speak", text }).catch(() => {});
  },
  // Registering a voice: the Mac records, makes the print and keeps it. Only a sentence ever comes back, never audio or a print.
  async recordVoiceSample(index: number): Promise<void> { await askMac({ type: "recordVoiceSample", index }); },
  async saveVoice(): Promise<void> { await askMac({ type: "saveVoice" }); },
  async removeVoice(): Promise<void> { await askMac({ type: "removeVoice" }); },
  // `problem` is the one sentence that says why she cannot listen for the phrase, or null.
  async voiceStatus(): Promise<{ registered: boolean; problem: string | null }> {
    const none = { registered: false, problem: null };
    const handler = native();
    if (!handler) return none;
    try {
      const s = (await handler.postMessage({ type: "voiceStatus" })) as { registered?: unknown; problem?: unknown } | null;
      return typeof s?.registered === "boolean" && (s.problem === null || typeof s.problem === "string") ? { registered: s.registered, problem: s.problem } : none;
    } catch {
      return none;
    }
  },
  async voices(): Promise<{ id: string; name: string }[]> {
    const handler = native();
    if (!handler) return [];
    try {
      const list = await handler.postMessage({ type: "voices" });
      const ok = Array.isArray(list) && list.every((v) => typeof v?.id === "string" && typeof v?.name === "string");
      return ok ? (list as { id: string; name: string }[]) : [];
    } catch {
      return [];
    }
  },
};
