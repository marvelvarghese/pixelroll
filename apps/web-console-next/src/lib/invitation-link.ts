/**
 * An invitation's link, and keeping it while somebody signs in (PXC-12).
 *
 * The secret is after the # of the address, so no server's log has it. Someone
 * who has to sign in first leaves the page: the invitation waits in this tab's
 * session storage, and signing in leads to `/join`, a fixed address. There is
 * no return address in a link that somebody else could choose.
 */
import { appConfig } from "./app-config";

export interface Invitation {
  orgId: string;
  token: string;
}

const LINK_RE = /^#?(org_[0-9a-f]{32})\.([0-9a-f]{64})$/;
export const JOIN = "/join";

export function readInvitation(text: string | null): Invitation | null {
  const m = LINK_RE.exec(text ?? "");
  return m ? { orgId: m[1]!, token: m[2]! } : null;
}
export const invitationAddress = (origin: string, i: Invitation): string => `${origin}${JOIN}#${i.orgId}.${i.token}`;

const key = () => `${appConfig().storagePrefix}.invitation`;
export function keepInvitation(i: Invitation | null): void {
  try {
    if (i) window.sessionStorage.setItem(key(), `${i.orgId}.${i.token}`);
    else window.sessionStorage.removeItem(key());
  } catch {
    /* without storage the link has to be opened again after signing in */
  }
}
export function keptInvitation(): Invitation | null {
  try {
    return typeof window === "undefined" ? null : readInvitation(window.sessionStorage.getItem(key()));
  } catch {
    return null;
  }
}
