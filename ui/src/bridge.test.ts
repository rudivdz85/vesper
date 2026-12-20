import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { bridge } from "./bridge";

const fetchMock = vi.fn();
const post = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  window.VESPER = undefined;
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  post.mockReset();
  delete window.webkit;
});

const withNative = () => { window.webkit = { messageHandlers: { vesper: { postMessage: post } } }; };

test("with the native handler, each method posts one message", async () => {
  withNative();
  await bridge.saveSecret("anthropic", "s3cret");
  await bridge.deleteSecret("anthropic");
  bridge.openExternal("https://example.test/x");
  bridge.closePanel();
  expect(post.mock.calls).toEqual([
    [{ type: "saveSecret", key: "anthropic", value: "s3cret" }],
    [{ type: "deleteSecret", key: "anthropic" }],
    [{ type: "openExternal", url: "https://example.test/x" }],
    [{ type: "closePanel" }],
  ]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("without it, saveSecret and deleteSecret use the secrets route", async () => {
  await bridge.saveSecret("anthropic", "s3cret");
  await bridge.deleteSecret("anthropic");
  const [put, del] = fetchMock.mock.calls;
  expect(put[0]).toBe("/api/secrets/anthropic");
  expect(put[1].method).toBe("PUT");
  expect(JSON.parse(put[1].body)).toEqual({ value: "s3cret" });
  expect(del[0]).toBe("/api/secrets/anthropic");
  expect(del[1].method).toBe("DELETE");
});

test("a failed save never puts the secret in the error", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "That request is not valid." }), { status: 400 }));
  const error = await bridge.saveSecret("anthropic", "s3cret").catch((e: Error) => e);
  expect((error as Error).message).toBe("That request is not valid.");
  expect((error as Error).message).not.toContain("s3cret");
});

test("with the native handler, saving and removing wait for the Mac's answer", async () => {
  let answer!: () => void;
  post.mockReturnValue(new Promise<void>((r) => { answer = r; }));
  withNative();
  let done = false;
  const saving = bridge.saveSecret("anthropic", "s3cret").then(() => { done = true; });
  await Promise.resolve();
  expect(done).toBe(false);
  answer();
  await saving;
  expect(done).toBe(true);
});

test("the Mac's refusal is thrown as its sentence, never with the secret", async () => {
  withNative();
  post.mockRejectedValueOnce(new Error("The Keychain refused this. It works until Vesper restarts, then the old value returns."));
  const saved = await bridge.saveSecret("anthropic", "s3cret").catch((e: unknown) => e);
  expect(saved).toBeInstanceOf(Error);
  expect((saved as Error).message).toBe("The Keychain refused this. It works until Vesper restarts, then the old value returns.");
  expect((saved as Error).message).not.toContain("s3cret");

  // WebKit may reject with a DOMException rather than an Error: its message is still the sentence.
  post.mockRejectedValueOnce({ name: "UnknownError", message: "I could not remove this from the Keychain. Nothing was changed." });
  const removed = await bridge.deleteSecret("mail:m1").catch((e: unknown) => e);
  expect(removed).toBeInstanceOf(Error);
  expect((removed as Error).message).toBe("I could not remove this from the Keychain. Nothing was changed.");
});

test("a rejection with no sentence becomes the plain fallback", async () => {
  withNative();
  post.mockRejectedValueOnce(new DOMException("", "InvalidAccessError")); // what WebKit gives when the handler is gone
  const error = await bridge.saveSecret("anthropic", "s3cret").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe("Something went wrong. Try again.");
});

test("without the handler, openExternal opens a new window and closePanel does nothing", () => {
  const open = vi.fn();
  vi.stubGlobal("open", open);
  bridge.openExternal("https://example.test/x");
  bridge.closePanel();
  expect(open).toHaveBeenCalledWith("https://example.test/x", "_blank", "noopener");
  expect(fetchMock).not.toHaveBeenCalled();
});

test("speak posts the text, and does nothing without the handler", () => {
  bridge.speak("Nothing to say.");
  expect(post).not.toHaveBeenCalled();
  withNative();
  post.mockResolvedValue(undefined);
  bridge.speak("Yes. R4,500 on Thu 11 Dec.");
  expect(post).toHaveBeenCalledWith({ type: "speak", text: "Yes. R4,500 on Thu 11 Dec." });
});

test("a refused speak is caught, not left as an unhandled rejection", () => {
  withNative();
  const caught = vi.fn();
  post.mockReturnValue({ catch: caught }); // a mock's own promise is already watched by vitest, so it cannot show this
  bridge.speak("Hello.");
  expect(caught).toHaveBeenCalledTimes(1);
});

test("voices is [] without the handler and on any failure, and the list when the Mac sends one", async () => {
  expect(await bridge.voices()).toEqual([]);
  withNative();
  post.mockResolvedValueOnce([{ id: "v1", name: "Example Voice" }]);
  expect(await bridge.voices()).toEqual([{ id: "v1", name: "Example Voice" }]);
  expect(post).toHaveBeenCalledWith({ type: "voices" });
  post.mockRejectedValueOnce(new Error("no"));
  expect(await bridge.voices()).toEqual([]);
  for (const odd of [undefined, null, "x", { id: "v1", name: "n" }, [{ id: "v1" }], [{ id: 1, name: "n" }], ["v1"], [null]]) {
    post.mockResolvedValueOnce(odd);
    expect(await bridge.voices()).toEqual([]);
  }
});

test("the voice messages post their exact bodies, and the Mac's sentence comes back as the error", async () => {
  withNative();
  post.mockResolvedValue(undefined);
  await bridge.recordVoiceSample(2);
  await bridge.saveVoice();
  await bridge.removeVoice();
  expect(post.mock.calls).toEqual([[{ type: "recordVoiceSample", index: 2 }], [{ type: "saveVoice" }], [{ type: "removeVoice" }]]);
  post.mockRejectedValueOnce(new Error("I did not hear enough. Read the sentence again."));
  await expect(bridge.recordVoiceSample(0)).rejects.toThrow("I did not hear enough. Read the sentence again.");
});

test("without the handler a voice cannot be recorded, saved or removed", async () => {
  await expect(bridge.recordVoiceSample(0)).rejects.toThrow();
  await expect(bridge.saveVoice()).rejects.toThrow();
  await expect(bridge.removeVoice()).rejects.toThrow();
});

test("voiceStatus is the Mac's answer, and not registered with no problem for anything else", async () => {
  const none = { registered: false, problem: null };
  expect(await bridge.voiceStatus()).toEqual(none);
  withNative();
  post.mockResolvedValueOnce({ registered: true, problem: "I cannot use the microphone." });
  expect(await bridge.voiceStatus()).toEqual({ registered: true, problem: "I cannot use the microphone." });
  expect(post).toHaveBeenCalledWith({ type: "voiceStatus" });
  post.mockResolvedValueOnce({ registered: true, problem: null });
  expect(await bridge.voiceStatus()).toEqual({ registered: true, problem: null });
  post.mockRejectedValueOnce(new Error("no"));
  expect(await bridge.voiceStatus()).toEqual(none);
  for (const odd of [undefined, null, "x", {}, { registered: "yes", problem: null }, { registered: true, problem: 3 }]) {
    post.mockResolvedValueOnce(odd);
    expect(await bridge.voiceStatus()).toEqual(none);
  }
});
