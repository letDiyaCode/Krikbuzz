import type { ComponentProps, ReactNode } from "react";
import { Icon } from "./icons";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "outline" | "destructive";
};

export function Button({ variant = "primary", type = "button", className = "", ...props }: ButtonProps) {
  return <button type={type} className={`button ${variant === "outline" ? "button-outline" : variant} ${className}`} {...props} />;
}

export function Input({ className = "", ...props }: ComponentProps<"input">) {
  return <input className={`input ${className}`} {...props} />;
}

export function Label(props: ComponentProps<"label">) {
  return <label {...props} />;
}

export function Card({ className = "", ...props }: ComponentProps<"section">) {
  return <section className={`card ${className}`} {...props} />;
}

export function Badge({ children, tone = "neutral" }: {
  children: ReactNode; tone?: "neutral" | "success" | "warning" | "error";
}) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function Divider() {
  return <hr className="border-line" />;
}

export function Loading({ children = "Loading…" }: { children?: ReactNode }) {
  return <div role="status" className="feedback"><span className="spinner" />{children}</div>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="feedback"><Icon name="inbox" size={24} />{children}</div>;
}

export function ErrorState({ children }: { children: ReactNode }) {
  return <div role="alert" className="feedback text-danger"><Icon name="alert" />{children}</div>;
}
