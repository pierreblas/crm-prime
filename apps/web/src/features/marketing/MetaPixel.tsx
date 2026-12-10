import Script from "next/script";
import { metaPixelId } from "@/lib/meta-pixel";

/**
 * El píxel de Meta en la web pública (portada, precios, ayuda, blog, la landing
 * de anuncios y el alta). Nunca en el panel de las empresas: ahí están los datos
 * de sus clientes. Sin NEXT_PUBLIC_META_PIXEL_ID no carga nada.
 */
export function MetaPixel() {
  const id = metaPixelId(process.env.NEXT_PUBLIC_META_PIXEL_ID);
  if (!id) return null;
  return (
    <>
      <Script id="meta-pixel" strategy="afterInteractive">
        {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${id}');fbq('track','PageView');`}
      </Script>
      <noscript>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img height="1" width="1" style={{ display: "none" }} alt="" src={`https://www.facebook.com/tr?id=${id}&ev=PageView&noscript=1`} />
      </noscript>
    </>
  );
}
