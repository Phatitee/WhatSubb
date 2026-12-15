import { ReceiptIcon } from "@phosphor-icons/react/ssr";

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <a className="brand" href={href} aria-label="WhatSubb หน้าแรก">
      <span className="brandMark">
        <ReceiptIcon weight="bold" size={28} />
      </span>
      WhatSubb
    </a>
  );
}
