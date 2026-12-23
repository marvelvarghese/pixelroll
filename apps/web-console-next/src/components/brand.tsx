import { cn } from "@/lib/cn";

/**
 * PixelRoll's mark: five pictures of a wall that make a P. Drawn for this
 * project. It takes the colour of the text around it unless told otherwise.
 */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 23 32" aria-hidden="true" fill="currentColor" className={cn("h-6 w-auto shrink-0 text-primary", className)}>
      <rect width="10.5" height="9.8" />
      <path d="M12.5 0h5.6A4.9 4.9 0 0 1 23 4.9v4.9H12.5z" />
      <rect y="11.1" width="10.5" height="9.8" />
      <path d="M12.5 11.1H23V16a4.9 4.9 0 0 1-4.9 4.9h-5.6z" />
      <rect y="22.2" width="10.5" height="9.8" />
    </svg>
  );
}

/** The mark and the product's name, which a deployment's settings give. */
export function Wordmark({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("type-wide inline-flex items-center gap-2.5 text-xl font-bold leading-none tracking-tight", className)}>
      <Mark />
      <span className="truncate">{name}</span>
    </span>
  );
}
