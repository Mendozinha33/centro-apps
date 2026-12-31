# Apps Mendoza — Centro de aplicaciones

Página de inicio con el listado de las aplicaciones propias.
Es una única página (`index.html`) sin nada que instalar ni compilar.

Para añadir una aplicación nueva, se añade su bloque a la lista `APLICACIONES`
que hay dentro de `index.html`: nombre, categoría, estado, acceso, dirección,
resumen y los puntos de "qué puedes hacer con ella".

## Mis Excel (`/excel`)

Nube personal de ficheros de Excel, con la misma cuenta que Mi calendario.

- `api/excel.js`: carpetas, ficheros y versiones (tablas `excel_carpetas`, `excel_ficheros`,
  `excel_versiones`, que se crean solas). Los ficheros se suben y bajan tal cual (sin base64),
  hasta 4 MB, y se guardan las 10 últimas versiones de cada uno.
- `excel/motor.js`: abre, recalcula y guarda. Lee con SheetJS, recalcula con HyperFormula
  (licencia GPL v3, uso personal) y al guardar **solo reescribe las celdas cambiadas** dentro del
  .xlsx original, así que gráficos, tablas, formatos y macros no se tocan. Los .xls se ven pero no
  se editan; los .csv se guardan con su mismo separador y codificación.
- `excel/lib/`: las tres librerías, servidas desde aquí mismo (SheetJS 0.18.5, HyperFormula 3.4.0,
  fflate). No dependen de webs de terceros.
- `excel/pdf.js`: «PDF a Excel». Lee el texto del PDF en el navegador con pdf.js (`excel/lib/pdf.min.js`,
  versión 3.11.174 legacy), lo coloca en filas y columnas según su posición y crea un .xlsx con los
  importes, porcentajes y fechas como números. El PDF no se guarda; solo el Excel resultante.
  Los PDF escaneados (una imagen, sin texto) no se pueden convertir y la app lo avisa.

## Mis vídeos (`/videos`)

Poner logos y fotos encima de un vídeo para subirlo a redes sociales, con la misma cuenta que Mi calendario.

- `api/imagenes.js`: la biblioteca «Mis imágenes» (tabla `video_imagenes`, se crea sola). Imágenes PNG, JPG,
  WEBP o GIF de hasta 3 MB; la app las reduce antes de subirlas (2000 px por el lado largo) y conserva la
  transparencia de los logos. Cada imagen tiene nombre y grupo.
- `videos/index.html`: el editor. El vídeo **no se sube al servidor**: se prepara en el navegador con
  Mediabunny (`videos/lib/mediabunny.min.mjs`, versión 1.65.1, licencia MPL 2.0), que lee el vídeo,
  dibuja los logos en cada fotograma y crea un MP4 (H.264 + AAC). Los vídeos girados del móvil se
  enderezan antes de poner los logos. La vista previa usa la misma cuenta de posiciones (`caja()`) que el
  vídeo final. Lo último que se puso en el vídeo se recuerda en ese navegador para el siguiente.
- Necesita Chrome, Edge o Safari actualizados (WebCodecs).

### Mis vídeos: música de fondo y varias imágenes (noviembre 2026)

- Varias imágenes a la vez: en «Añadir logos o fotos» se tocan las que se quieran y «Añadir las N».
- Música de fondo: 6 canciones propias en `videos/musica/*.mp3`, creadas por programa para esta app
  (sin grabaciones ni muestras de terceros), y canciones subidas por el usuario, que se guardan solo en
  el navegador de ese aparato (IndexedDB `mis_videos`). Volumen de la música, volumen del sonido del
  vídeo, segundo de inicio y entrada/salida suave. La canción se repite si el vídeo es más largo.
- Al preparar el vídeo, el sonido se mezcla aparte (OfflineAudioContext) y se añade como pista AAC.
  Si el navegador no sabe crear AAC se usa `videos/lib/mediabunny-aac-encoder.min.mjs`
  (@mediabunny/aac-encoder 1.66.0, MPL 2.0, basado en el codificador AAC de FFmpeg, LGPL 2.1;
  licencias en `videos/lib/licencias/`). Mediabunny actualizado a 1.66.0; se carga con un importmap.
- Arreglo: la librería se cargaba con una ruta relativa que fallaba al entrar por `/videos` sin barra final.

## Usuarios (`/usuarios`)

Botón «Usuarios» en la cabecera del centro. El titular (la primera cuenta, la que tiene la columna
`titular` vacía) da de alta a otras personas con su correo y una contraseña provisional, les pone una
contraseña nueva o las da de baja. Cualquiera puede cambiar su propia contraseña.

- Los usuarios dados de alta **comparten los datos del titular** en todas las apps: su pase de sesión
  lleva `id` = id del titular (con el que trabajan todas las funciones de `/api`) y `persona` = su propio id.
- `lib/comun.js`: `prepararUsuarios()` añade las columnas `titular` y `alta` a `usuarios` (se hace solo);
  `quienEsVivo()` comprueba que la persona sigue existiendo (con una memoria de 60 s), así que una baja
  corta el acceso en menos de un minuto. Todas las funciones de `/api` lo usan.
- `api/acceso.js`: acciones `usuarios`, `alta`, `baja` y `nuevaClave` (solo el titular).
- El Archivo de nóminas tiene su propio acceso y no cambia.

## Facturas Osemy (`/facturas`)

Facturas con el modelo de OSEMY y su archivo, con la misma cuenta que Mi calendario.

- `api/facturas.js`: tablas `factura_ajustes` (emisor por defecto, contacto, forma de pago, IVA y cuentas
  bancarias) y `facturas` (número único por usuario; cada factura guarda una copia completa de sus datos,
  así que cambiar los datos por defecto no altera las ya hechas). Se crean solas. El servidor recalcula importes.
- `facturas/pdf.js`: dibuja el PDF con jsPDF (se usa `/torneos/lib/jspdf.umd.min.js`), con el aspecto del
  modelo; si hay muchos conceptos sigue en más hojas. El PDF no se guarda: se crea al descargarlo.
- Numeración correlativa por año (`AAAA/NNNN`, siguiendo la más alta archivada de ese año) o a mano.
- ZIP del año con fflate (`/excel/lib/fflate.min.js`), con un listado `.csv` para la gestoría.
- Importar facturas ya hechas: `facturas/importar.js` lee el texto de los PDF con pdf.js (`/excel/lib/pdf.min.js`)
  y saca número, fecha, emisor, destinatario, conceptos, IVA, cuenta y totales (pensado para el modelo de OSEMY y
  para los PDF que hace la propia app; un PDF con varias facturas se separa por número). Antes de importar se
  revisan y corrigen en una tabla; los PDF escaneados se rellenan a mano. El PDF original (si trae una sola factura
  y pesa 3 MB o menos) se guarda en `factura_originales` y es el que se ve y descarga; si se modifica la factura,
  se borra el original y pasa a hacerse con el modelo de la app. Las importadas llevan `datos.importada = true`.
- Clientes: tabla `factura_clientes` (nombre único por usuario sin distinguir mayúsculas, NIF, dirección). Pestaña
  «Clientes» para altas, cambios y bajas, y «Traer los de mis facturas». En el editor, al escribir un nombre
  que coincide con un cliente se rellenan NIF y dirección; si el destinatario no es cliente, se ofrece guardarlo.
- IVA en desplegable: 21, 10, 4 y 0 % (si una factura importada trae otro tipo, se añade a la lista para esa factura).
- Facturas al 0%: llevan una frase de exención (`datos.nota_iva`) encima del pie, en el PDF y en la vista previa.
  Por defecto es la de `ajustes.texto_exencion` (artículo 20 de la Ley 37/1992), editable en «Datos del emisor»
  y en cada factura. Al importar, esa frase se reconoce y no se mezcla con los conceptos.
- Enviar (diciembre 2026): botón «Enviar» en cada factura, con dos vías.
  - Por correo: sale desde la cuenta de Gmail del club (por defecto `aravacaclubdefutbol@gmail.com`) con nodemailer por
    SMTP (smtp.gmail.com:465) y el PDF adjunto (el que se ve en la app, o el original si es importada). Necesita una
    contraseña de aplicación de Google, que se pone en «Datos del emisor y cuentas» → «Envío de facturas por correo»; se
    guarda cifrada (AES-256-GCM con una llave sacada de `CLAVE_FIRMA`) en la tabla `factura_correo` y nunca vuelve al
    navegador. Solo el titular la puede cambiar. Si no está en la app, se usan `GMAIL_USUARIO` y `GMAIL_CLAVE_APP` del
    servidor, si existen. Hay botón de «Enviar correo de prueba». Lo enviado queda en «Enviados» de esa cuenta de Gmail.
  - Por WhatsApp: en el móvil abre el menú de compartir con el PDF adjunto; en el ordenador descarga el PDF y abre
    `wa.me/<número>` con el mensaje escrito, para arrastrar el PDF al chat.
  - Cada envío se apunta en `factura_envios` (y la factura sale como «Enviada», con el detalle al pasar el ratón).
  - Clientes: nuevas columnas `correo` y `telefono` en `factura_clientes` (se añaden solas); se rellenan solas al enviar
    y se ofrece guardarlas en la ficha.

## Facturas Aravaca (`/facturas-aravaca`)

La misma app que Facturas Osemy (mismo `facturas/index.html` y mismo `api/facturas.js`), para las facturas de ARAVACA C.F.

- `vercel.json` reescribe `/facturas-aravaca` a `/facturas/index.html`; la página mira la dirección y pone el nombre,
  los datos del emisor por defecto (ARAVACA C.F., G81529984, Calle Fuente del Rey 33, 28023 Madrid) y añade `?app=aravaca`
  a las llamadas a `/api/facturas`.
- En el servidor, `?app=aravaca` guarda todo en las mismas tablas con `usuario_id` = id del titular + `:aravaca`, así que
  facturas, numeración, clientes, cuentas, ajustes y envíos van totalmente aparte de los de OSEMY.
- La cuenta de Gmail para enviar: si Aravaca no tiene una propia, usa la de Facturas Osemy (la contraseña de aplicación
  se pone una sola vez).
- Cualquier cambio en `facturas/` vale para las dos apps.

- Forma de pago en desplegable: «Transferencia bancaria» o «En metálico» (en la factura sale TRANSFERENCIA BANCARIA
  o METÁLICO). En metálico se oculta la cuenta bancaria y no se imprime. Si una factura importada trae otra forma de
  pago, se añade a la lista para esa factura. Vale para Facturas Osemy y Facturas Aravaca (misma página).

## Mis torneos: estado, perfiles, música y fotos (diciembre 2026)

- Estado de cada partido (`estado`: `sin`, `juego`, `fin`) en grupos, cuadrangulares y cuadro. Si no se pone a mano, con
  resultado es «Finalizado» y sin él «Sin comenzar». «En juego» cuenta en la clasificación (provisional), pero no decide
  quién pasa de ronda (`terminado()`).
- Perfiles (`permisos.perfil` en `torneo_invitados`; la barrera está en `api/torneos.js`, `PERFILES`): `invitado` (solo mira
  Partidos y Fase final), `gestor` (solo resultados y estado, y los botones de play), `admin` (todo en los torneos que tenga,
  menos gestionar usuarios) y `medida` (apartado por apartado, como antes; los usuarios anteriores quedan así).
- Guardado entre varios: el navegador manda en `cambiados` los partidos que ha tocado; en los demás el servidor conserva
  el resultado guardado. La versión es `actualizado`.
- Música de las pantallas: las canciones de `/videos/musica` y las subidas (`torneo_canciones` y `torneo_canciones_partes`,
  en trozos de 3,5 MB; 15 MB por canción, 15 por torneo y 120 MB en total). Elegidas en `datos.proyeccion.canciones`.
- Fotos entre pantallas: `torneo_archivos` con tipo `foto` (hasta 60 por torneo); `datos.proyeccion.entre` dice qué foto va
  después de cada pantalla y `segFoto` cuántos segundos se ve (0 = como las demás).
- Estado del torneo (`datos.estado`): sale solo de sus partidos; si se elige otro a mano, manda ese hasta que se vuelva a elegir
  el que toca. Lo cambian el titular y el administrador; se ve en la lista de torneos y bajo el nombre.
- Casillas de goles: son de texto con teclado numérico. En la fase final no se redibuja la pantalla mientras se escribe
  (`engancharGolesFinal`, `repintarAlSalir`), porque se perdía la casilla y el número.
- Torneos de cada persona: al dar de alta o cambiar el perfil hay que marcarlos uno a uno (el servidor no admite «todos»).
  Las altas antiguas con «todos» siguen igual hasta que se editen.
- Estado según el horario: al llegar su día y hora (hora de Madrid, con los dos equipos puestos) el partido pasa solo a «En juego»
  hasta que tiene resultado (máximo 12 h). «Finalizado» exige resultado. A mano se guarda `estado: 'juego'` o `'sin'` (retraso).
  La cuenta está en `estadoDe()` y, para la lista de torneos, en `estadoTorneo()` de `api/torneos.js`: si cambia una, cambia la otra.
- Al día solo (`mirar()`): con la página a la vista se pregunta la versión cada 4 s (12 s tras 20 min sin uso ni cambios, 60 s tras
  2 h) y se baja el torneo solo si ha cambiado; también en la lista (cada 10 s) y durante la proyección. Si alguien está escribiendo se
  cambian los demás datos sin tocar su casilla. También llegan los cambios de perfil, las bajas y los documentos, fotos y música.
- Enlace para el público (`/torneos?ver=código`, tabla `torneo_enlaces`, uno por torneo): sin usuario ni contraseña se ven Partidos y
  Fase final, solo lectura (`verPublico()` en `api/torneos.js` solo admite GET y manda solo `DATOS_PUBLICOS`). Se crea, copia y quita con el
  botón «Enlace para el público» del torneo. Pregunta cada 12 s y las respuestas se comparten 8 s entre todos los que miran.
- Equipos de los cuadrangulares automáticos (`casillasFF()` y `colocarFF()`): con dos cuadrangulares de 4 y de 4 a 8 grupos salen de las
  clasificaciones: primeros por orden de grupo; mejor y segundo mejor segundo al 2, tercero al 1. Cada partido guarda sus casillas (`sl`, `sv`),
  así que al cambiar de equipo conserva día, hora y resultado. En los demás casos los equipos se eligen a mano.
- Botón «Todo junto» (`pantallasDe('todo')`): pasa seguidas las pantallas de los grupos y las de la fase final.
