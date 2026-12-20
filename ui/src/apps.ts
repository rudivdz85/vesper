// A copy of the core's app list; the interface never imports from core.
export interface UiApp { id: string; name: string; home: string; urlSetting: "truthUrl" | "dynastyUrl" }
export const APPS: readonly UiApp[] = [
  { id: "truth", name: "Truth", home: "Truth", urlSetting: "truthUrl" },
  { id: "dynasty", name: "Dynasty", home: "Dynasty admin", urlSetting: "dynastyUrl" },
];

export function askPlaceholder(): string {
  const names = ["mail", "calendar", "TodoHD", ...APPS.map((a) => a.name)];
  const last = names.pop();
  return `Ask about ${names.join(", ")} or ${last}`;
}
