"use client";

import { useQuery } from "@tanstack/react-query";
import type { PermissionAction } from "@crm/shared";
import { fetchMe } from "@/lib/bff";

/**
 * Si la persona puede hacer algo puntual (eliminar, reasignar…). Un
 * administrador siempre. Mientras carga, no: el botón aparece al saberlo, y
 * la API lo comprueba igual.
 */
export function useCan(action: PermissionAction): boolean {
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe, staleTime: 60_000 });
  if (!me) return false;
  if (me.role === "ADMIN") return true;
  return me.permissions?.actions[action] === true;
}
