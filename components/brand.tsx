import { ReceiptIcon } from "@phosphor-icons/react/ssr";

export function Brand({ href = "/", label = "WhatSubb หน้าแรก" }: { href?: string; label?: string }) {
  return (
    <a className="brand" href={href} aria-label={label}>
      <span className="brandMark">
        <ReceiptIcon weight="bold" size={28} />
      </span>
      WhatSubb
    </a>
  );
}
