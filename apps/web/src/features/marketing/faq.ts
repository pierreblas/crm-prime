import { formatTokens, PLAN_KEYS, PLANS, TRIAL_AI_TOKENS, TRIAL_DAYS } from "@crm/shared";

// Las preguntas de antes de empezar: las usan la portada y la landing de anuncios.

/** "2,5 M en Gratis, 12 M en Inicial, 50 M en Pro y 150 M en Empresa", del catálogo. */
function aiByPlan(): string {
  const parts = PLAN_KEYS.map((k) => `${formatTokens(PLANS[k].aiTokens ?? 0)} en ${PLANS[k].name}`);
  return `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}`;
}

export const FAQ: { q: string; a: string }[] = [
  {
    q: "¿Qué es ARM y en qué se diferencia de un CRM?",
    a: "ARM es Agentic Relationship Management. En un CRM tu equipo registra lo que pasó con cada cliente y el software espera a que alguien lo abra. En un ARM la relación la trabajan agentes de IA: atienden, cotizan, mueven el embudo y retoman al que se enfrió, y tu equipo supervisa, corrige y cierra. Driony está construido así desde el inicio: la bandeja, el embudo, los flujos y los agentes son un solo sistema, en tu propio número de WhatsApp.",
  },
  {
    q: "¿De verdad no necesito tarjeta?",
    a: `No. Al crear tu cuenta tienes ${TRIAL_DAYS} días del plan Pro completo, sin tarjeta: tres números, diez personas, difusiones, API y ${formatTokens(TRIAL_AI_TOKENS)} de tokens de IA para probar el agente en serio. Al terminar no se corta ni se borra nada: sigues en el plan Gratis (un número, dos personas y ${formatTokens(PLANS.free.aiTokens ?? 0)} de tokens de IA al mes) con tus chats, contactos y agentes, y pasas a Inicial, Pro o Empresa cuando quieras.`,
  },
  {
    q: "¿Necesito un número nuevo de WhatsApp?",
    a: `No. Conectas tu número de WhatsApp Business desde el panel, con la ventana oficial de Meta (Driony es proveedor de tecnología de Meta). Si ya lo usas en la app del celular, desde el plan ${PLANS.starter.name} sigues usándolo a la vez (Coexistencia): lo que respondes en el celular y lo que responde Driony queda en el mismo chat.`,
  },
  {
    q: "¿Y si mi equipo no es técnico?",
    a: "No hace falta que lo sea. WhatsApp se conecta desde el panel con la ventana de Meta, el asistente redacta las instrucciones del agente contigo y los flujos se arman arrastrando bloques. Dentro del panel tienes un copiloto al que preguntarle cómo se configura algo o por qué no entró un lead: te da los pasos y el enlace a la pantalla. Si te atascas, nos escribes y te responde quien hace el producto.",
  },
  {
    q: "¿Cuánto cuesta la inteligencia artificial?",
    a: `Va incluida: cada plan trae tokens de IA al mes (${aiByPlan()}), sin configurar nada. Son los mismos tokens que pagamos al proveedor, sin créditos inventados, y de ahí sale todo lo que hace la IA. Si un mes se te queda corto, sumas tokens extra. Y si prefieres otro modelo o no tener cupo, conectas tu clave de OpenAI, Anthropic o cualquier API compatible y pagas a tu proveedor a su precio, sin recargo. Cada respuesta registra lo que costó y cada agente tiene su tope mensual.`,
  },
  {
    q: "¿Me cobran por conversación, por mensaje o por contacto?",
    a: "No. Pagas tu plan, por empresa, y la factura de Driony no cambia porque un mes te escriban el doble. Nada de créditos, saldo ni recargas. Lo único que va aparte es lo que cobra Meta por los mensajes de WhatsApp: lo paga tu cuenta de WhatsApp Business directamente, con su cupo gratis por número cada mes y sin que Driony añada nada. Si tu negocio crece mucho de forma sostenida, te proponemos un plan mayor; nunca una sorpresa en la factura.",
  },
  {
    q: "¿Puedo traer mis contactos de otra herramienta?",
    a: "Sí. Importas tus contactos desde un archivo CSV o Excel en Contactos. Tu número de WhatsApp es el mismo, así que tus clientes no notan el cambio, y con Coexistencia sigues respondiendo desde el celular mientras tu equipo se acostumbra al panel.",
  },
  {
    q: "¿Cómo sé que la IA no va a decir una tontería a un cliente?",
    a: "Responde solo con tu información: tu catálogo, tu base de conocimiento y los datos del contacto. Tú decides cuándo debe pasar el chat a una persona: cuando no esté segura, cuando el cliente lo pida o, por ejemplo, siempre que llegue un comprobante. Y puedes empezar en modo Copiloto: la IA sugiere la respuesta y tu equipo la aprueba antes de enviarla.",
  },
  {
    q: "¿La IA entiende audios, fotos y documentos?",
    a: "Sí. Transcribe los audios y describe las imágenes y documentos, y usa eso para responder. Si no puede ver una imagen, lo dice y pasa el chat a tu equipo en vez de inventar.",
  },
  {
    q: "¿Mis anuncios de Meta se enteran de las ventas?",
    a: "Sí. Activas las conversiones en Integraciones y eliges en cada etapa del embudo qué evento se envía a Meta (lead interesado, lead calificado, compra con el valor de la venta). Solo se envían para chats que llegaron por un anuncio de Click to WhatsApp, y cada evento una sola vez por oportunidad.",
  },
  {
    q: "¿Qué pasa con mis datos si un día me voy?",
    a: "Son tuyos. El código es abierto y la nube y la instalación propia comparten el mismo esquema de datos: puedes llevarte Driony a tu propio servidor y seguir con tus chats, contactos y agentes. Si te vas del todo, nos lo pides y te entregamos una copia de tu base.",
  },
];
