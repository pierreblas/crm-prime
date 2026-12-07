"use client";

import { useEffect, useState } from "react";
import { dismissToast, subscribeToasts, type ToastItem } from "@/lib/toast";
import { NavIcon, type IconName } from "@/components/NavIcons";

const ICON: Record<ToastItem["kind"], IconName> = {
  success: "check",
  error: "x",
  info: "bell",
};

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => subscribeToasts(setItems), []);

  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((t) => (
        <div
          key={t.id}
          className={`toast toast-${t.kind}`}
          onClick={() => {
            dismissToast(t.id);
            if (t.href) window.location.assign(t.href);
          }}
          role="alert"
          style={t.href ? { cursor: "pointer" } : undefined}
        >
          <span className={`toast-icon toast-icon-${t.kind}`}>
            <NavIcon name={ICON[t.kind]} size={13} />
          </span>
          <span className="toast-msg">{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={(e) => {
                e.stopPropagation();
                t.action?.onClick();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
