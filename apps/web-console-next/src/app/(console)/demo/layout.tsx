import { notFound } from "next/navigation";

/** The gallery of the baseline's parts is for whoever works on them (`next dev`); no deployed console has it. */
export default function DemoLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NODE_ENV === "production") notFound();
  return children;
}
