// The owner's apps Vesper can ask. The id is the secret's name, the tool prefix and the source id; the name is what the owner sees.
export interface App { id: string; name: string; home: string; urlSetting: "truthUrl" | "dynastyUrl" }
export const APPS: readonly App[] = [
  { id: "truth", name: "Truth", home: "Truth", urlSetting: "truthUrl" },
  { id: "dynasty", name: "Dynasty", home: "Dynasty admin", urlSetting: "dynastyUrl" },
];
