import { TurnWMark } from "./pulse-brand";

export function Brand({ href = "/", label = "WhatSubb หน้าแรก" }: { href?: string; label?: string }) {
  return (
    <a className="brand" href={href} aria-label={label}>
      <span className="brandMark" style={{ background: "transparent" }}>
        <TurnWMark size={36} />
      </span>
      WhatSubb
    </a>
  );
}
