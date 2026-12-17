export function PulseBrand({
  href = "/app/",
  label = "WhatSubb home",
}: {
  href?: string;
  label?: string;
}) {
  return (
    <a className="pulse-brand" href={href} aria-label={label}>
      <span className="pulse-brand-mark" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
          <rect
            x="3"
            y="4"
            width="18"
            height="16"
            rx="5"
            stroke="#C6FF3D"
            strokeWidth="2.4"
          />
          <path
            d="M8 12.5l2.8 2.7L16.5 9.5"
            stroke="#C6FF3D"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span>WhatSubb</span>
    </a>
  );
}
