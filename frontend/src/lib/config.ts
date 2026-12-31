/** Client config read from the unauthenticated GET /api/config (demo signal). */
import { api } from "./api";

export interface AppConfig {
  is_demo: boolean;
  season: number;
  /** The server turns misc picks into rules it can check (see miscRules.ts). */
  misc_rules?: boolean;
}

/** Fetch the public app config (demo flag + season). */
export function getConfig(): Promise<AppConfig> {
  return api<AppConfig>("/api/config");
}
