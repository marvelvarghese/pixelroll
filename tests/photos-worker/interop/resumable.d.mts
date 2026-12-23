export interface Dialect {
  options: string | null;
  create: string;
  headers: Record<string, string>;
  about(digest: string): Record<string, string>;
  done(r: { json: unknown }): { id?: string; duplicate?: boolean };
}
export const dialects: {
  native(o: { api: string; token?: string; org: string; library: string }): Dialect;
  immich(o: { server: string; key: string }): Dialect;
};
export function interop(d: Dialect, sizeBytes: number, log?: (line: string) => void): Promise<{ id: string; sha256: string }>;
