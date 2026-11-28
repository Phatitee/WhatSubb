import { ReceiptIcon } from "@phosphor-icons/react/ssr";

export function Brand() {
  return (
    <a className="brand" href="/" aria-label="WhatSubb หน้าแรก">
      <span className="brandMark">
        <ReceiptIcon weight="bold" size={28} />
      </span>
      WhatSubb
    </a>
  );
}
