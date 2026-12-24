# Conectar WhatsApp

Driony trabaja sobre la **WhatsApp Business Platform** de Meta (la "API de WhatsApp"). En **WhatsApp** (menú lateral) eliges qué número vas a conectar. Hay además una vía técnica, con tu propia app de Meta.

## Elige qué número vas a conectar

| | El número que ya uso en mi celular | Un número nuevo, solo para Driony |
|---|---|---|
| Cómo se llama | Coexistencia | API |
| Dónde se contesta | En la app WhatsApp Business del celular y en Driony | Solo en Driony |
| Para quién | Ya atiendes clientes con ese número y quieres seguir usando el celular | Una línea para el equipo, que no dependa de un celular |
| Qué necesitas | La app WhatsApp Business (no el WhatsApp normal) y el celular a la mano para escanear un QR | Un número que hoy no tenga WhatsApp y que pueda recibir un SMS o una llamada |
| Plan (en la nube de Driony) | Desde Inicial | Todos |

Cada opción tiene su botón. Al pulsarlo se abre la ventana oficial de Meta:

1. Inicia sesión en Facebook con la cuenta que administra tu negocio.
2. Elige (o crea) el **portafolio de negocio** y la **cuenta de WhatsApp Business**.
3. Elige el número. Con **«El número que ya uso en mi celular»**, escanea el QR con el celular (o pega el código que te muestre Meta) y **termina los pasos en el celular**: toca «Conectar» y luego «Confirmar» para compartir el historial. Deja la app abierta y no cierres la ventana de Meta: puede tardar unos minutos. Con **«Un número nuevo, solo para Driony»**, Meta te envía un código por SMS o llamada para confirmarlo.
4. La ventana se cierra sola y el número aparece en tu lista con su etiqueta: «Coexistencia · con celular» o «API · solo Driony».

Si en la app del celular ves **«Finaliza la configuración en Driony»**, es que el celular quedó enlazado pero no terminaste esos pasos: tócalo y complétalos con la ventana de Meta todavía abierta. Si la ventana ya se cerró o caducó, en la app toca **«Toca para desconectar»** y vuelve a empezar desde **«El número que ya uso en mi celular»**.

No hay que copiar tokens ni configurar webhooks: la plataforma se encarga.

### Coexistencia: seguir usando el celular

Con Coexistencia, el número funciona a la vez en la app del celular y en Driony:

- lo que te escriben aparece en los dos;
- lo que respondes desde el celular también se ve en la bandeja, y **pausa a la IA** en esa conversación durante unos minutos para que no os piséis;
- las respuestas del CRM salen por el mismo número.

Al conectar, Driony importa los contactos y el historial reciente del celular (Meta solo lo permite en las 24 horas siguientes a conectar).

#### Quién puede activarla

La Coexistencia **no la activa cada empresa por su cuenta**. Meta solo la habilita a través del registro integrado (*Embedded Signup*) de un **proveedor tecnológico aprobado** (Tech Provider o Solution Partner con acceso avanzado a la API de WhatsApp). Driony lo es. En la práctica:

- Se activa únicamente con la opción **«El número que ya uso en mi celular»** de Driony.
- **No** se consigue con un token pegado a mano ni con tu propia app de desarrollador: por esa vía el número queda en modo API (solo desde el CRM).
- Si al terminar el registro de Meta el número no quedó también en la app del celular, Driony lo guarda en modo API y te lo muestra así, en vez de prometer una coexistencia que no existe.
- En la nube de Driony está incluida **a partir del plan Inicial** ([Planes y límites](/docs/planes)). Con el plan Gratis puedes conectar un número nuevo, en modo API.

### Varios números

Puedes conectar tantos números como quieras (**Añadir número**). Cada respuesta sale siempre por el número por el que entró el mensaje.

En cada número, **Configurar** decide qué pasa cuando alguien le escribe:

- **Alias** («Ventas», «Soporte»): el nombre con el que verás el número en la bandeja y los filtros.
- **Embudo de entrada**: el [embudo](/docs/embudos) donde se crea la oportunidad al primer mensaje (y en qué etapa). Si no eliges ninguno, entra al predeterminado. Lo mismo se puede ver desde el embudo, en Ajustes › Embudos.
- **Agente de IA**: el [agente](/docs/agentes) que atiende ese número. Un agente puede atender varios números: elegirlo aquí no se lo quita a los demás. Sin elegir ninguno, responde el agente principal. Todos los canales de un agente se ven juntos en su ficha, en «Dónde contesta».
- Debajo verás cuántos [flujos](/docs/flujos) escuchan solo ese número; se asignan desde el propio flujo.

## Con tu propia app de Meta

Si prefieres usar tu propia app de desarrollador de Meta (o mientras la plataforma no tenga aún la aprobación de Meta para conectar el número de tu empresa), el número se añade **a mano**:

1. En [developers.facebook.com](https://developers.facebook.com) crea una app de tipo **Negocio** y añádele el producto **WhatsApp**.
2. En **Ajustes › Integraciones → Tu propia app de Meta**, pega el **App ID**, el **App secret** (Configuración › Básica de tu app) y un **verify token** que inventes tú. Guarda.
3. En tu app → WhatsApp → Configuración → **Webhooks**: URL de devolución de llamada = la que te muestra esa pantalla (`https://api.driony.com/api/v1/webhooks/whatsapp/tu-empresa`) y el verify token que guardaste. **Guarda primero en Driony y después pulsa «Verificar y guardar» en Meta**: Meta comprueba el token en ese momento. Suscribe `messages` (y `message_echoes`).
4. En **WhatsApp → Añadir un número a mano**: el *Phone number ID*, el *WABA ID* y un token **permanente** (usuario del sistema con los permisos `whatsapp_business_messaging` y `whatsapp_business_management`).

Con tu propia app el número trabaja en **modo API**: se atiende solo desde el CRM. La Coexistencia con el celular no se puede activar por esta vía: solo la habilita Meta a través de un proveedor aprobado, con el botón de la plataforma (ver «Quién puede activarla», más arriba).

## La ventana de 24 horas

Es una regla de WhatsApp, no del CRM: puedes escribir libremente a quien te haya escrito en las **últimas 24 horas**. Pasado ese tiempo, solo puedes iniciar con una **plantilla aprobada por Meta** ([Difusiones y plantillas](/docs/difusiones)). La bandeja te lo indica y te ofrece enviar una plantilla.

## Clientes con usuario de WhatsApp

WhatsApp permite usar un **nombre de usuario** («@tienda.ana») en lugar de mostrar el número. Si un cliente lo usa y Meta no puede compartir su número, te escribe igual: en la bandeja aparece con su nombre y su **@usuario** en lugar del teléfono, y el agente, los flujos y tu equipo le contestan como a cualquiera.

Meta comparte el número si le escribiste o te escribió en los últimos 30 días, o si está en la agenda de tu negocio. Cuando llega, el mismo contacto pasa a tener su número, sin duplicarse. A quien solo tienes por su usuario no se le puede llamar por teléfono, y las plantillas de autenticación (códigos de un toque) necesitan el número.

## Problemas frecuentes

| Lo que ves | Qué es |
|---|---|
| Meta dice **«la app de socio no tiene los permisos avanzados…» (#2655111)** al abrir el registro | No debería pasar: Driony ya está aprobada por Meta. Reintenta en unos minutos y, si se repite, escríbenos desde Ayuda › Reportar un error. Mientras tanto puedes conectar con tu propia app. |
| Meta dice **«No se pudo validar la URL de devolución de llamada o el token de verificación»** | El token escrito en Meta no es el que Driony espera, o la URL no es exactamente la de la pantalla. Con tu propia app: guarda el verify token en Ajustes › Integraciones antes de verificar en Meta, y copia la URL con el botón. En la app de la plataforma: el token es `WHATSAPP_VERIFY_TOKEN` del servidor, y la URL `https://api.driony.com/api/v1/whatsapp/webhook`. |
| **«Dominio de host desconocido de JSSDK»** | Solo puede pasar si abres el conector fuera de `driony.com`. Vuelve a pulsar el botón desde tu panel. |
| El número aparece con **«Token caducado»** | Pegaste un token temporal (caduca en 24 h). Genera uno permanente de usuario del sistema y pulsa **Actualizar token**. |
| Envías pero **no recibes** | Pulsa **Probar** en el número: el diagnóstico dice qué falla (token, número fuera de la API, cuenta sin suscribir a la app, webhook de la app sin URL o sin campos, o que Meta nunca ha enviado nada). En coexistencia la app de Meta necesita los campos `messages`, `smb_message_echoes`, `smb_app_state_sync` e `history`. Con app propia, además la URL y el verify token tienen que coincidir. |
| Con la app propia, **la cuenta de WhatsApp no está suscrita** a tu app | Compruébalo con `GET /{waba-id}/subscribed_apps`; Driony lo hace al añadir el número, pero Meta a veces lo exige de nuevo. |
| Meta dice que **el número ya está en uso** (#3441070) | Elegiste «Un número nuevo, solo para Driony» con un número que ya está en WhatsApp. Vuelve y elige «El número que ya uso en mi celular» (desde el plan Inicial), o usa un número que no tenga WhatsApp. |
| Quiero **Coexistencia** con mi propia app o con un token a mano | No es posible: Meta solo la activa a través de un proveedor tecnológico aprobado (Embedded Signup). Con app propia el número trabaja en modo API. |
