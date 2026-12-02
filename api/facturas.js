/* Facturas Osemy: hacer facturas con el modelo de OSEMY y dejarlas archivadas.
   Misma cuenta que el calendario. Las tablas se crean solas la primera vez.
   Cada factura guarda una copia completa de sus datos (emisor, destinatario, líneas, cuenta),
   así que si mañana cambian los datos por defecto, las facturas ya hechas no cambian. */
import { bd, faltanAjustes, quienEsVivo } from '../lib/comun.js'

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
  tablasListas = true
}

function limpiarCliente(c){
  c = c || {}
  return { nombre: txt(c.nombre, 150), nif: txt(c.nif, 30).toUpperCase(), direccion: txt(c.direccion, 300) }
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
  const uid = String(yo.id)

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
      const clientes = await sql`select id, nombre, nif, direccion from factura_clientes
                                 where usuario_id = ${uid} order by lower(nombre)`
      return res.status(200).json({
        ajustes: a.length ? { ...AJUSTES_INICIALES, ...a[0].datos } : AJUSTES_INICIALES,
        facturas, clientes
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
            filas = await sql`update factura_clientes set nombre = ${c.nombre}, nif = ${c.nif}, direccion = ${c.direccion}
                              where id = ${Number(cuerpo.id)} and usuario_id = ${uid}
                              returning id, nombre, nif, direccion`
            if (!filas.length) return res.status(404).json({ error: 'Ese cliente ya no existe.' })
          } else {
            filas = await sql`insert into factura_clientes (usuario_id, nombre, nif, direccion)
                              values (${uid}, ${c.nombre}, ${c.nif}, ${c.direccion})
                              returning id, nombre, nif, direccion`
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
