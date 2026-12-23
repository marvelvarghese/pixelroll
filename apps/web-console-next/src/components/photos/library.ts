import type { LibraryMember } from "@saas/contracts/photos";

export const LIBRARY_ROLE: Record<LibraryMember["role"], { you: string; label: string; help: string }> = {
  owner: { you: "Yours", label: "Owner", help: "Decides who is in it and where its photos are stored." },
  editor: { you: "You can add to it", label: "Can add and change", help: "Sees every photo, adds photos, changes them and moves them to the trash." },
  viewer: { you: "You can look", label: "Can look", help: "Sees every photo, except locked ones." },
};
