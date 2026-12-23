import { redirect } from "next/navigation";
import { orgHomePath } from "@/lib/solo-mode";

export default async function OrgRoot({ params }: { params: Promise<{ orgSlug: string }> }) {
  redirect(orgHomePath((await params).orgSlug));
}
