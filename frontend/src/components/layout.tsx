import type { ReactNode } from "react";

export function Container({ children }: { children: ReactNode }) {
  return <div className="container-frame">{children}</div>;
}

export function PanelGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-5 md:grid-cols-2">{children}</div>;
}
