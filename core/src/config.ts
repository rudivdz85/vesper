import { createInterface } from "node:readline";

export interface BootConfig { port: number; token: string; dataDir: string; uiDir: string; migrationsDir: string; secrets: Record<string, string> }

export function parseBootConfig(line: string): BootConfig {
  const c = JSON.parse(line) as BootConfig;
  if (typeof c.token !== "string" || c.token === "") throw new Error("boot config: token is empty");
  if (!Number.isInteger(c.port)) throw new Error("boot config: port is not an integer");
  return c;
}

export async function readBootConfig(): Promise<{ config: BootConfig; fromStdin: boolean }> {
  if (process.env.VESPER_BOOT) return { config: parseBootConfig(process.env.VESPER_BOOT), fromStdin: false };
  // The reader stays open so stdin keeps flowing and main.ts can see it end.
  const rl = createInterface({ input: process.stdin });
  const line = await new Promise<string>((resolve, reject) => {
    rl.once("line", resolve);
    rl.once("close", () => reject(new Error("boot config: stdin closed before a line arrived")));
  });
  return { config: parseBootConfig(line), fromStdin: true };
}
