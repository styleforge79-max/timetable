import { type ReactNode, useEffect } from "react";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="flex items-end justify-between mb-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {subtitle && <p className="text-sm text-slate-500 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`bg-white rounded-lg border border-slate-200 shadow-sm ${className}`}>{children}</div>;
}

export function Button({
  children, onClick, variant = "primary", type = "button", disabled, className = "",
}: { children: ReactNode; onClick?: () => void; variant?: "primary" | "secondary" | "danger" | "ghost"; type?: "button" | "submit"; disabled?: boolean; className?: string }) {
  const styles = {
    primary: "bg-indigo-600 hover:bg-indigo-700 text-white",
    secondary: "bg-slate-100 hover:bg-slate-200 text-slate-800",
    danger: "bg-red-50 hover:bg-red-100 text-red-700",
    ghost: "bg-transparent hover:bg-slate-100 text-slate-700",
  } as const;
  return (
    <button type={type} onClick={onClick} disabled={disabled}
      className={`px-3 py-2 rounded-md text-sm font-medium disabled:opacity-50 transition ${styles[variant]} ${className}`}>
      {children}
    </button>
  );
}

export function TextField(props: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  const { label, className = "", ...rest } = props;
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label && <span className="text-slate-600">{label}</span>}
      <input {...rest} className={`px-3 py-2 rounded-md border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${className}`} />
    </label>
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  const { label, className = "", children, ...rest } = props;
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label && <span className="text-slate-600">{label}</span>}
      <select {...rest} className={`px-3 py-2 rounded-md border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 ${className}`}>
        {children}
      </select>
    </label>
  );
}

export function Modal({
  open, onClose, title, children, footer, size = "md",
}: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; size?: "md" | "lg" }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  const max = size === "lg" ? "max-w-2xl" : "max-w-lg";
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className={`bg-white rounded-lg shadow-xl w-full ${max}`} onClick={(e) => e.stopPropagation()}>
        <div className="p-4 border-b flex justify-between items-center">
          <div className="font-semibold">{title}</div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-xl leading-none">×</button>
        </div>
        <div className="p-4 max-h-[70vh] overflow-y-auto">{children}</div>
        {footer && <div className="p-4 border-t flex justify-end gap-2 bg-slate-50 rounded-b-lg">{footer}</div>}
      </div>
    </div>
  );
}

export function IconButton({ onClick, children, title, variant = "ghost" }: { onClick?: () => void; children: ReactNode; title?: string; variant?: "ghost" | "danger" }) {
  const cls = variant === "danger" ? "text-red-600 hover:bg-red-50" : "text-slate-600 hover:bg-slate-100";
  return <button type="button" title={title} onClick={onClick} className={`p-1.5 rounded ${cls}`}>{children}</button>;
}
