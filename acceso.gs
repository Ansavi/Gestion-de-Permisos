/**
 * Accesos.gs
 * Todo lo que gestiona Informática sobre los accesos ya notificados.
 * Nota: "credenciales" aquí es la del EMPLEADO NUEVO (usuario de red del
 * solicitado), no confundir con Credenciales.gs / Usuarios.gs, que son
 * quienes entran a ESTE sistema.
 */

/** Bandeja de solicitudes notificadas (para la vista "Gestión de accesos"). */
function accesos_listarPendientes(token) {
  login_exigirArea_(token, 'Informática');
  return util_leerComoObjetos(HOJA_SOLICITUDES)
    .filter(function (s) { return s.NOTIFICADO === 'SI' && s.ESTADO_GENERAL !== 'Completado'; });
}

/** Accesos requeridos de una solicitud puntual (lo que Administración marcó). */
function accesos_obtenerDetalle(token, itemSolicitud) {
  login_exigirArea_(token, 'Informática');
  return util_leerComoObjetos(HOJA_DETALLE_ACCESOS)
    .filter(function (d) { return d.ITEM_SOLICITUD === itemSolicitud && d.REQUERIDO === 'SI'; });
}

/**
 * Cambia la etapa de un acceso puntual (Registrado/Asignado/En progreso/En espera/Resuelto)
 * y recalcula el avance general de la solicitud.
 */
function accesos_actualizarEstado(token, idDetalle, nuevoEstado, valorAsignado) {
  var sesion = login_exigirArea_(token, 'Informática');
  var hoja = util_obtenerHoja(HOJA_DETALLE_ACCESOS);
  var detalle = util_leerComoObjetos(HOJA_DETALLE_ACCESOS).filter(function (d) { return d.ID_DETALLE === idDetalle; })[0];
  if (!detalle) throw new Error('No se encontró el detalle de acceso ' + idDetalle);

  hoja.getRange(detalle._fila, 5).setValue(nuevoEstado); // ESTADO
  if (valorAsignado) hoja.getRange(detalle._fila, 6).setValue(valorAsignado); // VALOR_ASIGNADO
  hoja.getRange(detalle._fila, 7).setValue(util_fechaHoy());  // FECHA_ACTUALIZACION
  hoja.getRange(detalle._fila, 8).setValue(sesion.usuario);   // ACTUALIZADO_POR

  solicitudes_recalcularAvance_(detalle.ITEM_SOLICITUD);
  auditoria_registrar(sesion.usuario, 'Avance actualizado a "' + nuevoEstado + '"', 'ITEM ' + detalle.ITEM_SOLICITUD, sesion.area, 'Sistema: ' + detalle.SISTEMA);

  return { ok: true };
}

/**
 * Genera usuario de red + contraseña temporal para el EMPLEADO NUEVO (no para
 * el personal de este sistema). La contraseña se devuelve una sola vez al
 * cliente para que Informática la comunique por un canal seguro — no se
 * guarda en ninguna hoja.
 */
function accesos_generarCredencialesEmpleado(token, idDetalle, nombres, apellidos) {
  var sesion = login_exigirArea_(token, 'Informática');
  var usuario = (nombres.charAt(0) + apellidos.split(' ')[0])
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  var claveTemporal = util_generarClaveTemporal();

  accesos_actualizarEstado(token, idDetalle, 'Resuelto', usuario);
  auditoria_registrar(sesion.usuario, 'Credenciales generadas para Usuario de red (' + usuario + ')', 'DETALLE ' + idDetalle, sesion.area, 'Contraseña no almacenada');

  return { usuario: usuario, claveTemporal: claveTemporal }; // se muestra una sola vez en pantalla
}

var HOJA_DOCUMENTOS = 'Documentos_Generados';

/**
 * Datos de la solicitud que una plantilla puede usar, con el nombre del marcador tal como se escribe en el
 * Google Doc: {{DNI}}, {{NOMBRE_COMPLETO}}, {{DEPENDENCIA}}, etc. (sin distinguir mayúsculas ni espacios
 * dentro de las llaves). "Cargo" es el Perfil de la solicitud.
 */
function accesos_datosParaPlantilla_(s) {
  var accesos = util_leerComoObjetos(HOJA_DETALLE_ACCESOS)
    .filter(function (d) { return Number(d.ITEM_SOLICITUD) === Number(s.ITEM) && d.REQUERIDO === 'SI'; })
    .map(function (d) { return d.SISTEMA; });
  return {
    NOMBRES: String(s.NOMBRES || ''),
    APELLIDOS: String(s.APELLIDOS || ''),
    NOMBRE_COMPLETO: (String(s.NOMBRES || '') + ' ' + String(s.APELLIDOS || '')).trim(),
    DNI: util_dniTexto(s.DNI),
    PERFIL: String(s.PERFIL || ''),
    CARGO: String(s.PERFIL || ''),
    DEPENDENCIA: String(s.DEPENDENCIA || ''),
    SEDE: String(s.SEDE || ''),
    RESOLUCION: String(s.RESOLUCION || ''),
    FECHA_RESOLUCION: util_fechaTexto(s.FECHA_RESOLUCION),
    FECHA_SOLICITUD: util_fechaTexto(s.FECHA_SOLICITUD),
    FECHA: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy'),
    ACCESOS: accesos.join(', ')
  };
}

/** Nombres (en mayúscula, sin repetir) de los marcadores {{...}} que aparecen en un texto. */
function accesos_marcadoresEn_(texto) {
  var encontrados = {}, m, re = /\{\{\s*([^{}\s]+)\s*\}\}/g;
  while ((m = re.exec(String(texto || ''))) !== null) encontrados[m[1].toUpperCase()] = true;
  return Object.keys(encontrados);
}

/** replaceText interpreta \ y $ del reemplazo: se escapan para que los datos se copien tal cual. */
function accesos_escaparReemplazo_(valor) {
  return String(valor).replace(/\\/g, '\\\\').replace(/\$/g, '\\$');
}

/** Carpeta restringida de documentos generados; si no existe, se crea sola y se recuerda su ID. */
function accesos_carpetaDocumentos_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('CARPETA_DOCUMENTOS_GENERADOS_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* la borraron: se vuelve a crear */ }
  }
  var nombre = 'MVCLM - Documentos Generados (RESTRINGIDO)';
  var existentes = DriveApp.getFoldersByName(nombre);
  var carpeta = existentes.hasNext() ? existentes.next() : DriveApp.createFolder(nombre);
  props.setProperty('CARPETA_DOCUMENTOS_GENERADOS_ID', carpeta.getId());
  return carpeta;
}

/** Crea la hoja que registra cada PDF generado (para poder listarlo y descargarlo desde el sistema). */
function accesos_asegurarHojaDocumentos_() {
  if (SS.getSheetByName(HOJA_DOCUMENTOS)) return;
  var encabezados = ['ID_DOCUMENTO', 'ITEM_SOLICITUD', 'SISTEMA', 'PLANTILLA', 'ARCHIVO_URL', 'ARCHIVO_NOMBRE', 'FECHA_HORA', 'GENERADO_POR'];
  var hoja = SS.insertSheet(HOJA_DOCUMENTOS);
  hoja.getRange(1, 1, 1, encabezados.length).setValues([encabezados]).setFontWeight('bold');
  hoja.setFrozenRows(1);
}

/**
 * Genera el documento de un acceso: copia la plantilla (Google Doc), reemplaza los marcadores {{...}} con los
 * datos de la solicitud, lo exporta a PDF y lo guarda en la carpeta restringida de Drive. La copia intermedia
 * en Google Docs se manda a la papelera: solo queda el PDF. Cada vez que se genera se crea un PDF nuevo.
 *
 * Se detiene con un mensaje claro (y sin generar nada) si la plantilla pide un dato que el sistema no tiene,
 * o si la solicitud no tiene un dato que la plantilla necesita: nunca sale un PDF con "{{X}}" sin reemplazar.
 */
function accesos_generarDocumento(token, itemSolicitud, nombreSistema) {
  var sesion = login_exigirArea_(token, 'Informática');

  var plantilla = mantenimiento_listarPlantillas()
    .filter(function (p) { return util_mayus(p.SISTEMA_ASOCIADO) === util_mayus(nombreSistema) && p.ESTADO === 'Activo'; })[0];
  if (!plantilla) throw new Error('No hay una plantilla activa asociada a "' + nombreSistema + '".');

  var solicitud = util_leerComoObjetos(HOJA_SOLICITUDES)
    .filter(function (s) { return Number(s.ITEM) === Number(itemSolicitud); })[0];
  if (!solicitud) throw new Error('No se encontró la solicitud ITEM ' + itemSolicitud);

  var valores = accesos_datosParaPlantilla_(solicitud);

  var copia;
  try {
    copia = DriveApp.getFileById(String(plantilla.ID_DOC_DRIVE_PLANTILLA).trim()).makeCopy('TEMPORAL — ' + plantilla.NOMBRE_PLANTILLA);
  } catch (e) {
    throw new Error('No se pudo abrir la plantilla en Drive. Revisa el enlace en Mantenimiento y que la cuenta del sistema tenga acceso a ese documento.');
  }

  var archivoPdf, nombrePdf;
  try {
    var doc;
    try { doc = DocumentApp.openById(copia.getId()); }
    catch (e) { throw new Error('La plantilla no es un documento de Google Docs.'); }

    var secciones = [doc.getBody(), doc.getHeader(), doc.getFooter()].filter(function (x) { return !!x; });
    var usados = {};
    secciones.forEach(function (sec) { accesos_marcadoresEn_(sec.getText()).forEach(function (m) { usados[m] = true; }); });
    var nombresUsados = Object.keys(usados);

    var desconocidos = nombresUsados.filter(function (m) { return !Object.prototype.hasOwnProperty.call(valores, m); });
    if (desconocidos.length) {
      throw new Error('La plantilla pide datos que el sistema no tiene: ' + desconocidos.map(function (m) { return '{{' + m + '}}'; }).join(', ') +
        '. Corrige la plantilla o pide agregar ese dato.');
    }
    var vacios = nombresUsados.filter(function (m) { return String(valores[m]).trim() === ''; });
    if (vacios.length) {
      throw new Error('Esta solicitud no tiene estos datos que la plantilla necesita: ' + vacios.map(function (m) { return '{{' + m + '}}'; }).join(', ') + '.');
    }

    secciones.forEach(function (sec) {
      nombresUsados.forEach(function (m) {
        sec.replaceText('(?i)\\{\\{\\s*' + m + '\\s*\\}\\}', accesos_escaparReemplazo_(valores[m]));
      });
    });
    doc.saveAndClose();

    var limpio = function (t) { return String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim(); };
    nombrePdf = limpio(plantilla.NOMBRE_PLANTILLA) + ' — DNI ' + valores.DNI + ' — ' +
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmm') + '.pdf';
    archivoPdf = accesos_carpetaDocumentos_().createFile(copia.getAs('application/pdf').setName(nombrePdf));
  } finally {
    copia.setTrashed(true); // la copia intermedia con datos personales no debe quedarse en Drive
  }

  accesos_asegurarHojaDocumentos_();
  var id = util_siguienteId(HOJA_DOCUMENTOS);
  util_obtenerHoja(HOJA_DOCUMENTOS).appendRow([
    id, itemSolicitud, plantilla.SISTEMA_ASOCIADO, plantilla.NOMBRE_PLANTILLA, archivoPdf.getUrl(), nombrePdf, util_fechaHoraAhora(), sesion.usuario
  ]);
  auditoria_registrar(sesion.usuario, 'Documento PDF generado: ' + plantilla.NOMBRE_PLANTILLA, 'ITEM ' + itemSolicitud, sesion.area);
  return { ok: true, idDocumento: id, nombre: nombrePdf };
}

/** Documentos PDF ya generados de una solicitud, el más reciente primero. */
function accesos_listarDocumentos(token, itemSolicitud) {
  login_exigirArea_(token, 'Informática');
  accesos_asegurarHojaDocumentos_();
  return util_leerComoObjetos(HOJA_DOCUMENTOS)
    .filter(function (d) { return Number(d.ITEM_SOLICITUD) === Number(itemSolicitud); })
    .reverse()
    .map(function (d) {
      return {
        ID_DOCUMENTO: d.ID_DOCUMENTO, SISTEMA: d.SISTEMA, PLANTILLA: d.PLANTILLA, ARCHIVO_NOMBRE: d.ARCHIVO_NOMBRE,
        FECHA_HORA: util_fechaHoraTexto(d.FECHA_HORA), GENERADO_POR: d.GENERADO_POR
      };
    });
}

/**
 * Entrega un PDF generado al navegador para descargarlo. Los archivos quedan privados en Drive: solo se
 * descargan desde el sistema, y cada descarga queda en la auditoría.
 */
function accesos_descargarDocumento(token, idDocumento) {
  var sesion = login_exigirArea_(token, 'Informática');
  accesos_asegurarHojaDocumentos_();
  var doc = util_leerComoObjetos(HOJA_DOCUMENTOS).filter(function (d) { return Number(d.ID_DOCUMENTO) === Number(idDocumento); })[0];
  if (!doc) throw new Error('No se encontró el documento ' + idDocumento);
  var m = String(doc.ARCHIVO_URL || '').match(/[-\w]{25,}/);
  if (!m) throw new Error('Este documento no tiene un archivo asociado.');
  var archivo;
  try { archivo = DriveApp.getFileById(m[0]); }
  catch (e) { throw new Error('No se pudo abrir el archivo en Drive (puede haberse movido o borrado).'); }
  auditoria_registrar(sesion.usuario, 'Documento PDF descargado: ' + doc.PLANTILLA, 'ITEM ' + doc.ITEM_SOLICITUD, sesion.area);
  return { nombre: doc.ARCHIVO_NOMBRE, base64: Utilities.base64Encode(archivo.getBlob().getBytes()) };
}


// ---------- GESTIÓN DE ACCESOS (pantalla de Informática) ----------
// Funciones nuevas que devuelven solo texto y números: las anteriores de este archivo devuelven
// filas con fechas de Sheets (Date), que google.script.run no puede llevar al navegador.

/** Bandeja: solicitudes ya notificadas. Por defecto solo las que aún no están completadas. */
function accesos_listarBandeja(token, incluirCompletadas) {
  login_exigirArea_(token, 'Informática');
  var mapa = solicitudes_mapaEtapas_();
  var porItem = solicitudes_porcentajesPorItem_(mapa.porcentajes);

  var lista = util_leerComoObjetos(HOJA_SOLICITUDES)
    .filter(function (s) { return s.NOTIFICADO === 'SI'; })
    .map(function (s) {
      var pcts = porItem[s.ITEM] || [];
      var r = solicitudes_resumenAvance_(pcts, mapa.primeraEtapa);
      return {
        ITEM: s.ITEM, RESOLUCION: s.RESOLUCION, FECHA_SOLICITUD: util_fechaTexto(s.FECHA_SOLICITUD),
        DNI: util_dniTexto(s.DNI), APELLIDOS: s.APELLIDOS, NOMBRES: s.NOMBRES, SEDE: s.SEDE, PERFIL: s.PERFIL, DEPENDENCIA: s.DEPENDENCIA || '',
        AVANCE: r.avance, ESTADO_GENERAL: r.estado, ACCESOS_TOTAL: pcts.length, ACCESOS_RESUELTOS: r.resueltos
      };
    });
  if (!incluirCompletadas) lista = lista.filter(function (r) { return r.ESTADO_GENERAL !== 'Completado'; });
  return lista; // en orden de llegada: la más antigua primero
}

/** Datos de una solicitud y de sus accesos, listos para gestionarlos en pantalla. */
function accesos_obtenerDetalleSolicitud(token, itemSolicitud) {
  login_exigirArea_(token, 'Informática');
  var solicitud = util_leerComoObjetos(HOJA_SOLICITUDES)
    .filter(function (s) { return Number(s.ITEM) === Number(itemSolicitud); })[0];
  if (!solicitud) throw new Error('No se encontró la solicitud ITEM ' + itemSolicitud);

  var etapas = mantenimiento_listarEstadosProgreso()
    .sort(function (x, y) { return Number(x.ORDEN) - Number(y.ORDEN); })
    .map(function (e) { return { ESTADO: e.ESTADO, PORCENTAJE: Number(e.PORCENTAJE) || 0 }; });

  var requiereValor = {};
  util_leerComoObjetos(HOJA_SISTEMAS).forEach(function (sis) { requiereValor[util_mayus(sis.NOMBRE_SISTEMA)] = sis.REQUIERE_VALOR === 'SI'; });
  var conPlantilla = mantenimiento_listarPlantillas()
    .filter(function (p) { return p.ESTADO === 'Activo'; })
    .map(function (p) { return util_mayus(p.SISTEMA_ASOCIADO); });

  var accesos = util_leerComoObjetos(HOJA_DETALLE_ACCESOS)
    .filter(function (d) { return Number(d.ITEM_SOLICITUD) === Number(itemSolicitud) && d.REQUERIDO === 'SI'; })
    .map(function (d) {
      var nombre = util_mayus(d.SISTEMA);
      return {
        ID_DETALLE: d.ID_DETALLE, SISTEMA: d.SISTEMA, ESTADO: d.ESTADO, VALOR_ASIGNADO: d.VALOR_ASIGNADO || '',
        REQUIERE_VALOR: !!requiereValor[nombre], TIENE_PLANTILLA: conPlantilla.indexOf(nombre) !== -1,
        ES_USUARIO_RED: nombre === 'USUARIO DE RED'
      };
    });

  return {
    solicitud: {
      ITEM: solicitud.ITEM, RESOLUCION: solicitud.RESOLUCION, FECHA_RESOLUCION: util_fechaTexto(solicitud.FECHA_RESOLUCION),
      FECHA_SOLICITUD: util_fechaTexto(solicitud.FECHA_SOLICITUD), DNI: util_dniTexto(solicitud.DNI),
      TIENE_ADJUNTO: !!String(solicitud.ADJUNTO_URL || '').trim(),
      APELLIDOS: solicitud.APELLIDOS, NOMBRES: solicitud.NOMBRES, SEDE: solicitud.SEDE, PERFIL: solicitud.PERFIL, DEPENDENCIA: solicitud.DEPENDENCIA || ''
    },
    etapas: etapas,
    accesos: accesos
  };
}

/**
 * Guarda de una vez los cambios de etapa (y del valor asignado, ej. usuario de red o correo) de una solicitud.
 * @param {Object[]} cambios  [{ idDetalle, estado, valor }]
 * Valida TODO antes de escribir: una etapa que no exista en Mantenimiento_Estados_Progreso contaría como 0%.
 */
function accesos_guardarCambios(token, itemSolicitud, cambios) {
  login_exigirArea_(token, 'Informática');
  cambios = cambios || [];

  var etapasValidas = {};
  mantenimiento_listarEstadosProgreso().forEach(function (e) { etapasValidas[e.ESTADO] = true; });
  var idsDeLaSolicitud = util_leerComoObjetos(HOJA_DETALLE_ACCESOS)
    .filter(function (d) { return Number(d.ITEM_SOLICITUD) === Number(itemSolicitud); })
    .map(function (d) { return Number(d.ID_DETALLE); });

  cambios.forEach(function (c) {
    if (!etapasValidas[c.estado]) throw new Error('La etapa "' + c.estado + '" no existe en Mantenimiento.');
    if (idsDeLaSolicitud.indexOf(Number(c.idDetalle)) === -1) throw new Error('Ese acceso no pertenece a la solicitud ' + itemSolicitud + '.');
  });

  cambios.forEach(function (c) {
    accesos_actualizarEstado(token, Number(c.idDetalle), c.estado, String(c.valor || '').trim());
  });
  return { ok: true, guardados: cambios.length };
}

/** Acciones registradas sobre una solicitud (lo más reciente primero). Solo texto, sin fechas Date. */
function accesos_historialSolicitud(token, itemSolicitud) {
  login_exigirArea_(token, 'Informática');
  var clave = 'ITEM ' + itemSolicitud;
  return util_leerComoObjetos(HOJA_AUDITORIA)
    .filter(function (r) { return String(r.ITEM_AFECTADO) === clave; })
    .reverse().slice(0, 30)
    .map(function (r) {
      return { FECHA_HORA: util_fechaHoraTexto(r.FECHA_HORA), USUARIO: r.USUARIO, ACCION: r.ACCION, DETALLE: r.DETALLE || '' };
    });
}
