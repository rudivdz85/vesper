import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ViewDto } from "./types";

vi.mock("./api", () => ({ api: { view: vi.fn(), events: vi.fn() } }));
import { api } from "./api";
import { useView } from "./useView";

const view = (label: string): ViewDto => ({
  now: "2026-12-14T08:00:00+02:00", alerts: [], summary: null, first: null, today: [], needsYou: [],
  handledCount: 0, canWaitCount: 0, sources: [{ id: "mail:1", label, lastOkAt: null, failing: false }], iconState: "idle", review: null,
});

let fire: (name: "view" | "interrupt" | "brief" | "ask") => void;
const close = vi.fn();

beforeEach(() => {
  vi.mocked(api.view).mockReset();
  close.mockReset();
  vi.mocked(api.events).mockImplementation((on) => { fire = on; return close; });
});
afterEach(cleanup);

test("the view reloads on a view event", async () => {
  vi.mocked(api.view).mockResolvedValue(view("Harbour"));
  const { result } = renderHook(() => useView());
  await waitFor(() => expect(result.current.view).not.toBeNull());
  expect(api.view).toHaveBeenCalledTimes(1);
  await act(async () => fire("view"));
  expect(api.view).toHaveBeenCalledTimes(2);
});

test("the interrupt and brief events reload too", async () => {
  vi.mocked(api.view).mockResolvedValue(view("Harbour"));
  renderHook(() => useView());
  await waitFor(() => expect(api.view).toHaveBeenCalledTimes(1));
  await act(async () => fire("interrupt"));
  await act(async () => fire("brief"));
  expect(api.view).toHaveBeenCalledTimes(3);
});

test("an ask event does not reload the view", async () => {
  vi.mocked(api.view).mockResolvedValue(view("Harbour"));
  renderHook(() => useView());
  await waitFor(() => expect(api.view).toHaveBeenCalledTimes(1));
  await act(async () => fire("ask"));
  expect(api.view).toHaveBeenCalledTimes(1);
});

test("a failed reload keeps the last view and sets error; the next good load clears it", async () => {
  vi.mocked(api.view).mockResolvedValueOnce(view("Harbour"));
  const { result } = renderHook(() => useView());
  await waitFor(() => expect(result.current.view?.sources[0].label).toBe("Harbour"));
  expect(result.current.error).toBeNull();

  vi.mocked(api.view).mockRejectedValueOnce(new Error("I could not reach the Vesper core."));
  await act(async () => fire("view"));
  expect(result.current.error).toBe("I could not reach the Vesper core.");
  expect(result.current.view?.sources[0].label).toBe("Harbour");

  vi.mocked(api.view).mockResolvedValueOnce(view("Quayside"));
  await act(async () => fire("view"));
  expect(result.current.error).toBeNull();
  expect(result.current.view?.sources[0].label).toBe("Quayside");
});

test("unmounting closes the event stream", async () => {
  vi.mocked(api.view).mockResolvedValue(view("Harbour"));
  const { unmount } = renderHook(() => useView());
  await waitFor(() => expect(api.view).toHaveBeenCalled());
  unmount();
  expect(close).toHaveBeenCalledTimes(1);
});

const deferred = () => {
  let resolve!: (v: ViewDto) => void, reject!: (e: Error) => void;
  const promise = new Promise<ViewDto>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

test("an older load that resolves late does not overwrite the newer view", async () => {
  const a = deferred(), b = deferred();
  vi.mocked(api.view).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const { result } = renderHook(() => useView());
  await act(async () => fire("view"));
  await act(async () => b.resolve(view("Newer")));
  await act(async () => a.resolve(view("Older")));
  expect(result.current.view?.sources[0].label).toBe("Newer");
});

test("an older load that fails late does not set error over a current view", async () => {
  const a = deferred(), b = deferred();
  vi.mocked(api.view).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const { result } = renderHook(() => useView());
  await act(async () => fire("view"));
  await act(async () => b.resolve(view("Newer")));
  await act(async () => a.reject(new Error("I could not reach the Vesper core.")));
  expect(result.current.error).toBeNull();
  expect(result.current.view?.sources[0].label).toBe("Newer");
});

test("a load still in flight at unmount sets no state", async () => {
  const a = deferred();
  vi.mocked(api.view).mockReturnValueOnce(a.promise);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const { result, unmount } = renderHook(() => useView());
  unmount();
  await act(async () => a.resolve(view("Late")));
  expect(result.current.view).toBeNull();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

// The panel may have been hidden for hours (the Mac slept); the core sends no event for the clock moving on.
const showPage = (state: "visible" | "hidden") => act(async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
});
afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; }); // back to jsdom's own

test("the view reloads when the page becomes visible, not when it is hidden", async () => {
  vi.mocked(api.view).mockResolvedValueOnce(view("Harbour")).mockResolvedValueOnce(view("Quayside"));
  const { result } = renderHook(() => useView());
  await waitFor(() => expect(result.current.view?.sources[0].label).toBe("Harbour"));
  await showPage("hidden");
  expect(api.view).toHaveBeenCalledTimes(1);
  await showPage("visible");
  expect(api.view).toHaveBeenCalledTimes(2);
  expect(result.current.view?.sources[0].label).toBe("Quayside");
});

test("a reload on becoming visible is held to the newest-load rule", async () => {
  const a = deferred(), b = deferred();
  vi.mocked(api.view).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const { result } = renderHook(() => useView());
  await showPage("visible");
  await act(async () => b.resolve(view("Newer")));
  await act(async () => a.resolve(view("Older")));
  expect(result.current.view?.sources[0].label).toBe("Newer");
});

test("after unmount, becoming visible loads nothing", async () => {
  vi.mocked(api.view).mockResolvedValue(view("Harbour"));
  const { unmount } = renderHook(() => useView());
  await waitFor(() => expect(api.view).toHaveBeenCalledTimes(1));
  unmount();
  await showPage("visible");
  expect(api.view).toHaveBeenCalledTimes(1);
});
