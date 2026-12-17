"use client";
import { useEffect } from "react";
import gsap from "gsap";

export function PageMotion() {
  useEffect(() => {
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.from(".pulse-landing-hero-copy > *", {
        y: 10,
        opacity: 0.94,
        stagger: 0.04,
        duration: 0.38,
        clearProps: "transform,opacity",
      });
      gsap.from(".pulse-preview-stage > *", {
        y: 12,
        scale: 0.99,
        stagger: 0.06,
        duration: 0.44,
        clearProps: "transform",
      });
    });
    return () => media.revert();
  }, []);
  return null;
}
