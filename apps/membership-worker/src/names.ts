import type { SqlExecutor } from "@saas/db/d1";
import { createIdentityRepository } from "@saas/db/identity";

const USER_RE = /^usr_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;
const storedId = (publicId: string): string => {
  const m = USER_RE.exec(publicId);
  return m ? m.slice(1).join("-") : publicId;
};

/**
 * What other members may see of a person: the name they gave themselves. Never
 * an e-mail address, not even where somebody typed one as their name. Read from
 * the identity tables in the same database; without them, people have no names
 * and the list still works.
 */
export async function displayNames(executor: SqlExecutor, subjectIds: string[]): Promise<Map<string, string>> {
  const found = await createIdentityRepository(executor).listDisplayNames(subjectIds.map(storedId));
  if (!found.ok) return new Map();
  return new Map(
    subjectIds.flatMap((id) => {
      const name = found.value.get(storedId(id))?.trim();
      return name && !name.includes("@") ? [[id, name.slice(0, 100)] as const] : [];
    }),
  );
}
