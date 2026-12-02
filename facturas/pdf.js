/* Facturas Osemy: dibuja la factura en PDF con el mismo aspecto que el modelo de OSEMY.
   Usa jsPDF (el mismo fichero que ya sirve Mis torneos: /torneos/lib/jspdf.umd.min.js).
   Medidas en milímetros sobre un A4. */
(function(raiz){

  function euros(n){
    n = Math.round((Number(n) || 0) * 100) / 100
    const signo = n < 0 ? '-' : ''
    const partes = Math.abs(n).toFixed(2).split('.')
    return signo + partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + partes[1] + ' €'
  }
  function numero(n){
    n = Number(n) || 0
    const t = (Math.round(n * 1000) / 1000).toString().split('.')
    return t[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (t[1] ? ',' + t[1] : '')
  }
  function fechaCorta(k){
    const p = String(k || '').split('-')
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ''
  }
  function nombreFichero(d){
    const num = String(d.numero || 'factura').replace(/[\\/:*?"<>|]+/g, '-')
    const cli = String((d.destinatario || {}).nombre || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
                  .replace(/\s+/g, ' ').trim().slice(0, 60)
    return num + (cli ? '_' + cli : '') + '.pdf'
  }
  function textoAbono(a){
    return 'Abono de la factura ' + a.numero + (a.fecha ? ' de fecha ' + fechaCorta(a.fecha) : '')
  }
  function textoLegal(emisor){
    const nombre = String(emisor.nombre || '').toUpperCase()
    const dir = String(emisor.direccion || '').split('\n').map(s => s.trim()).filter(Boolean).join(' ').toUpperCase()
    return 'Sus datos personales serán usados para nuestra relación y poder prestarle nuestros servicios. ' +
      'Dichos datos son necesarios para poder relacionarnos con usted, lo que nos permite el uso de su información ' +
      'dentro de la legalidad. Asimismo, podrán tener conocimiento de su información aquellas entidades que ' +
      'necesiten tener acceso a la misma para que podamos prestarle nuestros servicios. Conservaremos sus datos ' +
      'durante nuestra relación y mientras nos obliguen las leyes aplicables. En cualquier momento puede dirigirse ' +
      'a nosotros para saber qué información tenemos sobre usted, rectificarla si fuese incorrecta y eliminarla una ' +
      'vez finalizada nuestra relación. También tiene derecho a solicitar el traspaso de su información a otra ' +
      'entidad (portabilidad). Para solicitar alguno de estos derechos, deberá realizar una solicitud escrita a ' +
      'nuestra dirección, junto con una fotocopia de su DNI: ' + nombre + (dir ? ', ' + dir : '') + '. ' +
      'En caso de que entienda que sus derechos han sido desatendidos, puede formular una reclamación en la ' +
      'Agencia Española de Protección de Datos (www.agpd.es).'
  }

  /* Devuelve el documento jsPDF ya dibujado. */
  function dibujar(jsPDF, d){
    const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
    doc.setProperties({ title: (d.abono ? 'Abono ' : 'Factura ') + (d.numero || ''), author: (d.emisor || {}).nombre || '' })
    const e = d.emisor || {}, c = d.destinatario || {}
    const NEGRO = 0, IZQ = 18, DER = 191
    const COL = [18, 40.5, 62, 123.5, 148, 167, 191]   // REF | CANTIDAD | DESCRIPCIÓN | PVP | DTO | IMPORTE
    const VERDE = [169, 208, 142], GRIS = [191, 191, 191]
    const lineas = (s) => String(s || '').split('\n').map(x => x.trim()).filter(Boolean)
    doc.setTextColor(NEGRO); doc.setDrawColor(NEGRO)

    /* --- quien emite --- */
    doc.setFont('helvetica', 'normal'); doc.setFontSize(14)
    let y = 24
    doc.splitTextToSize(e.nombre || '', 98).forEach(t => { doc.text(t, 19, y); y += 6 })
    doc.setFontSize(9.5); y += 0.2
    if (e.nif){ doc.text(e.nif, 19, y); y += 5.2 }
    lineas(e.direccion).forEach(t => { doc.splitTextToSize(t, 98).forEach(s => { doc.text(s, 19, y); y += 5.2 }) })
    const finEmisor = y

    /* --- destinatario --- */
    let yd = 29
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5)
    doc.splitTextToSize(c.nombre || '', 66).forEach(t => { doc.text(t, 124, yd); yd += 4.2 })
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5)
    yd = Math.max(yd + 6, 40)
    lineas(c.direccion).forEach(t => { doc.splitTextToSize(t, 66).forEach(s => { doc.text(s, 124, yd); yd += 5.2 }) })
    if (c.nif){ doc.text('NIF:  ' + c.nif, 124, yd); yd += 5.2 }

    /* --- recuadro FACTURA / NÚMERO / FECHA --- */
    const yF = Math.max(57, yd + 3, finEmisor + 3), alto = 5.3
    doc.setLineWidth(0.2)
    doc.setFillColor(VERDE[0], VERDE[1], VERDE[2])
    doc.rect(124, yF, 24, alto * 2, 'FD')
    doc.rect(148, yF, 18, alto); doc.rect(166, yF, 25, alto)
    doc.rect(148, yF + alto, 18, alto); doc.rect(166, yF + alto, 25, alto)
    doc.setFontSize(9)
    doc.text(d.abono ? 'ABONO' : 'FACTURA', 136, yF + alto + 1.3, { align: 'center' })
    doc.text('NUMERO', 149, yF + 3.8); doc.text('FECHA', 149, yF + alto + 3.8)
    doc.text(String(d.numero || ''), 190, yF + 3.8, { align: 'right' })
    doc.text(fechaCorta(d.fecha), 190, yF + alto + 3.8, { align: 'right' })
    if (d.abono && d.abono.numero){
      doc.setFontSize(8.5)
      doc.text(textoAbono(d.abono), 191, yF + alto * 2 + 4.6, { align: 'right' })
      doc.setFontSize(9)
    }

    /* --- tabla de conceptos --- */
    const ALTO_CAB = 5.2, PIE = 21, LEGAL_ALTO = 48, BAJO_PAG = 285
    const legal = textoLegal(e)

    function cabeceraTabla(top){
      doc.setFillColor(GRIS[0], GRIS[1], GRIS[2]); doc.setLineWidth(0.2)
      doc.rect(IZQ, top, DER - IZQ, ALTO_CAB, 'F')
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5)
      ;['REF', 'CANTIDAD', 'DESCRIPCION', 'PVP', 'DTO %', 'IMPORTE'].forEach((t, i) => {
        doc.text(t, (COL[i] + COL[i + 1]) / 2, top + 3.7, { align: 'center' })
      })
      doc.setLineWidth(0.5); doc.line(IZQ, top + ALTO_CAB, DER, top + ALTO_CAB)
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
    }

    // prepara las filas (la descripción se parte en varias líneas si no cabe)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
    const filas = (d.lineas || []).map(l => {
      const desc = []
      lineas(l.descripcion).forEach(t => doc.splitTextToSize(t, COL[3] - COL[2] - 3).forEach(s => desc.push(s)))
      if (!desc.length) desc.push('')
      return { l, desc, alto: desc.length * 4.3 + 1.6 }
    })

    let top = Math.max(77.5, yF + alto * 2 + 10)
    cabeceraTabla(top)
    let yi = top + ALTO_CAB + 4.4
    const limiteUltima = 239 - LEGAL_ALTO - PIE   // 170: donde empieza el pie en la última hoja
    const limiteIntermedia = BAJO_PAG - 4
    // facturas al 0%: frase de exención encima del pie (resta sitio a los conceptos)
    const nota = Number(d.iva) === 0 && String(d.nota_iva || '').trim() ? String(d.nota_iva).trim() : ''
    doc.setFontSize(8)
    const trozosNota = nota ? doc.splitTextToSize(nota, DER - IZQ - 6) : []
    doc.setFontSize(9)
    const limiteConceptos = limiteUltima - (trozosNota.length ? trozosNota.length * 3.6 + 3 : 0)

    const restoCabe = (desde) => {
      let total = 0
      for (let k = desde; k < filas.length; k++) total += filas[k].alto
      return total
    }

    for (let i = 0; i < filas.length; i++){
      const f = filas[i]
      // ¿cabe esta fila y todo lo que queda, con el pie, en esta hoja?
      const cabeTodo = yi + restoCabe(i) - 4.4 <= limiteConceptos
      if (!cabeTodo && yi + f.alto - 4.4 > limiteIntermedia){
        // cerrar la hoja actual y pasar a otra
        doc.setLineWidth(0.5); doc.rect(IZQ, top, DER - IZQ, BAJO_PAG - top)
        doc.setFontSize(8); doc.text('Sigue en la página siguiente', DER - 1, BAJO_PAG + 4, { align: 'right' })
        doc.addPage(); top = 20; cabeceraTabla(top); yi = top + ALTO_CAB + 4.4
      }
      const l = f.l
      doc.text(String(l.ref || ''), (COL[0] + COL[1]) / 2, yi, { align: 'center' })
      if (l.cantidad || l.pvp) doc.text(numero(l.cantidad), (COL[1] + COL[2]) / 2, yi, { align: 'center' })
      f.desc.forEach((s, k) => doc.text(s, (COL[2] + COL[3]) / 2, yi + k * 4.3, { align: 'center' }))
      if (l.pvp || l.cantidad) doc.text(euros(l.pvp), COL[4] - 1, yi, { align: 'right' })
      if (Number(l.dto)) doc.text(numero(l.dto), (COL[4] + COL[5]) / 2, yi, { align: 'center' })
      if (l.pvp || l.cantidad) doc.text(euros(l.importe), COL[6] - 1, yi, { align: 'right' })
      yi += f.alto
    }

    // si lo último no deja sitio para el pie, el pie va en una hoja nueva
    if (yi - 4.4 > limiteConceptos){
      doc.setLineWidth(0.5); doc.rect(IZQ, top, DER - IZQ, BAJO_PAG - top)
      doc.addPage(); top = 20; cabeceraTabla(top)
    }

    /* --- pie: forma de pago y totales --- */
    const F = limiteUltima, FIN = 239
    doc.setLineWidth(0.5)
    doc.rect(IZQ, top, DER - IZQ, FIN - top)
    doc.line(IZQ, F, DER, F)
    doc.line(IZQ, F + PIE, DER, F + PIE)
    doc.line(COL[3] + 0.5, F, COL[3] + 0.5, F + PIE)
    doc.setLineWidth(0.2); doc.line(COL[3] + 0.5, F + 14.8, DER, F + 14.8)

    if (trozosNota.length){
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
      let yn = F - 2.6 - (trozosNota.length - 1) * 3.6
      trozosNota.forEach(t => { doc.text(t, 20, yn); yn += 3.6 })
    }

    doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
    doc.text('FORMA DE PAGO:', 19, F + 3.8)
    doc.text(String(d.forma_pago || ''), 19, F + 8.9)
    const cuenta = d.cuenta || {}
    if (cuenta.iban){
      doc.text('CUENTA BANCARIA', 19, F + 14)
      doc.setFont('helvetica', 'bold'); doc.text(cuenta.iban, 57, F + 14)
      doc.setFont('helvetica', 'normal')
    }
    if (d.contacto) doc.text(doc.splitTextToSize('TLF CONTACTO: ' + d.contacto, COL[3] - IZQ - 3)[0], 19, F + 19.3)

    doc.text('Importe Neto', COL[3] + 2, F + 3.8)
    doc.text(euros(d.base), DER - 1, F + 3.8, { align: 'right' })
    doc.text('Iva ' + numero(d.iva) + '%', COL[3] + 2, F + 8.9)
    doc.text(euros(d.cuota_iva), DER - 1, F + 8.9, { align: 'right' })
    doc.text('Total', COL[3] + 2, F + 19.3)
    doc.text(euros(d.total), DER - 1, F + 19.3, { align: 'right' })

    /* --- protección de datos --- */
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.9)
    const trozos = doc.splitTextToSize(legal, DER - IZQ - 10)
    let yl = F + PIE + 6
    trozos.forEach(t => { doc.text(t, (IZQ + DER) / 2, yl, { align: 'center' }); yl += 3.55 })

    return doc
  }

  const api = { dibujar, euros, numero, fechaCorta, nombreFichero, textoLegal, textoAbono }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else raiz.PdfFactura = api
})(typeof self !== 'undefined' ? self : this)
