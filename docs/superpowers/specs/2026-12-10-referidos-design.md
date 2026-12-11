# Referidos: USD 5 para quien llega y USD 5 al mes para quien recomienda

Fecha: 10-12-2026 · Estado: aprobado por el dueño el 10-12-2026 («dale»), tras confirmar que el premio es siempre descuento y nunca un pago hacia fuera

## Por qué

Hoy una empresa que está contenta con Driony no tiene ningún motivo ni ningún camino para traer a otra: no hay enlace propio, no hay premio y el registro no sabe quién recomendó a quién. Se quiere que los clientes traigan clientes, que el premio se aplique solo en el cobro y que el operador vea en la consola qué referidos hay y cuánto descuento se está dando.

## Lo que decidió el dueño (10-12-2026)

| Tema | Decisión |
|---|---|
| Qué se hace | Un sistema de referidos dentro de Driony |
| Premio | «Por ahora reducción de 5 dólares» |
| El resto de las reglas | «Lo que creas conveniente»: las eligió Claude y están marcadas al final para revisar |
| Consola | Tiene que verse también en el admin, con lo de cobros («facturaciones y eso») |

## Las reglas, en corto

1. Cada empresa tiene **un enlace propio** para recomendar Driony.
2. Quien crea su cuenta con ese enlace recibe **USD 5 de saldo de bienvenida**: se le descuenta en su primer pago de un plan.
3. Quien recomendó gana **USD 5 de saldo por cada mes de plan que su referido paga**, mientras siga pagando. Con 4 referidos pagando, el plan Inicial (USD 19) sale gratis; con 10, el Pro (USD 49).
4. El saldo **se descuenta solo** de los pagos de plan de la empresa. Nunca se entrega en dinero y la factura nunca queda en negativo: lo que sobra se guarda para el siguiente pago.
5. El premio se gana **cuando el pago del referido está confirmado**, nunca al registrarse.

## Lo que verá el cliente

Solo los administradores. En **Ajustes › Plan**, un bloque nuevo al final de la página (después de los pagos), y bajo el plan actual una línea con el saldo y un enlace que baja a él:

```
Recomienda Driony
Tu enlace   https://driony.com/?ref=K7M2QX        [Copiar]  [Enviar por WhatsApp]

Quien cree su cuenta con tu enlace paga USD 5 menos en su primer pago.
Tú ganas USD 5 de saldo por cada mes que esa empresa pague su plan.
El saldo se descuenta solo de tu plan.                    [Condiciones]

Tu saldo: USD 15                       Ganado hasta hoy: USD 35

Tus referidos
  Ferretería Lima SAC     desde el 3 dic     Pagando · te da USD 5 al mes
  Clínica Sonrisa         desde el 8 dic     En prueba
  Estudio Rojas           desde el 10 nov    Dejó de pagar
```

Al pagar, el resumen muestra el descuento antes de ir a la pasarela:

```
Plan Pro, 1 mes            USD 49
Saldo de referidos        −USD 15
Pagas                      USD 34                         [Ir a pagar USD 34]
```

En **Pagos**, cada pago con saldo lo dice: «Plan Pro, 1 mes · USD 34 (USD 49 − USD 15 de saldo)». Un periodo cubierto entero con saldo aparece como «Pagado con saldo».

Del referido, quien recomienda ve solo el nombre de la empresa, la fecha y el estado. Nunca su plan, lo que paga ni sus datos.

**Quien llega con el enlace** ve, en las páginas públicas y en el registro, una franja: «Te recomienda Ferretería Lima SAC: USD 5 menos en tu primer pago». Tras crear la cuenta, en Ajustes › Plan aparece «Tienes USD 5 de saldo de bienvenida».

## Reglas completas

**El enlace**

- El código es propio de cada empresa (6 a 8 letras y números, sin caracteres que se confundan), distinto del subdominio. Se crea la primera vez que hace falta y no cambia.
- `?ref=CÓDIGO` funciona en cualquier página pública (portada, precios, `/empieza`, registro). Se guarda en una cookie propia por 30 días, igual que los UTMs de la publicidad (`apps/web/src/lib/ad-touch.ts` y el middleware que la escribe); gana el último enlace con el que llegó. La web lee la cookie en el servidor y manda el código a la API.
- La ruta de alta de la API es pública y recibe el código en el cuerpo, así que **es la API la que decide**: comprueba que el código existe, que la empresa está activa y la regla contra recomendarse a sí mismo. El código no es secreto; lo que se protege son las reglas.
- El referido y el saldo de bienvenida se guardan **en la misma operación que crea la cuenta**. No van como la atribución de publicidad, que se guarda después por un evento cuyos fallos se callan: aquí un fallo así perdería el referido y los USD 5 sin que nadie lo viera.
- Un código que no existe o de una empresa desactivada no hace nada: ni franja ni saldo, y el registro sigue normal.
- Se guarda aparte de la publicidad: una cuenta puede tener a la vez anuncio y referido.
- El referido queda fijado al crear la cuenta y la empresa no puede cambiarlo. El operador sí puede ponerlo o quitarlo a mano desde la consola (ventas cerradas por fuera). Ponerlo a mano no da el saldo de bienvenida (el operador puede sumarlo con «Ajustar saldo»); los pagos que se confirmen desde ese momento sí dan premio. Quitarlo no toca el saldo ya ganado.
- Una empresa desactivada no gana premio.
- Quien llega recomendado y, en vez de crear la cuenta, **manda la solicitud de `/empieza`**: la solicitud guarda quién lo recomendó y la pestaña «Publicidad» lo muestra («Recomendado por…»). No da saldo por sí sola; sirve para que el operador ponga el referido a mano cuando esa venta se cierre.

**El saldo de bienvenida (quien llega)**

- USD 5, una vez, al crear la cuenta con un código válido. No caduca.
- La prueba de 15 días de Pro sigue igual. El saldo se usa en el primer pago de plan, sea del periodo que sea.

**El premio (quien recomienda)**

- Por cada pago de plan del referido que se confirma, de motivo «primer pago» o «renovación»: USD 5 × los meses que cubre ese pago (1 mes: USD 5; 6 meses: USD 30; un año: USD 60). El descuento por periodo largo del referido no reduce el premio.
- Cuenta también si el referido cubrió ese pago con su propio saldo.
- Las subidas de plan (que cobran solo la diferencia) y los paquetes de tokens no dan premio.
- Sin tope de tiempo: dura mientras el referido siga pagando. Si deja de pagar y vuelve, el premio vuelve con sus pagos.
- Solo cuentan pagos en línea. Una empresa cuyo plan lleva el operador a mano no genera premio sola; el operador puede sumar saldo desde la consola.
- El premio se registra una sola vez por pago, aunque la pasarela avise dos veces.

**Cómo se gasta el saldo**

- Se aplica solo, sin que el cliente haga nada, en todo pago de **plan**: primer pago, renovación (automática o por enlace) y subida de plan. No se aplica a los paquetes de tokens.
- Se descuenta `mínimo(saldo, importe)`. Si lo que queda por cobrar es menos de USD 1, no se cobra (la misma regla que ya tiene la subida de plan): el periodo se da por pagado.
- Un pago que queda en cero **no pasa por la pasarela**: se confirma al momento como «Pagado con saldo» y hace todo lo que hace un pago confirmado (alarga el periodo, activa el plan, da el premio a quien recomendó a esa empresa).
- **Una renovación que el saldo cubre entera se renueva sola, con o sin tarjeta guardada.** Hoy, sin tarjeta, la renovación solo existe cuando el cliente la inicia, y si nadie lo hace la empresa baja a Gratis a los 7 días: con el saldo cubriéndola, el barrido la renueva al vencer, sin clic y sin correos de «toca pagar». Si canceló la renovación, no se renueva ni se gasta saldo.
- Si el saldo cubre solo una parte: con tarjeta se cobra el resto; sin tarjeta, los avisos de «toca pagar» piden el resto.
- Si la empresa está en los días de gracia y su saldo pasa a cubrir lo que debe (un premio, un ajuste del operador o un pago que devolvió su saldo), el siguiente barrido la renueva con saldo, y no recibe el aviso de «último día para pagar».
- El saldo usado se aparta al crear el pago. Si ese pago deja de estar pendiente sin pagarse, **por el camino que sea**, el saldo vuelve entero: fallo, caducidad, y también cuando otro pago nuevo lo anula. Una empresa no puede tener saldo apartado en dos pagos pendientes a la vez: empezar un pago nuevo suelta lo apartado por el anterior (hoy un pago con tarjeta abandonado en el registro de la tarjeta sigue pendiente hasta 24 horas). Nunca se gasta dos veces.
- **Antes de cobrar, el cliente ve la cifra.** El servidor da el desglose (precio, saldo, a pagar) y la pantalla lo enseña antes del clic que cobra. Esto no existe hoy: la subida de plan dice «Pagar la diferencia» sin importe y con tarjeta guardada se cobra al hacer clic.
- **Se cobra la cifra que se vio, o no se cobra.** El pedido de pago lleva el importe mostrado; si en ese instante el importe ya es otro (el saldo cambió entre medias), no se crea ningún pago ni se toca la tarjeta: la pantalla avisa y enseña la cifra nueva.
- No caduca, no se convierte en dinero, no se pasa a otra empresa. Sin devoluciones.
- Todo lo que anuncia un cobro futuro (el estado en Ajustes › Plan, los correos de renovación próxima, «toca pagar», fin de prueba) muestra lo que se va a cobrar de verdad con el saldo de ese momento.

**Quién participa**

- Cualquier empresa de la nube puede recomendar, también en Gratis o en prueba (su saldo espera a que pague un plan).
- Solo existe en la nube con el cobro en línea activo. En una instalación propia, o sin pasarela, el bloque no aparece.

## Lo que verá el operador

**Pestaña nueva «Referidos»** en la consola, junto a «Publicidad»:

```
Referidos: 23      Pagando: 9      Saldo dado este mes: USD 45
Descontado en cobros este mes: USD 30      Saldo sin usar (todas): USD 85

Fecha    Recomendó          Empresa nueva          Estado     Plan       Generado
8 dic    Ferretería Lima    Clínica Sonrisa        En prueba  Pro        —
3 dic    Estudio Rojas      Ferretería Lima SAC    Pagando    Inicial    USD 10
```

Filtro por estado; un clic abre la ficha de la empresa. «Generado» es el saldo que ese referido le ha dado a quien lo recomendó.

**En la ficha de cada empresa**, un bloque «Referidos»:

- Su enlace, quién la recomendó (con botón para ponerlo o quitarlo) y a cuántas recomendó.
- Su saldo y sus movimientos: bienvenida, premio (por qué empresa y qué pago), usado (en qué pago), devuelto, ajuste.
- **«Ajustar saldo»**: sumar o restar con una nota obligatoria. Queda en el diario de la consola.

**En «Cobros en línea»** de la ficha, cada pago muestra precio, saldo usado y lo cobrado.

El MRR de la consola hoy se calcula con el precio de lista de cada plan, no con lo cobrado: no se toca. La cifra «Descontado en cobros este mes» es la que dice cuánto de ese MRR no entró por referidos.

## Cómo se guarda

- **`organizations.referralCode`**: el código de la empresa, único.
- **`referrals`** (una fila por empresa referida, como mucho): quién recomendó, la empresa nueva, el código usado, cuándo, cuándo pagó por primera vez y si lo puso el operador. Une dos empresas: la empresa que recomienda puede leer solo sus filas y solo nombre, fecha y estado de la otra; la referida no ve la fila. Nada de una empresa se filtra a la otra por esta tabla.
- **`billing_credits`** (los movimientos del saldo, por empresa): importe en centavos con signo, tipo (`welcome`, `reward`, `applied`, `returned`, `adjust`), el referido y el pago con el que se relaciona, nota y quién lo hizo. El saldo es la suma. Un mismo premio o un mismo uso no puede existir dos veces (único por tipo y pago).
- **`billing_payments`** gana dos columnas: el precio antes del saldo y el saldo usado. `amountCents` sigue siendo **lo que se cobra en la pasarela**, así la comprobación de importe de `settle()` no cambia.
- El estado de un referido (en prueba, pagando, dejó de pagar, en Gratis) se calcula del plan y la suscripción de la empresa referida; no se guarda.

Las tablas nuevas entran en la prueba de aislamiento entre empresas. Lleva migración de base.

Los importes (USD 5 de bienvenida, USD 5 por mes) viven en `packages/shared` junto a los planes, como constantes: cambiarlos, o poner un tope de meses por referido, es tocar un número.

## Dónde toca el cobro de hoy

- El importe de un pago de plan se decide en `billing.service.ts`: en `decide()` (primer pago y renovación por enlace, con `planPriceCents`), en `processRenewal()` (cobro automático, con `planPriceCents`) y en la subida de plan, cuyo importe viene de `planChange` (`billing.logic.ts`) y `upgradeCents` (`packages/shared/src/billing.ts`). En los tres se resta el saldo.
- `renewalAction` (`billing.logic.ts`) hoy devuelve «esperar el pago» cuando no hay tarjeta: gana el caso nuevo de renovar con saldo.
- `settle()` es donde un pago pasa a pagado en una sola operación de la base, acotada a la empresa que paga. El premio es una fila de **otra** empresa, y esa operación no puede escribirla sin abrir el aislamiento justo en el cobro. Por eso el premio se escribe **justo después de confirmarse el pago**, en un paso aparte y repetible (único por pago), y el barrido de cada 10 minutos repasa los pagos confirmados sin premio por si ese paso no llegó a correr. Ningún premio se pierde y ninguno se da dos veces.
- Un pago sale de pendiente sin pagarse por cuatro caminos, y los cuatro devuelven el saldo: `markFailed`, la caducidad de `recheckPayment()`, la anulación de pagos pendientes al empezar otro en `startCheckout` y la del pago reemplazado en `finishCardRegistration`.
- La decisión de cuánto saldo se aplica y cuánto premio da un pago va en `billing.logic.ts`, como funciones sin base de datos, igual que el resto de reglas del cobro.
- El registro (`apps/web/src/app/signup/actions.ts` → `/organizations/register`) ya manda la atribución de publicidad leída de la cookie; el código de referido viaja igual.

## Abuso

- El premio solo nace de un pago confirmado, y siempre es menor que ese pago: crear cuentas falsas no da nada, y pagar una cuenta falsa cuesta más de lo que devuelve.
- No vale recomendarse a sí mismo: si el correo o el WhatsApp del administrador de la cuenta nueva ya es de un usuario de la empresa que recomienda, la cuenta se crea igual pero sin referido. La regla vive en la API. El WhatsApp solo está guardado para administradores dados de alta desde el 09-12-2026: para los anteriores cuenta solo el correo, y se acepta así.
- Los ajustes a mano del operador quedan en el diario con su nota.
- El operador puede quitar un referido o restar saldo si ve abuso. Las condiciones lo dicen.

## Avisos

- A los administradores de quien recomienda, la primera vez que un referido paga: «Ferretería Lima SAC ya paga su plan: ganaste USD 5 de saldo y ganarás USD 5 por cada mes que siga». Un solo correo por referido, no uno por mes.
- El correo de «pago recibido» y los de renovación muestran el saldo usado cuando lo hay.

## Lo que no entra

- Afiliados o socios con comisión en dinero (agencias, consultores): es otro programa, con pagos hacia fuera.
- Premios por escalones, cupones o códigos promocionales generales.
- Saldo para paquetes de tokens.
- Una lista general de todos los cobros en la consola: hoy los cobros se ven solo dentro de la ficha de cada empresa, y esto no lo cambia.
- El correo o la campaña para anunciar el programa a los clientes actuales.
- Comprobantes: como hoy, quien necesite factura escribe.

## Lo que sería un fracaso aunque funcione

- Gastar el mismo saldo dos veces, o perderlo cuando un pago falla.
- Dar premio por un pago que no se confirmó, o dos veces por el mismo.
- Cobrar a alguien un importe distinto del que vio antes de pagar.
- Que una empresa vea de otra algo más que su nombre, la fecha y el estado.
- Que el programa cambie algo para las empresas que no lo usan: sin saldo, todo cobra exactamente como hoy.

## Formas que se miraron

| | Qué es | A favor | En contra |
|---|---|---|---|
| **A. Saldo con movimientos (elegida)** | Cada pago confirmado del referido suma saldo a quien recomendó; el saldo se resta de sus pagos | Solo se premia dinero que ya entró; sirve igual para mes, 6 meses y año; la bienvenida y los ajustes del operador son el mismo mecanismo; todo queda trazado | Una tabla más y el cuidado de apartar y devolver saldo |
| B. Contar en cada renovación | Al renovar, se cuentan los referidos que pagan y se resta USD 5 por cada uno | Menos piezas | En periodos de 6 y 12 meses se descuenta por adelantado por referidos que pueden irse al mes siguiente; la bienvenida necesita otro mecanismo; no hay historial |
| C. Cupones generales | Un sistema de códigos de descuento, con los referidos como un tipo de cupón | Serviría para promociones | Mucho más trabajo para algo que hoy no se pide |

## Por confirmar en las pruebas con Flow

- Si Flow acepta cobros pequeños en dólares (por ejemplo USD 1.20 tras restar el saldo) en el pago en su página y en el cobro a tarjeta guardada. Si tuviera un mínimo mayor que USD 1, el umbral de «no se cobra» sube a ese mínimo.

## Pasos

1. **Saldo.** Tabla de movimientos, columnas del pago, aplicar el saldo en los tres puntos de cobro, pago en cero sin pasarela, apartar y devolver. Con «Ajustar saldo» en la consola ya se puede probar entero.
2. **Referidos.** Código y enlace, cookie, registro, tabla de referidos, saldo de bienvenida, premio al confirmarse el pago, regla contra recomendarse a sí mismo.
3. **Lo que ve el cliente.** Bloque en Ajustes › Plan, resumen al pagar, pagos, franja para quien llega recomendado, correos, condiciones y ayuda.
4. **Consola.** Pestaña «Referidos», bloque en la ficha, cobros con su desglose, poner y quitar referido a mano.

Cada paso con sus pruebas automáticas con la pasarela simulada: bienvenida en el primer pago; premio por pago mensual, de 6 meses y anual; aviso repetido de la pasarela sin premio doble; renovación que queda en cero con tarjeta y sin tarjeta; renovación cancelada que no gasta saldo; premio que llega en la gracia y salda la deuda; resto menor de USD 1; pago que falla, caduca o es anulado por otro y devuelve el saldo; alta que falla a medias y no deja referido suelto; recomendarse a sí mismo; código inválido; empresa sin saldo cobra como hoy; aislamiento entre empresas.

## Queda a criterio de quien lo construya

Nombres de tablas y columnas, forma exacta del código, textos finales, diseño de los bloques (siguiendo Ajustes › Plan y la consola de hoy), cómo se hace la escritura del premio respetando el aislamiento, y el orden interno de cada paso.

## Decisiones tomadas por Claude, para revisar

- Premio doble: USD 5 una vez para quien llega y USD 5 por mes pagado para quien recomienda.
- El premio de quien recomienda no tiene tope de tiempo.
- Es saldo que se descuenta solo, no un cupón ni dinero; no caduca.
- El saldo vale para pagos de plan, no para tokens.
- Un resto menor de USD 1 no se cobra.
- Una renovación que el saldo cubre entera se renueva sola, también sin tarjeta guardada.
- La solicitud de `/empieza` de alguien que llegó recomendado guarda quién lo recomendó, sin dar saldo.
- El premio cuenta aunque el referido haya pagado con su propio saldo.
- Las subidas de plan no dan premio.
- El enlace lleva a la portada (o a la página que el cliente elija) con una franja que nombra a quien recomienda.
- Quien recomienda ve el nombre de la empresa referida y su estado.
- Cualquier empresa puede recomendar, también en Gratis.
- El operador puede poner o quitar un referido a mano y ajustar saldos.
- No se construye una lista general de cobros en la consola.
- El bloque «Recomienda Driony» va al final de Ajustes › Plan, con una línea bajo el plan actual que lleva a él (debajo del plan habría empujado la tabla de planes).

## Tras la revisión independiente (10-12-2026)

Corregido: el saldo que llega en la gracia por algo que no es un premio no renovaba hasta el final de la gracia (ahora el barrido mira todas las pendientes de pago); y nada ataba el cobro a la cifra mostrada (ahora el pedido lleva el importe visto). Añadida una prueba del camino real del cobro bajo el rol restringido de la base.

Queda abierto, a propósito:

- **El cobro mínimo de Flow.** Con saldo pueden salir cobros desde USD 1. Hay que probar en el entorno de pruebas de Flow un pago de USD 1 a USD 2, por enlace y con tarjeta guardada, antes de abrir el programa. Si Flow tuviera un mínimo mayor, se sube `BILLING_MIN_CHARGE_CENTS`.
- El repaso de premios del barrido mira los 500 pagos más antiguos de los últimos 35 días: basta de sobra hoy; habrá que excluir en la consulta los ya premiados cuando haya cientos de referidos pagando.
- Una empresa desactivada que se reactiva dentro de 35 días recibe los premios de ese periodo.
- La franja pública muestra el nombre de la empresa tal como lo escribió: conviene acotar su largo y limitar las consultas por minuto.
- «Ajustar saldo» no tiene tope de importe (un número absurdo da error en vez de un mensaje).
- Si una renovación con saldo falla a medias, la siguiente pasada cobraría la tarjeta entera y el saldo volvería a las 24 horas.

## Ajustes del programa en la consola (11-12-2026)

Pedido por el dueño el 11-12-2026: preguntó si el programa «se puede gestionar en el admin», pidió una recomendación y aprobó con «sí» la propuesta: un bloque «Ajustes del programa» en la pestaña «Referidos» con un interruptor de encendido y los dos importes editables, antes de subir nada.

Lo que decidió el dueño: que exista ese bloque, con el interruptor y los dos importes; que un cambio de importe valga solo hacia adelante; que apagado no haya enlaces, franja ni saldo de bienvenida nuevos y que el saldo ya ganado se siga usando; y el orden: construirlo, subirlo apagado, probar en Flow un cobro de USD 1 a USD 2 y encenderlo desde la consola.

Cómo quedó:

- Tabla `referral_settings` (migración `20261211120000_referral_settings`): una fila con un JSON validado (`referralSettingsSchema`), de la plataforma y sin RLS, como los ajustes del cotizador.
- **Sin fila guardada el programa está apagado**, con USD 5 y USD 5: al desplegar no se ofrece nada hasta que el operador lo encienda.
- Encendido: como estaba diseñado. Apagado: ningún código lleva a nadie (sin franja, y el alta con un enlace se crea sin referido ni saldo), las empresas no ven su enlace ni se les crea código.
- Los importes de la bienvenida y del premio por mes salen de los ajustes en el momento del alta y del pago. Lo ya dado no se recalcula.
- La consola guarda con `PUT /platform/referrals/settings`; cada cambio queda en el diario con lo de antes y lo de ahora, y antes de guardar se enseña qué cambia.
- La empresa y la franja pública ya no usan cifras fijas: las reciben de la API. La ayuda (`planes.md`) ya no cita importes.

Decisiones de Claude en esta parte, para revisar:

- **Apagado, los referidos que ya existen siguen dando premio** a quien los recomendó. Apagar cierra la entrada de referidos nuevos; no rompe lo prometido a quien ya recomendó. Para cortar un caso concreto está «Quitar» en la ficha de la empresa. Coste si está mal: para parar también los premios habría que añadir un segundo interruptor.
- Los importes van de **USD 1 a USD 50**. No se puede poner cero: un programa sin bienvenida o sin premio pediría otros textos en la franja, el bloque del cliente y los correos.
- Apagado, la empresa que ya tiene saldo o referidos sigue viendo el bloque, con el título «Tus recomendaciones» y un aviso de que el programa está en pausa; la que no tiene nada no ve nada.
- El premio usa el importe que haya **cuando se confirma el pago**, no el de cuando llegó el referido. El repaso del barrido, si repara un premio que faltó después de un cambio de importe, usa el nuevo.
- Poner un referido a mano y «Ajustar saldo» funcionan igual con el programa apagado.
- El filtro por estado de la pestaña pasó a estar junto a la tabla que filtra.

Verificado el 11-12-2026: API 1148/1148 (base RLS recién creada), web 107/107, tipos 4/4; recorrido en el navegador en una demo aislada, 32/32 (apagado de fábrica, encender con USD 10 y USD 7,50, franja, alta, pago, premio, diario, apagar con un referido existente). La prueba del rol restringido de la base escribe y lee los ajustes.

## Lista general de pagos en la consola (11-12-2026)

Quedaba abierta la pregunta de si «facturaciones» era una lista de todos los pagos. El dueño contestó «general también» el 11-12-2026: además de los pagos dentro de la ficha de cada empresa, una lista general.

Lo que decidió el dueño: que exista la lista general en la consola.

Cómo quedó (decisiones de Claude, para revisar):

- Pestaña **«Pagos»**, la segunda, después de «Empresas». Va **mes a mes** (flechas de mes anterior y siguiente; no deja pasar del mes en curso), en la hora del navegador del operador.
- Un pago cuenta en el día en que **se confirmó**; si no se confirmó, en el que se pidió.
- Cifras del mes: **Cobrado** (lo que entró por la pasarela, ya restado el saldo) con el número de pagos confirmados, **Descontado por saldo** de referidos, **Fallidos** y **Por confirmar**.
- Lista del más reciente al más antiguo: fecha y hora, empresa (abre su ficha), qué se pagó, precio, saldo usado y cobrado (las columnas de precio y saldo solo si algún pago de la lista usó saldo), estado con el motivo del fallo a la vista, y medio.
- Filtros por estado (Todos, Pagados, Fallidos, Por confirmar, Sin terminar: anulados y caducados) y búsqueda por empresa. **CSV** de lo que se ve, con día y hora y los importes con punto, para contabilidad.
- Solo lectura: desde aquí no se anula ni se devuelve nada. Sin emisión de comprobantes (sigue en pie «que se contacten si necesitan factura»).
- Tope de 1 000 pagos por mes en la lista; si un mes tiene más, lo avisa y las cifras cuentan todos.
- Si el servidor no tiene el cobro en línea activo, la pestaña lo dice y enseña los pagos que hubo.

Por dentro: `GET /platform/payments?from&to` (las dos fechas o ninguna: el mes en curso), `BillingService.operatorPayments` con `runUnscoped`, `PaymentsPanel.tsx` y sus funciones puras en `platformFormat.ts`.

Verificado el 11-12-2026: API 1153/1153 (base RLS recién creada; la prueba del rol restringido falla si se le quita `runUnscoped`), web 117/117, tipos 4/4; recorrido en el navegador en una demo aislada con pagos de ejemplo de tres empresas, 37/37 y, tras quitar una etiqueta repetida, 35/35 (entre medias un 24/35 por el límite de altas por hora de la demo: el guion daba de alta las empresas otra vez). Sin revisión independiente de este añadido.

## Botón «Invitar» e invitaciones por correo (11-12-2026)

El dueño mandó una captura de referencia (un botón «Invite» en la barra de arriba que abre una ventana con un campo de correos, «Send Invite» e «Invite Link») y dijo: «en referencia puede funcionar así también, con botón arriba que diga invitar».

Lo que decidió el dueño: un botón **«Invitar»** arriba que abra una ventana como la de la referencia.

Cómo quedó (decisiones de Claude, para revisar):

- El botón va en la cabecera del panel, el primero del grupo de la derecha. Lo ven **solo los administradores** (como el plan y el cobro) y **solo con el programa encendido**. En el celular la cabecera no tiene sitio: el mismo botón sale en el menú lateral, con su texto.
- La ventana «Invita a otro negocio»: «Copiar enlace», qué gana cada uno con los importes de hoy, el campo «Correos separados por coma» con «Enviar invitación», el enlace a la vista, «Enviar por WhatsApp» y un enlace a sus referidos. En Ajustes › Plan hay un botón «Invitar por correo» que abre la misma ventana.
- **El correo lo manda Driony** por el correo del sistema (el mismo de los códigos del alta y las contraseñas), con un texto fijo en el idioma del panel de quien invita (español o inglés). Lo único que viene de fuera es el nombre de la empresa, en una línea y recortado a 80 caracteres. Dice qué empresa recomienda, lleva su enlace y el descuento de bienvenida de hoy, y en el pie dice que **alguien de esa empresa** escribió la dirección. No da el correo de quien invita: el de un usuario añadido a mano nadie lo ha confirmado. Sin correo del sistema en el servidor, la ventana sale sin el campo de correos.
- **Topes**, porque el correo sale del dominio de Driony hacia direcciones que escribe un cliente:
  - 10 direcciones por envío y **20 por empresa cada 24 horas**.
  - A un mismo buzón una empresa lo invita **una sola vez**; nunca a alguien de su propio equipo. Las variantes con «+etiqueta» o con puntos de Gmail son el mismo buzón.
  - A un buzón le llega como mucho **una invitación a Driony por semana**, la mande la empresa que la mande. A la segunda empresa se le dice que pase su enlace.
  - 300 por hora entre todas las empresas (protege la entrega de los códigos del alta).
  - 40 intentos por empresa al día, salgan o no: un correo que falla no gasta cupo y se puede reintentar, pero no sin fin.
- El cupo se aparta con un candado por empresa: varios envíos a la vez no se lo saltan (sin el candado, seis envíos de diez a la vez mandaban 59).
- No dice si una dirección ya es cliente de Driony: no hace de buscador de clientes.
- Sin interruptor propio en la consola: sigue al del programa. La ficha de cada empresa en la consola dice cuántas invitaciones por correo lleva.
- La ventana está solo en español, como el resto de Ajustes › Plan; el botón de la cabecera sí sigue el idioma del panel.

Abierto para el dueño (no decidido):

- **Quién puede mandar correos.** Hoy cualquier empresa con el programa a la vista, también una en prueba creada hace un minuto. El nombre de la empresa lo escribe el cliente y sale en el asunto y en el título del correo. Con el texto fijo, 20 al día por empresa y una invitación por buzón a la semana el daño posible es pequeño, y el operador puede desactivar la empresa. Si se quiere cerrar más: dejar el correo solo a empresas que ya pagaron alguna vez (las demás siguen con el enlace y WhatsApp), o darles a las que no pagan un cupo menor.
- La revisión independiente avisó de que 15 empresas creadas a propósito podrían gastar el tope de 300 por hora y dejar a las demás sin correos durante esa hora (el enlace y WhatsApp siguen).

Dejado como está, a sabiendas (menores de la revisión):

- El tope por hora de toda la plataforma se lee antes del candado de cada empresa: varias empresas a la vez pueden pasarlo por unas pocas.
- El tope de intentos vive en la memoria del proceso: se reinicia con cada despliegue.
- Si el servidor se cae entre apuntar las invitaciones y mandar los correos, esas direcciones quedan como «ya la habías invitado» sin haber recibido nada.
- Cuando lo que recorta un envío es el tope por hora, la ventana dice «se acabó el cupo de hoy».
- La ventana no atrapa el foco del teclado (como las demás ventanas del panel).

Verificado el 11-12-2026: API 1179/1179 (base RLS recién creada), web 122/122, tipos 4/4. Recorrido en el navegador en una demo aislada con un buzón de mentira que guarda los correos: 41/41 (botón, ventana, tres invitaciones pegadas con nombres, el correo en español y en inglés, repetidas y variantes con «+», equipo propio, cupo del día, tres envíos a la vez, una vendedora sin botón, celular, consola, programa apagado). Antes de llegar ahí: una pasada se cortó porque el guion iba a una página que no existe; otra dio 37/38 por una medición mal hecha del guion; otra se cortó por un estilo que en el celular no ocultaba el botón de la cabecera (corregido) y un selector del guion; y otra más se cortó porque la regla nueva de «una por semana» vio las invitaciones de las pasadas anteriores (el guion ahora empieza limpio).

Las pruebas escritas después del código se comprobaron rompiéndolo a propósito: sin las reglas del envío fallan cinco; sin RLS en la tabla falla la de aislamiento; sin el candado, la del rol restringido manda 28 en vez de 19.

Revisión independiente (un revisor, solo lectura): aislamiento entre empresas, inyección en el correo y la migración, sin hallazgos. Corregido a raíz de ella, cada cosa con su prueba: las variantes de un mismo buzón, el límite por buzón entre empresas, el correo de quien invita en el pie, las listas pegadas con nombres que perdían direcciones, y dos detalles de la ventana (no se cierra al soltar una selección fuera; el campo se bloquea mientras envía). Por mi cuenta, antes de que llegara: el cupo que varios envíos a la vez se saltaban y el tope de intentos fallidos.

Por dentro: tabla `referral_invites` (por empresa, con RLS; tercera migración de referidos, `20261211130000_referral_invites`), `POST /referrals/invites` (solo administradores), `ReferralsService.invite`, `referral-invite-email.ts`, y en la web `InviteButton.tsx`, `InviteDialog.tsx` e `inviteFormat.ts`. Producción no necesita variables nuevas: usa las `MAIL_SMTP_*` que el compose ya pasa.
