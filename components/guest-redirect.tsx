"use client";
import { useEffect } from "react";
import { api } from "../lib/tracker-api";

export function GuestRedirect() {
  useEffect(() => {
    let active = true;
    async function checkSession() {
      try {
        const res = await api("/me");
        const me = (await res.json()) as { id?: string; email?: string };
        if (active && me.id && me.email) {
          window.location.replace("/app/");
        }
      } catch {
        // Stay on guest page when unauthenticated or offline.
      }
    }
    void checkSession();
    const bus =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("whatsubb.session")
        : null;
    if (bus) {
      bus.onmessage = () => {
        void checkSession();
      };
    }
    return () => {
      active = false;
      bus?.close();
    };
  }, []);
  return null;
}
