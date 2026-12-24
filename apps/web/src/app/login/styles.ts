import type { CSSProperties } from "react";

// Estilos de los formularios de acceso (entrar, olvidé mi contraseña, contraseña nueva). El marco
// (logo, panel de marca, tema e idioma) lo pone AuthShell; aquí va solo lo de dentro.

export const authCard: CSSProperties = {
  width: "100%",
  display: "flex",
  flexDirection: "column",
};

export const authLabel: CSSProperties = {
  fontSize: 13,
  color: "var(--muted)",
  marginTop: 14,
  marginBottom: 6,
};

export const authInput: CSSProperties = {
  padding: "11px 13px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
};

export const authBtn: CSSProperties = {
  marginTop: 22,
  padding: "11px 14px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
};

export const authFoot: CSSProperties = {
  color: "var(--muted)",
  fontSize: 13,
  marginTop: 18,
  textAlign: "center",
};

export const authText: CSSProperties = {
  color: "var(--muted)",
  marginTop: -4,
  lineHeight: 1.5,
};

export const authLink: CSSProperties = { color: "var(--accent-text)" };
