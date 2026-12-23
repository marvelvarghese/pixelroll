export interface SectionTab {
  href: string;
  label: string;
  /** Only this very page, not those under it. */
  exact?: boolean;
}
