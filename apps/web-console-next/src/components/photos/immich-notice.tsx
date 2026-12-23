import { Notice as Box } from "./page-parts";

/** What went wrong or was done on an Immich page, above what it is about. */
export function Notice({ error, done }: { error: string | null; done?: string | null }) {
  if (error) return <Box tone="error">{error}</Box>;
  return done ? <Box tone="success">{done}</Box> : null;
}
