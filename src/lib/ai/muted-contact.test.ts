import { describe, it, expect } from 'vitest'
import { aiSilencedByTags, echoesStaffMessage, isAiMuteTag, isVendorThread } from './muted-contact'
import { isSpecialRateTalk } from './hotel-media-intent'
import { claimsOrderRegistration, customerRequestedCatalog } from './auto-reply'

describe('VSR review 2026-10-09', () => {
  it('mute tags, accent/case-insensitive', () => {
    for (const t of ['Interno', 'PERSONAL', 'Proveedor', 'Sin IA', ' sin ía ']) expect(isAiMuteTag(t), t).toBe(true)
    for (const t of ['VIP', 'Cliente', '', null]) expect(isAiMuteTag(t), String(t)).toBe(false)
  })
  it('special rates from real messages', () => {
    for (const t of ['Tengo un cupón con ustedes un voucher!', 'Es el paquete de tour operador de siempre', 'La tarifa que siempre e manejado con ustedes', 'Será la tarifa corporativa de suite Clasica'])
      expect(isSpecialRateTalk([t]), t).toBe(true)
    expect(isSpecialRateTalk(['Quisiera reservar para el sábado', 'cuánto cuesta la suite?'])).toBe(false)
  })
  it('a supplier offering THEIR catalog is not asking for ours', () => {
    expect(customerRequestedCatalog([{ role: 'user', content: 'Nos encantaría hacerle llegar nuestro catálogo digital.' }])).toBe(false)
    expect(customerRequestedCatalog([{ role: 'user', content: '¿Me envía su catálogo?' }])).toBe(true)
    // VSR 2026-12-20: quoting a catalog already seen is not asking for it.
    expect(customerRequestedCatalog([{ role: 'user', content: 'Según la información que está en su catálogo son Q300 pero acá me dice que son Q400' }])).toBe(false)
    expect(customerRequestedCatalog([{ role: 'user', content: 'Según su catálogo la suite cuesta menos' }])).toBe(false)
    expect(customerRequestedCatalog([{ role: 'user', content: 'Ese es el precio del catálogo?' }])).toBe(false)
    expect(customerRequestedCatalog([{ role: 'user', content: 'Mándeme el catálogo por favor' }])).toBe(true)
  })
})

describe('catalog requests (Casa Ceiba 2026-11-07)', () => {
  it('a typo like "catalofo" still asks for the catalog', () => {
    expect(customerRequestedCatalog([{ role: 'user', content: 'Si porta, el catalofo' }])).toBe(true)
    // Casa Ceiba 2026-11-23: "O su catalovo" got "también se lo envío" and no catalog.
    expect(customerRequestedCatalog([{ role: 'user', content: 'O su catalovo' }])).toBe(true)
    expect(customerRequestedCatalog([{ role: 'user', content: 'Catalán' }])).toBe(false)
  })
  it('"Sí" to the bot offering the catalog counts as a request', () => {
    expect(customerRequestedCatalog([
      { role: 'assistant', content: 'Claro 😊 ¿Quiere que le comparta el catálogo completo por aquí?' },
      { role: 'user', content: 'Si' },
    ])).toBe(true)
  })
  it('"Si mandenelo" to a conditional offer without "¿?" counts (Casa Ceiba 2026-11-21)', () => {
    const offer = 'Manejamos varios productos 😊 Por ejemplo: Freidora de Aire (Q500). Si quiere, le mando el catálogo completo.'
    expect(customerRequestedCatalog([{ role: 'assistant', content: offer }, { role: 'user', content: 'Si mandenelo' }])).toBe(true)
  })
  it('a plain catalog mention by the bot is still not an offer', () => {
    expect(customerRequestedCatalog([
      { role: 'assistant', content: 'Todos los precios del catálogo incluyen envío.' },
      { role: 'user', content: '¿Cuánto cuesta la freidora?' },
    ])).toBe(false)
  })
})

describe('catalog ask survives a failed turn (Casa Ceiba 2026-11-07)', () => {
  const offer = { role: 'assistant' as const, content: 'Claro 😊 ¿Quiere que le comparta el catálogo completo por aquí?' }
  const fallback = { role: 'assistant' as const, content: 'Estoy teniendo una dificultad temporal para procesar su mensaje.' }
  it('"¿Ahora sí?" after the fallback still counts as the pending catalog ask', () => {
    expect(customerRequestedCatalog([offer, { role: 'user', content: 'Si' }, fallback, { role: 'user', content: 'Ahora si?' }])).toBe(true)
  })
  it('a catalog already sent ends the pending ask', () => {
    expect(customerRequestedCatalog([
      { role: 'user', content: '¿Me manda el catálogo?' },
      { role: 'assistant', content: 'Aquí está: https://chatsandia.com/c/casa-ceiba' },
      { role: 'user', content: '¿Cuánto cuesta la almohada?' },
    ])).toBe(false)
  })
})

describe('order claimed without the order marker (Casa Ceiba 2026-11-07)', () => {
  it('detects a "registering your order" claim', () => {
    expect(claimsOrderRegistration('Perfecto, lo estoy registrando 😊')).toBe(true)
    expect(claimsOrderRegistration('Estoy registrando su pedido.')).toBe(true)
    expect(claimsOrderRegistration('Su pedido quedó registrado.')).toBe(true)
  })
  it('ignores the summary and normal replies', () => {
    expect(claimsOrderRegistration('¿Me confirma para registrarlo?')).toBe(false)
    expect(claimsOrderRegistration('El masajeador cuesta GTQ 199.')).toBe(false)
  })
})

describe('catalog offer without question marks (Casa Ceiba 2026-11-08)', () => {
  it('"Si desea, le puedo mostrar el catálogo" + "Si" asks for the catalog', () => {
    expect(customerRequestedCatalog([
      { role: 'assistant', content: 'Por ahora no tengo una lista de ofertas navideñas. Si desea, le puedo mostrar el catálogo de productos disponibles 😊' },
      { role: 'user', content: 'Si' },
    ])).toBe(true)
  })
})

describe('IA solo para contactos de prueba (Casa Ceiba 2026-11-17)', () => {
  it('with the switch on, only "Prueba IA" contacts get the AI; mute tags still win', () => {
    expect(aiSilencedByTags(['Cliente'], true)).toBe(true)
    expect(aiSilencedByTags([], true)).toBe(true)
    expect(aiSilencedByTags([' prueba ía '], true)).toBe(false)
    expect(aiSilencedByTags(['Prueba IA', 'Sin IA'], true)).toBe(true)
  })
  it('with the switch off nothing changes', () => {
    expect(aiSilencedByTags([], false)).toBe(false)
    expect(aiSilencedByTags(['Proveedor'], false)).toBe(true)
  })
})

describe('VSR review 2026-12-03: vendors and staff echoes', () => {
  const u = (content: string) => ({ role: 'user', content })
  it('a business selling to the hotel is a vendor thread', () => {
    for (const t of [
      'Bienvenid@ a Valentina\'s shop ✨ En momento te estaremos atendiendo',
      '✨ Hola Es un Gusto atenderte te saluda Saida 🤗 💜 seré tu asesora de ventas en línea',
      'Hola buenas tardes! Gracias por interesarte en nuestro producto. Te saluda Luis, un gusto asesorarte',
      '💳 Hasta 48 VisaCuotas SIN RECARGO',
      '📦 ¡Ya estamos preparando los pedidos de hoy! 📲 ¡Haz tu pedido ahora y aparta el tuyo!',
      'Datos para confirmar tu compra : 👑 Dirección exacta',
      'Nos comparte sus datos para el envio 😀',
      // VSR 2026-12-08: still answered after #436.
      '¡¡Hola buen dia!!🌸✨️\nBienvenid@ a valentins P&M 🤗🎀    MOÑOS GIGANTES',
      'Á continuación te presentamos los precios de envío 📦 \nCapital 25.00',
      'Para continuar con tu pedido necesitamos que nos envíes los siguientes datos:',
      // VSR 2026-12-18: skirt seller; the AI answered as the buyer.
      'Buenas tardes\nQue producto te interesa para poder apoyarte en',
      'Precio de Q275.00 y 2XQ475.00\nEnvío totalmente gratis',
      'Que talls buscas',
      'Para adquirir podrías enviarme tus datos\nNombre\nDirección exacta\nTeléfono',
      'Su pedido fue ingresado exitosamente\nSe le llamara para corroborar datos',
      // VSR 2026-12-20: auto-replies the AI answered.
      '¡Hola! 👋  \nGracias por comunicarte con nosotros. En este momento no nos encontramos disponibles, pero responderemos tu mensaje lo antes posible',
      'Puedes indicarme el producto que necesitas información y en breve responderemos tu mensaje 💬',
      '¡Hola! Gracias por escribir a Gente Creativa | Sistema Comercial 4X. Te atiende Gerardo.\nCuéntame rápido: ¿a qué se dedica tu negocio y en qué zona están ubicados?',
    ]) expect(isVendorThread([u(t)]), t).toBe(true)
  })
  it('guests are not vendors', () => {
    for (const t of [
      '¿Tienen alguna promoción para diciembre?',
      'Bienvenidos a todos, somos 4 personas',
      'Me puede apartar porfa',
      '¿Puedo pagar con Visa en cuotas?',
      'Quisiera hacer un pedido al restaurante',
      '¿Tiene envío gratis?',
      '¿Mi pedido ya fue ingresado?',
      'Busco talla M',
      'Gracias por atenderme, ¿me indica el precio?',
      '¿Quién me atiende? Necesito una habitación',
      'Me atendió muy bien la señorita',
      '¿A qué hora responden mensajes?',
    ]) expect(isVendorThread([u(t)]), t).toBe(false)
    // Only the customer's side counts.
    expect(isVendorThread([{ role: 'assistant', content: 'Haz tu pedido aquí' }])).toBe(false)
  })
  it('a reply that only repeats a teammate message is an echo', () => {
    const msgs = [{ role: 'assistant', content: '3 por favor', senderType: 'agent' }, u('Se lo enviamos')]
    expect(echoesStaffMessage('3 por favor', msgs)).toBe(true)
    expect(echoesStaffMessage('3, por favor.', msgs)).toBe(true)
    expect(echoesStaffMessage('Con gusto, ¿para qué fecha?', msgs)).toBe(false)
    // The bot's own earlier line is not a staff message.
    expect(echoesStaffMessage('3 por favor', [{ role: 'assistant', content: '3 por favor' }])).toBe(false)
    expect(echoesStaffMessage('', msgs)).toBe(false)
  })
})
