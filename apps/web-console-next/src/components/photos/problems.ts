// What went wrong, in words a person can do something with. No React.

export interface ApiProblem {
  code: string;
  message: string;
}

/** Why a part of a page could not be read, and whether asking again may help. */
export function loadProblem(e: ApiProblem, what: string): { title: string; text: string; retry: boolean } {
  switch (e.code) {
    case "network_error":
      return { title: `Could not load ${what}`, text: "PixelRoll could not be reached. Check your connection.", retry: true };
    case "unauthenticated":
      return { title: "You are signed out", text: "Sign in again to go on.", retry: false };
    case "forbidden":
      return { title: `You cannot see ${what}`, text: "Ask an owner or admin of this workspace.", retry: false };
    case "not_found":
    case "asset_not_found":
      return { title: `Could not find ${what}`, text: "It may have been removed, or it is not yours to see.", retry: false };
    case "rate_limited":
      return { title: `Could not load ${what}`, text: "That was a lot of requests at once. Wait a moment.", retry: true };
    default:
      return { title: `Could not load ${what}`, text: "Something went wrong on our side.", retry: true };
  }
}

/** Workspace roles that change storage; the API decides either way. An unknown role may try. */
export const canManage = (role: string | undefined): boolean => role === undefined || role === "owner" || role === "admin";
