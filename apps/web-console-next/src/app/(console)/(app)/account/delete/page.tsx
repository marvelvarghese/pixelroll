"use client";

import { AccountCrumbs } from "@/components/account/account-tabs";
import { DeleteAccount } from "@/components/account/delete-account";
import { PageHeader } from "@/components/photos/page-parts";

export default function DeleteAccountPage() {
  return (
    <div className="space-y-5">
      <AccountCrumbs />
      <PageHeader title="Delete your account" />
      <DeleteAccount />
    </div>
  );
}
