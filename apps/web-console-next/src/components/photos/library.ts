import type { LibraryMember } from "@saas/contracts/photos";

export const LIBRARY_ROLE: Record<LibraryMember["role"], { you: string; label: string; help: string }> = {
  owner: { you: "Yours", label: "Owner", help: "Decides who is in it." },
  editor: { you: "You can add to it", label: "Can add and change", help: "Sees, adds, changes and deletes." },
  viewer: { you: "You can look", label: "Can look", help: "Sees every photo, except locked ones." },
};
