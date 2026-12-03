"use client";

import { useQuery } from "@tanstack/react-query";
import { TUTORIALS_URL, type TutorialGroup } from "./catalog";

/** El catálogo de tutoriales. Cambia solo con cada despliegue: se pide una vez por sesión. */
export function useTutorials(enabled = true) {
  return useQuery({
    queryKey: ["tutorials"],
    queryFn: async (): Promise<TutorialGroup[]> => {
      const res = await fetch(TUTORIALS_URL);
      if (!res.ok) throw new Error(`tutoriales: ${res.status}`);
      return (await res.json()) as TutorialGroup[];
    },
    staleTime: Infinity,
    retry: 1,
    enabled,
  });
}
