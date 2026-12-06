import { createAuthClient } from "better-auth/react";
import { markAuthPending, trackWebEvent } from "./analytics";
import { clearTeamNames } from "./dashboard";

export const authClient = createAuthClient();

export const { useSession } = authClient;

export const signOut: typeof authClient.signOut = (...args) => {
  clearTeamNames();
  return authClient.signOut(...args);
};

export function signInWithGoogle(callbackURL = "/dashboard"): Promise<unknown> {
  markAuthPending("google");
  trackWebEvent("auth_started", {
    path: window.location.pathname,
    properties: { provider: "google" },
  });
  return authClient.signIn.social({
    provider: "google",
    callbackURL,
  });
}

export function signInWithApple(callbackURL = "/dashboard"): Promise<unknown> {
  markAuthPending("apple");
  trackWebEvent("auth_started", {
    path: window.location.pathname,
    properties: { provider: "apple" },
  });
  return authClient.signIn.social({
    provider: "apple",
    callbackURL,
  });
}
