/* Facturas Osemy: hacer facturas con el modelo de OSEMY y dejarlas archivadas.
   Misma cuenta que el calendario. Las tablas se crean solas la primera vez.
   Cada factura guarda una copia completa de sus datos (emisor, destinatario, líneas, cuenta),
   así que si mañana cambian los datos por defecto, las facturas ya hechas no cambian. */
import { bd, faltanAjustes, quienEsVivo } from '../lib/comun.js'
import nodemailer from 'nodemailer'
import crypto from 'node:crypto'

const MAX_ORIGINAL = 3 * 1024 * 1024   // el servidor no admite envíos de más de ~4,5 MB

const AJUSTES_INICIALES = {
  emisor: {
    nombre: 'OSEMY SPORT ARAVACA 2022 S.L',
    nif: 'B72676158',
    direccion: 'Calle Sepúlveda 133 BJ D\n28011 Madrid'
  },
  contacto: 'OSCAR MARTOS 648 64 74 97',
  texto_exencion: 'Operación exenta de IVA según el artículo 20 de la Ley 37/1992, del Impuesto sobre el Valor Añadido.',
  forma_pago: 'TRANSFERENCIA BANCARIA',
  iva: 21,
  cuentas: [{ alias: 'Cuenta principal', iban: 'ES55 2085 9975 4703 3034 0759' }],
  cuenta_defecto: 0
}

/* La misma app sirve para varias empresas, cada una con sus facturas, clientes y ajustes aparte:
   - Facturas Osemy (/facturas): la de siempre.
   - Facturas Aravaca (/facturas-aravaca): llega con ?app=aravaca y guarda sus datos con la marca «:aravaca». */
const EMPRESAS = {
  osemy: { sufijo: '', ajustes: AJUSTES_INICIALES },
  aravaca: {
    sufijo: ':aravaca',
    ajustes: {
      ...AJUSTES_INICIALES,
      emisor: { nombre: 'ARAVACA C.F.', nif: 'G81529984', direccion: 'Calle Fuente del Rey 33\n28023 Madrid' },
      contacto: '', cuentas: [], cuenta_defecto: 0
    }
  }
}

let tablasListas = false
async function prepararTablas(sql){
  if (tablasListas) return
  await sql`create table if not exists factura_ajustes (
    usuario_id text primary key, datos jsonb not null, actualizado timestamptz not null default now())`
  await sql`create table if not exists facturas (
    id serial primary key, usuario_id text not null, numero text not null,
    fecha date not null, cliente text not null default '',
    base numeric(14,2) not null default 0, cuota_iva numeric(14,2) not null default 0,
    total numeric(14,2) not null default 0, datos jsonb not null,
    creado timestamptz not null default now(), actualizado timestamptz not null default now(),
    unique (usuario_id, numero))`
  await sql`create index if not exists facturas_usuario_fecha on facturas (usuario_id, fecha desc)`
  // el PDF original de las facturas importadas (las hechas con la app no lo necesitan: se rehacen)
  await sql`create table if not exists factura_originales (
    factura_id integer primary key references facturas(id) on delete cascade,
    usuario_id text not null, tamano integer not null, datos bytea not null)`
  // fichero de clientes: nombre, NIF y dirección para rellenar las facturas solos
  await sql`create table if not exists factura_clientes (
    id serial primary key, usuario_id text not null, nombre text not null,
    nif text not null default '', direccion text not null default '',
    creado timestamptz not null default now())`
  await sql`create unique index if not exists factura_clientes_nombre on factura_clientes (usuario_id, lower(nombre))`
  // correo y teléfono del cliente, para mandarle las facturas
  await sql`alter table factura_clientes add column if not exists correo text not null default ''`
  await sql`alter table factura_clientes add column if not exists telefono text not null default ''`
  // la cuenta de Gmail desde la que salen las facturas (la contraseña de aplicación va cifrada)
  await sql`create table if not exists factura_correo (
    usuario_id text primary key, direccion text not null, nombre text not null default '',
    clave text not null default '', actualizado timestamptz not null default now())`
  // a quién y cuándo se ha mandado cada factura
  await sql`create table if not exists factura_envios (
    id serial primary key, factura_id integer not null references facturas(id) on delete cascade,
    usuario_id text not null, via text not null, destino text not null default '',
    fecha timestamptz not null default now())`
  await sql`create index if not exists factura_envios_factura on factura_envios (factura_id)`
  tablasListas = true
}

function limpiarCliente(c){
  c = c || {}
  return { nombre: txt(c.nombre, 150), nif: txt(c.nif, 30).toUpperCase(), direccion: txt(c.direccion, 300),
           correo: txt(c.correo, 300).toLowerCase(), telefono: txt(c.telefono, 40) }
}

/* ---------- envío por correo (Gmail) ---------- */
const CORREO_DEFECTO = 'aravacaclubdefutbol@gmail.com'
const correoValido = c => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(c)
function listaCorreos(v){
  return String(v || '').split(/[,;\s]+/).map(c => c.trim().toLowerCase()).filter(Boolean)
}
// la contraseña de aplicación de Google se guarda cifrada con la clave del servidor
function llaveCorreo(){ return crypto.createHash('sha256').update(String(process.env.CLAVE_FIRMA) + '|correo-facturas').digest() }
function cifrar(texto){
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', llaveCorreo(), iv)
  const datos = Buffer.concat([c.update(texto, 'utf8'), c.final()])
  return [iv, c.getAuthTag(), datos].map(b => b.toString('base64')).join('.')
}
function descifrar(guardado){
  try {
    const [iv, etiqueta, datos] = String(guardado).split('.').map(t => Buffer.from(t, 'base64'))
    const d = crypto.createDecipheriv('aes-256-gcm', llaveCorreo(), iv)
    d.setAuthTag(etiqueta)
    return Buffer.concat([d.update(datos), d.final()]).toString('utf8')
  } catch { return '' }
}
async function cuentaCorreo(sql, uid, uidBase){
  let f = await sql`select direccion, nombre, clave from factura_correo where usuario_id = ${uid}`
  // si esta empresa no tiene cuenta propia, usa la de la otra app (la contraseña de Google se pone una sola vez)
  if (!f.length && uidBase && uidBase !== uid) f = await sql`select direccion, nombre, clave from factura_correo where usuario_id = ${uidBase}`
  if (f.length) return { direccion: f[0].direccion, nombre: f[0].nombre, clave: f[0].clave ? descifrar(f[0].clave) : '' }
  // si no se ha puesto en la app, puede venir de los ajustes del servidor
  return { direccion: process.env.GMAIL_USUARIO || CORREO_DEFECTO, nombre: '', clave: process.env.GMAIL_CLAVE_APP || '' }
}
async function mandarCorreo(cuenta, mensaje){
  const transporte = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: cuenta.direccion, pass: cuenta.clave.replace(/\s+/g, '') },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000
  })
  return transporte.sendMail({
    from: { name: cuenta.nombre || cuenta.direccion, address: cuenta.direccion },
    ...mensaje
  })
}
function explicarFalloCorreo(e){
  const t = String((e && (e.code + ' ' + e.message + ' ' + (e.response || ''))) || '')
  if (/EAUTH|535|534|Username and Password not accepted|Application-specific password/i.test(t))
    return 'Google no ha aceptado la contraseña de aplicación. Revisa en «Datos del emisor y cuentas» que el correo y la contraseña de aplicación son los buenos.'
  if (/ETIMEDOUT|ECONNECTION|ESOCKET|ENOTFOUND|EDNS/i.test(t)) return 'No se ha podido conectar con Gmail. Inténtalo de nuevo en un momento.'
  if (/550|553|recipient|address/i.test(t)) return 'Gmail no acepta alguna de las direcciones de destino. Revisa que estén bien escritas.'
  if (/limit|quota|454|421/i.test(t)) return 'Gmail ha frenado los envíos por ahora (demasiados seguidos). Prueba más tarde.'
  return 'No se ha podido enviar el correo.'
}

/* ---------- limpieza de lo que llega ---------- */
const txt = (v, max) => String(v == null ? '' : v).replace(/\r/g, '').trim().slice(0, max)
function num(v){
  if (v === '' || v == null) return 0
  const n = Number(String(v).replace(/\s/g, '').replace(',', '.'))
  return isFinite(n) ? n : NaN
}
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100

function limpiarEmisor(e){
  e = e || {}
  return { nombre: txt(e.nombre, 150), nif: txt(e.nif, 30), direccion: txt(e.direccion, 300) }
}
function limpiarCuenta(c){
  c = c || {}
  const iban = txt(c.iban, 50).toUpperCase().replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim()
  return { alias: txt(c.alias, 80), iban }
}

function limpiarAjustes(a){
  a = a || {}
  const cuentas = (Array.isArray(a.cuentas) ? a.cuentas : []).slice(0, 20).map(limpiarCuenta).filter(c => c.iban)
  const iva = num(a.iva)
  let def = Number(a.cuenta_defecto) || 0
  if (def < 0 || def >= cuentas.length) def = 0
  return {
    emisor: limpiarEmisor(a.emisor),
    contacto: txt(a.contacto, 150),
    forma_pago: txt(a.forma_pago, 100),
    texto_exencion: txt(a.texto_exencion, 300),
    iva: isFinite(iva) && iva >= 0 && iva <= 100 ? iva : 21,
    cuentas, cuenta_defecto: def
  }
}

function limpiarFactura(f){
  f = f || {}
  const numero = txt(f.numero, 40)
  const fecha = String(f.fecha || '')
  if (!numero) return { error: 'Falta el número de factura.' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || isNaN(Date.parse(fecha))) return { error: 'La fecha no es válida.' }
  const destinatario = {
    nombre: txt((f.destinatario || {}).nombre, 150),
    nif: txt((f.destinatario || {}).nif, 30),
    direccion: txt((f.destinatario || {}).direccion, 300)
  }
  if (!destinatario.nombre) return { error: 'Falta el nombre del destinatario.' }
  const lineas = []
  for (const l of (Array.isArray(f.lineas) ? f.lineas : []).slice(0, 40)){
    const linea = {
      ref: txt(l.ref, 30), descripcion: txt(l.descripcion, 600),
      cantidad: num(l.cantidad), pvp: num(l.pvp), dto: num(l.dto)
    }
    if (!linea.descripcion && !linea.pvp && !linea.ref) continue
    if (![linea.cantidad, linea.pvp, linea.dto].every(isFinite)) return { error: 'Hay una línea con un número mal escrito.' }
    if (linea.dto < 0 || linea.dto > 100) return { error: 'El descuento tiene que estar entre 0 y 100.' }
    if (Math.abs(linea.cantidad) > 1e7 || Math.abs(linea.pvp) > 1e10) return { error: 'Hay un importe demasiado grande.' }
    lineas.push(linea)
  }
  if (!lineas.length) return { error: 'La factura necesita al menos una línea con su descripción y precio.' }
  const iva = num(f.iva)
  if (!isFinite(iva) || iva < 0 || iva > 100) return { error: 'El IVA no es válido.' }

  let base = 0
  for (const l of lineas){
    l.importe = r2(l.cantidad * l.pvp * (1 - l.dto / 100))
    base += l.importe
  }
  base = r2(base)
  const cuota = r2(base * iva / 100)
  return {
    datos: {
      numero, fecha,
      emisor: limpiarEmisor(f.emisor),
      destinatario, lineas, iva,
      forma_pago: txt(f.forma_pago, 100),
      nota_iva: iva === 0 ? txt(f.nota_iva, 300) : '',
      cuenta: limpiarCuenta(f.cuenta),
      contacto: txt(f.contacto, 150),
      base, cuota_iva: cuota, total: r2(base + cuota),
      importada: !!f.importada,
      // los abonos (serie AB) guardan a qué factura abonan
      abono: (f.abono && txt(f.abono.numero, 40))
        ? { numero: txt(f.abono.numero, 40), fecha: /^\d{4}-\d{2}-\d{2}$/.test(String(f.abono.fecha || '')) ? String(f.abono.fecha) : '' }
        : null
    }
  }
}

export default async function handler(req, res){
  if (faltanAjustes()) return res.status(500).json({ error: 'El servidor todavía no tiene puestos sus dos ajustes.' })
  const yo = await quienEsVivo(req)
  if (!yo) return res.status(401).json({ error: 'Vuelve a entrar.' })
  const sql = bd()
  const empresa = EMPRESAS[String(req.query.app || 'osemy')] || EMPRESAS.osemy
  const uidBase = String(yo.id)
  const uid = uidBase + empresa.sufijo
  const INICIALES = empresa.ajustes

  try {
    await prepararTablas(sql)

    if (req.method === 'GET' && req.query.original){
      const filas = await sql`select encode(datos,'base64') as pdf from factura_originales
                              where factura_id = ${Number(req.query.original)} and usuario_id = ${uid}`
      if (!filas.length) return res.status(404).json({ error: 'Esta factura no tiene PDF original guardado.' })
      res.setHeader('Cache-Control', 'private, no-store')
      return res.status(200).json({ pdf: filas[0].pdf })
    }

    if (req.method === 'GET'){
      const a = await sql`select datos from factura_ajustes where usuario_id = ${uid}`
      const facturas = await sql`
        select id, numero, to_char(fecha,'YYYY-MM-DD') as fecha, cliente,
               base::float8 as base, cuota_iva::float8 as cuota_iva, total::float8 as total, datos,
               exists(select 1 from factura_originales o where o.factura_id = facturas.id) as original
        from facturas where usuario_id = ${uid}
        order by fecha desc, numero desc, id desc`
      const clientes = await sql`select id, nombre, nif, direccion, correo, telefono from factura_clientes
                                 where usuario_id = ${uid} order by lower(nombre)`
      const envios = await sql`select factura_id, via, destino, fecha from factura_envios
                               where usuario_id = ${uid} order by fecha desc limit 5000`
      const cuenta = await cuentaCorreo(sql, uid, uidBase)
      return res.status(200).json({
        ajustes: a.length ? { ...INICIALES, ...a[0].datos } : INICIALES,
        facturas, clientes, envios,
        // la contraseña nunca sale del servidor: solo se dice si está puesta
        correo: { direccion: cuenta.direccion, nombre: cuenta.nombre, lista: !!cuenta.clave, puedeCambiar: yo.titular !== false }
      })
    }

    const cuerpo = req.body || {}

    if (req.method === 'PUT' && cuerpo.accion === 'ajustes'){
      const datos = limpiarAjustes(cuerpo.ajustes)
      if (!datos.emisor.nombre) return res.status(400).json({ error: 'Falta el nombre de quien emite la factura.' })
      await sql`
        insert into factura_ajustes (usuario_id, datos) values (${uid}, ${JSON.stringify(datos)}::jsonb)
        on conflict (usuario_id) do update set datos = excluded.datos, actualizado = now()`
      return res.status(200).json({ ajustes: datos })
    }

    /* --- cuenta de Gmail desde la que se mandan las facturas --- */
    if (req.method === 'PUT' && cuerpo.accion === 'correo'){
      if (yo.titular === false) return res.status(403).json({ error: 'La cuenta de correo solo la puede cambiar el titular.' })
      const direccion = txt(cuerpo.direccion, 200).toLowerCase()
      if (!correoValido(direccion)) return res.status(400).json({ error: 'El correo desde el que se envía no está bien escrito.' })
      const nombre = txt(cuerpo.nombre, 120)
      const nueva = txt(cuerpo.clave, 100).replace(/\s+/g, '')
      if (nueva && !/^[a-zA-Z]{16}$/.test(nueva))
        return res.status(400).json({ error: 'La contraseña de aplicación de Google son 16 letras (salen en 4 grupos de 4). Cópiala tal cual te la da Google.' })
      const antes = await sql`select clave from factura_correo where usuario_id = ${uid}`
      let clave = nueva ? cifrar(nueva) : (antes.length ? antes[0].clave : '')
      if (!clave && uid !== uidBase){   // la que ya está puesta en la otra app
        const otra = await sql`select clave from factura_correo where usuario_id = ${uidBase}`
        if (otra.length) clave = otra[0].clave
      }
      await sql`insert into factura_correo (usuario_id, direccion, nombre, clave) values (${uid}, ${direccion}, ${nombre}, ${clave})
                on conflict (usuario_id) do update set direccion = excluded.direccion, nombre = excluded.nombre,
                clave = excluded.clave, actualizado = now()`
      return res.status(200).json({ correo: { direccion, nombre, lista: !!clave, puedeCambiar: true } })
    }

    if (req.method === 'POST' && cuerpo.accion === 'probarCorreo'){
      const cuenta = await cuentaCorreo(sql, uid, uidBase)
      if (!cuenta.clave) return res.status(400).json({ error: 'Falta poner la contraseña de aplicación de Google.' })
      try {
        await mandarCorreo(cuenta, { to: cuenta.direccion, subject: 'Prueba de envío de facturas',
          text: 'Si te llega este correo, la app ya puede enviar facturas desde ' + cuenta.direccion + '.' })
      } catch (e){
        console.error('facturas correo prueba:', e.code || '', e.responseCode || '')
        return res.status(400).json({ error: explicarFalloCorreo(e) })
      }
      return res.status(200).json({ ok: true })
    }

    if (req.method === 'POST' && cuerpo.accion === 'enviarCorreo'){
      const id = Number(cuerpo.id)
      const fac = await sql`select id, numero from facturas where id = ${id} and usuario_id = ${uid}`
      if (!fac.length) return res.status(404).json({ error: 'Esa factura ya no existe.' })
      const para = listaCorreos(cuerpo.para), copia = listaCorreos(cuerpo.copia)
      if (!para.length) return res.status(400).json({ error: 'Pon el correo de a quién se la mandas.' })
      if (para.length + copia.length > 10) return res.status(400).json({ error: 'Como mucho 10 direcciones por envío.' })
      const mal = para.concat(copia).find(c => !correoValido(c))
      if (mal) return res.status(400).json({ error: 'Este correo no está bien escrito: ' + mal })
      const pdf = Buffer.from(String(cuerpo.pdf || ''), 'base64')
      if (pdf.length < 5 || pdf.subarray(0, 4).toString() !== '%PDF') return res.status(400).json({ error: 'No ha llegado bien el PDF de la factura.' })
      const nombreFichero = (txt(cuerpo.nombreFichero, 150).replace(/[\\/:*?"<>|]+/g, ' ') || 'Factura').replace(/(\.pdf)?$/i, '.pdf')
      const cuenta = await cuentaCorreo(sql, uid, uidBase)
      if (!cuenta.clave) return res.status(400).json({ error: 'Todavía no está puesta la contraseña de aplicación de Google de ' + cuenta.direccion + '. Ponla en «Datos del emisor y cuentas».' })
      try {
        await mandarCorreo(cuenta, {
          to: para, cc: copia.length ? copia : undefined,
          subject: txt(cuerpo.asunto, 200) || ('Factura ' + fac[0].numero),
          text: txt(cuerpo.mensaje, 5000),
          attachments: [{ filename: nombreFichero, content: pdf, contentType: 'application/pdf' }]
        })
      } catch (e){
        console.error('facturas correo:', e.code || '', e.responseCode || '')
        return res.status(400).json({ error: explicarFalloCorreo(e) })
      }
      const destino = para.concat(copia).join(', ')
      const f = await sql`insert into factura_envios (factura_id, usuario_id, via, destino)
                          values (${id}, ${uid}, 'correo', ${destino}) returning factura_id, via, destino, fecha`
      return res.status(200).json({ envio: f[0] })
    }

    // los envíos por WhatsApp salen desde el móvil o el ordenador; aquí solo se apuntan
    if (req.method === 'POST' && cuerpo.accion === 'apuntarEnvio'){
      const id = Number(cuerpo.id)
      const fac = await sql`select id from facturas where id = ${id} and usuario_id = ${uid}`
      if (!fac.length) return res.status(404).json({ error: 'Esa factura ya no existe.' })
      const f = await sql`insert into factura_envios (factura_id, usuario_id, via, destino)
                          values (${id}, ${uid}, 'whatsapp', ${txt(cuerpo.destino, 100)}) returning factura_id, via, destino, fecha`
      return res.status(200).json({ envio: f[0] })
    }

    /* --- clientes --- */
    if ((req.method === 'POST' || req.method === 'PUT') && cuerpo.accion === 'cliente'){
      const lista = Array.isArray(cuerpo.clientes) ? cuerpo.clientes.slice(0, 500) : [cuerpo.cliente]
      const hechos = [], repetidos = []
      for (const bruto of lista){
        const c = limpiarCliente(bruto)
        if (!c.nombre){ if (lista.length === 1) return res.status(400).json({ error: 'Falta el nombre del cliente.' }); continue }
        try {
          let filas
          if (req.method === 'PUT'){
            filas = await sql`update factura_clientes set nombre = ${c.nombre}, nif = ${c.nif}, direccion = ${c.direccion},
                                     correo = ${c.correo}, telefono = ${c.telefono}
                              where id = ${Number(cuerpo.id)} and usuario_id = ${uid}
                              returning id, nombre, nif, direccion, correo, telefono`
            if (!filas.length) return res.status(404).json({ error: 'Ese cliente ya no existe.' })
          } else {
            filas = await sql`insert into factura_clientes (usuario_id, nombre, nif, direccion, correo, telefono)
                              values (${uid}, ${c.nombre}, ${c.nif}, ${c.direccion}, ${c.correo}, ${c.telefono})
                              returning id, nombre, nif, direccion, correo, telefono`
          }
          hechos.push(filas[0])
        } catch (e){
          if (String(e.code) === '23505' || /duplicate key|unique/i.test(e.message)){
            if (lista.length === 1) return res.status(409).json({ error: 'Ya tienes un cliente que se llama «' + c.nombre + '».' })
            repetidos.push(c.nombre); continue
          }
          throw e
        }
      }
      return res.status(200).json({ cliente: hechos[0] || null, clientes: hechos, repetidos })
    }
    if (req.method === 'DELETE' && req.query.cliente){
      await sql`delete from factura_clientes where id = ${Number(req.query.cliente)} and usuario_id = ${uid}`
      return res.status(200).json({ ok: true })
    }

    if (req.method === 'POST' || req.method === 'PUT'){
      const limpia = limpiarFactura(cuerpo.factura)
      if (limpia.error) return res.status(400).json({ error: limpia.error })
      const d = limpia.datos
      const json = JSON.stringify(d)
      try {
        let filas
        if (req.method === 'POST'){
          filas = await sql`
            insert into facturas (usuario_id, numero, fecha, cliente, base, cuota_iva, total, datos)
            values (${uid}, ${d.numero}, ${d.fecha}, ${d.destinatario.nombre}, ${d.base}, ${d.cuota_iva}, ${d.total}, ${json}::jsonb)
            returning id, numero, to_char(fecha,'YYYY-MM-DD') as fecha, cliente,
                      base::float8 as base, cuota_iva::float8 as cuota_iva, total::float8 as total, datos`
        } else {
          const id = Number(cuerpo.id)
          if (!id) return res.status(400).json({ error: 'Falta la factura a modificar.' })
          filas = await sql`
            update facturas set numero = ${d.numero}, fecha = ${d.fecha}, cliente = ${d.destinatario.nombre},
                   base = ${d.base}, cuota_iva = ${d.cuota_iva}, total = ${d.total}, datos = ${json}::jsonb,
                   actualizado = now()
            where id = ${id} and usuario_id = ${uid}
            returning id, numero, to_char(fecha,'YYYY-MM-DD') as fecha, cliente,
                      base::float8 as base, cuota_iva::float8 as cuota_iva, total::float8 as total, datos`
          if (!filas.length) return res.status(404).json({ error: 'Esa factura ya no existe.' })
          // si se modifica una importada, su PDF pasa a hacerse con el modelo de la app
          await sql`delete from factura_originales where factura_id = ${id} and usuario_id = ${uid}`
        }
        const f = filas[0]
        f.original = false
        if (req.method === 'POST' && cuerpo.original){
          const bytes = Buffer.from(String(cuerpo.original), 'base64')
          const esPdf = bytes.length > 4 && bytes.subarray(0, 4).toString() === '%PDF'
          if (esPdf && bytes.length <= MAX_ORIGINAL){
            await sql`insert into factura_originales (factura_id, usuario_id, tamano, datos)
                      values (${f.id}, ${uid}, ${bytes.length}, decode(${bytes.toString('base64')}, 'base64'))`
            f.original = true
          }
        }
        return res.status(200).json({ factura: f })
      } catch (e){
        if (String(e.code) === '23505' || /duplicate key|unique/i.test(e.message)){
          return res.status(409).json({ error: 'Ya hay otra factura con el número ' + d.numero + '. Pon otro número.' })
        }
        throw e
      }
    }

    if (req.method === 'DELETE'){
      const id = Number(req.query.id || cuerpo.id)
      if (!id) return res.status(400).json({ error: 'Falta la factura a borrar.' })
      await sql`delete from facturas where id = ${id} and usuario_id = ${uid}`
      return res.status(200).json({ ok: true })
    }

    return res.status(405).json({ error: 'Método no permitido' })
  } catch (e){
    console.error('facturas:', e.message)
    return res.status(500).json({ error: 'No se ha podido completar la operación.' })
  }
}
