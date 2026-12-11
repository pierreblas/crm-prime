import localFont from "next/font/local";

// Tres familias con oficio propio para toda la web: Gabarito titula (geométrica y
// redonda, como las letras del logo), Hanken Grotesk trabaja (cuerpo neutro y
// legible) y JetBrains Mono queda para código y claves. Las variables las recoge
// globals.css (--font-display / --font-sans / --font-mono).
//
// Los archivos viven en ./_fonts (son los de Google Fonts, con licencia OFL: va su
// texto al lado) y no se descargan al construir. Con next/font/google el build pedía
// la hoja a Google cada vez, y el 11-12-2026 Google le devolvió al servidor un enlace
// sin extensión que el cargador de Next no sabe leer: el despliegue se cayó sin que
// nadie hubiera tocado las fuentes.
//
// Cada familia va en dos archivos variables, como los sirve Google: «latin» (español,
// portugués, inglés) y «latin-ext» (polaco, turco, checo…), cada uno con su rango de
// caracteres para que el navegador solo baje el segundo si la página lo necesita. Son
// dos familias encadenadas en globals.css; por eso solo la segunda lleva la letra de
// respaldo ajustada: si la llevara la primera, taparía a la segunda. Lo demás
// (cirílico, griego, vietnamita) sale con la letra del sistema.

export const display = localFont({
  src: "./_fonts/gabarito-latin.woff2",
  weight: "400 900",
  style: "normal",
  display: "swap",
  variable: "--font-display-face",
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

export const displayExt = localFont({
  src: "./_fonts/gabarito-latin-ext.woff2",
  weight: "400 900",
  style: "normal",
  display: "swap",
  variable: "--font-display-ext-face",
  preload: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

export const body = localFont({
  src: "./_fonts/hanken-grotesk-latin.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  variable: "--font-body-face",
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

export const bodyExt = localFont({
  src: "./_fonts/hanken-grotesk-latin-ext.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  variable: "--font-body-ext-face",
  preload: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

// La de código no lleva letra de respaldo ajustada: el respaldo de next/font es Arial,
// que no es de ancho fijo; mientras carga, manda la monoespaciada del sistema.
export const mono = localFont({
  src: "./_fonts/jetbrains-mono-latin.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  variable: "--font-mono-face",
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

export const monoExt = localFont({
  src: "./_fonts/jetbrains-mono-latin-ext.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  variable: "--font-mono-ext-face",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});
