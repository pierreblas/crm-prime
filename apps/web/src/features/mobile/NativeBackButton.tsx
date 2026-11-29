"use client";

import { useEffect } from "react";
import { listenBackButton, nativePlatform } from "./bridge";

/**
 * El botón «atrás» de Android dentro de la app, en todas las pantallas
 * (también la de acceso): vuelve a la anterior y, si no hay, deja la app en
 * segundo plano. En un navegador no hace nada.
 */
export function NativeBackButton() {
  useEffect(() => {
    if (!nativePlatform()) return;
    return listenBackButton();
  }, []);
  return null;
}
