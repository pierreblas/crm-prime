# Cobro de los planes con Flow, listo para otras pasarelas

Aprobado el 30-11-2026 («Aprobar y construir»). Pedido: «ahora vamos con los planes, configuraremos Flow para el tema de suscripciones, dejarlo preparado para otras pasarelas más adelante igual, recuerda».

## Por qué

Hoy no hay cobro: el plan lo cambia el operador a mano desde la consola, en Ajustes › Plan el cliente solo tiene un botón para escribir por correo, y cuando pasa «Pagado hasta» no ocurre nada. Cada venta de plan depende de que alguien esté atento. Se quiere que una empresa elija su plan, pague y quede activa sola; que se renueve sola; y que el día que haga falta otra pasarela (otro país, otra comisión) se sume sin rehacer nada.

«Flow» aquí es la pasarela de pagos (flow.cl), no los flujos de automatización de Driony. En el código se llama siempre «billing» y «pasarela» para no confundirlos.

## Lo que decidió el dueño (30-11-2026)

| Tema | Decisión |
|---|---|
| Cómo se renueva | Tarjeta guardada con cobro automático, y pago por enlace para quien no quiera tarjeta |
| Cuenta de Flow | Flow Perú, que cobra en soles y en dólares: se cobra el precio en dólares tal cual (confirmado el 1-12-2026: la cuenta está en dólares) |
| Si no se paga | 7 días de gracia con su plan; después pasa a Gratis sin borrar nada |
| Tokens extra de IA | También se compran con Flow |
| Diseño | Preparado para otras pasarelas |

## Lo que verá el cliente

Solo los administradores pagan. Todo ocurre en **Ajustes › Plan**:

```
Tu plan: Pro · pagado hasta el 30 de diciembre
Se renueva sola el 30 dic por USD 49 · Visa ••0366
                              [Cambiar tarjeta]  [Cancelar renovación]

Planes      Cada mes | Cada 6 meses −10 % | Cada año −20 %
  Inicial USD 19 [Elegir]   Pro USD 49 (tu plan)   Empresa USD 149 [Elegir]

Al elegir un plan:
  ¿Cómo quieres pagar?
   (•) Con tarjeta: se renueva sola
   ( ) Pago único (con tarjeta en la página de Flow): te avisamos antes de vencer
                                                    [Ir a pagar USD 49]

Tokens extra de IA    20 M · USD 12 [Comprar]    60 M · USD 29 [Comprar]

Pagos
  30 nov   Plan Pro, 1 mes         USD 49   Pagado      Visa ••0366
  30 nov   Tokens extra, 20 M      USD 12   Pagado      Tarjeta de crédito
```

- **Con tarjeta**: va a Flow a registrar la tarjeta, vuelve a Driony y se le cobra el primer periodo. Desde ahí se renueva sola.
- **Pago único**: va a Flow, paga con el medio que quiera y vuelve. El plan queda activo hasta el fin del periodo; antes de vencer recibe avisos con el botón para pagar el siguiente.
- El plan se activa **cuando Flow confirma el pago**, no al volver de la página de Flow. Si la confirmación tarda, la pantalla dice «Estamos confirmando tu pago» y se actualiza sola.
- El enlace para escribir por correo se queda, más pequeño, para quien quiera pagar por transferencia directa.

## Reglas de cobro

Precios, periodos y descuentos son los de `packages/shared/src/plans.ts` (`PLANS`, `BILLING_PERIODS`, `periodPrice`) y los paquetes de `AI_PACKS`. Nada de eso se copia a la pasarela.

1. **Primer pago.** El periodo empieza el día que se confirma el pago y dura 1, 6 o 12 meses de calendario (30 nov + 1 mes = 30 dic; 31 ene + 1 mes = último día de febrero). Si la empresa estaba en la prueba de 15 días, el periodo pagado empieza ese mismo día.
2. **Renovación con tarjeta.** Al llegar el fin del periodo se cobra la tarjeta guardada. Si el cobro pasa, el periodo se alarga. Para periodos de 6 y 12 meses, siete días antes llega un correo avisando de cuánto y cuándo se va a cobrar.
3. **Renovación sin tarjeta.** Avisos por correo 7 y 3 días antes y el mismo día, con el botón que lleva a Ajustes › Plan para pagar.
4. **Sin pago: 7 días de gracia.** Al vencer sin pago la suscripción queda «pendiente de pago» y la empresa conserva su plan. Con tarjeta se reintenta el cobro los días 3 y 6. Cada fallo avisa por correo y en un aviso dentro del panel, con el motivo que dé la pasarela. El día 7 la empresa pasa a **Gratis** como al terminar la prueba: no se borra ni se desconecta nada, solo se frena añadir. Si paga durante la gracia, el nuevo periodo cuenta desde el vencimiento, no desde el día en que pagó.
5. **Cancelar la renovación.** No se cobra más; el plan sigue hasta el fin de lo pagado y ese día pasa a Gratis, sin días de gracia. Se puede reactivar antes de esa fecha.
6. **Subir de plan** (mismo periodo): efecto inmediato. Se cobra la diferencia por el tiempo que queda: `(precio nuevo − precio actual) × días que quedan / días del periodo`, con dos decimales. La fecha de renovación no cambia. Ejemplo: de Inicial a Pro mensual con medio mes por delante, USD 15.
7. **Bajar de plan o cambiar de periodo**: se aplica en la próxima renovación; hasta entonces sigue lo pagado. Sin devoluciones.
8. **Durante la gracia** no se puede cambiar de plan: primero se paga lo pendiente.
9. **Tokens extra.** Pago único. Con tarjeta guardada se confirma con un clic y se cobra al momento; sin tarjeta, va a Flow. Al confirmarse el pago el paquete aparece solo, con las reglas de siempre (vale 6 meses, se gasta después del cupo del plan).
10. **Quitar la tarjeta.** Se puede en cualquier momento; la suscripción pasa a renovarse por enlace.

## Cómo se guarda

Driony es quien sabe qué plan tiene cada empresa y cuándo toca cobrar. La pasarela solo guarda la tarjeta y mueve el dinero. Cuatro tablas nuevas, por empresa y con el mismo aislamiento que el resto (RLS):

- **`billing_customers`** (una por empresa y pasarela): el identificador de la empresa en la pasarela y, si guardó tarjeta, su marca y sus últimos cuatro dígitos (nunca el número). Va aparte de la suscripción porque una empresa en Gratis también puede guardar tarjeta para comprar tokens.
- **`billing_subscriptions`** (una por empresa): plan y periodo, estado (`active`, `past_due`, `ended`), inicio y fin del periodo en curso, si se canceló la renovación, plan y periodo pedidos para la próxima renovación, pasarela, cuándo toca el próximo intento de cobro y cuántos van.
- **`billing_payments`** (cada cobro, pagado o no): qué se cobra (plan con su periodo, o paquete de tokens), motivo (primer pago, renovación, subida de plan, tokens), importe y moneda, estado (`pending`, `paid`, `failed`, `canceled`, `expired`), si fue cobro automático o pago en la página de la pasarela, medio de pago, el periodo que cubre, las referencias de la pasarela, el motivo del fallo y quién lo inició. Su identificador es la orden que se envía a la pasarela, así que un mismo cobro no puede existir dos veces.
- **`billing_events`**: bitácora de lo que pasó (avisos recibidos de la pasarela, cambios de estado, avisos enviados), para el operador y para no repetir avisos.

`Organization.plan` y `planExpiresAt` siguen siendo lo que lee el resto de Driony: el cobro los escribe al confirmarse un pago y al terminar la gracia. Nada más del producto cambia.

## La pasarela

Una interfaz pequeña, `BillingGateway`, y una implementación por pasarela:

| Función | Para qué | En Flow |
|---|---|---|
| `ensureCustomer` | dar de alta a la empresa como cliente | `customer/create` |
| `startCardRegistration` / `finishCardRegistration` | guardar la tarjeta | `customer/register` → `customer/getRegisterStatus` |
| `removeCard` | quitarla | `customer/unRegister` |
| `chargeSavedCard` | cobro automático | `customer/charge` |
| `createCheckout` | pago en la página de la pasarela | `payment/create` |
| `getPayment` | preguntar cómo quedó un pago | `payment/getStatus` |

- Se elige con `BILLING_GATEWAY` (`flow`; `fake` para pruebas y desarrollo, como el modelo simulado de la IA). Cada pago y cada suscripción guardan con qué pasarela se hicieron: al cambiar de pasarela el historial se conserva y las empresas con tarjeta la registran de nuevo en la nueva.
- Sumar una pasarela es escribir esas siete funciones y sus rutas de aviso. Planes, precios, gracia, reintentos y avisos no se tocan.
- **Flow**: cada llamada va firmada (HMAC-SHA256 con la clave secreta sobre los parámetros ordenados). Flow avisa con una llamada que solo trae un `token`; Driony **nunca confía en el aviso**: vuelve a preguntar a Flow el estado con ese token y compara importe y moneda con lo que había pedido antes de dar nada por pagado.
- Rutas públicas (sin sesión) en la API, bajo `API_PUBLIC_URL`: confirmación del pago, vuelta del navegador tras pagar y vuelta tras registrar la tarjeta. La vuelta redirige a `https://<empresa>.<dominio>/settings?tab=plan`, armada con el subdominio de la empresa del pago, nunca con un dato de la petición.
- **Barrido cada pocos minutos** (el mismo patrón de temporizador que ya usan seguimientos, citas y descuentos): cobra las renovaciones que tocan, reintenta, envía avisos, baja a Gratis al acabar la gracia y vuelve a preguntar por los pagos que siguen pendientes, por si un aviso de Flow se perdió. Sin la ruta de confirmación el sistema sigue funcionando, solo tarda unos minutos más.

Variables del servidor: `BILLING_GATEWAY`, `BILLING_CURRENCY` (USD), `BILLING_GRACE_DAYS` (7), `BILLING_FLOW_API_KEY`, `BILLING_FLOW_SECRET_KEY`, `BILLING_FLOW_API_URL` (pruebas: `https://sandbox.flow.cl/api`; real: `https://www.flow.cl/api`). Sin pasarela configurada, y en una instalación propia, Ajustes › Plan queda como hoy.

## Seguridad

- Las claves de Flow viven solo en el entorno del servidor: ni en la base, ni en registros, ni en el navegador.
- De la tarjeta se guarda marca y cuatro dígitos; el número y el código nunca pasan por Driony.
- Un pago se aplica una sola vez: el paso de `pending` a `paid` se hace en una única operación de la base, así dos avisos a la vez no activan ni alargan dos veces.
- Un aviso con importe o moneda distintos de lo pedido no activa nada y queda en la bitácora.
- Iniciar un pago, cambiar la tarjeta y cancelar lo hace solo un administrador de esa empresa; crear pagos tiene límite de frecuencia.
- Las cuatro tablas entran en la prueba de aislamiento entre empresas.

## Avisos

Por correo a los administradores activos de la empresa (el correo del sistema, el mismo del código de alta) y, cuando hay algo pendiente, un aviso dentro del panel:

pago recibido · renovación próxima (periodos largos, 7 días antes) · toca pagar (sin tarjeta: 7 y 3 días antes y el día) · cobro fallido con su motivo · queda un día de gracia · pasaste a Gratis · renovación cancelada.

## Consola del operador

En la ficha de cada empresa, una sección «Cobros»: estado de la suscripción, tarjeta (marca y dígitos), próximos pasos y los últimos pagos con su estado. Cambiar el plan y la fecha a mano sigue funcionando igual, para transferencias directas y casos especiales.

## Lo que no cambia y lo que no entra

- **Las empresas que hoy llevas a mano no se tocan.** El barrido solo actúa sobre empresas con suscripción creada por este sistema: nadie baja a Gratis por sorpresa el día del despliegue.
- Precios, planes, cupos, la prueba de 15 días y la instalación propia quedan igual.
- No entra: comprobantes electrónicos (boleta o factura), devoluciones automáticas (se hacen en el panel de Flow y se ajusta el plan en la consola), cupones, precios en otras monedas y pago de implementaciones.

Lo que haría de esto un fracaso aunque «funcione»: cobrar dos veces lo mismo, bajar a Gratis a quien pagó, o activar un plan sin pago confirmado.

## Por confirmar en las pruebas con Flow

1. **Cobro automático en dólares.** La documentación de Flow solo nombra pesos chilenos y UF en el cobro a tarjeta guardada. El dueño confirmó el 1-12-2026 que su cuenta de Flow está en dólares, así que se cobra en USD (lo que ya hace el código por omisión), pero hay que verlo funcionar en el entorno de pruebas. Driony no convierte nada: manda el precio en dólares tal cual y, si el cliente paga con una tarjeta en otra moneda, convierte su banco. Si el cobro automático no aceptara dólares, la salida sería cobrar en soles, y eso **sí es un cambio de código**: una tabla de precios en soles para planes y paquetes. Cambiar solo `BILLING_CURRENCY=PEN` cobraría S/ 49 por Pro.
2. Los números de estado de un pago (pendiente, pagado, rechazado, anulado) no están escritos en la referencia: se fijan contra el entorno de pruebas.
3. Si Flow pone un tope diario a los cobros automáticos de la cuenta.

## Opciones que se miraron

1. **Driony lleva la suscripción; la pasarela guarda la tarjeta y cobra** (elegida). Otra pasarela son siete funciones. A cambio, reintentos y avisos son de Driony.
2. **El motor de suscripciones de Flow** (planes y suscripciones dentro de Flow). Menos código al inicio, pero las nueve combinaciones de plan y periodo se crearían en Flow y otra vez, distintas, en cada pasarela; subir de plan, la gracia y los avisos seguirían las reglas de Flow; y los tokens extra y el pago por enlace necesitarían igual el camino 1.
3. **Solo enlaces de pago, sin tarjeta**: lo más corto, pero nadie se renueva solo. Descartada por el dueño.

## Lo que hace falta del dueño

- Las claves del entorno de pruebas de Flow (sandbox.flow.cl › Mis datos), puestas por él mismo en el `.env` del servidor de desarrollo. No hace falta pegarlas en ningún chat.
- Para el día real: las claves de producción en el servidor y `API_PUBLIC_URL` definida.

## Pasos

1. **Base y pago único.** Tablas con su aislamiento, interfaz de pasarela, pasarela simulada y la de Flow (firma, pago, consulta). Elegir plan → pagar en Flow → confirmación → plan activo. Historial de pagos en Ajustes › Plan.
2. **Tarjeta y renovación.** Registrar, cambiar y quitar la tarjeta; cobro automático; barrido de renovaciones, reintentos, gracia y bajada a Gratis; cancelar y reactivar.
3. **Cambios de plan y tokens extra.** Subida con diferencia, bajada y cambio de periodo en la renovación, compra de paquetes.
4. **Avisos, consola y textos.** Correos, aviso en el panel, sección «Cobros» en la consola, página de precios y documentación de planes.
5. **Pruebas con Flow de verdad** en su entorno de pruebas, con las tarjetas de prueba de Perú (aceptada y rechazada), incluido el cobro en dólares.

Cada paso lleva sus pruebas automáticas con la pasarela simulada: alta, renovación que pasa y que falla, gracia y bajada, cancelación, subida con diferencia, paquetes, un aviso repetido, un aviso con importe cambiado y el aislamiento entre empresas.

## Detalles menores, ya resueltos

- En Flow, el cliente es la empresa: se da de alta con el nombre de la empresa y el correo del administrador que paga.
- Si la tarjeta se registra pero el primer cobro falla, la tarjeta queda guardada, el plan no se activa y la pantalla ofrece reintentar o pagar con pago único.
- Un pago en la página de Flow que nadie termina caduca a las 24 horas. Pedir otro pago por lo mismo anula el anterior que seguía pendiente.
- Una subida de plan cuya diferencia sea menor de USD 1 no se cobra.
- La renovación se intenta a la hora en que vence el periodo; el barrido corre cada 10 minutos.
- Si el operador cambia a mano el plan de una empresa con suscripción, manda lo que puso hasta la siguiente renovación; desde la consola puede también cancelar esa suscripción.
- Los vendedores ven el plan como hoy, sin botones de pago.
- Textos en español: Ajustes › Plan y la consola todavía no están traducidos, y los correos del sistema no saben el idioma de cada persona.

## Decisiones tomadas por Claude, para revisar

- El periodo pagado empieza el día del pago, también si la empresa estaba en la prueba.
- Subir de plan cobra solo la diferencia por el tiempo que queda; bajar de plan y cambiar de periodo esperan a la renovación.
- Reintentos con tarjeta los días 3 y 6 de la gracia; avisos sin tarjeta 7 y 3 días antes y el día.
- Cancelar la renovación termina en Gratis el día que vence lo pagado, sin gracia.
- Se cobra el precio publicado tal cual: no se suma IGV aparte.
- Las empresas activadas a mano quedan fuera del cobro automático hasta que ellas mismas paguen desde Ajustes › Plan.
- Los comprobantes electrónicos quedan fuera de este trabajo.
