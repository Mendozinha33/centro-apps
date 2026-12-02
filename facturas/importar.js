/* Facturas Osemy: lee el PDF de una factura ya hecha (con el modelo de OSEMY o con esta app)
   y saca número, fecha, emisor, destinatario, conceptos, IVA, cuenta y totales.
   Usa pdf.js (el mismo que Mis Excel: /excel/lib/pdf.min.js). Todo ocurre en el navegador.
   Si un PDF trae varias facturas, devuelve una por cada número de factura que encuentra. */
(function(raiz){

  const RE_NUMERO = /^\s*(\d{4}\s*\/\s*\d{1,7})\s*$/
  const RE_FECHA = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/
  const RE_EUROS = /^-?[\d.]+(,\d+)?\s*€?$/

  function aNum(t){
    const s = String(t || '').replace(/€/g, '').replace(/\s/g, '').replace(/\./g, '').replace(',', '.')
    const n = Number(s)
    return isFinite(n) ? n : NaN
  }
  const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100
  const norm = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim()

  /* agrupa los trozos de texto de una página en renglones (misma altura) */
  function renglones(items){
    const ordenados = items.slice().sort((a, b) => a.y - b.y || a.x - b.x)
    const filas = []
    for (const it of ordenados){
      const f = filas.find(f => Math.abs(f.y - it.y) <= 3)
      if (f) f.items.push(it); else filas.push({ y: it.y, items: [it] })
    }
    filas.forEach(f => f.items.sort((a, b) => a.x - b.x))
    return filas.sort((a, b) => a.y - b.y)
  }

  async function paginasDe(pdfjsLib, bytes){
    const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise
    const paginas = []
    for (let p = 1; p <= doc.numPages; p++){
      const pag = await doc.getPage(p)
      const vp = pag.getViewport({ scale: 1 })
      const tc = await pag.getTextContent()
      const items = tc.items.filter(i => i.str && i.str.trim()).map(i => ({
        t: i.str.replace(/\s+/g, ' ').trim(), x: i.transform[4], y: vp.height - i.transform[5],
        w: i.width || 0
      }))
      paginas.push({ ancho: vp.width, alto: vp.height, items })
    }
    return paginas
  }

  /* lee una página que tiene la cabecera de factura */
  function leerCabecera(pg){
    const { items, ancho } = pg
    const buscar = (fn) => items.find(fn)
    const etNumero = buscar(i => norm(i.t) === 'NUMERO' || norm(i.t) === 'Nº FACTURA')
    let numero = ''
    if (etNumero){
      const mismo = items.filter(i => Math.abs(i.y - etNumero.y) <= 3 && i.x > etNumero.x).sort((a, b) => a.x - b.x)
      const n = mismo.find(i => RE_NUMERO.test(i.t)) || mismo[0]
      if (n) numero = n.t.replace(/\s+/g, '')
    }
    if (!numero){
      const n = items.find(i => RE_NUMERO.test(i.t))
      if (n) numero = n.t.replace(/\s+/g, '')
    }
    const etFecha = buscar(i => norm(i.t) === 'FECHA')
    let fecha = ''
    const cand = etFecha ? items.filter(i => Math.abs(i.y - etFecha.y) <= 3 && i.x > etFecha.x) : []
    const fi = cand.concat(items).find(i => RE_FECHA.test(i.t))
    if (fi){
      const m = RE_FECHA.exec(fi.t)
      fecha = m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0')
    }

    const cab = buscar(i => norm(i.t) === 'DESCRIPCION' || norm(i.t) === 'CONCEPTO')
    const yCab = cab ? cab.y : (etNumero ? etNumero.y + 40 : pg.alto * 0.3)
    const yCaja = Math.min(etNumero ? etNumero.y : Infinity, buscar(i => norm(i.t) === 'FACTURA') ? buscar(i => norm(i.t) === 'FACTURA').y : Infinity)
    const fuera = new Set(['NUMERO', 'FECHA', 'FACTURA'])

    // quién emite: columna izquierda, por encima de la tabla
    const izq = items.filter(i => i.x < ancho * 0.5 && i.y < yCab - 4 && !fuera.has(norm(i.t)))
    const izqR = renglones(izq).map(f => f.items.map(i => i.t).join(' '))
    const emisor = { nombre: izqR[0] || '', nif: '', direccion: '' }
    const restoE = []
    izqR.slice(1).forEach(t => {
      const s = t.replace(/^NIF:?\s*/i, '')
      if (!emisor.nif && /^[A-Z]?\d{7,8}[A-Z0-9]?$/i.test(s.replace(/[\s-]/g, ''))) emisor.nif = s
      else restoE.push(t)
    })
    emisor.direccion = restoE.join('\n')

    // destinatario: columna derecha, por encima del recuadro FACTURA
    const der = items.filter(i => i.x >= ancho * 0.5 && i.y < Math.min(yCaja, yCab) - 4 && !fuera.has(norm(i.t)))
    const derR = renglones(der).map(f => f.items.map(i => i.t).join(' '))
    const destinatario = { nombre: '', nif: '', direccion: '' }
    const restoD = []
    derR.forEach(t => {
      const m = /^N\.?I\.?F\.?:?\s*(.+)$/i.exec(t) || /^C\.?I\.?F\.?:?\s*(.+)$/i.exec(t)
      if (m && !destinatario.nif) destinatario.nif = m[1].trim()
      else if (!destinatario.nombre) destinatario.nombre = t
      else restoD.push(t)
    })
    destinatario.direccion = restoD.join('\n')
    return { numero, fecha, emisor, destinatario, yCab, cab }
  }

  /* conceptos y pie de una o varias páginas de la misma factura */
  function leerCuerpo(paginas){
    const lineas = []
    let base = NaN, cuota = NaN, total = NaN, iva = NaN, forma = '', iban = '', contacto = '', nota = ''
    for (const pg of paginas){
      const { items } = pg
      const cabs = {}
      const cab = items.find(i => norm(i.t) === 'DESCRIPCION')
      if (!cab) continue
      items.filter(i => Math.abs(i.y - cab.y) <= 3).forEach(i => { cabs[norm(i.t)] = i.x + i.w / 2 })
      const columnas = [
        ['ref', cabs['REF']], ['cantidad', cabs['CANTIDAD']], ['descripcion', cabs['DESCRIPCION']],
        ['pvp', cabs['PVP']], ['dto', cabs['DTO %'] || cabs['DTO'] || cabs['DTO%']], ['importe', cabs['IMPORTE']]
      ].filter(c => c[1] != null)
      const pie = items.find(i => /^FORMA DE PA/.test(norm(i.t))) || items.find(i => norm(i.t) === 'IMPORTE NETO')
      const yFin = pie ? pie.y - 2 : pg.alto - 40

      renglones(items.filter(i => i.y > cab.y + 4 && i.y < yFin)).forEach(f => {
        const texto = f.items.map(i => i.t).join(' ')
        if (/SIGUE EN LA PAGINA/.test(norm(texto))) return
        // frase de exención de las facturas al 0%: no es un concepto
        if (/EXENTA DE IVA|EXENTO DE IVA|NO SUJETA|LEY 37\/1992|ARTICULO \d+.*IVA/.test(norm(texto)) && !/€/.test(texto)){
          nota = nota ? nota + ' ' + texto : texto
          return
        }
        const fila = {}
        f.items.forEach(i => {
          const centro = i.x + i.w / 2
          let mejor = null, dist = Infinity
          columnas.forEach(([nombre, x]) => { const d = Math.abs(centro - x); if (d < dist){ dist = d; mejor = nombre } })
          // un texto largo que empieza dentro de la columna de descripción es descripción
          if (cabs['DESCRIPCION'] != null && cabs['PVP'] != null && !RE_EUROS.test(i.t) &&
              centro > (cabs['CANTIDAD'] || 0) && centro < cabs['PVP']) mejor = 'descripcion'
          fila[mejor] = fila[mejor] ? fila[mejor] + ' ' + i.t : i.t
        })
        const tieneCifras = fila.pvp || fila.importe || fila.cantidad
        if (!tieneCifras && lineas.length && fila.descripcion && !fila.ref){
          lineas[lineas.length - 1].descripcion += '\n' + fila.descripcion
          return
        }
        lineas.push({
          ref: fila.ref || '', descripcion: fila.descripcion || '',
          cantidad: fila.cantidad ? aNum(fila.cantidad) : (fila.pvp ? 1 : 0),
          pvp: fila.pvp ? aNum(fila.pvp) : (fila.importe ? aNum(fila.importe) : 0),
          dto: fila.dto ? aNum(String(fila.dto).replace('%', '')) : 0,
          importePdf: fila.importe ? aNum(fila.importe) : NaN
        })
      })

      // pie
      const valorDe = (et) => {
        if (!et) return NaN
        const v = items.filter(i => Math.abs(i.y - et.y) <= 3 && i.x > et.x && RE_EUROS.test(i.t)).sort((a, b) => b.x - a.x)[0]
        return v ? aNum(v.t) : NaN
      }
      const etNeto = items.find(i => norm(i.t) === 'IMPORTE NETO' || norm(i.t) === 'BASE IMPONIBLE')
      const etIva = items.find(i => /^IVA\b/.test(norm(i.t)))
      const etTotal = items.filter(i => norm(i.t) === 'TOTAL' || norm(i.t) === 'TOTAL FACTURA').sort((a, b) => b.y - a.y)[0]
      if (etNeto) base = valorDe(etNeto)
      if (etIva){ cuota = valorDe(etIva); const m = /([\d.,]+)\s*%/.exec(etIva.t); if (m) iva = aNum(m[1]) }
      if (etTotal) total = valorDe(etTotal)
      if (pie){
        const bajo = items.filter(i => i.y > pie.y + 2 && i.y < pie.y + 19 && i.x < pg.ancho * 0.5)
        if (bajo.length) forma = renglones(bajo)[0].items.map(i => i.t).join(' ')
      }
      const etCuenta = items.find(i => /^CUENTA BANCARIA/.test(norm(i.t)))
      if (etCuenta){
        const resto = etCuenta.t.replace(/^cuenta bancaria:?\s*/i, '')
        const v = items.filter(i => Math.abs(i.y - etCuenta.y) <= 3 && i.x > etCuenta.x).map(i => i.t).join(' ')
        iban = (resto + ' ' + v).trim()
      }
      const etTlf = items.find(i => /^TLF CONTACTO|^TELEFONO|^TEL\.? CONTACTO/.test(norm(i.t)))
      if (etTlf){
        const mismo = items.filter(i => Math.abs(i.y - etTlf.y) <= 3 && i.x >= etTlf.x && i.x < pg.ancho * 0.5).map(i => i.t).join(' ')
        contacto = mismo.replace(/^(TLF CONTACTO|TEL[EÉ]FONO( DE CONTACTO)?|TEL\.? CONTACTO):?\s*/i, '').trim()
      }
    }
    return { lineas, base, cuota, total, iva, forma, iban, contacto, nota }
  }

  /* resultado: lista de facturas encontradas en el PDF, cada una con { datos, avisos } */
  async function leer(pdfjsLib, bytes){
    const paginas = await paginasDe(pdfjsLib, bytes)
    const conTexto = paginas.some(p => p.items.length > 5)
    if (!conTexto) return { escaneado: true, facturas: [] }

    // separa por facturas: cada página con un número nuevo abre otra factura
    const grupos = []
    paginas.forEach(pg => {
      const c = leerCabecera(pg)
      const tieneCaja = pg.items.some(i => norm(i.t) === 'NUMERO')
      if (tieneCaja && c.numero && (!grupos.length || grupos[grupos.length - 1].cab.numero !== c.numero)) grupos.push({ cab: c, paginas: [pg] })
      else if (grupos.length) grupos[grupos.length - 1].paginas.push(pg)
      else grupos.push({ cab: c, paginas: [pg] })
    })

    const facturas = grupos.map(g => {
      const c = g.cab, cuerpo = leerCuerpo(g.paginas), avisos = []
      let lineas = cuerpo.lineas.filter(l => l.descripcion || l.pvp)
      const sumaLineas = r2(lineas.reduce((t, l) => t + r2((l.cantidad || 0) * (l.pvp || 0) * (1 - (l.dto || 0) / 100)), 0))
      let base = isFinite(cuerpo.base) ? cuerpo.base : sumaLineas
      if (!lineas.length || Math.abs(sumaLineas - base) > 0.011){
        if (lineas.length) avisos.push('Los conceptos no cuadraban con el importe neto: se guarda como un único concepto.')
        const desc = lineas.map(l => l.descripcion).filter(Boolean).join('\n') || 'Factura importada'
        lineas = [{ ref: '', descripcion: desc, cantidad: 1, pvp: base || 0, dto: 0 }]
      }
      lineas = lineas.map(l => ({ ref: l.ref, descripcion: l.descripcion, cantidad: l.cantidad, pvp: l.pvp, dto: l.dto }))
      let iva = cuerpo.iva
      if (!isFinite(iva)) iva = (isFinite(cuerpo.cuota) && base) ? r2(cuerpo.cuota / base * 100) : 21
      if (!c.numero) avisos.push('No se ha encontrado el número de factura.')
      if (!c.fecha) avisos.push('No se ha encontrado la fecha.')
      if (!c.destinatario.nombre) avisos.push('No se ha encontrado el destinatario.')
      const cuota = r2(base * iva / 100)
      if (isFinite(cuerpo.total) && Math.abs(r2(base + cuota) - cuerpo.total) > 0.011)
        avisos.push('El total del PDF (' + cuerpo.total.toFixed(2).replace('.', ',') + ' €) no cuadra con neto + IVA: revísala.')
      return {
        avisos,
        datos: {
          numero: c.numero, fecha: c.fecha, emisor: c.emisor, destinatario: c.destinatario,
          lineas, iva, nota_iva: iva === 0 ? cuerpo.nota : '', forma_pago: cuerpo.forma, cuenta: { alias: '', iban: cuerpo.iban }, contacto: cuerpo.contacto,
          base, cuota_iva: cuota, total: r2(base + cuota)
        }
      }
    })
    return { escaneado: false, facturas }
  }

  const api = { leer }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else raiz.ImportarFactura = api
})(typeof self !== 'undefined' ? self : this)
