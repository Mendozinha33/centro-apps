/* Mis torneos: torneos de fútbol con equipos, escudos, grupos, normas de clasificación y resultados.
   Misma cuenta que el calendario. La tabla se crea sola la primera vez.
   Cada torneo se guarda entero (equipos, grupos, normas y partidos) en un solo registro;
   las clasificaciones no se guardan: se calculan en pantalla a partir de los resultados.
   Los documentos de cada torneo (normas de la competición en Word o PDF, y el PDF del diseño)
   van aparte, en «torneo_archivos», para que el torneo no pese al guardarse a cada cambio. */
import crypto from 'node:crypto'
import { bd, faltanAjustes, quienEs, quienEsVivo, cifrarClave, claveCorrecta, crearPaseInvitado } from '../lib/comun.js'

/* Invitados: personas que el titular da de alta solo para esta app, con permisos por apartado:
   'no' (no lo ven), 'ver' (solo mirar) o 'editar' (ver y cambiar), y los torneos que pueden ver. */
const PESTANAS = ['clasificacion','partidos','final','equipos','grupos','normas','reglamento','diseno']
const DATOS_DE = { partidos: ['partidos','manual'], final: ['faseFinal','eliminatoria'], equipos: ['equipos'],
                   grupos: ['grupos'], normas: ['reglas'], diseno: ['diseno','proyeccion'] }
const PESTANA_DOC = { normas: 'reglamento', diseno: 'diseno' }
const NIVEL = { no: 0, ver: 1, resultados: 1.5, editar: 2 }

/* Los tres perfiles ya hechos. «resultados» = ve el apartado y solo cambia resultados y estado de los partidos.
   El administrador de torneos no pasa por aquí: puede con todo menos gestionar usuarios (eso, solo el titular).
   Quien no tiene perfil va «a medida», apartado por apartado. */
const NADA = { clasificacion:'no', partidos:'no', final:'no', equipos:'no', grupos:'no', normas:'no', reglamento:'no', diseno:'no' }
const PERFILES = {
  invitado: { ...NADA, partidos:'ver', final:'ver' },
  gestor: { ...NADA, clasificacion:'ver', partidos:'resultados', final:'resultados' },
  admin: { clasificacion:'ver', partidos:'editar', final:'editar', equipos:'editar', grupos:'editar', normas:'editar', reglamento:'editar', diseno:'editar' }
}

const MAX_BYTES = 3 * 1024 * 1024   // el servidor no admite envíos de más de ~4,5 MB
const MAX_ARCHIVO = 4 * 1024 * 1024
const TIPOS_DOC = { normas: 1, diseno: 1, foto: 1 }
const MAX_FOTOS = 60
/* canciones: se suben y se bajan en trozos, porque el servidor no admite más de ~4,5 MB de una vez */
const MAX_CANCION = 15 * 1024 * 1024
const MAX_PARTES = 5
const MAX_CANCIONES = 15
const MAX_MUSICA_TOTAL = 120 * 1024 * 1024

let tablasListas = false
async function prepararTablas(sql){
  if (tablasListas) return
  await sql`create table if not exists torneos (
    id serial primary key, usuario_id text not null, nombre text not null,
    datos jsonb not null default '{}'::jsonb,
    creado timestamptz not null default now(), actualizado timestamptz not null default now())`
  await sql`create index if not exists torneos_usuario on torneos (usuario_id, actualizado desc)`
  await sql`create table if not exists torneo_archivos (
    id serial primary key, usuario_id text not null, torneo_id integer not null, tipo text not null,
    nombre text not null, mime text not null, tamano integer not null, datos bytea not null,
    creado timestamptz not null default now())`
  await sql`create index if not exists torneo_archivos_torneo on torneo_archivos (usuario_id, torneo_id, tipo)`
  await sql`create table if not exists torneo_invitados (
    id serial primary key, titular text not null, nombre text not null, correo text not null unique,
    clave text not null, permisos jsonb not null default '{}'::jsonb, torneos jsonb not null default '"todos"'::jsonb,
    creado timestamptz not null default now())`
  await sql`create table if not exists torneo_canciones (
    id serial primary key, usuario_id text not null, torneo_id integer not null, nombre text not null,
    mime text not null, partes integer not null, completa boolean not null default false,
    creado timestamptz not null default now())`
  await sql`create table if not exists torneo_canciones_partes (
    cancion_id integer not null references torneo_canciones(id) on delete cascade,
    n integer not null, datos bytea not null, primary key (cancion_id, n))`
  await sql`create table if not exists torneo_enlaces (
    torneo_id integer primary key, usuario_id text not null, codigo text not null unique,
    creado timestamptz not null default now())`
  tablasListas = true
}

function limpiarNombre(t){
  return String(t || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

/* qué es el fichero mirando sus primeros bytes (no nos fiamos del nombre) */
function reconocer(b){
  if (b.length < 8) return null
  if (b.subarray(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' }
  if (b[0] === 0x50 && b[1] === 0x4B && b[2] === 0x03 && b[3] === 0x04)
    return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' }
  if (b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0) return { mime: 'application/msword', ext: 'doc' }
  return null
}
function reconocerFoto(b){
  if (b.length < 12) return null
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' }
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { mime: 'image/png', ext: 'png' }
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: 'webp' }
  return null
}
function reconocerAudio(b){
  if (b.length < 12) return null
  const t4 = b.subarray(0, 4).toString('latin1')
  if (t4.slice(0, 3) === 'ID3') return 'audio/mpeg'
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4'
  if (t4 === 'OggS') return 'audio/ogg'
  if (t4 === 'fLaC') return 'audio/flac'
  if (t4 === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE') return 'audio/wav'
  if (b[0] === 0xFF && (b[1] & 0xF6) === 0xF0) return 'audio/aac'
  if (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0) return 'audio/mpeg'
  return null
}
async function leerCuerpo(req){
  let ya = null
  try { ya = req.body } catch (e) {}
  if (ya && (Buffer.isBuffer(ya) || ya instanceof Uint8Array)){
    if (ya.length > MAX_ARCHIVO + 1024) throw Object.assign(new Error('grande'), { grande: true })
    return Buffer.from(ya)
  }
  const trozos = []; let total = 0
  for await (const t of req){
    total += t.length
    if (total > MAX_ARCHIVO + 1024) throw Object.assign(new Error('grande'), { grande: true })
    trozos.push(t)
  }
  return Buffer.concat(trozos)
}
async function listaArchivos(sql, uid, torneoId, quien){
  const todos = await sql`select id, tipo, nombre, mime, tamano,
      to_char(creado at time zone 'Europe/Madrid','YYYY-MM-DD') as creado
    from torneo_archivos where usuario_id = ${uid} and torneo_id = ${torneoId} order by creado desc, id desc`
  const archivos = todos.filter(function(a){ return puedeArchivo(quien, a.tipo, 'ver') })
  const canciones = !puedeProyectar(quien) ? [] : await sql`select c.id, c.nombre, c.partes, sum(length(p.datos))::int as tamano
    from torneo_canciones c join torneo_canciones_partes p on p.cancion_id = c.id
    where c.usuario_id = ${uid} and c.torneo_id = ${torneoId} and c.completa group by c.id order by c.id`
  return { archivos, canciones }
}
/* fotos y música de las pantallas: las ve quien puede darle al play; las cambia quien puede cambiar «Diseño» */
function puedeProyectar(quien){
  return !(quien.invitado && quien.invitado.permisos.perfil === 'invitado') &&
    (puede(quien, 'clasificacion', 'ver') || puede(quien, 'final', 'ver'))
}
function puedeArchivo(quien, tipo, nivel){
  if (tipo === 'foto') return nivel === 'editar' ? puede(quien, 'diseno', 'editar') : (puedeProyectar(quien) || puede(quien, 'diseno', 'ver'))
  return puede(quien, PESTANA_DOC[tipo], nivel)
}

/* --- resultados: varias personas pueden estar metiendo a la vez ---
   Cada aparato dice qué partidos ha tocado («cambiados»). En los demás se respeta lo que ya hay guardado,
   así nadie pisa el resultado que acaba de meter otro. */
const CAMPOS_RESULTADO = ['gl','gv','pl','pv','estado']
function marcadores(datos){
  const m = new Map(), d = datos || {}
  const pon = function(p){ if (p && p.id) m.set(String(p.id), p) }
  const lista = function(a){ return Array.isArray(a) ? a : [] }
  lista(d.partidos).forEach(pon)
  const f = d.faseFinal, e = d.eliminatoria
  if (f){ lista(f.liguillas).forEach(function(l){ if (l){ lista(l.partidos).forEach(pon); m.set('lig:' + l.id, l) } }); pon(f.final); pon(f.tercero) }
  if (e){ lista(e.rondas).forEach(function(r){ lista(r && r.partidos).forEach(pon) }); if (e.tercero) pon(e.tercero.partido) }
  return m
}
function copiarResultado(clave, de, a){
  if (clave.startsWith('lig:')){ a.penaltis = de.penaltis || {}; return }
  CAMPOS_RESULTADO.forEach(function(k){ if (de[k] === undefined) delete a[k]; else a[k] = de[k] })
}
function respetarResultados(nuevos, guardados, cambiados){
  const antes = marcadores(guardados)
  marcadores(nuevos).forEach(function(p, clave){ if (!cambiados.has(clave) && antes.has(clave)) copiarResultado(clave, antes.get(clave), p) })
}
/* el gestor: de lo que manda solo se cogen los resultados de los partidos que ha tocado, y limpios */
function soloResultados(guardados, enviados, cambiados){
  const gol = function(v){ if (v === null || v === undefined || v === '') return null; const n = Math.round(Number(v)); return isFinite(n) ? Math.max(0, Math.min(99, n)) : null }
  const van = marcadores(enviados)
  marcadores(guardados).forEach(function(p, clave){
    if (!cambiados.has(clave) || !van.has(clave)) return
    const x = van.get(clave)
    if (clave.startsWith('lig:')){
      const pen = {}
      ;(guardados.equipos || []).map(function(e){ return e && e.id }).forEach(function(id){ const n = gol((x.penaltis || {})[id]); if (id && n !== null) pen[id] = n })
      p.penaltis = pen; return
    }
    ;['gl','gv','pl','pv'].forEach(function(k){ const n = gol(x[k]); if (n === null && !(k in p)) return; p[k] = n })
    if (['sin','juego'].indexOf(x.estado) >= 0) p.estado = x.estado; else delete p.estado
  })
}

function limpiarPermisos(p){
  const perfil = p && String(p.perfil || '')
  if (Object.hasOwn(PERFILES, perfil)) return { perfil: perfil, ...PERFILES[perfil] }
  const res = { perfil: 'medida' }
  PESTANAS.forEach(function(k){ const v = p && p[k]; res[k] = ['ver','editar'].indexOf(v) >= 0 ? v : 'no' })
  return res
}
function limpiarTorneos(t){
  if (t === 'todos') return 'todos'
  return Array.isArray(t) ? Array.from(new Set(t.map(Number).filter(function(n){ return n > 0 }))) : []
}
function puede(quien, pestana, nivel){
  if (!quien.invitado) return true
  return (NIVEL[quien.invitado.permisos[pestana]] || 0) >= NIVEL[nivel]
}
function veTorneo(quien, id){
  const t = quien.torneos || 'todos'
  return t === 'todos' || (Array.isArray(t) && t.indexOf(Number(id)) >= 0)
}
function puedeEditarAlgo(quien){
  return !quien.invitado || Object.keys(DATOS_DE).some(function(k){ return puede(quien, k, 'editar') })
}
/* quién llama: el titular, un usuario completo de Apps Mendoza o un invitado de torneos */
async function quienLlama(req, sql){
  const yo = quienEs(req)
  if (!yo) return null
  if (yo.invitado){
    const id = Number(String(yo.persona || '').replace(/^inv/, ''))
    if (!id) return null
    const f = await sql`select id, nombre, correo, permisos, torneos from torneo_invitados where id = ${id} and titular = ${String(yo.id)}`
    if (!f.length) return null
    const permisos = limpiarPermisos(f[0].permisos), torneos = limpiarTorneos(f[0].torneos)
    if (permisos.perfil === 'admin') return { uid: String(yo.id), rol: 'admin', nombre: f[0].nombre, idInvitado: f[0].id, torneos, invitado: null }
    return { uid: String(yo.id), rol: 'invitado', nombre: f[0].nombre, torneos, invitado: { id: f[0].id, permisos } }
  }
  const vivo = await quienEsVivo(req)
  if (!vivo) return null
  return { uid: String(vivo.id), rol: vivo.titular === false ? 'usuario' : 'titular', nombre: vivo.nombre, invitado: null }
}
async function listaInvitados(sql, uid){
  const invitados = await sql`select id, nombre, correo, permisos, torneos,
      to_char(creado at time zone 'Europe/Madrid','DD/MM/YYYY') as alta
    from torneo_invitados where titular = ${uid} order by lower(nombre)`
  return { invitados: invitados.map(function(i){ return Object.assign(i, { permisos: limpiarPermisos(i.permisos), torneos: limpiarTorneos(i.torneos) }) }) }
}

/* estado del torneo: el elegido a mano o, si no, el que sale de sus partidos (igual que en la pantalla) */
const ESTADOS = ['sin','juego','fin']
const RELOJ_MADRID = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Madrid', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' })
function estadoTorneo(d){
  if (ESTADOS.includes(d.estado)) return d.estado
  const hay = function(x){ return x !== null && x !== undefined && x !== '' }
  const ahora = Date.parse(RELOJ_MADRID.format(new Date()).replace(' ', 'T') + ':00Z')
  const es = []
  marcadores(d).forEach(function(p, k){
    if (k.startsWith('lig:')) return
    const pasa = p.fecha && p.hora && p.local && p.visitante ? ahora - Date.parse(p.fecha + 'T' + p.hora + ':00Z') : -1
    es.push(p.estado === 'juego' ? 'juego' : hay(p.gl) && hay(p.gv) ? 'fin' : p.estado !== 'sin' && pasa >= 0 && pasa < 12 * 3600000 ? 'juego' : 'sin')
  })
  return !es.some(function(e){ return e !== 'sin' }) ? 'sin' : es.every(function(e){ return e === 'fin' }) ? 'fin' : 'juego'
}
async function lista(sql, uid, quien){
  const torneos = await sql`
    select id, nombre,
      coalesce(jsonb_array_length(datos->'equipos'), 0) as equipos,
      coalesce(jsonb_array_length(datos->'grupos'), 0) as grupos,
      coalesce(jsonb_array_length(datos->'partidos'), 0) as partidos,
      coalesce(datos->'diseno'->>'color', '') as color,
      jsonb_build_object('estado', datos->'estado', 'partidos', datos->'partidos', 'faseFinal', datos->'faseFinal', 'eliminatoria', datos->'eliminatoria') as d,
      to_char(actualizado at time zone 'Europe/Madrid','YYYY-MM-DD') as actualizado
    from torneos where usuario_id = ${uid} order by actualizado desc, id desc`
  torneos.forEach(function(t){ t.estado = estadoTorneo(t.d || {}); delete t.d })
  const visibles = quien ? torneos.filter(function(t){ return veTorneo(quien, t.id) }) : torneos
  return { torneos: visibles, yo: quien ? quienSoy(quien) : undefined }
}
function quienSoy(quien){ return { rol: quien.rol, nombre: quien.nombre, permisos: quien.invitado ? quien.invitado.permisos : null } }
/* al subir o quitar documentos, fotos o canciones también cambia la versión, para que los demás aparatos se enteren */
async function marcarCambio(sql, uid, torneoId){
  await sql`update torneos set actualizado = clock_timestamp() where id = ${torneoId} and usuario_id = ${uid}`
}

/* subir una canción en trozos: el primero (cancion=nueva) la crea y devuelve su id; al llegar el último queda lista */
async function subirCancion(req, res, sql, quien, q, prohibido){
  const uid = quien.uid, parte = Number(q.parte) || 0
  let id = Number(q.cancion) || 0, torneoId = Number(q.torneo) || 0, partes = Number(q.partes) || 0
  if (id){
    const c = await sql`select torneo_id, partes from torneo_canciones where id = ${id} and usuario_id = ${uid} and not completa`
    if (!c.length) return res.status(404).json({ error: 'Esa canción ya no está.' })
    torneoId = c[0].torneo_id; partes = c[0].partes
  }
  if (!torneoId || !veTorneo(quien, torneoId) || !puede(quien, 'diseno', 'editar')) return prohibido()
  if (!Number.isInteger(partes) || partes < 1 || partes > MAX_PARTES || !Number.isInteger(parte) || parte < 0 || parte >= partes || (!id && parte !== 0))
    return res.status(400).json({ error: 'La canción pasa de 15 MB. Prueba con una más pequeña.' })
  let bytes
  try { bytes = await leerCuerpo(req) }
  catch (e){ if (e.grande) return res.status(413).json({ error: 'La canción es demasiado grande.' }); throw e }
  if (!bytes.length) return res.status(400).json({ error: 'La canción ha llegado vacía.' })
  if (!id){
    const mime = reconocerAudio(bytes)
    if (!mime) return res.status(400).json({ error: 'Eso no parece una canción. Usa MP3, M4A, WAV u OGG.' })
    const t = await sql`select 1 from torneos where id = ${torneoId} and usuario_id = ${uid}`
    if (!t.length) return res.status(404).json({ error: 'Ese torneo ya no está.' })
    await sql`delete from torneo_canciones where usuario_id = ${uid} and not completa and creado < now() - interval '1 hour'`
    const [{ n }] = await sql`select count(*)::int as n from torneo_canciones where usuario_id = ${uid} and torneo_id = ${torneoId}`
    if (n >= MAX_CANCIONES) return res.status(400).json({ error: 'Este torneo ya tiene ' + MAX_CANCIONES + ' canciones tuyas. Quita alguna para subir otra.' })
    const [{ total }] = await sql`select coalesce(sum(length(p.datos)), 0)::float8 as total from torneo_canciones c
      join torneo_canciones_partes p on p.cancion_id = c.id where c.usuario_id = ${uid}`
    if (total + bytes.length > MAX_MUSICA_TOTAL) return res.status(400).json({ error: 'No queda sitio para más canciones. Quita alguna de este torneo o de otro.' })
    const nombre = limpiarNombre(String(q.nombre || '').replace(/\.[a-z0-9]{2,5}$/i, '')).slice(0, 80) || 'Canción'
    const c = await sql`insert into torneo_canciones (usuario_id, torneo_id, nombre, mime, partes)
      values (${uid}, ${torneoId}, ${nombre}, ${mime}, ${partes}) returning id`
    id = c[0].id
  }
  await sql`insert into torneo_canciones_partes (cancion_id, n, datos) values (${id}, ${parte}, ${bytes})
    on conflict (cancion_id, n) do update set datos = excluded.datos`
  const [{ van, peso }] = await sql`select count(*)::int as van, sum(length(datos))::int as peso from torneo_canciones_partes where cancion_id = ${id}`
  if (peso > MAX_CANCION){
    await sql`delete from torneo_canciones where id = ${id}`
    return res.status(400).json({ error: 'La canción pasa de 15 MB. Prueba con una más pequeña.' })
  }
  if (van < partes) return res.status(200).json({ id })
  await sql`update torneo_canciones set completa = true where id = ${id}`
  await marcarCambio(sql, uid, torneoId)
  return res.status(200).json(Object.assign({ id }, await listaArchivos(sql, uid, torneoId, quien)))
}

/* --- enlace público: quien lo tenga ve, sin usuario ni contraseña, «Partidos y resultados» y «Fase final» de ese torneo.
   Por aquí solo se puede leer; no da pase, así que no sirve para ninguna otra cosa. --- */
const DATOS_PUBLICOS = ['equipos','grupos','partidos','reglas','manual','faseFinal','eliminatoria','diseno','estado']
function codigoNuevo(nombre){
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789'
  const base = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '') || 'torneo'
  return base + '-' + Array.from({ length: 8 }, function(){ return letras[crypto.randomInt(letras.length)] }).join('')
}
async function verPublico(req, res, sql, q){
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET') return res.status(403).json({ error: 'Este enlace es solo para mirar.' })
  const codigo = String(q.ver).slice(0, 80)
  const nada = function(){ return res.status(404).json({ error: 'Este enlace ya no está disponible.' }) }
  let cuerpo
  if (q.version){
    const f = await sql`select t.actualizado::text as version from torneo_enlaces e
      join torneos t on t.id = e.torneo_id and t.usuario_id = e.usuario_id where e.codigo = ${codigo}`
    if (!f.length) return nada()
    cuerpo = { version: f[0].version }
  } else {
    const f = await sql`select t.id, t.nombre, t.datos, t.actualizado::text as version from torneo_enlaces e
      join torneos t on t.id = e.torneo_id and t.usuario_id = e.usuario_id where e.codigo = ${codigo}`
    if (!f.length) return nada()
    const datos = {}
    DATOS_PUBLICOS.forEach(function(k){ if (k in f[0].datos) datos[k] = f[0].datos[k] })
    cuerpo = { torneo: { id: f[0].id, nombre: f[0].nombre, datos, version: f[0].version } }
  }
  /* la misma respuesta sirve unos segundos para todos: aunque lo mire mucha gente, la base de datos casi no lo nota */
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=8')
  return res.status(200).json(cuerpo)
}

export default async function handler(req, res){
  if (faltanAjustes()) return res.status(500).json({ error: 'El servidor todavía no tiene puestos sus dos ajustes.' })
  const sql = bd()
  const q = req.query || {}

  try {
    await prepararTablas(sql)

    if (q.ver) return await verPublico(req, res, sql, q)

    /* entrada de un invitado (no lleva pase todavía) */
    if (req.method === 'POST' && (req.body || {}).accion === 'entrar'){
      const correo = String(req.body.correo || '').trim().toLowerCase(), clave = String(req.body.clave || '')
      const f = await sql`select id, titular, nombre, correo, clave from torneo_invitados where correo = ${correo}`
      if (!f.length || !claveCorrecta(clave, f[0].clave)) return res.status(401).json({ error: 'El correo o la contraseña no son correctos.' })
      return res.status(200).json({ pase: crearPaseInvitado(f[0]), usuario: { nombre: f[0].nombre, correo: f[0].correo } })
    }

    const quien = await quienLlama(req, sql)
    if (!quien) return res.status(401).json({ error: 'Vuelve a entrar.' })
    const uid = quien.uid
    const inv = quien.invitado
    const prohibido = function(){ return res.status(403).json({ error: 'No tienes permiso para esto. Pídeselo al administrador.' }) }

    if (req.method === 'GET'){
      if (q.archivo){
        const filas = await sql`select nombre, mime, tipo, torneo_id, encode(datos,'base64') as datos from torneo_archivos
                                where id = ${Number(q.archivo)} and usuario_id = ${uid}`
        if (!filas.length) return res.status(404).json({ error: 'Ese documento ya no está.' })
        if (!veTorneo(quien, filas[0].torneo_id) || !puedeArchivo(quien, filas[0].tipo, 'ver')) return prohibido()
        res.setHeader('Content-Type', filas[0].mime)
        res.setHeader('Content-Disposition', "inline; filename*=UTF-8''" + encodeURIComponent(filas[0].nombre))
        res.setHeader('Cache-Control', 'private, no-store')
        return res.status(200).send(Buffer.from(filas[0].datos, 'base64'))
      }
      if (q.cancion){
        const c = await sql`select c.torneo_id, c.mime, encode(p.datos,'base64') as datos from torneo_canciones c
          join torneo_canciones_partes p on p.cancion_id = c.id and p.n = ${Number(q.parte) || 0}
          where c.id = ${Number(q.cancion)} and c.usuario_id = ${uid} and c.completa`
        if (!c.length) return res.status(404).json({ error: 'Esa canción ya no está.' })
        if (!veTorneo(quien, c[0].torneo_id) || !puedeProyectar(quien)) return prohibido()
        res.setHeader('Content-Type', c[0].mime)
        res.setHeader('Cache-Control', 'private, no-store')
        return res.status(200).send(Buffer.from(c[0].datos, 'base64'))
      }
      if (q.version){   // para saber, sin bajarlo entero, si alguien ha cambiado algo
        if (!veTorneo(quien, q.version)) return prohibido()
        const f = await sql`select actualizado::text as version from torneos where id = ${Number(q.version)} and usuario_id = ${uid}`
        if (!f.length) return res.status(404).json({ error: 'Ese torneo ya no está.' })
        return res.status(200).json({ version: f[0].version, yo: quienSoy(quien) })
      }
      if (q.archivos){
        if (!veTorneo(quien, q.archivos)) return prohibido()
        return res.status(200).json(await listaArchivos(sql, uid, Number(q.archivos), quien))
      }
      if (q.id){
        if (!veTorneo(quien, q.id)) return res.status(404).json({ error: 'Ese torneo ya no está.' })
        const filas = await sql`select id, nombre, datos, actualizado::text as version from torneos where id = ${Number(q.id)} and usuario_id = ${uid}`
        if (!filas.length) return res.status(404).json({ error: 'Ese torneo ya no está.' })
        if (inv && !puede(quien, 'final', 'ver')){ delete filas[0].datos.faseFinal; delete filas[0].datos.eliminatoria }
        if (!puedeProyectar(quien) && !puede(quien, 'diseno', 'ver')) delete filas[0].datos.proyeccion
        return res.status(200).json({ torneo: filas[0] })
      }
      if (q.invitados){
        if (quien.rol !== 'titular') return prohibido()
        return res.status(200).json(await listaInvitados(sql, uid))
      }
      return res.status(200).json(await lista(sql, uid, quien))
    }

    /* subir un documento (los bytes tal cual; torneo, tipo y nombre van en la dirección) */
    if (req.method === 'POST' && String(req.headers['content-type'] || '').startsWith('application/octet-stream')){
      if (q.cancion) return await subirCancion(req, res, sql, quien, q, prohibido)
      const torneoId = Number(q.torneo), tipo = String(q.tipo || '')
      if (!torneoId || !TIPOS_DOC[tipo]) return res.status(400).json({ error: 'Falta el torneo o el apartado.' })
      if (!veTorneo(quien, torneoId) || !puedeArchivo(quien, tipo, 'editar')) return prohibido()
      const t = await sql`select 1 from torneos where id = ${torneoId} and usuario_id = ${uid}`
      if (!t.length) return res.status(404).json({ error: 'Ese torneo ya no está.' })
      let bytes
      try { bytes = await leerCuerpo(req) }
      catch (e){ if (e.grande) return res.status(413).json({ error: 'El documento pasa de 4 MB. Prueba a guardarlo más pequeño.' }); throw e }
      const clase = tipo === 'foto' ? reconocerFoto(bytes) : reconocer(bytes)
      if (!clase && tipo === 'foto') return res.status(400).json({ error: 'Esa foto no se puede leer. Prueba con una JPG o PNG.' })
      if (tipo === 'foto'){
        const [{ n }] = await sql`select count(*)::int as n from torneo_archivos where usuario_id = ${uid} and torneo_id = ${torneoId} and tipo = 'foto'`
        if (n >= MAX_FOTOS) return res.status(400).json({ error: 'Este torneo ya tiene ' + MAX_FOTOS + ' fotos. Quita alguna para subir otra.' })
      }
      if (!clase) return res.status(400).json({ error: 'Solo se admiten documentos PDF o Word.' })
      if (tipo === 'diseno' && clase.ext !== 'pdf') return res.status(400).json({ error: 'El diseño tiene que ser un PDF.' })
      let nombre = limpiarNombre(q.nombre) || ('documento.' + clase.ext)
      if (!new RegExp('\\.' + clase.ext + '$', 'i').test(nombre)) nombre = nombre.replace(/\.[a-z0-9]{1,5}$/i, '') + '.' + clase.ext
      const nuevo = await sql`insert into torneo_archivos (usuario_id, torneo_id, tipo, nombre, mime, tamano, datos)
                values (${uid}, ${torneoId}, ${tipo}, ${nombre}, ${clase.mime}, ${bytes.length}, ${bytes}) returning id`
      await marcarCambio(sql, uid, torneoId)
      return res.status(200).json(Object.assign({ id: nuevo[0].id }, await listaArchivos(sql, uid, torneoId, quien)))
    }

    if (req.method === 'POST'){
      const c = req.body || {}

      /* invitados: solo el titular los da de alta, les cambia permisos y contraseña o los da de baja */
      if (['altaInvitado','editarInvitado','claveInvitado','bajaInvitado'].indexOf(c.accion) >= 0){
        if (quien.rol !== 'titular') return res.status(403).json({ error: 'Solo el titular puede gestionar los usuarios de torneos.' })
        /* a cada persona se le ponen sus torneos uno a uno; tienen que ser del titular */
        let suyos = []
        if (c.accion === 'altaInvitado' || c.accion === 'editarInvitado'){
          const pedidos = limpiarTorneos(c.torneos)
          const hay = pedidos === 'todos' ? [] : await sql`select id from torneos where usuario_id = ${uid}`
          suyos = pedidos === 'todos' ? [] : pedidos.filter(function(id){ return hay.some(function(t){ return t.id === id }) })
          if (!suyos.length) return res.status(400).json({ error: 'Marca al menos un torneo para esta persona.' })
        }
        if (c.accion === 'altaInvitado'){
          const nombre = limpiarNombre(c.nombre).slice(0, 80), correo = String(c.correo || '').trim().toLowerCase().slice(0, 160), clave = String(c.clave || '')
          if (!nombre) return res.status(400).json({ error: 'Pon el nombre de la persona.' })
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return res.status(400).json({ error: 'El correo no parece correcto.' })
          if (clave.length < 8) return res.status(400).json({ error: 'La contraseña debe tener 8 caracteres o más.' })
          const ya1 = await sql`select 1 from torneo_invitados where correo = ${correo}`
          let ya2 = []
          try { ya2 = await sql`select 1 from usuarios where correo = ${correo}` } catch (e) {}
          if (ya1.length || ya2.length) return res.status(409).json({ error: 'Ya hay un usuario con ese correo.' })
          await sql`insert into torneo_invitados (titular, nombre, correo, clave, permisos, torneos)
                    values (${uid}, ${nombre}, ${correo}, ${cifrarClave(clave)}, ${JSON.stringify(limpiarPermisos(c.permisos))}::jsonb, ${JSON.stringify(suyos)}::jsonb)`
          return res.status(200).json(await listaInvitados(sql, uid))
        }
        const id = Number(c.id)
        const f = await sql`select id from torneo_invitados where id = ${id} and titular = ${uid}`
        if (!f.length) return res.status(404).json({ error: 'Ese usuario ya no existe.' })
        if (c.accion === 'editarInvitado'){
          const nombre = limpiarNombre(c.nombre).slice(0, 80)
          if (!nombre) return res.status(400).json({ error: 'Pon el nombre de la persona.' })
          await sql`update torneo_invitados set nombre = ${nombre}, permisos = ${JSON.stringify(limpiarPermisos(c.permisos))}::jsonb,
                    torneos = ${JSON.stringify(suyos)}::jsonb where id = ${id}`
        }
        if (c.accion === 'claveInvitado'){
          const clave = String(c.clave || '')
          if (clave.length < 8) return res.status(400).json({ error: 'La contraseña debe tener 8 caracteres o más.' })
          await sql`update torneo_invitados set clave = ${cifrarClave(clave)} where id = ${id}`
        }
        if (c.accion === 'bajaInvitado') await sql`delete from torneo_invitados where id = ${id}`
        return res.status(200).json(await listaInvitados(sql, uid))
      }

      if (c.accion === 'crear'){
        if (inv) return prohibido()
        const nombre = limpiarNombre(c.nombre)
        if (!nombre) return res.status(400).json({ error: 'Ponle un nombre al torneo.' })
        const datos = (c.datos && typeof c.datos === 'object') ? c.datos : {}
        const texto = JSON.stringify(datos)
        if (Buffer.byteLength(texto) > MAX_BYTES) return res.status(400).json({ error: 'El torneo ocupa demasiado.' })
        const filas = await sql`insert into torneos (usuario_id, nombre, datos)
                                values (${uid}, ${nombre}, ${texto}::jsonb) returning id`
        if (quien.idInvitado && quien.torneos !== 'todos'){   // un administrador con torneos contados ve también el que crea
          quien.torneos = quien.torneos.concat(filas[0].id)
          await sql`update torneo_invitados set torneos = ${JSON.stringify(quien.torneos)}::jsonb where id = ${quien.idInvitado}`
        }
        return res.status(200).json({ id: filas[0].id, ...(await lista(sql, uid, quien)) })
      }

      /* enlace público del torneo: mirarlo, crearlo o quitarlo (el titular y quien administra torneos) */
      if (c.accion === 'enlace'){
        const id = Number(c.id)
        if (inv || !id || !veTorneo(quien, id)) return prohibido()
        const t = await sql`select nombre from torneos where id = ${id} and usuario_id = ${uid}`
        if (!t.length) return res.status(404).json({ error: 'Ese torneo ya no está.' })
        if (c.hacer === 'quitar') await sql`delete from torneo_enlaces where torneo_id = ${id} and usuario_id = ${uid}`
        if (c.hacer === 'crear') await sql`insert into torneo_enlaces (torneo_id, usuario_id, codigo)
          values (${id}, ${uid}, ${codigoNuevo(t[0].nombre)}) on conflict (torneo_id) do nothing`
        const e = await sql`select codigo from torneo_enlaces where torneo_id = ${id} and usuario_id = ${uid}`
        return res.status(200).json({ codigo: e.length ? e[0].codigo : null })
      }

      if (c.accion === 'guardar'){
        const id = Number(c.id)
        const nombre = limpiarNombre(c.nombre)
        if (!id || !nombre) return res.status(400).json({ error: 'Falta el torneo o su nombre.' })
        if (!c.datos || typeof c.datos !== 'object' || Array.isArray(c.datos)){
          return res.status(400).json({ error: 'Los datos del torneo no son válidos.' })
        }
        if (!veTorneo(quien, id)) return prohibido()
        const gestor = !!inv && inv.permisos.perfil === 'gestor'
        if (inv && !gestor && !puedeEditarAlgo(quien)) return prohibido()
        const cambiados = Array.isArray(c.cambiados) ? new Set(c.cambiados.map(String)) : null
        /* se lee lo guardado, se junta con lo que llega y se guarda; si justo entre medias ha guardado otro, se repite */
        for (let intento = 0; intento < 6; intento++){
          const f = await sql`select nombre, datos, actualizado::text as version from torneos where id = ${id} and usuario_id = ${uid}`
          if (!f.length) return res.status(404).json({ error: 'Ese torneo ya no está.' })
          const guardados = f[0].datos || {}
          let datos = structuredClone(c.datos), nombreFinal = nombre
          if (gestor){
            datos = structuredClone(guardados); nombreFinal = f[0].nombre
            soloResultados(datos, c.datos, cambiados || new Set())
          } else {
            if (inv){
              /* a medida: solo cambia los apartados en los que puede «ver y cambiar»; lo demás se queda como estaba */
              datos = structuredClone(guardados); nombreFinal = f[0].nombre
              Object.keys(DATOS_DE).forEach(function(k){
                if (!puede(quien, k, 'editar')) return
                DATOS_DE[k].forEach(function(campo){ if (campo in c.datos) datos[campo] = structuredClone(c.datos[campo]); else delete datos[campo] })
              })
            }
            if (cambiados) respetarResultados(datos, guardados, cambiados)
          }
          const texto = JSON.stringify(datos)
          if (Buffer.byteLength(texto) > MAX_BYTES){
            return res.status(400).json({ error: 'El torneo ocupa demasiado. Prueba con escudos más pequeños.' })
          }
          const filas = await sql`update torneos set nombre = ${nombreFinal}, datos = ${texto}::jsonb, actualizado = clock_timestamp()
                                  where id = ${id} and usuario_id = ${uid} and actualizado::text = ${f[0].version} returning actualizado::text as version`
          if (filas.length) return res.status(200).json({ ok: true, version: filas[0].version, antes: f[0].version })
        }
        return res.status(409).json({ error: 'Hay varias personas guardando a la vez. Se vuelve a intentar solo.' })
      }

      return res.status(400).json({ error: 'No sé qué hacer con eso.' })
    }

    if (req.method === 'DELETE' && q.cancion){
      const c = await sql`select torneo_id from torneo_canciones where id = ${Number(q.cancion)} and usuario_id = ${uid}`
      if (!c.length) return res.status(404).json({ error: 'Esa canción ya no está.' })
      if (!veTorneo(quien, c[0].torneo_id) || !puede(quien, 'diseno', 'editar')) return prohibido()
      await sql`delete from torneo_canciones where id = ${Number(q.cancion)} and usuario_id = ${uid}`
      await marcarCambio(sql, uid, c[0].torneo_id)
      return res.status(200).json(await listaArchivos(sql, uid, c[0].torneo_id, quien))
    }

    if (req.method === 'DELETE' && q.archivo){
      const a = await sql`select tipo, torneo_id from torneo_archivos where id = ${Number(q.archivo)} and usuario_id = ${uid}`
      if (!a.length) return res.status(404).json({ error: 'Ese documento ya no está.' })
      if (!veTorneo(quien, a[0].torneo_id) || !puedeArchivo(quien, a[0].tipo, 'editar')) return prohibido()
      await sql`delete from torneo_archivos where id = ${Number(q.archivo)} and usuario_id = ${uid}`
      await marcarCambio(sql, uid, a[0].torneo_id)
      return res.status(200).json(await listaArchivos(sql, uid, a[0].torneo_id, quien))
    }

    if (req.method === 'DELETE'){
      if (inv) return prohibido()
      const id = Number(q.id)
      if (!id) return res.status(400).json({ error: 'Falta el torneo a borrar.' })
      if (!veTorneo(quien, id)) return prohibido()
      await sql`delete from torneos where id = ${id} and usuario_id = ${uid}`
      await sql`delete from torneo_archivos where torneo_id = ${id} and usuario_id = ${uid}`
      await sql`delete from torneo_canciones where torneo_id = ${id} and usuario_id = ${uid}`
      await sql`delete from torneo_enlaces where torneo_id = ${id} and usuario_id = ${uid}`
      return res.status(200).json(await lista(sql, uid, quien))
    }

    return res.status(405).json({ error: 'Método no permitido' })
  } catch (e){
    console.error('torneos:', e.message)
    return res.status(500).json({ error: 'No se ha podido completar la operación.' })
  }
}
