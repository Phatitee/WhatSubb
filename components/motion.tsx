"use client";
import { useEffect } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

export function PageMotion() {
  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.from(".heroCopy > *", {
        y: 12,
        opacity: 0.92,
        stagger: 0.05,
        duration: 0.42,
        clearProps: "transform,opacity",
      });
      gsap.from(".receipt", {
        scale: 0.97,
        duration: 0.55,
        clearProps: "transform",
      });
      gsap.fromTo(
        ".howTitle",
        { opacity: 0.7 },
        {
          opacity: 1,
          scrollTrigger: {
            trigger: ".howTitle",
            start: "top 92%",
            end: "top 66%",
            scrub: true,
          },
        },
      );
    });
    return () => media.revert();
  }, []);
  return null;
}
