/**
 * Un icono en 3D de las páginas públicas (megáfono, diana, enchufe, robot, flujo, calendario, lupa…): arcilla mate en niebla y
 * petróleo, con una sola pieza en lima. Hechos en Magnific (proyecto «Driony · Landing», carpeta
 * «Recursos de las landings» › «Iconos 3D») y guardados en /landing/iconos, con transparencia. Son adorno: van sin texto
 * alternativo, al lado de un título que ya dice lo mismo.
 */
export type Art3dName = "megafono" | "diana" | "globo" | "enchufe" | "celular" | "embudo" | "grafico" | "robot" | "apreton" | "flujo" | "calendario" | "lupa";

export function Art3d({ name, className }: { name: Art3dName; className?: string }) {
  return (
    <img className={className ? `lp-art3d ${className}` : "lp-art3d"} src={`/landing/iconos/${name}.webp`} alt="" width={360} height={360} loading="lazy" decoding="async" />
  );
}
