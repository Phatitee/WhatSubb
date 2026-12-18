import Link from "next/link";

export function TurnWMark({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="pulse-brand-svg"
    >
      <rect width="64" height="64" rx="19" fill="#0D140E" />
      <g
        fill="none"
        stroke="#C6FF3D"
        strokeWidth="7.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m11 23 8.3 17.8a2.25 2.25 0 0 0 4.05.16l8.4-15.9a3 3 0 0 1 5.1-.44" />
        <path d="m39.5 39 2 3.3a1.5 1.5 0 0 0 2.65-.15L53 23" />
      </g>
    </svg>
  );
}

export function PulseBrand({
  href = "/app/",
  label = "WhatSubb home",
}: {
  href?: string;
  label?: string;
}) {
  const inner = (
    <>
      <span className="pulse-brand-mark" aria-hidden="true">
        <TurnWMark size={34} />
      </span>
      <span>WhatSubb</span>
    </>
  );
  if (href.startsWith("/app/")) {
    return (
      <Link className="pulse-brand" href={href} aria-label={label}>
        {inner}
      </Link>
    );
  }
  return (
    <a className="pulse-brand" href={href} aria-label={label}>
      {inner}
    </a>
  );
}
