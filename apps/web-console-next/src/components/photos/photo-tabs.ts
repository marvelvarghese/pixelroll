import type { SectionTab } from "./tabs";

export const photoTabs = (slug: string): SectionTab[] => {
  const at = `/orgs/${slug}/photos`;
  return [
    { href: at, label: "All photos", exact: true },
    { href: `${at}/favourites`, label: "Favourites" },
    { href: `${at}/archive`, label: "Archive" },
    { href: `${at}/locked`, label: "Locked" },
    { href: `${at}/cleanup`, label: "Cleanup" },
    { href: `${at}/trash`, label: "Trash" },
  ];
};
