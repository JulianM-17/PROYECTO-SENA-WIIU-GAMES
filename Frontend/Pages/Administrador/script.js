
// Panel de administración: configuración y lógica principal.
var API_BASE = 'http://localhost:3000';

var tipoModalActual = "";
var sessionToken =
  localStorage.getItem('sessionToken') ||
  sessionStorage.getItem('sessionToken') ||
  '';

var adminDeliveryUnits = [];
var adminExpandedDelivered = new Set();
var adminSerialState = null;

// Notificaciones: avisos de estado al usuario.
function mostrarToast(tipo, mensaje) {
  var contenedor = document.getElementById('contenedor-toast');
  if (!contenedor) {
    contenedor = document.createElement('div');
    contenedor.id = 'contenedor-toast';
    contenedor.className = 'contenedor-toast';
    document.body.appendChild(contenedor);
  }

  var toast = document.createElement('div');
  toast.className = 'toast toast-' + tipo;
  var icono = tipo === 'success' ? '✅' : tipo === 'error' ? '❌' : 'ℹ️';
  toast.setAttribute('role', tipo === 'error' ? 'alert' : 'status');
  toast.setAttribute('aria-live', tipo === 'error' ? 'assertive' : 'polite');
  var iconoContenido = document.createElement('span');
  iconoContenido.className = 'toast-icono';
  iconoContenido.setAttribute('aria-hidden', 'true');
  iconoContenido.textContent = icono;
  var contenido = document.createElement('span');
  contenido.className = 'toast-mensaje';
  contenido.textContent = mensaje;
  toast.appendChild(iconoContenido);
  toast.appendChild(contenido);
  contenedor.appendChild(toast);

  setTimeout(function() {
    toast.style.opacity = '0';
    setTimeout(function() { toast.remove(); }, 300);
  }, 3500);
}

// Navegación: cambio de vistas y menú lateral.
function cambiarPestana(idSeccion, botonClickeado) {
  var menuLateral = document.querySelector('.menu-lateral');
  if (menuLateral) menuLateral.classList.remove('menu-movil-abierto');
  var navegacion = document.getElementById('menuNavegacion');
  if (navegacion) navegacion.style.removeProperty('--menu-top');
  var contenidoMenuLateral = document.querySelector('.contenido-menu-lateral');
  if (contenidoMenuLateral) {
    contenidoMenuLateral.classList.remove('abierto');
    contenidoMenuLateral.style.removeProperty('--menu-top');
  }
  var menuPerfil = document.getElementById('menuPerfil');
  if (menuPerfil) menuPerfil.classList.remove('abierto');
  var perfilUsuario = document.querySelector('.perfil-usuario');
  if (perfilUsuario) perfilUsuario.classList.remove('perfil-menu-abierto');

  var secciones = document.querySelectorAll('.seccion');
  for (var i = 0; i < secciones.length; i++) {
    secciones[i].classList.remove('visible');
  }

  var seccionDestino = document.getElementById(idSeccion);
  if (seccionDestino) {
    seccionDestino.classList.add('visible');
    seccionDestino.querySelectorAll('.tabla-panel tbody tr').forEach(function(fila) {
      aplicarEtiquetasMoviles(fila);
    });
    seccionDestino.querySelectorAll('tbody').forEach(function(tbody) {
      actualizarPaginacionAdmin(tbody, false);
    });
  }

  if (botonClickeado) {
    var botones = document.querySelectorAll('.boton-menu');
    for (var j = 0; j < botones.length; j++) {
      botones[j].classList.remove('activo');
    }
    botonClickeado.classList.add('activo');
  }

  var botonHamburguesa = document.querySelector('.boton-hamburguesa');
  if (navegacion && botonHamburguesa) {
    var esMovil = window.matchMedia('(max-width: 768px)').matches;
    var panel = document.querySelector('.panel-contenedor');
    if (esMovil) navegacion.classList.remove('abierto');
    var colapsado = panel?.classList.contains('menu-colapsado') || false;
    botonHamburguesa.setAttribute('aria-expanded', String(esMovil ? false : !colapsado));
    botonHamburguesa.setAttribute(
      'aria-label',
      esMovil || colapsado ? 'Abrir menú de navegación' : 'Contraer menú de navegación'
    );
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function irAVentasAdmin() {
  var botonVentas = document.querySelector('.boton-menu[data-seccion="seccion-ventas"]');
  cambiarPestana('seccion-ventas', botonVentas);
}

// Reportes: consulta y exportación de ventas.
function cambiarPeriodoReporte(valor) {
  cargarReporteAdmin(valor);
}

var reporteActualAdmin = null;
var solicitudReporteAdmin = 0;

function cargarReporteAdmin(periodo) {
  var solicitud = ++solicitudReporteAdmin;
  fetch(API_BASE + '/api/admin/reports/sales?period=' + encodeURIComponent(periodo), {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      return response.json().then(function(data) {
        return { status: response.status, data: data };
      });
    })
    .then(function(resultado) {
      if (solicitud !== solicitudReporteAdmin) return;
      if (resultado.status === 401) {
        localStorage.removeItem('sessionToken');
        sessionStorage.removeItem('sessionToken');
        sessionStorage.removeItem('wiiu_usuario_activo');
        window.location.replace('../Login.html');
        return;
      }
      if (resultado.status >= 400 || !resultado.data.ok || !resultado.data.report) {
        throw new Error(resultado.data.message || 'No se pudo cargar el reporte.');
      }
      reporteActualAdmin = resultado.data.report;
      renderizarReportesAdmin(reporteActualAdmin);
    })
    .catch(function(error) {
      if (solicitud !== solicitudReporteAdmin) return;
      console.error('Error al cargar los reportes:', error);
      mostrarToast('error', error.message || 'No se pudo cargar el reporte.');
    });
}

async function descargarReporteExcelAdmin() {
  if (!reporteActualAdmin || !Array.isArray(reporteActualAdmin.periodRows)) {
    mostrarToast('error', 'Espera a que se cargue el reporte antes de descargarlo.');
    return;
  }
  var reporte = reporteActualAdmin;
  var campos = Array.from(
    document.querySelectorAll('input[name="campoReporte"]:checked'),
  ).map(function(control) {
    return control.value;
  });
  if (!campos.length) {
    mostrarToast('error', 'Selecciona al menos un dato para incluir en el Excel.');
    return;
  }

  var boton = document.querySelector('.reportes-acciones button');
  if (boton) {
    boton.disabled = true;
    boton.textContent = 'Generando Excel...';
  }
  try {
    var response = await fetch(API_BASE + '/api/admin/reports/sales/export', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        period: reporte.period,
        fields: campos
      })
    });
    if (response.status === 401) {
      localStorage.removeItem('sessionToken');
      sessionStorage.removeItem('sessionToken');
      sessionStorage.removeItem('wiiu_usuario_activo');
      window.location.replace('../Login.html');
      return;
    }
    if (!response.ok) {
      var errorText = await response.text();
      var errorData;
      try {
        errorData = errorText ? JSON.parse(errorText) : {};
      } catch (parseError) {
        throw new Error('El servidor devolvió una respuesta inesperada al generar el Excel.');
      }
      throw new Error(errorData.message || 'No se pudo generar el archivo Excel.');
    }

    var archivo = await response.blob();
    var url = URL.createObjectURL(archivo);
    var enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = 'reporte-' + reporte.period + '-' +
      reporte.startDate + '-' + reporte.endDate + '.xlsx';
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    window.setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    mostrarToast('success', 'El reporte Excel se descargó correctamente.');
  } catch (error) {
    console.error('Error al descargar el reporte Excel:', error);
    mostrarToast('error', error.message || 'No se pudo generar el archivo Excel.');
  } finally {
    if (boton) {
      boton.disabled = false;
      boton.textContent = 'Descargar Excel (.xlsx)';
    }
  }
}

function toggleMenuMovil() {
  var navegacion = document.getElementById('menuNavegacion');
  var botonHamburguesa = document.querySelector('.boton-hamburguesa');
  var menuLateral = document.querySelector('.menu-lateral');
  var contenidoMenuLateral = document.querySelector('.contenido-menu-lateral');
  if (!navegacion || !botonHamburguesa) return;

  if (window.matchMedia('(max-width: 768px)').matches) {
    var abierto = navegacion.classList.toggle('abierto');
    if (contenidoMenuLateral) {
      contenidoMenuLateral.classList.toggle('abierto', abierto);
    }
    if (menuLateral) {
      menuLateral.classList.toggle('menu-movil-abierto', abierto);
    }
    if (abierto && menuLateral) {
      var top = Math.ceil(menuLateral.getBoundingClientRect().bottom + 6);
      if (contenidoMenuLateral) {
        contenidoMenuLateral.style.setProperty('--menu-top', top + 'px');
      }
    } else {
      if (contenidoMenuLateral) {
        contenidoMenuLateral.style.removeProperty('--menu-top');
      }
      var menuPerfil = document.getElementById('menuPerfil');
      var perfilUsuario = document.querySelector('.perfil-usuario');
      if (menuPerfil) menuPerfil.classList.remove('abierto');
      if (perfilUsuario) perfilUsuario.classList.remove('perfil-menu-abierto');
    }
    botonHamburguesa.setAttribute('aria-expanded', String(abierto));
    botonHamburguesa.setAttribute(
      'aria-label',
      abierto ? 'Cerrar menú de navegación' : 'Abrir menú de navegación'
    );
    return;
  }

  var panel = document.querySelector('.panel-contenedor');
  if (!panel) return;
  var colapsado = panel.classList.toggle('menu-colapsado');
  botonHamburguesa.setAttribute('aria-expanded', String(!colapsado));
  botonHamburguesa.setAttribute(
    'aria-label',
    colapsado ? 'Expandir menú de navegación' : 'Contraer menú de navegación'
  );
  document.querySelectorAll('#menuNavegacion .boton-menu').forEach(function(boton) {
    var etiqueta = boton.querySelector('span')?.textContent.trim();
    if (colapsado && etiqueta) {
      boton.title = etiqueta;
      boton.setAttribute('aria-label', etiqueta);
    } else {
      boton.removeAttribute('title');
      boton.removeAttribute('aria-label');
    }
  });
}

function configurarMenuLateral() {
  var panel = document.querySelector('.panel-contenedor');
  var navegacion = document.getElementById('menuNavegacion');
  var botonHamburguesa = document.querySelector('.boton-hamburguesa');
  var menuLateral = document.querySelector('.menu-lateral');
  var perfil = document.querySelector('.perfil-usuario');
  var campana = document.querySelector('.campana-contenedor');
  var cabecera = document.querySelector('.cabecera-menu-lateral');
  var herramientas = document.querySelector('.herramientas-superior');
  var contenidoMenuLateral = document.querySelector('.contenido-menu-lateral');
  if (!panel || !navegacion || !botonHamburguesa || !menuLateral) return;

  var esMovil = window.matchMedia('(max-width: 768px)').matches;
  var colapsado = !esMovil && panel.classList.contains('menu-colapsado');
  navegacion.classList.remove('abierto');
  if (contenidoMenuLateral) {
    contenidoMenuLateral.classList.remove('abierto');
    contenidoMenuLateral.style.removeProperty('--menu-top');
  }
  navegacion.style.removeProperty('--menu-top');
  menuLateral.classList.remove('menu-movil-abierto');
  var menuPerfil = document.getElementById('menuPerfil');
  if (menuPerfil) menuPerfil.classList.remove('abierto');
  if (perfil) perfil.classList.remove('perfil-menu-abierto');
  if (esMovil) {
    if (campana && cabecera) cabecera.insertBefore(campana, botonHamburguesa);
  } else {
    if (campana && herramientas) herramientas.appendChild(campana);
  }
  botonHamburguesa.setAttribute('aria-expanded', String(!esMovil && !colapsado));
  botonHamburguesa.setAttribute(
    'aria-label',
    esMovil ? 'Abrir menú de navegación' : colapsado ? 'Expandir menú de navegación' : 'Contraer menú de navegación'
  );
  document.querySelectorAll('#menuNavegacion .boton-menu').forEach(function(boton) {
    var etiqueta = boton.querySelector('span')?.textContent.trim();
    if (colapsado && etiqueta) {
      boton.title = etiqueta;
      boton.setAttribute('aria-label', etiqueta);
    } else {
      boton.removeAttribute('title');
      boton.removeAttribute('aria-label');
    }
  });
}

// Búsqueda y filtros: consulta de registros.
var paginacionAdminPorTabla = new WeakMap();
var elementosPorPaginaAdmin = 8;

function actualizarPaginacionAdmin(tbody, reiniciarPagina) {
  var estado = tbody && paginacionAdminPorTabla.get(tbody);
  if (!estado) return;

  if (reiniciarPagina) estado.paginaActual = 1;
  var filas = Array.from(tbody.querySelectorAll('tr')).filter(function(fila) {
    return !fila.querySelector('.texto-vacio');
  });
  var filasFiltradas = filas.filter(function(fila) {
    return fila.dataset.filtrado !== 'true';
  });
  var totalPaginas = Math.max(1, Math.ceil(filasFiltradas.length / elementosPorPaginaAdmin));
  estado.paginaActual = Math.min(estado.paginaActual, totalPaginas);
  var inicio = (estado.paginaActual - 1) * elementosPorPaginaAdmin;
  var filasDePagina = new Set(filasFiltradas.slice(inicio, inicio + elementosPorPaginaAdmin));

  filas.forEach(function(fila) {
    fila.style.display = filasDePagina.has(fila) ? '' : 'none';
  });

  var contenedorTabla = tbody.closest('.tabla-responsive');
  var tabla = tbody.closest('table');
  if (contenedorTabla && tabla) {
    var encabezado = tabla.tHead ? tabla.tHead.getBoundingClientRect().height : 0;
    var alturaFilasPagina = Array.from(filasDePagina).reduce(function(total, fila) {
      return total + fila.getBoundingClientRect().height;
    }, 0);
    if (filasDePagina.size) {
      estado.alturaFilaEstimada = Math.max(
        estado.alturaFilaEstimada,
        alturaFilasPagina / filasDePagina.size
      );
    }

    var alturaReservada = encabezado + estado.alturaFilaEstimada * elementosPorPaginaAdmin;
    estado.alturaMinima = Math.max(estado.alturaMinima, Math.ceil(alturaReservada));
    contenedorTabla.style.minHeight = estado.alturaMinima + 'px';
  }

  estado.controles.replaceChildren();
  for (var numeroPagina = 1; numeroPagina <= totalPaginas; numeroPagina++) {
    var botonPagina = document.createElement('button');
    botonPagina.type = 'button';
    botonPagina.textContent = String(numeroPagina);
    botonPagina.setAttribute('aria-label', 'Ir a la página ' + numeroPagina);
    botonPagina.setAttribute('aria-current', numeroPagina === estado.paginaActual ? 'page' : 'false');

    if (numeroPagina === estado.paginaActual) {
      botonPagina.classList.add('activa');
    }

    botonPagina.addEventListener('click', function(evento) {
      estado.paginaActual = Number(evento.currentTarget.textContent);
      actualizarPaginacionAdmin(tbody, false);
    });
    estado.controles.appendChild(botonPagina);
  }
  estado.controles.hidden = filasFiltradas.length <= elementosPorPaginaAdmin;
}

function configurarPaginacionAdmin() {
  var tablasPaginadas = [];
  var observador = new MutationObserver(function(cambios) {
    cambios.forEach(function(cambio) {
      actualizarPaginacionAdmin(cambio.target, false);
    });
  });

  document.querySelectorAll('.seccion .tabla-responsive tbody').forEach(function(tbody) {
    var contenedorTabla = tbody.closest('.tabla-responsive');
    if (!contenedorTabla) return;

    var controles = document.createElement('nav');
    controles.className = 'paginacion-admin';
    controles.setAttribute('aria-label', 'Paginación de registros');

    var estado = {
      paginaActual: 1,
      alturaFilaEstimada: 44,
      alturaMinima: 0,
      controles: controles
    };
    paginacionAdminPorTabla.set(tbody, estado);
    tablasPaginadas.push(tbody);

    contenedorTabla.insertAdjacentElement('afterend', controles);
    observador.observe(tbody, { childList: true });
    actualizarPaginacionAdmin(tbody, false);
  });

  window.addEventListener('resize', function() {
    tablasPaginadas.forEach(function(tbody) {
      var estado = paginacionAdminPorTabla.get(tbody);
      var contenedorTabla = tbody.closest('.tabla-responsive');
      if (!estado || !contenedorTabla) return;

      estado.alturaFilaEstimada = 44;
      estado.alturaMinima = 0;
      contenedorTabla.style.minHeight = '';
      if (tbody.closest('.seccion.visible')) {
        actualizarPaginacionAdmin(tbody, false);
      }
    });
  });
}

function filtrarGlobal(texto) {
  var filtro = texto.toLowerCase();
  var seccionVisible = document.querySelector('.seccion.visible');
  if (!seccionVisible) return;
  var filas = seccionVisible.querySelectorAll('tbody tr');
  
  for (var i = 0; i < filas.length; i++) {
    if (filas[i].querySelector('.texto-vacio')) continue;

    var contenidoFila = filas[i].textContent.toLowerCase();
    filas[i].dataset.filtrado = String(contenidoFila.indexOf(filtro) === -1);
  }

  seccionVisible.querySelectorAll('tbody').forEach(function(tbody) {
    actualizarPaginacionAdmin(tbody, true);
  });
}

function filtrarTabla(idTbody, texto) {
  var filtro = texto.toLowerCase();
  var tbody = document.getElementById(idTbody);
  if (!tbody) return;

  var filas = tbody.getElementsByTagName('tr');
  for (var i = 0; i < filas.length; i++) {
    if (filas[i].querySelector('.texto-vacio')) continue;

    var contenido = filas[i].textContent.toLowerCase();
    filas[i].dataset.filtrado = String(contenido.indexOf(filtro) === -1);
  }
  actualizarPaginacionAdmin(tbody, true);
}

function filtrarEstadoTabla(idTbody, valor, indiceColumna) {
  var filtro = valor.toLowerCase();
  var tbody = document.getElementById(idTbody);
  if (!tbody) return;

  var filas = tbody.getElementsByTagName('tr');
  for (var i = 0; i < filas.length; i++) {
    if (filas[i].querySelector('.texto-vacio')) continue;

    var celdas = filas[i].getElementsByTagName('td');
    if (celdas.length > indiceColumna) {
      var estadoSeleccionado = celdas[indiceColumna].querySelector('select');
      var opcionSeleccionada = estadoSeleccionado &&
        estadoSeleccionado.options[estadoSeleccionado.selectedIndex];
      var celdaTexto = opcionSeleccionada
        ? opcionSeleccionada.textContent.toLowerCase()
        : celdas[indiceColumna].textContent.toLowerCase();
      filas[i].dataset.filtrado = String(filtro !== "" && celdaTexto.indexOf(filtro) === -1);
    }
  }
  actualizarPaginacionAdmin(tbody, true);
}

// Perfil y sesión: opciones de cuenta y salida.
function toggleMenuPerfil() {
  var menu = document.getElementById('menuPerfil');
  var perfil = document.querySelector('.perfil-usuario');
  if (!menu || !perfil) return;
  var abierto = menu.classList.toggle('abierto');
  perfil.classList.toggle('perfil-menu-abierto', abierto);
}

async function cerrarSesion(evento) {
  if (evento) evento.preventDefault();

  if (!(await window.confirmarCierreSesion())) {
    return;
  }

  mostrarToast('info', 'Cerrando sesión...');

  if (sessionToken) {
    fetch(API_BASE + '/api/session', {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + sessionToken }
    }).catch(function() {});
  }

  localStorage.removeItem('sessionToken');
  sessionStorage.removeItem('sessionToken');
  sessionStorage.removeItem('wiiu_usuario_activo');
  localStorage.removeItem('wiiu_cart');

  setTimeout(function() {
    window.location.href = '../Login.html';
  }, 600);
}

document.addEventListener('click', function (evento) {
  var perfil = document.querySelector('.perfil-usuario');
  var menu = document.getElementById('menuPerfil');
  if (perfil && menu && !perfil.contains(evento.target)) {
    menu.classList.remove('abierto');
    perfil.classList.remove('perfil-menu-abierto');
  }
  var campana = document.querySelector('.campana-contenedor');
  var panelNotificaciones = document.getElementById('panelNotificaciones');
  var botonCampana = document.querySelector('.campana-alerta');
  if (campana && panelNotificaciones && botonCampana && !campana.contains(evento.target)) {
    panelNotificaciones.hidden = true;
    botonCampana.setAttribute('aria-expanded', 'false');
  }
});

function mostrarNotificaciones() {
  var panel = document.getElementById('panelNotificaciones');
  var boton = document.querySelector('.campana-alerta');
  if (!panel || !boton) return;

  panel.hidden = !panel.hidden;
  boton.setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) {
    notificacionesActuales.forEach(function(notificacion) {
      clavesNotificacionesLeidas.add(notificacion.key);
    });
    guardarClavesNotificaciones(
      claveAlmacenamientoNotificacionesLeidas,
      clavesNotificacionesLeidas,
      'leídas',
    );
    notificacionesNoLeidas = 0;
    actualizarContadorNotificaciones();
  }
}

function abrirSeccionNotificacion(evento, idSeccion) {
  if (evento) evento.preventDefault();

  var seccionesPermitidas = [
    'seccion-ventas',
    'seccion-mantenimientos',
    'seccion-reparacion',
    'seccion-garantias',
    'seccion-inventario'
  ];
  if (seccionesPermitidas.indexOf(idSeccion) === -1) return;

  var botonMenu = document.querySelector(
    '#menuNavegacion [data-seccion="' + idSeccion + '"]'
  );
  var panel = document.getElementById('panelNotificaciones');
  var botonCampana = document.querySelector('.campana-alerta');
  cambiarPestana(idSeccion, botonMenu);
  if (panel) panel.hidden = true;
  if (botonCampana) botonCampana.setAttribute('aria-expanded', 'false');
}

var ventasNotificaciones = [];
var citasNotificaciones = [];
var garantiasNotificaciones = [];
var inventarioNotificaciones = [];
var clavesNotificacionesConocidas = new Set();
var notificacionesActuales = [];
var claveAlmacenamientoNotificacionesDescartadas = 'wiiugames_admin_notificaciones_descartadas';
var claveAlmacenamientoNotificacionesLeidas = 'wiiugames_admin_notificaciones_leidas';
var clavesNotificacionesDescartadas = cargarClavesNotificaciones(
  claveAlmacenamientoNotificacionesDescartadas,
  'limpiadas',
);
var clavesNotificacionesLeidas = cargarClavesNotificaciones(
  claveAlmacenamientoNotificacionesLeidas,
  'leídas',
);
var notificacionesInicializadas = false;
var notificacionesNoLeidas = 0;
var notificacionesSolicitudEnCurso = false;

function cargarClavesNotificaciones(claveAlmacenamiento, descripcion) {
  try {
    var guardadas = JSON.parse(
      localStorage.getItem(claveAlmacenamiento) || '[]',
    );
    return new Set(
      Array.isArray(guardadas)
        ? guardadas.filter(function(clave) { return typeof clave === 'string'; })
        : [],
    );
  } catch (error) {
    console.warn('No se pudieron cargar las notificaciones ' + descripcion + ':', error);
    return new Set();
  }
}

function guardarClavesNotificaciones(claveAlmacenamiento, conjunto, descripcion) {
  try {
    localStorage.setItem(
      claveAlmacenamiento,
      JSON.stringify(Array.from(conjunto).slice(-500)),
    );
  } catch (error) {
    console.warn('No se pudieron guardar las notificaciones ' + descripcion + ':', error);
  }
}

function fechaLocalParaNotificaciones(fecha) {
  var valor = fecha || new Date();
  var anio = valor.getFullYear();
  var mes = String(valor.getMonth() + 1).padStart(2, '0');
  var dia = String(valor.getDate()).padStart(2, '0');
  var hora = String(valor.getHours()).padStart(2, '0');
  var minuto = String(valor.getMinutes()).padStart(2, '0');
  var segundo = String(valor.getSeconds()).padStart(2, '0');
  return anio + '-' + mes + '-' + dia + 'T' + hora + ':' + minuto + ':' + segundo;
}

function etiquetaDiaNotificacion(fechaTexto) {
  var fecha = new Date(String(fechaTexto || '').replace(' ', 'T'));
  if (Number.isNaN(fecha.getTime())) return 'Fecha no disponible';

  function claveDia(valor) {
    return [
      valor.getFullYear(),
      String(valor.getMonth() + 1).padStart(2, '0'),
      String(valor.getDate()).padStart(2, '0'),
    ].join('-');
  }

  var hoy = new Date();
  var ayer = new Date(hoy);
  ayer.setDate(ayer.getDate() - 1);
  var diaNotificacion = claveDia(fecha);
  if (diaNotificacion === claveDia(hoy)) return 'Hoy';
  if (diaNotificacion === claveDia(ayer)) return 'Ayer';
  return new Intl.DateTimeFormat('es-CO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(fecha);
}

function actualizarContadorNotificaciones() {
  var contador = document.getElementById('contadorNotificaciones');
  var boton = document.querySelector('.campana-alerta');
  var resumen = document.getElementById('resumenNotificaciones');
  if (!contador || !boton) return;
  boton.classList.toggle('tiene-no-leidas', notificacionesNoLeidas > 0);
  var icono = boton.querySelector('i');
  if (icono) {
    icono.classList.toggle('fi-sr-bell', notificacionesNoLeidas > 0);
    icono.classList.toggle('fi-rr-bell', notificacionesNoLeidas === 0);
  }
  contador.hidden = notificacionesNoLeidas === 0;
  contador.textContent =
    notificacionesNoLeidas > 99 ? '99+' : String(notificacionesNoLeidas);
  if (resumen) {
    resumen.textContent =
      notificacionesNoLeidas === 0
        ? 'Todo al día'
        : notificacionesNoLeidas + (notificacionesNoLeidas === 1 ? ' novedad nueva' : ' novedades nuevas');
  }
  contador.setAttribute(
    'aria-label',
    notificacionesNoLeidas + ' notificaciones nuevas',
  );
  boton.setAttribute(
    'aria-label',
    notificacionesNoLeidas
      ? 'Abrir notificaciones. ' + notificacionesNoLeidas + ' nuevas'
      : 'Abrir notificaciones',
  );
}

function actualizarNotificaciones(ventas, inventario, citas, garantias) {
  if (Array.isArray(ventas)) ventasNotificaciones = ventas;
  if (Array.isArray(inventario)) inventarioNotificaciones = inventario;
  if (Array.isArray(citas)) citasNotificaciones = citas;
  if (Array.isArray(garantias)) garantiasNotificaciones = garantias;

  var notificaciones = [];
  var eventos = [];
  ventasNotificaciones.forEach(function(venta) {
    eventos.push({
      key: 'venta:' + venta.id,
      type: 'sale',
      section: 'seccion-ventas',
      createdAt: venta.createdAt,
      titulo: 'Nueva compra ' + escaparHtmlAdmin(venta.orderNumber || ('#' + venta.id)),
      detalle:
        escaparHtmlAdmin(venta.client || 'Cliente') +
        ' · ' +
        escaparHtmlAdmin(venta.status || 'Registrada') +
        ' · $ ' +
        Number(venta.total || 0).toLocaleString('es-CO'),
    });
  });
  citasNotificaciones.forEach(function(cita) {
    var tipoServicio =
      cita.serviceType === 'MANTENIMIENTO' ? 'Mantenimiento' : 'Reparación';
    eventos.push({
      key: 'cita:' + cita.id,
      type: 'appointment',
      section: cita.serviceType === 'MANTENIMIENTO'
        ? 'seccion-mantenimientos'
        : 'seccion-reparacion',
      createdAt: cita.createdAt,
      titulo: 'Nueva cita CIT-' + escaparHtmlAdmin(cita.id),
      detalle:
        escaparHtmlAdmin(cita.client || 'Cliente') +
        ' · ' +
        tipoServicio +
        ' · ' +
        escaparHtmlAdmin(cita.equipment || 'Equipo') +
        ' · ' +
        escaparHtmlAdmin(cita.status || 'Solicitud recibida'),
    });
  });
  garantiasNotificaciones.forEach(function(solicitud) {
    eventos.push({
      key: 'garantia:' + solicitud.id,
      type: 'warranty',
      section: 'seccion-garantias',
      createdAt: solicitud.createdAt,
      titulo: 'Nueva solicitud de garantía #' + escaparHtmlAdmin(solicitud.id),
      detalle:
        escaparHtmlAdmin(solicitud.client || 'Cliente') +
        ' · ' +
        escaparHtmlAdmin(solicitud.product || 'Producto') +
        ' · Pedido ' +
        escaparHtmlAdmin(solicitud.orderNumber || 'sin número') +
        ' · ' +
        escaparHtmlAdmin(solicitud.status || 'RECIBIDA'),
    });
  });

  var eventosNuevos = [];
  eventos.forEach(function(evento) {
    if (clavesNotificacionesConocidas.has(evento.key)) return;
    clavesNotificacionesConocidas.add(evento.key);
    if (
      notificacionesInicializadas &&
      !clavesNotificacionesDescartadas.has(evento.key) &&
      !clavesNotificacionesLeidas.has(evento.key)
    ) {
      eventosNuevos.push(evento);
    }
  });
  var alertasInventario = inventarioNotificaciones.filter(function(producto) {
    return Number(producto.stock) <= Number(producto.minStock || 3);
  });
  if (!notificacionesInicializadas) {
    notificacionesInicializadas = true;
  }

  eventosNuevos.forEach(function(evento) {
    mostrarToast('info', evento.titulo + ' registrada.');
  });

  notificaciones.push.apply(notificaciones, eventos);
  alertasInventario.forEach(function(producto) {
    var stock = Number(producto.stock);
    notificaciones.push({
      key: 'stock:' + (producto.id || producto.name),
      type: 'stock',
      section: 'seccion-inventario',
      createdAt: fechaLocalParaNotificaciones(new Date()),
      titulo: 'Stock bajo: ' + escaparHtmlAdmin(producto.name),
      detalle: 'Quedan ' + stock + ' unidades disponibles.'
    });
  });
  notificaciones.sort(function(a, b) {
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  notificacionesActuales = notificaciones.filter(function(notificacion) {
    return !clavesNotificacionesDescartadas.has(notificacion.key);
  });
  notificacionesNoLeidas = notificacionesActuales.filter(function(notificacion) {
    return !clavesNotificacionesLeidas.has(notificacion.key);
  }).length;

  var lista = document.getElementById('listaNotificaciones');
  var botonLimpiar = document.getElementById('btnLimpiarNotificaciones');
  if (botonLimpiar) botonLimpiar.disabled = notificacionesActuales.length === 0;
  if (!lista) return;

  if (notificacionesActuales.length === 0) {
    lista.innerHTML = '<li class="notificacion-vacia">No hay notificaciones por ahora.</li>';
    actualizarContadorNotificaciones();
    return;
  }

  var gruposPorDia = new Map();
  notificacionesActuales.forEach(function(notificacion) {
    var grupo = etiquetaDiaNotificacion(notificacion.createdAt);
    if (!gruposPorDia.has(grupo)) gruposPorDia.set(grupo, []);
    gruposPorDia.get(grupo).push(notificacion);
  });
  lista.innerHTML = Array.from(gruposPorDia.entries()).map(function(grupo) {
    var avisosDelDia = grupo[1].map(function(notificacion) {
      var icono = notificacion.type === 'sale'
        ? 'fi-rr-shopping-bag'
        : notificacion.type === 'appointment'
          ? 'fi-rr-calendar'
          : notificacion.type === 'warranty'
            ? 'fi-rr-shield-check'
            : notificacion.type === 'stock'
              ? 'fi-rr-box'
              : 'fi-rr-bell';
      var noLeida = !clavesNotificacionesLeidas.has(notificacion.key);
      var hora = '';
      var fecha = new Date(String(notificacion.createdAt || '').replace(' ', 'T'));
      if (!Number.isNaN(fecha.getTime())) {
        hora = fecha.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
      }
      return '<li class="notificacion-item' + (noLeida ? ' no-leida' : '') + '">' +
        '<a class="notificacion-enlace" href="#' + escaparHtmlAdmin(notificacion.section) +
        '" onclick="abrirSeccionNotificacion(event, \'' +
        escaparHtmlAdmin(notificacion.section) + '\')">' +
        '<span class="notificacion-icono"><i class="fi ' + icono + '"></i></span>' +
        '<span class="notificacion-contenido"><strong>' + notificacion.titulo + '</strong>' +
        '<span>' + notificacion.detalle + '</span></span>' +
        (hora ? '<time>' + hora + '</time>' : '') + '</a></li>';
    }).join('');
    return '<li class="notificacion-grupo"><strong class="notificacion-dia">' +
      escaparHtmlAdmin(grupo[0]) + '</strong><ul class="notificaciones-dia">' +
      avisosDelDia + '</ul></li>';
  }).join('');
  actualizarContadorNotificaciones();
}

function limpiarNotificacionesAdmin() {
  if (!notificacionesActuales.length) return;
  notificacionesActuales.forEach(function(notificacion) {
    clavesNotificacionesLeidas.add(notificacion.key);
  });
  guardarClavesNotificaciones(
    claveAlmacenamientoNotificacionesLeidas,
    clavesNotificacionesLeidas,
    'leídas',
  );
  notificacionesNoLeidas = 0;
  actualizarNotificaciones(
    ventasNotificaciones,
    inventarioNotificaciones,
    citasNotificaciones,
    garantiasNotificaciones,
  );
}

function cargarNotificacionesAdmin() {
  if (notificacionesSolicitudEnCurso || !sessionToken) return;
  notificacionesSolicitudEnCurso = true;
  fetch(API_BASE + '/api/admin/notifications', {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { ok: res.ok, data: data };
    });
  })
  .then(function(response) {
    if (!response.ok || !response.data.ok) {
      throw new Error(response.data.message || 'No se pudieron cargar las notificaciones.');
    }
    actualizarNotificaciones(
      response.data.sales,
      null,
      response.data.appointments,
      response.data.warrantyRequests,
    );
  })
  .catch(function(error) {
    console.error('Error al cargar las notificaciones:', error);
    if (!notificacionesInicializadas) {
      var lista = document.getElementById('listaNotificaciones');
      if (lista) {
        lista.innerHTML =
          '<li class="notificacion-vacia">No se pudieron cargar las notificaciones.</li>';
      }
    }
  })
  .finally(function() {
    notificacionesSolicitudEnCurso = false;
  });
}

// Formularios: creación y edición de registros.
var categoriasDisponibles = [];
var marcasDisponibles = [];
var categoriasCatalogoAdmin = [];
var marcasCatalogoAdmin = [];
var clientesDisponibles = [];
var usuariosDisponibles = [];
var rolesDisponibles = [];
var usuarioEdicion = null;
var descuentosDisponibles = [];
var descuentoEdicion = null;
var tecnicosDisponibles = [];
var productosDisponibles = [];

var productoInventarioEdicion = null;
var detallesOrdenServicio = new Map();
var detalleOrdenAbiertaAdmin = null;
var ventaGuardando = false;
var contadorLineasVenta = 0;

var configuracionCatalogosAdmin = {
  categorias: {
    idField: 'id_categoria',
    nameField: 'nombre_cat',
    tableId: 'tablaCategoriasAdmin',
    formId: 'formCategoriaAdmin',
    idInputId: 'categoriaAdminId',
    nameInputId: 'categoriaAdminNombre',
    descriptionInputId: 'categoriaAdminDescripcion',
    saveButtonId: 'categoriaAdminGuardar',
    cancelButtonId: 'categoriaAdminCancelar',
    label: 'categoría',
    pluralLabel: 'categorías'
  },
  marcas: {
    idField: 'id_marca',
    nameField: 'nombre_marca',
    tableId: 'tablaMarcasAdmin',
    formId: 'formMarcaAdmin',
    idInputId: 'marcaAdminId',
    nameInputId: 'marcaAdminNombre',
    descriptionInputId: 'marcaAdminDescripcion',
    saveButtonId: 'marcaAdminGuardar',
    cancelButtonId: 'marcaAdminCancelar',
    label: 'marca',
    pluralLabel: 'marcas'
  }
};

async function cargarCatalogosAdmin() {
  var tablaCategorias = document.getElementById('tablaCategoriasAdmin');
  var tablaMarcas = document.getElementById('tablaMarcasAdmin');
  if (!tablaCategorias || !tablaMarcas) return;

  tablaCategorias.innerHTML = '<tr><td colspan="4" class="texto-vacio">Cargando categorías...</td></tr>';
  tablaMarcas.innerHTML = '<tr><td colspan="4" class="texto-vacio">Cargando marcas...</td></tr>';

  try {
    var response = await fetch(API_BASE + '/api/admin/catalogos', {
      headers: { 'Authorization': 'Bearer ' + sessionToken }
    });
    var data = await response.json().catch(function() { return {}; });
    if (response.status === 401) {
      localStorage.removeItem('sessionToken');
      sessionStorage.removeItem('sessionToken');
      sessionStorage.removeItem('wiiu_usuario_activo');
      window.location.replace('../Login.html');
      return;
    }
    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'No se pudieron cargar las marcas y categorías.');
    }

    categoriasCatalogoAdmin = Array.isArray(data.categorias) ? data.categorias : [];
    marcasCatalogoAdmin = Array.isArray(data.marcas) ? data.marcas : [];
    categoriasDisponibles = categoriasCatalogoAdmin.filter(function(categoria) {
      return categoria.estado === 'ACTIVO';
    });
    marcasDisponibles = marcasCatalogoAdmin.filter(function(marca) {
      return marca.estado === 'ACTIVO';
    });
    renderizarCatalogoAdmin('categorias');
    renderizarCatalogoAdmin('marcas');
  } catch (error) {
    console.error('Error al cargar marcas y categorías:', error);
    tablaCategorias.innerHTML = '<tr><td colspan="4" class="texto-vacio">No se pudieron cargar las categorías.</td></tr>';
    tablaMarcas.innerHTML = '<tr><td colspan="4" class="texto-vacio">No se pudieron cargar las marcas.</td></tr>';
    mostrarToast('error', error.message || 'No se pudieron cargar las marcas y categorías.');
  }
}

function renderizarCatalogoAdmin(tipo) {
  var config = configuracionCatalogosAdmin[tipo];
  if (!config) return;

  var cuerpo = document.getElementById(config.tableId);
  if (!cuerpo) return;
  var registros = tipo === 'categorias' ? categoriasCatalogoAdmin : marcasCatalogoAdmin;
  if (!registros.length) {
    cuerpo.innerHTML = '<tr><td colspan="4" class="texto-vacio">No hay ' + config.pluralLabel + ' registradas.</td></tr>';
    return;
  }

  cuerpo.onclick = function(event) {
    if (!(event.target instanceof Element)) return;
    var boton = event.target.closest('[data-catalogo-accion]');
    if (!boton || !cuerpo.contains(boton)) return;
    var id = boton.dataset.id;
    if (boton.dataset.catalogoAccion === 'editar') {
      editarCatalogoAdmin(tipo, id);
    } else if (boton.dataset.catalogoAccion === 'estado') {
      cambiarEstadoCatalogoAdmin(tipo, id, boton.dataset.estado);
    }
  };

  cuerpo.innerHTML = registros.map(function(registro) {
    var id = Number(registro[config.idField]);
    var nombre = escaparHtmlAdmin(registro[config.nameField] || '');
    var descripcion = escaparHtmlAdmin(registro[tipo === 'categorias' ? 'descripcion_cat' : 'descripcion_marca'] || '');
    var activo = registro.estado === 'ACTIVO';
    var accionEstado = activo ? 'INACTIVO' : 'ACTIVO';
    var textoEstado = activo ? 'Activo' : 'Suspendido';
    var textoAccion = activo ? 'Suspender' : 'Reactivar';
    var claseAccion = activo ? ' rojo' : ' reactivar';
    var iconoAccion = activo ? 'fi-rr-ban' : 'fi-rr-refresh';

    return '<tr>' +
      '<td>' + nombre + '</td>' +
      '<td>' + (descripcion || '—') + '</td>' +
      '<td><span class="estado-catalogo-admin ' + (activo ? 'activo' : 'inactivo') + '">' + textoEstado + '</span></td>' +
      '<td><div class="acciones-catalogo-admin">' +
        '<button class="boton-icono editar" type="button" title="Editar ' + nombre + '" aria-label="Editar ' + nombre + '" data-catalogo-accion="editar" data-id="' + id + '"><i class="fi fi-rr-edit" aria-hidden="true"></i></button>' +
        '<button class="boton-icono' + claseAccion + '" type="button" title="' + textoAccion + ' ' + nombre + '" aria-label="' + textoAccion + ' ' + nombre + '" data-catalogo-accion="estado" data-id="' + id + '" data-estado="' + accionEstado + '"><i class="fi ' + iconoAccion + '" aria-hidden="true"></i></button>' +
      '</div></td>' +
    '</tr>';
  }).join('');
}

function editarCatalogoAdmin(tipo, id) {
  var config = configuracionCatalogosAdmin[tipo];
  var registros = tipo === 'categorias' ? categoriasCatalogoAdmin : marcasCatalogoAdmin;
  var registro = config && registros.find(function(item) {
    return Number(item[config.idField]) === Number(id);
  });
  if (!config || !registro) {
    mostrarToast('error', 'No se encontró el registro seleccionado.');
    return;
  }

  document.getElementById(config.idInputId).value = String(id);
  document.getElementById(config.nameInputId).value = registro[config.nameField] || '';
  document.getElementById(config.descriptionInputId).value =
    registro[tipo === 'categorias' ? 'descripcion_cat' : 'descripcion_marca'] || '';
  document.getElementById(config.saveButtonId).textContent = 'Guardar cambios';
  document.getElementById(config.cancelButtonId).hidden = false;
  document.getElementById(config.nameInputId).focus();
}

function cancelarEdicionCatalogoAdmin(tipo) {
  var config = configuracionCatalogosAdmin[tipo];
  if (!config) return;
  document.getElementById(config.formId).reset();
  document.getElementById(config.idInputId).value = '';
  document.getElementById(config.saveButtonId).textContent =
    tipo === 'categorias' ? 'Agregar categoría' : 'Agregar marca';
  document.getElementById(config.cancelButtonId).hidden = true;
}

async function guardarCatalogoAdmin(event, tipo) {
  event.preventDefault();
  var config = configuracionCatalogosAdmin[tipo];
  if (!config) return;

  var id = document.getElementById(config.idInputId).value;
  var nombre = document.getElementById(config.nameInputId).value.trim();
  var descripcion = document.getElementById(config.descriptionInputId).value.trim();
  var url = API_BASE + '/api/admin/catalogos/' + encodeURIComponent(tipo);
  var method = 'POST';
  if (id) {
    url += '/' + encodeURIComponent(id);
    method = 'PUT';
  }

  var botonGuardar = document.getElementById(config.saveButtonId);
  botonGuardar.disabled = true;
  try {
    var response = await fetch(url, {
      method: method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionToken
      },
      body: JSON.stringify({ nombre: nombre, descripcion: descripcion })
    });
    var data = await response.json().catch(function() { return {}; });
    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'No se pudo guardar el registro.');
    }

    mostrarToast('success', data.message);
    cancelarEdicionCatalogoAdmin(tipo);
    await cargarCatalogosAdmin();
  } catch (error) {
    console.error('Error al guardar ' + config.label + ':', error);
    mostrarToast('error', error.message || 'No se pudo guardar el registro.');
  } finally {
    botonGuardar.disabled = false;
  }
}

async function cambiarEstadoCatalogoAdmin(tipo, id, estado) {
  var config = configuracionCatalogosAdmin[tipo];
  var registros = tipo === 'categorias' ? categoriasCatalogoAdmin : marcasCatalogoAdmin;
  var registro = config && registros.find(function(item) {
    return Number(item[config.idField]) === Number(id);
  });
  if (!config || !registro || !['ACTIVO', 'INACTIVO'].includes(estado)) {
    mostrarToast('error', 'No se pudo identificar el registro seleccionado.');
    return;
  }

  var nombre = registro[config.nameField];
  var suspender = estado === 'INACTIVO';
  var mensaje = suspender
    ? '¿Suspender ' + config.label + ' "' + nombre + '"? Ya no estará disponible para nuevos productos.'
    : '¿Reactivar ' + config.label + ' "' + nombre + '" para volver a usarla en productos?';
  if (!(await window.mostrarConfirmacion(mensaje, {
    titulo: suspender ? 'Suspender ' + config.label : 'Reactivar ' + config.label,
    textoConfirmar: suspender ? 'Sí, suspender' : 'Sí, reactivar'
  }))) return;

  try {
    var response = await fetch(
      API_BASE + '/api/admin/catalogos/' + encodeURIComponent(tipo) + '/' +
        encodeURIComponent(id) + '/estado',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + sessionToken
        },
        body: JSON.stringify({ estado: estado })
      }
    );
    var data = await response.json().catch(function() { return {}; });
    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'No se pudo cambiar el estado del registro.');
    }

    mostrarToast('success', data.message);
    await cargarCatalogosAdmin();
  } catch (error) {
    console.error('Error al cambiar estado de ' + config.label + ':', error);
    mostrarToast('error', error.message || 'No se pudo cambiar el estado del registro.');
  }
}

function abrirModal(tipo, productoId) {
  tipoModalActual = tipo;
  productoInventarioEdicion = null;
  usuarioEdicion = null;
  descuentoEdicion = null;
  if (tipo === 'inventario' && productoId !== undefined) {
    productoInventarioEdicion = productosDisponibles.find(function(producto) {
      return String(producto.id) === String(productoId);
    });
    if (!productoInventarioEdicion) {
      mostrarToast('error', 'No se encontró el producto seleccionado.');
      tipoModalActual = '';
      return;
    }
  }
  if (tipo === 'clientes' && productoId !== undefined) {
    usuarioEdicion = usuariosDisponibles.find(function(usuario) {
      return String(usuario.id) === String(productoId);
    });
    if (!usuarioEdicion) {
      mostrarToast('error', 'No se encontró el usuario seleccionado.');
      tipoModalActual = '';
      return;
    }
  }
  if (tipo === 'descuentos' && productoId !== undefined) {
    descuentoEdicion = descuentosDisponibles.find(function(descuento) {
      return String(descuento.id) === String(productoId);
    });
    if (!descuentoEdicion) {
      mostrarToast('error', 'No se encontró el descuento seleccionado.');
      tipoModalActual = '';
      return;
    }
  }

  var modal = document.getElementById('modalFormulario');
  var titulo = document.getElementById('modalTitulo');
  var campos = document.getElementById('modalCampos');
  var cajaModal = modal.querySelector('.caja-modal');
  cajaModal.classList.toggle('modal-inventario', tipo === 'inventario');
  cajaModal.classList.toggle('modal-dos-columnas', tipo !== 'inventario');
  cajaModal.classList.toggle('modal-pedidos', tipo === 'pedidos');

  limpiarErroresModal();
  modal.classList.add('activo');

  if (tipo === 'ventas') {
    titulo.textContent = 'Registrar nueva venta';
    campos.innerHTML = `
      <div class="campo-grupo venta-cliente-buscador">
        <label for="ventaClienteBuscar">Cliente:</label>
        <input
          type="search"
          id="ventaClienteBuscar"
          required
          autocomplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded="false"
          aria-controls="ventaClienteSugerencias"
          placeholder="Escribe el nombre, correo o teléfono"
          oninput="mostrarSugerenciasClientesVentaAdmin()"
        >
        <input type="hidden" id="ventaCliente">
        <div id="ventaClienteSugerencias" class="venta-cliente-sugerencias" role="listbox" hidden></div>
      </div>

      <div class="campo-grupo">
        <label for="ventaMetodoPago">Método de pago:</label>
        <select id="ventaMetodoPago" required>
          <option value="">Selecciona un método</option>
          <option value="EFECTIVO">Efectivo</option>
          <option value="TARJETA">Tarjeta</option>
          <option value="TRANSFERENCIA">Transferencia</option>
        </select>
      </div>
      <div class="campo-grupo">
        <label for="ventaTipo">Tipo de venta:</label>
        <select id="ventaTipo" required onchange="actualizarCamposEntregaVentaAdmin()">
          <option value="SUCURSAL">Venta en tienda</option>
          <option value="DOMICILIO">Domicilio</option>
        </select>
      </div>
      <div class="campo-grupo campo-lineas-venta">
        <label>Productos:</label>
        <div id="listaLineasVenta" class="lista-lineas-venta"></div>
        <button type="button" class="btn-texto" onclick="agregarLineaVentaAdmin()">+ Agregar producto</button>
      </div>
      <div class="campo-grupo campo-venta-entrega" id="grupoCiudadVenta" hidden>
        <label for="ventaCiudad">Ciudad de entrega:</label>
        <input type="text" id="ventaCiudad" maxlength="100">
      </div>
      <div class="campo-grupo campo-venta-entrega" id="grupoDireccionVenta" hidden>
        <label for="ventaDireccion">Dirección de entrega:</label>
        <input type="text" id="ventaDireccion" maxlength="180">
      </div>
      <div class="campo-grupo">
        <label for="ventaNotas">Notas (opcional):</label>
        <textarea id="ventaNotas" maxlength="300" rows="2"></textarea>
      </div>
      <div class="campo-grupo campo-total-venta">
        <span>Total de la venta</span>
        <strong id="totalVentaAdmin">$ 0</strong>
      </div>
    `;
    contadorLineasVenta = 0;
    agregarLineaVentaAdmin();
    actualizarCamposEntregaVentaAdmin();
    configurarBusquedaClientesVentaAdmin();
  } else if (tipo === 'mantenimientos') {
    titulo.textContent = "Nuevo Servicio de Mantenimiento";
    var optsClientes = clientesDisponibles.map(function(c) {
      return '<option value="' + escaparHtmlAdmin(c.id) + '">' + escaparHtmlAdmin(c.name) + '</option>';
    }).join('');
    var optsTecnicos = tecnicosDisponibles.map(function(tech) {
      return '<option value="' + escaparHtmlAdmin(tech.id) + '">' + escaparHtmlAdmin(tech.name) + '</option>';
    }).join('');

    campos.innerHTML = `
      <div class="campo-grupo">
        <label for="campo1">Equipo / modelo:</label>
        <input type="text" id="campo1" required maxlength="100" placeholder="Ej. PlayStation 5 / Laptop ASUS">
      </div>
      <div class="campo-grupo">
        <label for="campo_tipo_equipo">Tipo de equipo:</label>
        <select id="campo_tipo_equipo" required>
          <option value="">Selecciona el tipo de equipo</option>
          <option value="Portatil">Portátil</option>
          <option value="Torre">Torre / PC</option>
          <option value="Consola">Consola</option>
          <option value="Control">Control</option>
          <option value="All in one">All in one</option>
        </select>
      </div>
      <div class="campo-grupo">
        <label for="campo_marca_equipo">Marca:</label>
        <input type="text" id="campo_marca_equipo" required maxlength="20" placeholder="Ej. Nintendo, HP, ASUS">
      </div>
      <div class="campo-grupo">
        <label for="campo_serie_equipo">Número de serie (opcional):</label>
        <input type="text" id="campo_serie_equipo" maxlength="40" placeholder="Déjalo vacío si no está disponible">
      </div>
      <div class="campo-grupo">
        <label for="campo2">Cliente propietario:</label>
        <select id="campo2" required>
          <option value="">Selecciona un cliente</option>${optsClientes}
        </select>
      </div>
      <div class="campo-grupo">
        <label for="campo3">Técnico responsable:</label>
        <select id="campo3" required>
          <option value="">Selecciona un técnico</option>${optsTecnicos}
        </select>
      </div>
      <div class="campo-grupo">
        <label for="campo_detalle">Trabajo solicitado:</label>
        <textarea id="campo_detalle" required maxlength="100" rows="3" placeholder="Describe qué mantenimiento necesita el equipo"></textarea>
      </div>
      <div class="campo-grupo">
        <label for="campo_diagnostico">Diagnóstico u observaciones:</label>
        <textarea id="campo_diagnostico" maxlength="100" rows="3" placeholder="Opcional; si aún no se revisa, quedará pendiente de diagnóstico"></textarea>
      </div>
      <div class="campo-grupo">
        <label for="campo4">Presupuesto estimado ($):</label>
        <input type="number" id="campo4" required min="1" max="99999999" step="1" placeholder="Ej. 180000">
      </div>
    `;
  } else if (tipo === 'inventario') {
    var producto = productoInventarioEdicion;
    var imagenPrincipalInicial = producto
      ? producto.imageUrl
      : '../Assets/lenovolegion.webp';
    var categorias = categoriasDisponibles.length > 0
      ? categoriasDisponibles.map(function(cat) { return cat.nombre_cat; })
      : ['Periféricos', 'Portátiles', 'Almacenamiento', 'Consolas y Videojuegos'];
    var marcas = marcasDisponibles.length > 0
      ? marcasDisponibles.map(function(marca) { return marca.nombre_marca; })
      : ['Logitech', 'Sony', 'Nintendo', 'ASUS'];
    if (producto && categorias.indexOf(producto.category) === -1) {
      categorias.unshift(producto.category);
    }
    if (producto && marcas.indexOf(producto.publisher) === -1) {
      marcas.unshift(producto.publisher);
    }
    var optsCat = (producto ? '' : '<option value="" selected disabled>Selecciona una categoría...</option>') + categorias.map(function(nombre) {
      var selected = producto && nombre === producto.category ? ' selected' : '';
      return '<option value="' + escaparHtmlAdmin(nombre) + '"' + selected + '>' + escaparHtmlAdmin(nombre) + '</option>';
    }).join('');
    var optsMarcas = (producto ? '' : '<option value="" selected disabled>Selecciona una marca...</option>') + marcas.map(function(nombre) {
      var selected = producto && nombre === producto.publisher ? ' selected' : '';
      return '<option value="' + escaparHtmlAdmin(nombre) + '"' + selected + '>' + escaparHtmlAdmin(nombre) + '</option>';
    }).join('');
    var valorCampo = function(valor) {
      return escaparHtmlAdmin(valor === undefined || valor === null ? '' : valor);
    };
    var stockSucursal = producto
      ? (producto.branchStock === undefined ? producto.stock : producto.branchStock)
      : '';
    titulo.textContent = producto ? 'Editar Producto del Inventario' : 'Agregar Producto al Inventario';

    campos.innerHTML = `
      <div class="campo-grupo">
        <label>Nombre del Producto:</label>
        <input type="text" id="campo1" required maxlength="100" value="${valorCampo(producto && producto.name)}" placeholder="Ej. Nintendo Switch OLED">
      </div>
      <div class="campo-grupo">
        <label>Categoría:</label>
        <select id="campo2" required>${optsCat}</select>
      </div>
      <div class="campo-grupo">
        <label>Marca:</label>
        <select id="campo_marca" required>${optsMarcas}</select>
      </div>
      <div class="campo-grupo">
        <label>Precio de Venta ($):</label>
        <input type="number" id="campo3" required min="1" max="99999999" step="1" value="${valorCampo(producto && producto.price)}" placeholder="Ej. 1450000">
      </div>
      <div class="campo-grupo">
        <label for="campo_color">Color:</label>
        <input type="text" id="campo_color" maxlength="15" value="${valorCampo(producto && producto.color)}" placeholder="Ej. Negro">
      </div>
      <div class="campo-grupo">
        <label for="campo_requiere_serial">Número de serie:</label>
        <select id="campo_requiere_serial">
          <option value="1"${producto && Number(producto.requiresSerial) === 0 ? '' : ' selected'}>Se escanea al recibir y entregar</option>
          <option value="0"${producto && Number(producto.requiresSerial) === 0 ? ' selected' : ''}>No tiene serial (cables, accesorios)</option>
        </select>
      </div>
      <div class="campo-grupo">
        <label>Unidades en stock:</label>
        <input type="number" id="campo4" required min="0" max="2147483647" step="1" value="${valorCampo(stockSucursal)}" placeholder="Ej. 10">
      </div>
      <div class="campo-grupo">
        <label>Descripción:</label>
        <textarea id="campo_descripcion" required maxlength="100" rows="3" placeholder="Descripción breve">${valorCampo(producto && producto.description)}</textarea>
      </div>
      <div class="campo-grupo">
        <label for="campo_imagen_principal">Imagen principal (ruta o URL):</label>
        <input type="text" id="campo_imagen_principal" maxlength="255" value="${valorCampo(imagenPrincipalInicial)}" placeholder="../Assets/producto.png" oninput="actualizarVistaPreviaImagenInventario(this)">
        <label for="archivo_imagen_principal">O subir imagen desde la PC:</label>
        <input type="file" id="archivo_imagen_principal" accept="image/jpeg,image/png,image/webp,image/gif" onchange="actualizarVistaPreviaImagenInventario(this)">
        <small class="ayuda-campo">La imagen seleccionada reemplazará la ruta o URL principal.</small>
        <div class="previsualizacion-imagen-inventario">
          <img id="preview_imagen_principal" src="${valorCampo(imagenPrincipalInicial)}" alt="Vista previa de la imagen principal"${imagenPrincipalInicial ? '' : ' hidden'} onerror="this.hidden=true">
        </div>
      </div>
      <div class="campo-grupo">
        <label>Imagen adicional 1 (opcional):</label>
        <input type="text" id="campo_imagen_2" maxlength="255" value="${valorCampo(producto && producto.imageUrl2)}" placeholder="../Assets/producto-2.png">
        <label for="archivo_imagen_2">O subir desde la PC:</label>
        <input type="file" id="archivo_imagen_2" accept="image/jpeg,image/png,image/webp,image/gif">
        <small class="ayuda-campo">Si eliges un archivo, reemplazará el enlace de arriba.</small>
      </div>
      <div class="campo-grupo">
        <label>Imagen adicional 2 (opcional):</label>
        <input type="text" id="campo_imagen_3" maxlength="255" value="${valorCampo(producto && producto.imageUrl3)}" placeholder="../Assets/producto-3.png">
        <label for="archivo_imagen_3">O subir desde la PC:</label>
        <input type="file" id="archivo_imagen_3" accept="image/jpeg,image/png,image/webp,image/gif">
        <small class="ayuda-campo">Si eliges un archivo, reemplazará el enlace de arriba.</small>
      </div>
      <div class="campo-grupo">
        <label>Imagen adicional 3 (opcional):</label>
        <input type="text" id="campo_imagen_4" maxlength="255" value="${valorCampo(producto && producto.imageUrl4)}" placeholder="../Assets/producto-4.png">
        <label for="archivo_imagen_4">O subir desde la PC:</label>
        <input type="file" id="archivo_imagen_4" accept="image/jpeg,image/png,image/webp,image/gif">
        <small class="ayuda-campo">Si eliges un archivo, reemplazará el enlace de arriba.</small>
      </div>
    `;
  } else if (tipo === 'reparacion') {
    titulo.textContent = "Nueva Orden de Reparación";
    var optsClientes = clientesDisponibles.map(function(c) {
      return '<option value="' + escaparHtmlAdmin(c.id) + '">' + escaparHtmlAdmin(c.name) + '</option>';
    }).join('');
    var optsTecnicos = tecnicosDisponibles.map(function(tech) {
      return '<option value="' + escaparHtmlAdmin(tech.id) + '">' + escaparHtmlAdmin(tech.name) + '</option>';
    }).join('');

    campos.innerHTML = `
      <div class="campo-grupo">
        <label for="campo1">Equipo / modelo:</label>
        <input type="text" id="campo1" required maxlength="100" placeholder="Ej. GamePad Wii U">
      </div>
      <div class="campo-grupo">
        <label for="campo_tipo_equipo">Tipo de equipo:</label>
        <select id="campo_tipo_equipo" required>
          <option value="">Selecciona el tipo de equipo</option>
          <option value="Portatil">Portátil</option>
          <option value="Torre">Torre / PC</option>
          <option value="Consola">Consola</option>
          <option value="Control">Control</option>
          <option value="All in one">All in one</option>
        </select>
      </div>
      <div class="campo-grupo">
        <label for="campo_marca_equipo">Marca:</label>
        <input type="text" id="campo_marca_equipo" required maxlength="20" placeholder="Ej. Nintendo, HP, ASUS">
      </div>
      <div class="campo-grupo">
        <label for="campo_serie_equipo">Número de serie (opcional):</label>
        <input type="text" id="campo_serie_equipo" maxlength="40" placeholder="Déjalo vacío si no está disponible">
      </div>
      <div class="campo-grupo">
        <label for="campo2">Falla reportada por el cliente:</label>
        <textarea id="campo2" required maxlength="100" rows="3" placeholder="Describe la falla reportada"></textarea>
      </div>
      <div class="campo-grupo">
        <label for="campo_diagnostico">Causa / diagnóstico técnico:</label>
        <textarea id="campo_diagnostico" maxlength="100" rows="3" placeholder="Opcional; si aún no se revisa, quedará pendiente de diagnóstico"></textarea>
      </div>
      <div class="campo-grupo">
        <label for="campo3">Cliente:</label>
        <select id="campo3" required>
          <option value="">Selecciona un cliente</option>${optsClientes}
        </select>
      </div>
      <div class="campo-grupo">
        <label for="campo_tecnico">Técnico responsable:</label>
        <select id="campo_tecnico" required>
          <option value="">Selecciona un técnico</option>${optsTecnicos}
        </select>
      </div>
      <div class="campo-grupo">
        <label for="campo4">Presupuesto estimado ($):</label>
        <input type="number" id="campo4" required min="1" max="99999999" step="1" placeholder="Ej. 65000">
      </div>
    `;
  } else if (tipo === 'descuentos') {
    var descuento = descuentoEdicion;
    var fechaInicioDefault = descuento ? (descuento.startDate || '') : new Date().toISOString().slice(0, 10);
    var fechaFinDefault = descuento ? (descuento.endDate || '') : (() => {
      var fecha = new Date();
      fecha.setMonth(fecha.getMonth() + 3);
      return fecha.toISOString().slice(0, 10);
    })();
    var campoCodigoDescuento = descuento
      ? '<div class="campo-grupo"><label>Código del Cupón:</label>' +
        '<input type="text" id="campo1" value="' + escaparHtmlAdmin(descuento.code) +
        '" required maxlength="30" style="text-transform: uppercase;"></div>'
      : '<div class="campo-grupo"><label>Código del Cupón:</label>' +
        '<input type="text" id="campo1" required minlength="3" maxlength="30" ' +
        'placeholder="Ej. NAVIDAD20" style="text-transform: uppercase;"></div>';
    titulo.textContent = descuento ? "Editar Descuento" : "Crear Código de Descuento";
    campos.innerHTML = `
      ${campoCodigoDescuento}
      <div class="campo-grupo">
        <label>Porcentaje de Descuento (%):</label>
        <input type="number" id="campo2" required min="1" max="99" step="1" value="${escaparHtmlAdmin(descuento && descuento.percentValue != null ? descuento.percentValue : '')}" placeholder="Ej. 15">
      </div>
      <div class="campo-grupo">
        <label>Descripción / Nota del Cupón:</label>
        <input type="text" id="campo3" required minlength="3" maxlength="150" value="${escaparHtmlAdmin(descuento ? descuento.discountDescription : '')}" placeholder="Ej. Descuento de temporada navideña">
      </div>
      <div class="campo-grupo">
        <label for="campo_fecha_inicio">Fecha Inicio:</label>
        <input type="date" id="campo_fecha_inicio" required value="${escaparHtmlAdmin(fechaInicioDefault)}">
      </div>
      <div class="campo-grupo">
        <label for="campo_fecha_fin">Fecha Fin:</label>
        <input type="date" id="campo_fecha_fin" required value="${escaparHtmlAdmin(fechaFinDefault)}">
      </div>
    `;
  } else if (tipo === 'clientes') {
    var nombreEdicion = usuarioEdicion ? usuarioEdicion.firstName || '' : '';
    var apellidoEdicion = usuarioEdicion ? usuarioEdicion.lastName || '' : '';
    var administradoresActivos = usuariosDisponibles.filter(function(usuario) {
      return String(usuario.role || '').trim().toLocaleLowerCase() === 'administrador' &&
        String(usuario.status || '').trim().toLocaleUpperCase() === 'ACTIVO';
    }).length;
    var bloquearCambioRol = usuarioEdicion &&
      String(usuarioEdicion.role || '').trim().toLocaleLowerCase() === 'administrador' &&
      String(usuarioEdicion.status || '').trim().toLocaleUpperCase() === 'ACTIVO' &&
      administradoresActivos <= 1;
    var rolesUnicos = [];
    var indicesRolesPorNombre = new Map();
    rolesDisponibles.forEach(function(rol) {
      var nombreRolNormalizado = String(rol.name || '').trim().toLocaleLowerCase();
      if (!nombreRolNormalizado) return;
      if (!indicesRolesPorNombre.has(nombreRolNormalizado)) {
        indicesRolesPorNombre.set(nombreRolNormalizado, rolesUnicos.length);
        rolesUnicos.push(rol);
      } else if (usuarioEdicion && Number(usuarioEdicion.roleId) === Number(rol.id)) {
        rolesUnicos[indicesRolesPorNombre.get(nombreRolNormalizado)] = rol;
      }
    });
    var opcionesRoles = rolesUnicos.map(function(rol) {
      var selected = usuarioEdicion && Number(usuarioEdicion.roleId) === Number(rol.id)
        ? ' selected'
        : '';
      return '<option value="' + escaparHtmlAdmin(rol.id) + '"' + selected + '>' +
        escaparHtmlAdmin(rol.name) + '</option>';
    }).join('');
    if (usuarioEdicion && !rolesUnicos.some(function(rol) {
      return Number(rol.id) === Number(usuarioEdicion.roleId);
    })) {
      opcionesRoles =
        '<option value="' + escaparHtmlAdmin(usuarioEdicion.roleId) + '" selected disabled>' +
        escaparHtmlAdmin(usuarioEdicion.role) + ' (inactivo)</option>' + opcionesRoles;
    }

    titulo.textContent = usuarioEdicion ? "Editar Usuario" : "Registrar Nuevo Cliente";
    if (usuarioEdicion) {
      campos.innerHTML = `
        <div class="campo-grupo">
          <label for="campo_nombre">Nombre:</label>
          <input type="text" id="campo_nombre" required minlength="2" maxlength="30" autocomplete="given-name" value="${escaparHtmlAdmin(nombreEdicion)}" placeholder="Ej. Mario Alejandro">
        </div>
        <div class="campo-grupo">
          <label for="campo_apellido">Apellido:</label>
          <input type="text" id="campo_apellido" required minlength="2" maxlength="30" autocomplete="family-name" value="${escaparHtmlAdmin(apellidoEdicion)}" placeholder="Ej. Pérez Gómez">
        </div>
        <div class="campo-grupo">
          <label for="campo2">Teléfono de Contacto:</label>
          <input type="tel" id="campo2" required maxlength="20" value="${escaparHtmlAdmin(usuarioEdicion.phone || '')}" placeholder="Ej. 3124567890">
        </div>
        <div class="campo-grupo">
          <label for="campo3">Correo Electrónico:</label>
          <input type="email" id="campo3" required maxlength="120" value="${escaparHtmlAdmin(usuarioEdicion.email || '')}" placeholder="Ej. cliente@gmail.com">
        </div>
        <div class="campo-grupo">
          <label for="campo_departamento">Departamento:</label>
          <input type="text" id="campo_departamento" required maxlength="30" value="${escaparHtmlAdmin(usuarioEdicion.department || '')}">
        </div>
        <div class="campo-grupo">
          <label for="campo_ciudad">Ciudad:</label>
          <input type="text" id="campo_ciudad" maxlength="30" value="${escaparHtmlAdmin(usuarioEdicion.city || '')}">
        </div>
        <div class="campo-grupo">
          <label for="campo_direccion">Dirección:</label>
          <input type="text" id="campo_direccion" maxlength="40" value="${escaparHtmlAdmin(usuarioEdicion.address || '')}">
        </div>
        <div class="campo-grupo">
          <label for="campo_rol">Rol:</label>
          <select id="campo_rol" required${bloquearCambioRol ? ' disabled' : ''}>${opcionesRoles}</select>
          ${bloquearCambioRol ? '<small>No puedes cambiar el rol porque esta es la única cuenta de administrador activa.</small>' : ''}
        </div>
      `;
    } else {
      var opcionesDepartamentos = Object.keys(window.departamentosColombia).map(function(departamento) {
        return '<option value="' + escaparHtmlAdmin(departamento) + '">' +
          escaparHtmlAdmin(departamento) + '</option>';
      }).join('');
      campos.innerHTML = `
        <div class="campo-grupo">
          <label for="cliente-nombre">Nombre:</label>
          <input type="text" id="cliente-nombre" required minlength="2" maxlength="30" autocomplete="given-name" placeholder="Tu nombre">
        </div>
        <div class="campo-grupo">
          <label for="cliente-apellido">Apellido:</label>
          <input type="text" id="cliente-apellido" required minlength="2" maxlength="30" autocomplete="family-name" placeholder="Tu apellido">
        </div>
        <div class="campo-grupo">
          <label for="cliente-nacimiento">Fecha de nacimiento:</label>
          <input type="date" id="cliente-nacimiento" required min="1940-01-01">
        </div>
        <div class="campo-grupo">
          <label for="cliente-tipo-documento">Tipo de documento:</label>
          <select id="cliente-tipo-documento" required>
            <option value="">Selecciona el tipo</option>
            <option value="CC">Cédula de ciudadanía</option>
            <option value="TI">Tarjeta de identidad</option>
            <option value="CE">Cédula de extranjería</option>
            <option value="PAS">Pasaporte</option>
            <option value="NIT">NIT</option>
          </select>
        </div>
        <div class="campo-grupo">
          <label for="cliente-numero-documento">Número de documento:</label>
          <input type="text" id="cliente-numero-documento" required minlength="6" maxlength="20" inputmode="numeric" placeholder="Ej. 1075654321">
        </div>
        <div class="campo-grupo">
          <label for="cliente-correo">Correo electrónico:</label>
          <input type="email" id="cliente-correo" required maxlength="120" autocomplete="email" placeholder="ejemplo@correo.com">
        </div>
        <div class="campo-grupo">
          <label for="cliente-confirmar-correo">Confirmar correo electrónico:</label>
          <input type="email" id="cliente-confirmar-correo" required maxlength="120" autocomplete="email" placeholder="Repite el correo electrónico">
        </div>
        <div class="campo-grupo">
          <label for="cliente-contrasena">Contraseña:</label>
          <input type="password" id="cliente-contrasena" required minlength="8" maxlength="128" autocomplete="new-password" placeholder="Mínimo 8 caracteres">
        </div>
        <div class="campo-grupo">
          <label for="cliente-confirmar-contrasena">Confirmar contraseña:</label>
          <input type="password" id="cliente-confirmar-contrasena" required minlength="8" maxlength="128" autocomplete="new-password" placeholder="Repite la contraseña">
        </div>
        <div class="campo-grupo">
          <label for="cliente-direccion">Dirección principal:</label>
          <input type="text" id="cliente-direccion" required minlength="5" maxlength="40" autocomplete="street-address" placeholder="Calle, carrera, avenida, casa">
          <small class="ayuda-campo">Máximo 40 caracteres.</small>
        </div>
        <div class="campo-grupo">
          <label for="cliente-departamento">Departamento:</label>
          <select id="cliente-departamento" required>
            <option value="">Selecciona un departamento</option>
            ${opcionesDepartamentos}
          </select>
        </div>
        <div class="campo-grupo">
          <label for="cliente-ciudad">Municipio / Ciudad:</label>
          <select id="cliente-ciudad" required disabled>
            <option value="">Primero elige un departamento</option>
          </select>
        </div>
        <div class="campo-grupo">
          <label for="cliente-codigo-postal">Código postal (opcional):</label>
          <input type="text" id="cliente-codigo-postal" maxlength="20" autocomplete="postal-code" placeholder="Ej. 152210">
        </div>
        <div class="campo-grupo">
          <label for="cliente-telefono">Teléfono principal:</label>
          <div class="campo-telefono">
            <select id="cliente-prefijo-telefono" aria-label="Prefijo del teléfono principal">
              <option value="+57">🇨🇴 +57</option>
              <option value="+1">🇺🇸 +1</option>
              <option value="+52">🇲🇽 +52</option>
              <option value="+34">🇪🇸 +34</option>
              <option value="+54">🇦🇷 +54</option>
              <option value="+55">🇧🇷 +55</option>
              <option value="+56">🇨🇱 +56</option>
              <option value="+51">🇵🇪 +51</option>
              <option value="+593">🇪🇨 +593</option>
              <option value="+58">🇻🇪 +58</option>
            </select>
            <input type="tel" id="cliente-telefono" required maxlength="16" autocomplete="tel-national" placeholder="Ej. 312 345 6789">
          </div>
        </div>
        <div class="campo-grupo">
          <label for="cliente-telefono-secundario">Teléfono secundario (opcional):</label>
          <div class="campo-telefono">
            <select id="cliente-prefijo-secundario" aria-label="Prefijo del teléfono secundario">
              <option value="+57">🇨🇴 +57</option>
              <option value="+1">🇺🇸 +1</option>
              <option value="+52">🇲🇽 +52</option>
              <option value="+34">🇪🇸 +34</option>
              <option value="+54">🇦🇷 +54</option>
              <option value="+55">🇧🇷 +55</option>
              <option value="+56">🇨🇱 +56</option>
              <option value="+51">🇵🇪 +51</option>
              <option value="+593">🇪🇨 +593</option>
              <option value="+58">🇻🇪 +58</option>
            </select>
            <input type="tel" id="cliente-telefono-secundario" maxlength="16" autocomplete="tel" placeholder="Ej. 608 770 1234">
          </div>
        </div>
        <div class="campo-grupo campo-grupo-check">
          <input type="checkbox" id="cliente-misma-direccion" checked>
          <label for="cliente-misma-direccion">Usar la misma dirección para facturación.</label>
        </div>
        <div class="campo-grupo campo-grupo-check">
          <input type="checkbox" id="cliente-terminos" required>
          <label for="cliente-terminos">El cliente acepta los <a href="#" class="enlace-terminos link-terminos">términos y condiciones</a> y la política de tratamiento de datos.</label>
        </div>
      `;
      configurarFormularioNuevoClienteAdmin();
    }
  } else if (tipo === 'pedidos') {
    titulo.textContent = "Registrar Nuevo Pedido / Venta";
    var optsClientes = clientesDisponibles.length > 0
      ? '<option value="" selected disabled>Selecciona un cliente...</option>' + clientesDisponibles.map(function(c) {
          return '<option value="' + escaparHtmlAdmin(c.id) + '">' + escaparHtmlAdmin(c.name) + '</option>';
        }).join('')
      : '<option value="" selected disabled>No hay clientes activos</option>';

    campos.innerHTML = `
      <div class="campo-grupo">
        <label>Cliente:</label>
        <select id="campo1" required>${optsClientes}</select>
      </div>
      <div class="campo-grupo">
        <label>Total de la Venta ($):</label>
        <input type="number" id="campo2" required min="1000" max="99999999" step="500" placeholder="Ej. 180000">
      </div>
    `;
  }
  aplicarIndicadoresCamposObligatorios(campos);
}

function actualizarCiudadesNuevoClienteAdmin(departamento) {
  var ciudadSelect = document.getElementById('cliente-ciudad');
  if (!ciudadSelect) return;

  ciudadSelect.replaceChildren();
  var ciudades = window.departamentosColombia[departamento];
  if (!ciudades) {
    ciudadSelect.add(new Option('Primero elige un departamento', ''));
    ciudadSelect.disabled = true;
    return;
  }

  ciudadSelect.disabled = false;
  ciudadSelect.add(new Option('Selecciona tu municipio', ''));
  ciudades.forEach(function(ciudad) {
    ciudadSelect.add(new Option(ciudad, ciudad));
  });
}

function configurarFormularioNuevoClienteAdmin() {
  var departamentoSelect = document.getElementById('cliente-departamento');
  var nacimientoInput = document.getElementById('cliente-nacimiento');
  var tipoDocumentoSelect = document.getElementById('cliente-tipo-documento');
  var numeroDocumentoInput = document.getElementById('cliente-numero-documento');
  if (departamentoSelect) {
    departamentoSelect.addEventListener('change', function() {
      actualizarCiudadesNuevoClienteAdmin(departamentoSelect.value);
      limpiarErrorCampoAdmin(document.getElementById('cliente-ciudad'));
    });
  }
  document.querySelectorAll('#modalCampos input, #modalCampos select').forEach(function(input) {
    input.addEventListener('input', function() {
      if (input.classList.contains('campo-invalido')) limpiarErrorCampoAdmin(input);
    });
    input.addEventListener('change', function() {
      if (input.classList.contains('campo-invalido')) limpiarErrorCampoAdmin(input);
    });
  });
  if (nacimientoInput) {
    var fechaMaxima = new Date();
    fechaMaxima.setFullYear(fechaMaxima.getFullYear() - 10);
    nacimientoInput.max = [
      fechaMaxima.getFullYear(),
      String(fechaMaxima.getMonth() + 1).padStart(2, '0'),
      String(fechaMaxima.getDate()).padStart(2, '0')
    ].join('-');
  }
  if (tipoDocumentoSelect && numeroDocumentoInput) {
    tipoDocumentoSelect.addEventListener('change', function() {
      var esPasaporte = tipoDocumentoSelect.value === 'PAS';
      numeroDocumentoInput.value = '';
      numeroDocumentoInput.inputMode = esPasaporte ? 'text' : 'numeric';
      numeroDocumentoInput.pattern = esPasaporte ? '[A-Za-z0-9-]{5,20}' : '[0-9]{6,20}';
      numeroDocumentoInput.placeholder = esPasaporte ? 'Ej. AB123456' : 'Ej. 1075654321';
      limpiarErrorCampoAdmin(numeroDocumentoInput);
    });
    numeroDocumentoInput.addEventListener('input', function() {
      numeroDocumentoInput.value = tipoDocumentoSelect.value === 'PAS'
        ? numeroDocumentoInput.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase()
        : numeroDocumentoInput.value.replace(/\D/g, '');
    });
  }
}

function limpiarErrorCampoAdmin(input) {
  if (!input) return;
  input.classList.remove('campo-invalido');
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  if (input.nextElementSibling?.classList.contains('mensaje-error-campo')) {
    input.nextElementSibling.remove();
  }
}

function validarNuevoClienteAdmin() {
  var valores = {
    firstName: document.getElementById('cliente-nombre').value.trim(),
    lastName: document.getElementById('cliente-apellido').value.trim(),
    birthDate: document.getElementById('cliente-nacimiento').value,
    documentType: document.getElementById('cliente-tipo-documento').value,
    documentNumber: document.getElementById('cliente-numero-documento').value.trim(),
    email: document.getElementById('cliente-correo').value.trim().toLowerCase(),
    confirmEmail: document.getElementById('cliente-confirmar-correo').value.trim().toLowerCase(),
    password: document.getElementById('cliente-contrasena').value,
    confirmPassword: document.getElementById('cliente-confirmar-contrasena').value,
    address: document.getElementById('cliente-direccion').value.trim(),
    department: document.getElementById('cliente-departamento').value,
    city: document.getElementById('cliente-ciudad').value,
    phone: document.getElementById('cliente-telefono').value.trim(),
    secondaryPhone: document.getElementById('cliente-telefono-secundario').value.trim()
  };
  var valido = true;
  function invalidar(id, mensaje) {
    marcarErrorCampo(document.getElementById(id), mensaje);
    valido = false;
  }

  var patronNombre = /^[\p{L}][\p{L}\s'-]*$/u;
  if (valores.firstName.length < 2 || valores.firstName.length > 30 || !patronNombre.test(valores.firstName)) {
    invalidar('cliente-nombre', 'Ingresa un nombre de 2 a 30 caracteres; usa solo letras, espacios, apóstrofes o guiones.');
  }
  if (valores.lastName.length < 2 || valores.lastName.length > 30 || !patronNombre.test(valores.lastName)) {
    invalidar('cliente-apellido', 'Ingresa un apellido de 2 a 30 caracteres; usa solo letras, espacios, apóstrofes o guiones.');
  }

  var fechaNacimiento = new Date(valores.birthDate + 'T00:00:00Z');
  var fechaMaxima = new Date();
  fechaMaxima.setFullYear(fechaMaxima.getFullYear() - 10);
  var fechaMaximaTexto = [
    fechaMaxima.getFullYear(),
    String(fechaMaxima.getMonth() + 1).padStart(2, '0'),
    String(fechaMaxima.getDate()).padStart(2, '0')
  ].join('-');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(valores.birthDate) ||
    Number.isNaN(fechaNacimiento.getTime()) ||
    fechaNacimiento.toISOString().slice(0, 10) !== valores.birthDate ||
    valores.birthDate < '1940-01-01' ||
    valores.birthDate > fechaMaximaTexto
  ) {
    invalidar('cliente-nacimiento', 'Selecciona una fecha válida entre 1940 y la fecha límite permitida (mínimo 10 años).');
  }

  if (!['CC', 'TI', 'CE', 'PAS', 'NIT'].includes(valores.documentType)) {
    invalidar('cliente-tipo-documento', 'Selecciona un tipo de documento válido.');
  }
  var documentoValido = valores.documentType === 'PAS'
    ? /^[A-Za-z0-9-]{5,20}$/.test(valores.documentNumber)
    : /^[0-9]{6,20}$/.test(valores.documentNumber);
  if (!documentoValido) {
    invalidar(
      'cliente-numero-documento',
      valores.documentType === 'PAS'
        ? 'Ingresa un pasaporte de 5 a 20 caracteres alfanuméricos.'
        : 'Ingresa un documento de 6 a 20 números.',
    );
  }

  var formatoCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (valores.email.length > 120 || !formatoCorreo.test(valores.email)) {
    invalidar('cliente-correo', 'Ingresa un correo válido de máximo 120 caracteres.');
  }
  if (valores.confirmEmail !== valores.email || !valores.confirmEmail) {
    invalidar('cliente-confirmar-correo', 'Los correos electrónicos deben coincidir.');
  }
  if (valores.password.length < 8 || valores.password.length > 128) {
    invalidar('cliente-contrasena', 'La contraseña debe tener entre 8 y 128 caracteres.');
  }
  if (valores.confirmPassword !== valores.password || !valores.confirmPassword) {
    invalidar('cliente-confirmar-contrasena', 'Las contraseñas deben coincidir.');
  }
  if (valores.address.length < 5 || valores.address.length > 40) {
    invalidar('cliente-direccion', 'Ingresa una dirección de 5 a 40 caracteres.');
  }
  if (!Object.hasOwn(window.departamentosColombia, valores.department)) {
    invalidar('cliente-departamento', 'Selecciona un departamento válido.');
  }
  if (!window.departamentosColombia[valores.department]?.includes(valores.city)) {
    invalidar('cliente-ciudad', 'Selecciona un municipio válido para el departamento.');
  }

  function telefonoValido(valor, prefijoId, obligatorio) {
    if (!valor && !obligatorio) return true;
    var prefijo = document.getElementById(prefijoId).value;
    var digitosLocales = valor.replace(/\D/g, '').replace(/^0+/, '');
    return /^[\d()\s-]{7,16}$/.test(valor) &&
      digitosLocales.length >= 7 &&
      (prefijo + ' ' + valor).length <= 20;
  }
  if (!telefonoValido(valores.phone, 'cliente-prefijo-telefono', true)) {
    invalidar('cliente-telefono', 'Ingresa un teléfono válido con al menos 7 dígitos.');
  }
  if (!telefonoValido(valores.secondaryPhone, 'cliente-prefijo-secundario', false)) {
    invalidar('cliente-telefono-secundario', 'Ingresa un teléfono secundario válido con al menos 7 dígitos.');
  }
  if (!document.getElementById('cliente-terminos').checked) {
    invalidar('cliente-terminos', 'Debes confirmar la aceptación de los términos y la política de datos.');
  }

  if (!valido) {
    mostrarToast('error', 'Por favor corrige los campos señalados antes de guardar.');
    document.querySelector('#formularioDinamico .campo-invalido')?.focus();
  }
  return valido;
}

function formatearTelefonoClienteAdmin(valorId, prefijoId) {
  var digitos = document.getElementById(valorId).value.replace(/\D/g, '').replace(/^0+/, '');
  return digitos ? document.getElementById(prefijoId).value + ' ' + digitos : '';
}

// Validación de formularios: revisión de campos.
function marcarErrorCampo(input, mensaje) {
  if (!input) return;
  input.classList.add('campo-invalido');
  input.setAttribute('aria-invalid', 'true');
  var errorSpan = input.nextElementSibling;
  if (!errorSpan || !errorSpan.classList.contains('mensaje-error-campo')) {
    errorSpan = document.createElement('span');
    errorSpan.className = 'mensaje-error-campo';
    errorSpan.id = 'error-' + (input.id || Math.random().toString(36).slice(2));
    input.insertAdjacentElement('afterend', errorSpan);
  }
  errorSpan.textContent = mensaje;
  input.setAttribute('aria-describedby', errorSpan.id);
}

function aplicarIndicadoresCamposObligatorios(contenedor) {
  contenedor.querySelectorAll('input[required], select[required], textarea[required]').forEach(function(input) {
    var grupo = input.closest('.campo-grupo');
    var etiqueta = grupo && grupo.querySelector('label');
    if (!etiqueta || etiqueta.querySelector('.indicador-obligatorio')) return;
    var indicador = document.createElement('span');
    indicador.className = 'indicador-obligatorio';
    indicador.setAttribute('aria-hidden', 'true');
    indicador.textContent = ' *';
    etiqueta.appendChild(indicador);
  });
}

function validarCamposObligatorios(formulario) {
  var valido = true;
  formulario.querySelectorAll('input[required], select[required], textarea[required]').forEach(function(input) {
    var vacio = input.type === 'checkbox'
    ? !input.checked
    : input.type === 'file'
      ? !input.files || input.files.length === 0
      : !String(input.value || '').trim();
    if (!vacio) return;

    var grupo = input.closest('.campo-grupo');
    var etiqueta = grupo && grupo.querySelector('label');
    var nombreCampo = etiqueta
    ? etiqueta.textContent.replace(/\s*\*$/, '').replace(/\s*\(.*\)$/, '').trim()
    : 'Este campo';
    marcarErrorCampo(input, nombreCampo + ' es obligatorio.');
    valido = false;
  });
  return valido;
}

function campoIdParaErrorBackend(campo) {
  if (tipoModalActual === 'clientes' && !usuarioEdicion) {
    var camposNuevoCliente = {
      firstName: 'cliente-nombre',
      lastName: 'cliente-apellido',
      birthDate: 'cliente-nacimiento',
      documentType: 'cliente-tipo-documento',
      documentNumber: 'cliente-numero-documento',
      email: 'cliente-correo',
      confirmEmail: 'cliente-confirmar-correo',
      password: 'cliente-contrasena',
      confirmPassword: 'cliente-confirmar-contrasena',
      phone: 'cliente-telefono',
      secondaryPhone: 'cliente-telefono-secundario',
      department: 'cliente-departamento',
      city: 'cliente-ciudad',
      address: 'cliente-direccion',
      postalCode: 'cliente-codigo-postal',
      acceptedTerms: 'cliente-terminos'
    };
    return camposNuevoCliente[campo] || campo;
  }

  var camposPorFormulario = {
    inventario: {
    name: 'campo1', category: 'campo2', publisher: 'campo_marca',
    price: 'campo3', stock: 'campo4', imageUrl: 'campo_imagen_principal',
    imageUrl2: 'campo_imagen_2', imageUrl3: 'campo_imagen_3',
    imageUrl4: 'campo_imagen_4', description: 'campo_descripcion'
    },
    mantenimientos: {
    equipment: 'campo1', equipmentType: 'campo_tipo_equipo',
    brand: 'campo_marca_equipo', serialNumber: 'campo_serie_equipo',
    clientId: 'campo2', technicianId: 'campo3',
    serviceDescription: 'campo_detalle', diagnosis: 'campo_diagnostico',
    cost: 'campo4'
    },
    reparacion: {
    equipment: 'campo1', equipmentType: 'campo_tipo_equipo',
    brand: 'campo_marca_equipo', serialNumber: 'campo_serie_equipo',
    serviceDescription: 'campo2', diagnosis: 'campo_diagnostico',
    clientId: 'campo3', technicianId: 'campo_tecnico', cost: 'campo4'
    },
    descuentos: { code: 'campo1', percent: 'campo2', desc: 'campo3' },
    clientes: {
    firstName: 'campo_nombre', lastName: 'campo_apellido',
    phone: 'campo2', email: 'campo3',
    department: 'campo_departamento', city: 'campo_ciudad',
    address: 'campo_direccion', roleId: 'campo_rol'
    },
    pedidos: { clientId: 'campo1', total: 'campo2' }
  };
  return camposPorFormulario[tipoModalActual]?.[campo] || campo;
}

function mostrarErroresRespuestaModal(data) {
  var errores = data && data.errors;
  if (errores && typeof errores === 'object' && !Array.isArray(errores)) {
    Object.entries(errores).forEach(function([campo, mensaje]) {
    var input = document.getElementById(campoIdParaErrorBackend(campo));
    var texto = Array.isArray(mensaje) ? mensaje.join(' ') : String(mensaje || '');
    if (input && texto) marcarErrorCampo(input, texto);
    });
  }
  mostrarToast('error', data && data.message ? data.message : 'No se pudo guardar el registro.');
  var primerCampoInvalido = document.querySelector('#formularioDinamico .campo-invalido');
  primerCampoInvalido?.focus();
}

function limpiarErroresModal() {
  var formulario = document.getElementById('formularioDinamico');
  if (!formulario) return;
  var invalidos = formulario.querySelectorAll('.campo-invalido');
  invalidos.forEach(function(el) {
    el.classList.remove('campo-invalido');
    el.removeAttribute('aria-invalid');
    el.removeAttribute('aria-describedby');
  });
  var mensajes = formulario.querySelectorAll('.mensaje-error-campo');
  mensajes.forEach(function(m) { m.remove(); });
}

function cerrarModal() {
  var modal = document.getElementById('modalFormulario');
  var imagenPrevia = document.getElementById('preview_imagen_principal');
  if (imagenPrevia && imagenPrevia.dataset.objectUrl) {
    URL.revokeObjectURL(imagenPrevia.dataset.objectUrl);
  }
  if (modal) {
    modal.classList.remove('activo');
  }
  tipoModalActual = "";
  productoInventarioEdicion = null;
  usuarioEdicion = null;
  descuentoEdicion = null;
}

function agregarLineaVentaAdmin() {
  var lista = document.getElementById('listaLineasVenta');
  if (!lista || tipoModalActual !== 'ventas') return;
  if (lista.children.length >= 50) {
    mostrarToast('error', 'Una venta puede incluir hasta 50 productos.');
    return;
  }

  contadorLineasVenta += 1;
  var opciones = productosDisponibles
    .filter(function(producto) { return producto.status === 'ACTIVO'; })
    .map(function(producto) {
      return '<option value="' + escaparHtmlAdmin(producto.id) + '">' +
        escaparHtmlAdmin(producto.name) + ' — $ ' +
        Number(producto.price).toLocaleString('es-CO') + '</option>';
    }).join('');
  var fila = document.createElement('div');
  fila.className = 'fila-linea-venta';
  fila.innerHTML = `
    <div class="campo-grupo">
      <label for="ventaProducto${contadorLineasVenta}">Producto:</label>
      <select id="ventaProducto${contadorLineasVenta}" class="venta-producto" required onchange="actualizarTotalVentaAdmin()">
        <option value="">Selecciona un producto</option>${opciones}
      </select>
    </div>
    <div class="campo-grupo">
      <label for="ventaCantidad${contadorLineasVenta}">Cantidad:</label>
      <input id="ventaCantidad${contadorLineasVenta}" class="venta-cantidad" type="number" min="1" max="2147483647" step="1" value="1" required oninput="actualizarTotalVentaAdmin()">
    </div>
    <button type="button" class="btn-cancelar boton-quitar-linea-venta" aria-label="Quitar producto" onclick="quitarLineaVentaAdmin(this)">Quitar</button>
  `;
  lista.appendChild(fila);
  actualizarTotalVentaAdmin();
}

function quitarLineaVentaAdmin(boton) {
  boton.closest('.fila-linea-venta')?.remove();
  actualizarTotalVentaAdmin();
}

function actualizarTotalVentaAdmin() {
  var total = 0;
  document.querySelectorAll('#listaLineasVenta .fila-linea-venta').forEach(function(fila) {
    var productId = Number(fila.querySelector('.venta-producto')?.value);
    var quantity = Number(fila.querySelector('.venta-cantidad')?.value);
    var producto = productosDisponibles.find(function(item) {
      return Number(item.id) === productId;
    });
    if (producto && Number.isSafeInteger(quantity) && quantity > 0) {
      total += Number(producto.price) * quantity;
    }
  });
  var totalElement = document.getElementById('totalVentaAdmin');
  if (totalElement) totalElement.textContent = '$ ' + total.toLocaleString('es-CO');
}

function actualizarCamposEntregaVentaAdmin() {
  var esDomicilio = document.getElementById('ventaTipo')?.value === 'DOMICILIO';
  var ciudad = document.getElementById('ventaCiudad');
  var direccion = document.getElementById('ventaDireccion');
  var grupoCiudad = document.getElementById('grupoCiudadVenta');
  var grupoDireccion = document.getElementById('grupoDireccionVenta');
  if (grupoCiudad) grupoCiudad.hidden = !esDomicilio;
  if (grupoDireccion) grupoDireccion.hidden = !esDomicilio;
  if (ciudad) ciudad.required = esDomicilio;
  if (direccion) direccion.required = esDomicilio;
}

function configurarBusquedaClientesVentaAdmin() {
  var input = document.getElementById('ventaClienteBuscar');
  var sugerencias = document.getElementById('ventaClienteSugerencias');
  if (!input || !sugerencias) return;

  input.addEventListener('keydown', function(evento) {
    if (evento.key === 'ArrowDown') {
      var primeraSugerencia = sugerencias.querySelector('button[data-client-id]');
      if (primeraSugerencia) {
        evento.preventDefault();
        primeraSugerencia.focus();
      }
    } else if (evento.key === 'Enter' && !sugerencias.hidden) {
      var primeraCoincidencia = sugerencias.querySelector('button[data-client-id]');
      if (primeraCoincidencia) {
        evento.preventDefault();
        seleccionarClienteVentaAdmin(primeraCoincidencia.dataset.clientId);
      }
    } else if (evento.key === 'Escape') {
      ocultarSugerenciasClientesVentaAdmin();
    }
  });

  input.addEventListener('blur', function() {
    window.setTimeout(function() {
      if (!sugerencias.contains(document.activeElement)) {
        ocultarSugerenciasClientesVentaAdmin();
      }
    }, 120);
  });

  sugerencias.addEventListener('click', function(evento) {
    var opcion = evento.target.closest('button[data-client-id]');
    if (opcion) seleccionarClienteVentaAdmin(opcion.dataset.clientId);
  });

  sugerencias.addEventListener('keydown', function(evento) {
    if (evento.key === 'Escape') {
      evento.preventDefault();
      ocultarSugerenciasClientesVentaAdmin();
      input.focus();
      return;
    }
    if (evento.key !== 'ArrowDown' && evento.key !== 'ArrowUp') return;

    var opciones = Array.from(sugerencias.querySelectorAll('button[data-client-id]'));
    var indiceActual = opciones.indexOf(document.activeElement);
    var siguienteIndice = evento.key === 'ArrowDown'
      ? Math.min(indiceActual + 1, opciones.length - 1)
      : Math.max(indiceActual - 1, 0);
    if (opciones[siguienteIndice]) {
      evento.preventDefault();
      opciones[siguienteIndice].focus();
    }
  });
}

function mostrarSugerenciasClientesVentaAdmin() {
  var input = document.getElementById('ventaClienteBuscar');
  var clienteSeleccionado = document.getElementById('ventaCliente');
  var sugerencias = document.getElementById('ventaClienteSugerencias');
  if (!input || !clienteSeleccionado || !sugerencias) return;

  clienteSeleccionado.value = '';
  var termino = normalizarBusquedaClienteVenta(input.value.trim());
  if (!termino) {
    sugerencias.replaceChildren();
    sugerencias.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    return;
  }

  var clientesCoincidentes = clientesDisponibles.filter(function(cliente) {
    return [cliente.name, cliente.email, cliente.phone].some(function(valor) {
      return normalizarBusquedaClienteVenta(valor).includes(termino);
    });
  });

  if (!clientesCoincidentes.length) {
    sugerencias.innerHTML = '<div class="venta-cliente-sin-resultados">No se encontraron clientes.</div>';
  } else {
    sugerencias.innerHTML = clientesCoincidentes.map(function(cliente) {
      return '<button type="button" role="option" class="venta-cliente-opcion" data-client-id="' +
        escaparHtmlAdmin(cliente.id) + '">' +
        '<strong>' + escaparHtmlAdmin(cliente.name) + '</strong>' +
        (cliente.email ? '<small>' + escaparHtmlAdmin(cliente.email) + '</small>' : '') +
        '</button>';
    }).join('');
  }
  sugerencias.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function normalizarBusquedaClienteVenta(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase();
}

function ocultarSugerenciasClientesVentaAdmin() {
  var sugerencias = document.getElementById('ventaClienteSugerencias');
  var input = document.getElementById('ventaClienteBuscar');
  if (sugerencias) sugerencias.hidden = true;
  if (input) input.setAttribute('aria-expanded', 'false');
}

function seleccionarClienteVentaAdmin(clientId) {
  var cliente = clientesDisponibles.find(function(item) {
    return String(item.id) === String(clientId);
  });
  if (!cliente) return;

  document.getElementById('ventaCliente').value = String(cliente.id);
  var input = document.getElementById('ventaClienteBuscar');
  input.value = cliente.name;
  input.classList.remove('campo-invalido');
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  if (input.nextElementSibling?.classList.contains('mensaje-error-campo')) {
    input.nextElementSibling.remove();
  }
  ocultarSugerenciasClientesVentaAdmin();
  input.focus();
}

function escaparHtmlAdmin(valor) {
  return String(valor).replace(/[&<>"']/g, function(caracter) {
    var entidades = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return entidades[caracter];
  });
}

function serialAdminHtml(serial) {
  return serial
    ? '<small class="serial-admin">S/N ' + escaparHtmlAdmin(serial) + '</small>'
    : '<small class="serial-admin serial-admin-vacio">Serial sin registrar</small>';
}

function configurarAccionesSolicitudesGarantia() {
  var tbody = document.getElementById('tablaSolicitudesGarantiaBody');
  if (!tbody) return;

  tbody.addEventListener('change', function(event) {
    var selector = event.target.closest('.select-estado-solicitud');
    if (!selector) return;
    var button = selector.closest('tr').querySelector('.boton-guardar-solicitud');
    button.disabled = selector.value === selector.dataset.savedStatus;
  });

  tbody.addEventListener('click', function(event) {
    var button = event.target.closest('.boton-guardar-solicitud');
    if (!button || button.disabled) return;

    var row = button.closest('tr');
    var selector = row.querySelector('.select-estado-solicitud');
    var requestId = button.dataset.requestId;
    var nextStatus = selector.value;
    button.disabled = true;
    selector.disabled = true;

    fetch(API_BASE + '/api/admin/warranty-requests/' + encodeURIComponent(requestId) + '/status', {
      method: 'PATCH',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ status: nextStatus })
    })
    .then(function(response) {
      return response.json().then(function(data) {
        return { status: response.status, data: data };
      });
    })
    .then(function(result) {
      if (result.status >= 400 || !result.data.ok) {
        throw new Error(result.data.message || 'No se pudo actualizar la solicitud.');
      }
      selector.dataset.savedStatus = nextStatus;
      mostrarToast('success', result.data.message || 'Estado actualizado.');
      cargarDashboard();
    })
    .catch(function(error) {
      selector.value = selector.dataset.savedStatus;
      button.disabled = true;
      mostrarToast('error', error.message || 'No se pudo actualizar la solicitud.');
    })
    .finally(function() {
      selector.disabled = false;
      button.disabled = selector.value === selector.dataset.savedStatus;
    });
  });
}

function configurarAccionesGarantias() {
  var tbody = document.getElementById('tablaGarantiasBody');
  if (!tbody) return;

  tbody.addEventListener('change', function(event) {
    var selector = event.target.closest('.select-estado-garantia');
    if (!selector) return;
    var button = selector.closest('tr').querySelector('.boton-guardar-garantia');
    button.disabled = selector.value === selector.dataset.savedStatus;
  });

  tbody.addEventListener('click', function(event) {
    var button = event.target.closest('.boton-guardar-garantia');
    if (!button || button.disabled) return;

    var row = button.closest('tr');
    var selector = row.querySelector('.select-estado-garantia');
    var descriptionInput = row.querySelector('.input-descripcion-garantia');
    var warrantyId = button.dataset.warrantyId;
    var nextStatus = selector.value;
    var description = descriptionInput ? descriptionInput.value.trim() : '';
    if (description.length < 3 || description.length > 500) {
      mostrarToast('error', 'Escribe una descripción de entre 3 y 500 caracteres para el cambio de estado.');
      if (descriptionInput) descriptionInput.focus();
      return;
    }
    button.disabled = true;
    selector.disabled = true;

    cambiarEstadoGarantiaAdmin(button, Number(warrantyId), nextStatus, description)
      .finally(function() {
        selector.disabled = false;
        button.disabled = selector.value === selector.dataset.savedStatus;
      });
  });
}

function crearSelectorEstadoServicio(tipo, orden) {
  var estados = tipo === 'mantenimientos'
    ? [
        ['PENDIENTE', 'En Taller'],
        ['EN PROCESO', 'En Diagnóstico'],
        ['COMPLETO', 'Listo para Entrega'],
        ['CANCELADO', 'Cancelado']
      ]
    : [
        ['PENDIENTE', 'En Taller'],
        ['EN PROCESO', 'En Reparación'],
        ['COMPLETO', 'Completada'],
        ['CANCELADO', 'Cancelada']
      ];
  var actual = estados.some(function(estado) {
    return estado[0] === orden.statusCode;
  }) ? orden.statusCode : 'PENDIENTE';
  var id = Number(orden.id);
  return '<select class="select-filtro select-estado-servicio" id="estado-' + tipo + '-' + id + '" aria-label="Estado de la orden ' + escaparHtmlAdmin(orden.maintenanceOrder || orden.ticket) + '">' +
    estados.map(function(estado) {
      return '<option value="' + estado[0] + '"' + (estado[0] === actual ? ' selected' : '') + '>' + estado[1] + '</option>';
    }).join('') +
    '</select>';
}

function crearDetalleOrdenServicio(row, tipo) {
  var id = String(row.id);
  var source = row.source || 'service';
  detallesOrdenServicio.set(tipo + ':' + source + ':' + id, row);
  return '<button type="button" class="btn-mas-informacion" data-servicio-tipo="' +
    escaparHtmlAdmin(tipo) + '" data-servicio-id="' + escaparHtmlAdmin(id) +
    '" data-servicio-origen="' + escaparHtmlAdmin(source) +
    '" aria-label="Más información de ' +
    escaparHtmlAdmin(row.maintenanceOrder || row.ticket) +
    '">Más información</button>';
}

function agregarDatoLecturaDetalleAdmin(lista, etiquetaTexto, valorTexto) {
  var fila = document.createElement('div');
  var etiqueta = document.createElement('dt');
  var valor = document.createElement('dd');
  etiqueta.textContent = etiquetaTexto;
  valor.textContent = valorTexto || 'No registrado';
  fila.append(etiqueta, valor);
  lista.appendChild(fila);
}

function agregarCampoEdicionDetalleAdmin(form, nombre, etiquetaTexto, valor, tipo, opciones) {
  var contenedor = document.createElement('label');
  var etiqueta = document.createElement('span');
  var control = document.createElement(tipo === 'textarea' ? 'textarea' : tipo === 'select' ? 'select' : 'input');
  etiqueta.textContent = etiquetaTexto;
  contenedor.className = 'campo-edicion-detalle';
  control.name = nombre;
  control.id = 'campo-detalle-' + nombre;
  control.required =
    nombre === 'status' ||
    (nombre !== 'price' &&
      (nombre !== 'technicianId' || opciones?.[0]?.label !== 'Sin asignar'));

  if (tipo === 'select') {
    opciones.forEach(function(opcion) {
      var option = new Option(opcion.label, opcion.value);
      option.selected = String(opcion.value) === String(valor ?? '');
      control.add(option);
    });
  } else {
    control.type = tipo;
    control.value = valor ?? '';
    if (tipo === 'number') {
      control.min = '0';
      if (nombre === 'price' || nombre === 'cost') {
        control.max = nombre === 'price' ? '999999999999.99' : '99999999.99';
      }
      control.step = '0.01';
    }
    if (tipo === 'textarea') {
      control.rows = 4;
      control.maxLength = nombre === 'description' ? 1000 : 100;
    }
    if (nombre === 'equipment') control.maxLength = 100;
    if (nombre === 'phone') {
      control.maxLength = 15;
      control.inputMode = 'numeric';
    }
  }

  contenedor.append(etiqueta, control);
  form.appendChild(contenedor);
  return control;
}

function opcionesEstadoDetalleAdmin(origen) {
  return origen === 'appointment'
    ? [
        { value: 'SOLICITUD RECIBIDA', label: 'Solicitud recibida' },
        { value: 'CONFIRMADA', label: 'Confirmada' },
        { value: 'EN PROCESO', label: 'En proceso' },
        { value: 'COMPLETADA', label: 'Completada' },
        { value: 'CANCELADA', label: 'Cancelada' }
      ]
    : [
        { value: 'PENDIENTE', label: 'En Taller' },
        { value: 'EN PROCESO', label: 'En proceso' },
        { value: 'COMPLETO', label: 'Completada' },
        { value: 'CANCELADO', label: 'Cancelada' }
      ];
}

function opcionesTecnicoDetalleAdmin(tecnicoId, permitirSinAsignar) {
  var opciones = permitirSinAsignar
    ? [{ value: '', label: 'Sin asignar' }]
    : [{ value: '', label: 'Selecciona un técnico' }];
  return opciones.concat(tecnicosDisponibles.map(function(tecnico) {
    return { value: tecnico.id, label: tecnico.name };
  }));
}

function limpiarErrorCampoDetalleAdmin(form, campo) {
  var control = form.elements.namedItem(campo);
  if (control) {
    control.classList.remove('campo-invalido');
    control.removeAttribute('aria-invalid');
    control.parentElement?.querySelector('.mensaje-error-campo')?.remove();
  }
}

function mostrarErrorGeneralDetalleAdmin(form, mensaje) {
  var resumen = form.querySelector('.mensaje-error-general');
  if (!resumen) {
    resumen = document.createElement('div');
    resumen.className = 'mensaje-error-general';
    resumen.setAttribute('role', 'alert');
    form.prepend(resumen);
  }
  resumen.textContent = mensaje;
}

function marcarErroresCitaDetalleAdmin(form, errores) {
  Object.keys(errores || {}).forEach(function(campo) {
    var control = form.elements.namedItem(campo);
    if (!control) return;
    marcarErrorCampo(control, errores[campo]);
    control.setAttribute('aria-invalid', 'true');
  });
}

function validarCitaDetalleAdmin(form) {
  var errores = {};
  var equipo = form.elements.equipment.value.trim();
  var descripcion = form.elements.description.value.trim();
  var telefono = form.elements.phone.value.trim();
  var fecha = form.elements.appointmentDate.value;
  var precio = form.elements.price.value.trim();
  var tecnico = form.elements.technicianId.value;
  var estado = form.elements.status.value;
  var fechaParseada = new Date(fecha + 'T00:00:00Z');

  if (equipo.length < 2 || equipo.length > 100) {
    errores.equipment = 'El equipo debe tener entre 2 y 100 caracteres.';
  }
  if (descripcion.length < 10 || descripcion.length > 1000) {
    errores.description = 'La descripción debe tener entre 10 y 1000 caracteres.';
  }
  if (!/^\d{10,15}$/.test(telefono)) {
    errores.phone = 'El teléfono debe contener entre 10 y 15 dígitos.';
  }
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(fecha) ||
    Number.isNaN(fechaParseada.getTime()) ||
    fechaParseada.toISOString().slice(0, 10) !== fecha
  ) {
    errores.appointmentDate = 'Selecciona una fecha válida para la cita.';
  }
  if (
    precio !== '' &&
    (!Number.isFinite(Number(precio)) ||
      Number(precio) < 0 ||
      Number(precio) > 999999999999.99)
  ) {
    errores.price = 'El precio debe estar entre 0 y 999.999.999.999,99.';
  }
  if (tecnico !== '' && (!/^\d+$/.test(tecnico) || !Number.isSafeInteger(Number(tecnico)))) {
    errores.technicianId = 'Selecciona un técnico válido o deja la cita sin asignar.';
  }
  if (!['SOLICITUD RECIBIDA', 'CONFIRMADA', 'EN PROCESO', 'COMPLETADA', 'CANCELADA'].includes(estado)) {
    errores.status = 'Selecciona un estado válido.';
  }
  return errores;
}

function nombreEstadoCitaAdmin(status) {
  var estados = {
    'SOLICITUD RECIBIDA': 'Solicitud recibida',
    CONFIRMADA: 'Confirmada',
    'EN PROCESO': 'En proceso',
    COMPLETADA: 'Completada',
    CANCELADA: 'Cancelada'
  };
  return estados[status] || status || 'Sin estado';
}

function crearEtiquetaEstadoServicioAdmin(status, label) {
  var estado = String(status || '').trim().toUpperCase();
  var clase = ['COMPLETO', 'COMPLETADA', 'COMPLETADO'].includes(estado)
    ? 'etiqueta-verde'
    : ['CANCELADO', 'CANCELADA'].includes(estado)
      ? 'etiqueta-rojo'
      : estado === 'EN PROCESO'
        ? 'etiqueta-naranja'
        : 'etiqueta-azul';
  return '<span class="' + clase + '">' +
    escaparHtmlAdmin(label || status || 'Sin estado') +
    '</span>';
}

function mostrarDetalleOrdenServicio(tipo, id, source) {
  var orden = detallesOrdenServicio.get(tipo + ':' + (source || 'service') + ':' + id);
  var dialogo = document.getElementById('modalDetalleServicio');
  var titulo = document.getElementById('modalDetalleTitulo');
  var contenido = document.getElementById('modalDetalleContenido');
  if (!orden || !dialogo || !titulo || !contenido) return;

  var esCita = orden.source === 'appointment';
  detalleOrdenAbiertaAdmin = { tipo: tipo, id: orden.id, source: esCita ? 'appointment' : 'service' };
  titulo.textContent = esCita
    ? (tipo === 'mantenimientos' ? 'Ticket de mantenimiento ' : 'Ticket de reparación ') + orden.reference
    : (tipo === 'mantenimientos' ? 'Mantenimiento ' + orden.maintenanceOrder : 'Reparación ' + orden.ticket);

  var form = document.createElement('form');
  form.id = 'formEditarDetalleServicio';
  form.className = 'form-edicion-detalle';
  form.noValidate = esCita;
  form.addEventListener('submit', guardarDetalleOrdenServicioAdmin);
  form.addEventListener('input', function(evento) {
    if (!evento.target?.name) return;
    limpiarErrorCampoDetalleAdmin(form, evento.target.name);
    form.querySelector('.mensaje-error-general')?.remove();
  });
  form.addEventListener('change', function(evento) {
    if (!evento.target?.name) return;
    limpiarErrorCampoDetalleAdmin(form, evento.target.name);
    form.querySelector('.mensaje-error-general')?.remove();
  });
  var datosLectura = document.createElement('dl');
  datosLectura.className = 'lista-detalle-servicio';
  agregarDatoLecturaDetalleAdmin(
    datosLectura,
    'Ticket',
    esCita ? orden.reference : orden.maintenanceOrder || orden.ticket,
  );
  agregarDatoLecturaDetalleAdmin(datosLectura, 'Cliente', orden.client);

  if (esCita) {
    agregarDatoLecturaDetalleAdmin(
      datosLectura,
      'Tipo de servicio',
      tipo === 'mantenimientos' ? 'Mantenimiento' : 'Reparación',
    );
    agregarCampoEdicionDetalleAdmin(form, 'equipment', 'Equipo', orden.equipment, 'text');
    agregarCampoEdicionDetalleAdmin(
      form,
      'description',
      'Descripción del problema o necesidad',
      orden.description,
      'textarea',
    );
    agregarCampoEdicionDetalleAdmin(form, 'phone', 'Teléfono', orden.phone, 'tel');
    agregarCampoEdicionDetalleAdmin(
      form,
      'appointmentDate',
      'Fecha de la cita',
      orden.appointmentDate,
      'date',
    );
    agregarCampoEdicionDetalleAdmin(form, 'price', 'Precio', orden.price, 'number');
    agregarCampoEdicionDetalleAdmin(
      form,
      'technicianId',
      'Técnico asignado',
      orden.technicianId,
      'select',
      opcionesTecnicoDetalleAdmin(orden.technicianId, true),
    );
  } else {
    agregarDatoLecturaDetalleAdmin(datosLectura, 'Equipo', orden.equipment || orden.device);
    agregarDatoLecturaDetalleAdmin(datosLectura, 'Tipo de equipo', orden.equipmentType);
    agregarDatoLecturaDetalleAdmin(datosLectura, 'Marca', orden.brand);
    agregarDatoLecturaDetalleAdmin(datosLectura, 'Número de serie', orden.serialNumber);
    agregarDatoLecturaDetalleAdmin(datosLectura, 'Fecha de ingreso', orden.createdAt);
    agregarCampoEdicionDetalleAdmin(
      form,
      'serviceDescription',
      tipo === 'mantenimientos' ? 'Trabajo solicitado' : 'Falla reportada',
      tipo === 'mantenimientos' ? orden.workRequested : orden.defect,
      'textarea',
    );
    agregarCampoEdicionDetalleAdmin(
      form,
      'diagnosis',
      tipo === 'mantenimientos' ? 'Observaciones / diagnóstico' : 'Causa / diagnóstico técnico',
      orden.details,
      'textarea',
    );
    agregarCampoEdicionDetalleAdmin(
      form,
      'cost',
      'Precio total',
      tipo === 'mantenimientos' ? orden.cost : orden.price,
      'number',
    );
    agregarCampoEdicionDetalleAdmin(
      form,
      'technicianId',
      'Técnico responsable',
      orden.technicianId,
      'select',
      opcionesTecnicoDetalleAdmin(orden.technicianId, false),
    );
  }

  agregarCampoEdicionDetalleAdmin(
    form,
    'status',
    'Estado',
    esCita ? orden.status : orden.statusCode,
    'select',
    opcionesEstadoDetalleAdmin(esCita ? 'appointment' : 'service'),
  );
  form.prepend(datosLectura);
  contenido.replaceChildren(form);
  dialogo.showModal();
}

function guardarDetalleOrdenServicioAdmin(evento) {
  evento.preventDefault();
  if (!detalleOrdenAbiertaAdmin) return;

  var form = evento.currentTarget;
  form.querySelectorAll('.campo-invalido').forEach(function(control) {
    control.classList.remove('campo-invalido');
    control.removeAttribute('aria-invalid');
  });
  form.querySelectorAll('.mensaje-error-campo, .mensaje-error-general').forEach(function(error) {
    error.remove();
  });
  var origen = detalleOrdenAbiertaAdmin.source;
  var tipo = detalleOrdenAbiertaAdmin.tipo;
  var id = detalleOrdenAbiertaAdmin.id;
  var payload;
  var url;

  if (origen === 'appointment') {
    var citaPrecio = form.elements.price.value;
    payload = {
      equipment: form.elements.equipment.value.trim(),
      description: form.elements.description.value.trim(),
      phone: form.elements.phone.value.trim(),
      appointmentDate: form.elements.appointmentDate.value,
      price: citaPrecio === '' ? null : Number(citaPrecio),
      technicianId: form.elements.technicianId.value
        ? Number(form.elements.technicianId.value)
        : null,
      status: form.elements.status.value
    };
    url = API_BASE + '/api/admin/appointments/' + encodeURIComponent(id);
    var erroresCliente = validarCitaDetalleAdmin(form);
    if (Object.keys(erroresCliente).length) {
      marcarErroresCitaDetalleAdmin(form, erroresCliente);
      mostrarErrorGeneralDetalleAdmin(form, 'Corrige los campos marcados para guardar la cita.');
      form.querySelector('.campo-invalido')?.focus();
      return;
    }
  } else {
    payload = {
      serviceDescription: form.elements.serviceDescription.value.trim(),
      diagnosis: form.elements.diagnosis.value.trim(),
      cost: Number(form.elements.cost.value),
      technicianId: Number(form.elements.technicianId.value),
      status: form.elements.status.value
    };
    url = API_BASE + '/api/admin/' + tipo + '/' + encodeURIComponent(id);
  }

  fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify(payload)
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { ok: res.ok, data: data };
    });
  })
  .then(function(response) {
    if (!response.ok || !response.data.ok) {
      if (response.data.errors) {
        marcarErroresCitaDetalleAdmin(form, response.data.errors);
      }
      mostrarErrorGeneralDetalleAdmin(
        form,
        response.data.message || 'No se pudieron guardar los cambios.',
      );
      return;
    }
    document.getElementById('modalDetalleServicio')?.close();
    mostrarToast('success', response.data.message || 'Cambios guardados.');
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al guardar los detalles del servicio:', error);
    mostrarErrorGeneralDetalleAdmin(form, 'Error de conexión al guardar los cambios.');
  });
}

document.addEventListener('click', function(evento) {
  if (!(evento.target instanceof Element)) return;
  var boton = evento.target.closest('.btn-mas-informacion');
  if (boton) {
    mostrarDetalleOrdenServicio(
      boton.dataset.servicioTipo,
      boton.dataset.servicioId,
      boton.dataset.servicioOrigen,
    );
  }
});

var modalDetalleServicio = document.getElementById('modalDetalleServicio');
document.getElementById('btnCerrarDetalleServicio')?.addEventListener('click', function() {
  modalDetalleServicio?.close();
});
document.getElementById('btnCerrarDetalleServicioPie')?.addEventListener('click', function() {
  modalDetalleServicio?.close();
});
modalDetalleServicio?.addEventListener('click', function(evento) {
  if (evento.target === modalDetalleServicio) modalDetalleServicio.close();
});

function actualizarEstadoServicio(tipo, id) {
  if (tipo !== 'mantenimientos' && tipo !== 'reparaciones') return;

  var estadoSelect = document.getElementById('estado-' + tipo + '-' + id);
  if (!estadoSelect) {
    mostrarToast('error', 'No se encontró el selector de estado de la orden.');
    return;
  }

  fetch(API_BASE + '/api/admin/' + tipo + '/' + encodeURIComponent(id) + '/estado', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify({ status: estadoSelect.value })
  })
  .then(function(res) { return res.json(); })
  .then(function(data) {
    if (!data.ok) {
      mostrarToast('error', data.message || 'No se pudo actualizar el estado.');
      return;
    }
    mostrarToast('success', data.message || 'Estado actualizado.');
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al actualizar el estado de la orden:', error);
    mostrarToast('error', 'Error de conexión al actualizar el estado.');
  });
}

function crearSelectorEstadoCita(cita) {
  var estados = [
    ['SOLICITUD RECIBIDA', 'Solicitud recibida'],
    ['CONFIRMADA', 'Confirmada'],
    ['EN PROCESO', 'En proceso'],
    ['COMPLETADA', 'Completada'],
    ['CANCELADA', 'Cancelada']
  ];
  var actual = estados.some(function(estado) {
    return estado[0] === cita.status;
  }) ? cita.status : 'SOLICITUD RECIBIDA';
  var id = Number(cita.id);
  return '<select class="select-filtro select-estado-servicio" id="estado-cita-' + id + '" aria-label="Estado de la cita ' + escaparHtmlAdmin(cita.reference) + '">' +
    estados.map(function(estado) {
      return '<option value="' + estado[0] + '"' + (estado[0] === actual ? ' selected' : '') + '>' + estado[1] + '</option>';
    }).join('') +
    '</select>';
}

function crearSelectorTecnicoCita(cita) {
  var id = Number(cita.id);
  var actual = cita.technicianId == null ? '' : String(cita.technicianId);
  var opciones = '<option value="">Sin asignar</option>';
  opciones += tecnicosDisponibles.map(function(tecnico) {
    var tecnicoId = String(tecnico.id);
    return '<option value="' + escaparHtmlAdmin(tecnicoId) + '"' +
      (tecnicoId === actual ? ' selected' : '') + '>' +
      escaparHtmlAdmin(tecnico.name) + '</option>';
  }).join('');
  return '<select class="select-filtro select-estado-servicio" id="tecnico-cita-' + id + '" aria-label="Técnico asignado a ' + escaparHtmlAdmin(cita.reference) + '">' +
    opciones +
    '</select>';
}

function asignarTecnicoCitaAdmin(id) {
  var tecnicoSelect = document.getElementById('tecnico-cita-' + id);
  if (!tecnicoSelect) {
    mostrarToast('error', 'No se encontró el selector de técnico de la cita.');
    return;
  }

  fetch(API_BASE + '/api/admin/appointments/' + encodeURIComponent(id) + '/technician', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify({
      technicianId: tecnicoSelect.value ? Number(tecnicoSelect.value) : null
    })
  })
  .then(function(res) { return res.json(); })
  .then(function(data) {
    if (!data.ok) {
      mostrarToast('error', data.message || 'No se pudo asignar el técnico.');
      return;
    }
    mostrarToast('success', data.message || 'Técnico asignado.');
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al asignar técnico a la cita:', error);
    mostrarToast('error', 'Error de conexión al asignar el técnico.');
  });
}

function actualizarEstadoCitaAdmin(id) {
  var estadoSelect = document.getElementById('estado-cita-' + id);
  if (!estadoSelect) {
    mostrarToast('error', 'No se encontró el selector de estado de la cita.');
    return;
  }

  fetch(API_BASE + '/api/admin/appointments/' + encodeURIComponent(id) + '/status', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify({ status: estadoSelect.value })
  })
  .then(function(res) { return res.json(); })
  .then(function(data) {
    if (!data.ok) {
      mostrarToast('error', data.message || 'No se pudo actualizar el estado de la cita.');
      return;
    }
    mostrarToast('success', data.message || 'Estado de la cita actualizado.');
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al actualizar el estado de la cita:', error);
    mostrarToast('error', 'Error de conexión al actualizar el estado de la cita.');
  });
}

function renderizarGraficoVentas(tendencia) {
  var contenedor = document.getElementById('graficoVentas');
  if (!contenedor) return;
  var periodoSelect = document.getElementById('filtroPeriodoVentas');
  var periodo = periodoSelect ? Number(periodoSelect.value) : 7;
  var puntos = Array.isArray(tendencia) ? tendencia.slice().reverse().map(function(punto) {
    var fecha = String(punto.date || '');
    var fechaPartes = fecha.split('-');
    var fechaUtc = fechaPartes.length === 3
      ? new Date(Date.UTC(Number(fechaPartes[0]), Number(fechaPartes[1]) - 1, Number(fechaPartes[2])))
      : null;
    return {
      date: fecha,
      label: fechaUtc && !Number.isNaN(fechaUtc.getTime())
        ? new Intl.DateTimeFormat('es-CO', {
          day: '2-digit',
          month: 'short',
          timeZone: 'UTC'
        }).format(fechaUtc).replace(/\./g, '')
        : String(punto.label || ''),
      value: Math.max(0, Number(punto.value) || 0)
    };
  }) : [];

  contenedor.replaceChildren();
  if (!puntos.length) {
    var vacio = document.createElement('p');
    vacio.className = 'grafico-vacio';
    vacio.textContent = 'No hay ventas para mostrar en los últimos ' + periodo + ' días.';
    contenedor.appendChild(vacio);
    return;
  }

  var valorMaximo = Math.max.apply(null, puntos.map(function(punto) {
    return punto.value;
  }));
  var paso = 1;
  if (valorMaximo > 0) {
    var pasoBase = valorMaximo / 4;
    var magnitud = Math.pow(10, Math.floor(Math.log(pasoBase) / Math.LN10));
    var normalizado = pasoBase / magnitud;
    paso = (normalizado <= 1 ? 1 : normalizado <= 2 ? 2 : normalizado <= 5 ? 5 : 10) * magnitud;
  }
  var maximoEje = valorMaximo > 0 ? paso * 4 : 4;
  var formatoCompacto = new Intl.NumberFormat('es-CO', {
    notation: 'compact',
    maximumFractionDigits: 1
  });
  var formatoMoneda = new Intl.NumberFormat('es-CO', {
    maximumFractionDigits: 0
  });
  var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 700 200');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute(
    'aria-label',
    'Barras de ventas diarias y línea de tendencia de los últimos ' + periodo + ' días',
  );

  var defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  function agregarGradiente(id, x1, y1, x2, y2, paradas) {
    var gradiente = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
    gradiente.setAttribute('id', id);
    gradiente.setAttribute('x1', x1);
    gradiente.setAttribute('y1', y1);
    gradiente.setAttribute('x2', x2);
    gradiente.setAttribute('y2', y2);
    paradas.forEach(function(parada) {
      var stop = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
      stop.setAttribute('offset', parada.offset);
      stop.setAttribute('stop-color', parada.color);
      stop.setAttribute('stop-opacity', parada.opacity);
      gradiente.appendChild(stop);
    });
    defs.appendChild(gradiente);
  }
  agregarGradiente('ventasAreaGradient', '0', '0', '0', '1', [
    { offset: '0%', color: '#22d3ee', opacity: '.28' },
    { offset: '100%', color: '#2563eb', opacity: '.01' }
  ]);
  agregarGradiente('ventasBarGradient', '0', '0', '0', '1', [
    { offset: '0%', color: '#3b82f6', opacity: '.62' },
    { offset: '100%', color: '#22d3ee', opacity: '.22' }
  ]);
  agregarGradiente('ventasLineGradient', '0', '0', '1', '0', [
    { offset: '0%', color: '#22d3ee', opacity: '1' },
    { offset: '55%', color: '#3b82f6', opacity: '1' },
    { offset: '100%', color: '#a78bfa', opacity: '1' }
  ]);
  svg.appendChild(defs);

  function agregarSvg(nombre, atributos, texto) {
    var elemento = document.createElementNS('http://www.w3.org/2000/svg', nombre);
    Object.keys(atributos).forEach(function(atributo) {
      elemento.setAttribute(atributo, atributos[atributo]);
    });
    if (texto !== undefined) elemento.textContent = texto;
    svg.appendChild(elemento);
    return elemento;
  }

  var izquierda = 62;
  var derecha = 694;
  var arriba = 14;
  var abajo = 156;
  var ancho = derecha - izquierda;
  var alto = abajo - arriba;

  for (var tick = 0; tick <= 4; tick++) {
    var valorTick = maximoEje * (4 - tick) / 4;
    var posicionY = arriba + alto * tick / 4;
    agregarSvg('line', {
      x1: izquierda,
      y1: posicionY,
      x2: derecha,
      y2: posicionY,
      class: 'grafico-linea-guia'
    });
    agregarSvg('text', {
      x: izquierda - 8,
      y: posicionY + 4,
      class: 'grafico-etiqueta-eje',
      'text-anchor': 'end'
    }, '$' + formatoCompacto.format(valorTick));
  }

  var coordenadas = puntos.map(function(punto, indice) {
    var x = izquierda + (puntos.length === 1 ? ancho / 2 : ancho * indice / (puntos.length - 1));
    var y = abajo - punto.value / maximoEje * alto;
    return { x: x, y: y, punto: punto };
  });
  var trayectoria = 'M' + coordenadas[0].x + ' ' + coordenadas[0].y;
  for (var segmento = 0; segmento < coordenadas.length - 1; segmento++) {
    var actual = coordenadas[segmento];
    var siguiente = coordenadas[segmento + 1];
    var anterior = coordenadas[Math.max(0, segmento - 1)];
    var posterior = coordenadas[Math.min(coordenadas.length - 1, segmento + 2)];
    var control1X = actual.x + (siguiente.x - anterior.x) / 6;
    var control1Y = actual.y + (siguiente.y - anterior.y) / 6;
    var control2X = siguiente.x - (posterior.x - actual.x) / 6;
    var control2Y = siguiente.y - (posterior.y - actual.y) / 6;
    trayectoria += ' C' + control1X + ' ' + control1Y +
      ' ' + control2X + ' ' + control2Y +
      ' ' + siguiente.x + ' ' + siguiente.y;
  }

  var area = trayectoria + ' L' + coordenadas[coordenadas.length - 1].x + ' ' + abajo +
    ' L' + coordenadas[0].x + ' ' + abajo + ' Z';
  agregarSvg('path', { d: area, class: 'grafico-area-ventas' });
  var separacionBarras = coordenadas.length > 1
    ? ancho / (coordenadas.length - 1)
    : ancho;
  var anchoBarra = Math.max(5, Math.min(28, separacionBarras * 0.48));
  coordenadas.forEach(function(coordenada) {
    agregarSvg('rect', {
      x: coordenada.x - anchoBarra / 2,
      y: coordenada.y,
      width: anchoBarra,
      height: Math.max(0, abajo - coordenada.y),
      rx: Math.min(5, anchoBarra / 2),
      class: 'grafico-barra-ventas',
      'aria-hidden': 'true'
    });
  });
  var lineaVentas = agregarSvg('path', {
    d: trayectoria,
    class: 'grafico-linea-ventas',
    'vector-effect': 'non-scaling-stroke'
  });
  var guiaActiva = agregarSvg('line', {
    x1: 0,
    y1: arriba,
    x2: 0,
    y2: abajo,
    class: 'grafico-guia-activa',
    'vector-effect': 'non-scaling-stroke'
  });
  guiaActiva.style.display = 'none';

  var tooltip = document.createElement('div');
  tooltip.className = 'grafico-tooltip';
  tooltip.id = 'graficoTooltipVentas';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  contenedor.appendChild(svg);
  contenedor.appendChild(tooltip);

  function mostrarDetallePunto(coordenada) {
    guiaActiva.setAttribute('x1', coordenada.x);
    guiaActiva.setAttribute('x2', coordenada.x);
    guiaActiva.style.display = '';
    tooltip.textContent = coordenada.punto.label + ' · $ ' +
      formatoMoneda.format(coordenada.punto.value);
    tooltip.hidden = false;
    var posicionX = coordenada.x / 700 * contenedor.clientWidth;
    var posicionY = coordenada.y / 200 * contenedor.clientHeight;
    tooltip.style.left = Math.max(58, Math.min(posicionX, contenedor.clientWidth - 58)) + 'px';
    tooltip.style.top = Math.max(12, posicionY) + 'px';
    tooltip.style.transform = coordenada.y < 55
      ? 'translate(-50%, 10px)'
      : 'translate(-50%, calc(-100% - 10px))';
  }

  function ocultarDetallePunto() {
    guiaActiva.style.display = 'none';
    tooltip.hidden = true;
  }

  coordenadas.forEach(function(coordenada) {
    var grupo = agregarSvg('g', { class: 'grafico-punto-grupo' });
    grupo.setAttribute('tabindex', '0');
    grupo.setAttribute('role', 'img');
    grupo.setAttribute('aria-describedby', tooltip.id);
    grupo.setAttribute(
      'aria-label',
      coordenada.punto.label + ': $ ' + formatoMoneda.format(coordenada.punto.value),
    );
    grupo.addEventListener('mouseenter', function() {
      mostrarDetallePunto(coordenada);
    });
    grupo.addEventListener('mouseleave', ocultarDetallePunto);
    grupo.addEventListener('focus', function() {
      mostrarDetallePunto(coordenada);
    });
    grupo.addEventListener('blur', ocultarDetallePunto);
    var circulo = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circulo.setAttribute('cx', coordenada.x);
    circulo.setAttribute('cy', coordenada.y);
    circulo.setAttribute('r', 5);
    circulo.setAttribute('class', 'grafico-punto-venta');
    grupo.appendChild(circulo);
    var titulo = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    titulo.textContent = coordenada.punto.date + ': $ ' + formatoMoneda.format(coordenada.punto.value);
    grupo.appendChild(titulo);
  });
  var cantidadEtiquetas = window.innerWidth <= 480 ? 4 : 7;
  var frecuenciaEtiquetas = Math.max(1, Math.ceil(coordenadas.length / cantidadEtiquetas));
  coordenadas.forEach(function(coordenada, indice) {
    if (indice % frecuenciaEtiquetas !== 0 && indice !== coordenadas.length - 1) return;
    var ancla = coordenadas.length === 1
      ? 'middle'
      : indice === 0
        ? 'start'
        : indice === coordenadas.length - 1
          ? 'end'
          : 'middle';
    agregarSvg('text', {
      x: coordenada.x,
      y: 184,
      class: 'grafico-etiqueta-dia',
      'text-anchor': ancla
    }, coordenada.punto.label);
  });

}

function renderizarReportesAdmin(reporte) {
  var etiquetaPeriodo = {
    weekly: 'Semanal',
    fortnightly: 'Quincenal',
    annual: 'Anual (año actual)'
  }[reporte.period] || 'Ventas';
  var ventasPeriodo = Math.max(0, Number(reporte.total) || 0);
  var elementos = {
    reporteVentasPeriodo: '$ ' + ventasPeriodo.toLocaleString('es-CO'),
    reportePedidosPeriodo: String(Number(reporte.orderCount) || 0),
    reportePromedioPedido: '$ ' + (
      Number(reporte.averageOrder) || 0
    ).toLocaleString('es-CO'),
  };
  Object.keys(elementos).forEach(function(id) {
    var elemento = document.getElementById(id);
    if (elemento) elemento.textContent = elementos[id];
  });

  var fechaInicio = new Date(String(reporte.startDate) + 'T00:00:00Z');
  var fechaFin = new Date(String(reporte.endDate) + 'T00:00:00Z');
  var ventasPorPeriodo = new Map((reporte.salesByPeriod || []).map(function(fila) {
    return [String(fila.period), fila];
  }));
  var periodRows = [];
  if (!Number.isNaN(fechaInicio.getTime()) && !Number.isNaN(fechaFin.getTime())) {
    if (reporte.period === 'annual') {
      var mesActual = new Date(Date.UTC(
        fechaInicio.getUTCFullYear(),
        fechaInicio.getUTCMonth(),
        1,
      ));
      while (mesActual <= fechaFin) {
        var claveMes = mesActual.toISOString().slice(0, 7);
        var datoMes = ventasPorPeriodo.get(claveMes) || {};
        periodRows.push({
          label: new Intl.DateTimeFormat('es-CO', {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC'
          }).format(mesActual),
          total: Number(datoMes.total) || 0,
          orderCount: Number(datoMes.orderCount) || 0
        });
        mesActual.setUTCMonth(mesActual.getUTCMonth() + 1);
      }
    } else {
      var diaActual = new Date(fechaInicio);
      while (diaActual <= fechaFin) {
        var claveDia = diaActual.toISOString().slice(0, 10);
        var datoDia = ventasPorPeriodo.get(claveDia) || {};
        periodRows.push({
          label: claveDia,
          total: Number(datoDia.total) || 0,
          orderCount: Number(datoDia.orderCount) || 0
        });
        diaActual.setUTCDate(diaActual.getUTCDate() + 1);
      }
    }
  }
  reporte.periodRows = periodRows;
  var periodoFechas = document.getElementById('reportePeriodoFechas');
  if (periodoFechas) {
    periodoFechas.textContent = 'Reporte ' + etiquetaPeriodo.toLowerCase() +
      ' · ' + reporte.startDate + ' al ' + reporte.endDate;
  }

  var encabezadoFecha = document.getElementById('encabezadoFechaReporte');
  if (encabezadoFecha) encabezadoFecha.textContent =
    reporte.period === 'annual' ? 'Mes' : 'Fecha';

  var tbodyVentas = document.getElementById('tablaReporteVentasBody');
  if (tbodyVentas) {
    tbodyVentas.innerHTML = periodRows.length
      ? periodRows.map(function(fila) {
        return '<tr><td>' + escaparHtmlAdmin(fila.label) + '</td><td>$ ' +
          fila.total.toLocaleString('es-CO') + '</td></tr>';
      }).join('')
      : '<tr><td colspan="2" class="texto-vacio">No hay datos para el periodo seleccionado.</td></tr>';
  }

  var tbodyProductos = document.getElementById('tablaReporteProductosBody');
  var productos = Array.isArray(reporte.topProducts) ? reporte.topProducts : [];
  if (tbodyProductos) {
    tbodyProductos.innerHTML = productos.length
      ? productos.map(function(producto) {
        return '<tr><td>' + escaparHtmlAdmin(producto.name) + '</td><td>' +
          Number(producto.quantity || 0).toLocaleString('es-CO') + '</td><td>$ ' +
          Number(producto.total || 0).toLocaleString('es-CO') + '</td></tr>';
      }).join('')
      : '<tr><td colspan="3" class="texto-vacio">Aún no hay productos vendidos.</td></tr>';
  }
}

// Carga de datos: actualización de las secciones.
var detalleVentaRequestId = 0;
var detalleVentaActual = null;
var resumenFinancieroActual = null;

function mostrarDetallesFinancieros(evento) {
  if (evento) evento.preventDefault();

  var dialogo = document.getElementById('modalDetalleFinanciero');
  var contenido = document.getElementById('modalDetalleFinancieroContenido');
  var periodo = document.getElementById('modalDetalleFinancieroPeriodo');
  var resumen = resumenFinancieroActual;
  if (!dialogo || !contenido || !resumen) {
    mostrarToast('error', 'No se pudieron cargar los detalles financieros.');
    return;
  }

  var partesMes = String(resumen.month || '').split('-');
  var fechaMes = partesMes.length === 2
    ? new Date(Number(partesMes[0]), Number(partesMes[1]) - 1, 1)
    : new Date();
  var nombreMes = fechaMes.toLocaleDateString('es-CO', {
    month: 'long',
    year: 'numeric'
  });
  if (periodo) periodo.textContent = 'Periodo: ' + nombreMes;

  var detalles = document.createElement('dl');
  detalles.className = 'lista-detalle-servicio';
  agregarDatoLecturaDetalleAdmin(
    detalles,
    'Ingresos por ventas pagadas',
    '$ ' + Number(resumen.income || 0).toLocaleString('es-CO') +
      ' · ' + Number(resumen.salesCount || 0) + ' ventas'
  );
  agregarDatoLecturaDetalleAdmin(
    detalles,
    'Compras de inventario pagadas',
    '$ ' + Number(resumen.expenses || 0).toLocaleString('es-CO') +
      ' · ' + Number(resumen.purchasesCount || 0) + ' compras'
  );
  agregarDatoLecturaDetalleAdmin(
    detalles,
    'Resultado estimado',
    '$ ' + Number(resumen.result || 0).toLocaleString('es-CO')
  );
  agregarDatoLecturaDetalleAdmin(
    detalles,
    'Margen estimado',
    Number(resumen.marginPercent || 0).toLocaleString('es-CO', {
      maximumFractionDigits: 1
    }) + '%'
  );

  var nota = document.createElement('p');
  nota.className = 'detalle-financiero-nota';
  nota.textContent =
    'El resultado resta las compras de inventario pagadas durante el mes a las ventas pagadas del mismo periodo. Es una estimación de flujo: no incluye otros gastos ni el costo de productos comprados en meses anteriores.';
  contenido.replaceChildren(detalles, nota);
  if (!dialogo.open) dialogo.showModal();
}

var modalDetalleFinanciero = document.getElementById('modalDetalleFinanciero');
document.getElementById('btnCerrarDetalleFinanciero')?.addEventListener('click', function() {
  modalDetalleFinanciero?.close();
});
document.getElementById('btnCerrarDetalleFinancieroPie')?.addEventListener('click', function() {
  modalDetalleFinanciero?.close();
});
modalDetalleFinanciero?.addEventListener('click', function(evento) {
  if (evento.target === modalDetalleFinanciero) modalDetalleFinanciero.close();
});

function mostrarDetalleVenta(id, iniciarEdicion) {
  var saleId = Number(id);
  var dialogo = document.getElementById('modalDetalleVenta');
  var titulo = document.getElementById('modalDetalleVentaTitulo');
  var contenido = document.getElementById('modalDetalleVentaContenido');
  var botonEditar = document.getElementById('btnEditarDetalleVenta');
  if (!Number.isSafeInteger(saleId) || saleId <= 0 || !dialogo || !titulo || !contenido) {
    mostrarToast('error', 'No se pudo abrir el detalle de la venta.');
    return;
  }

  var requestId = ++detalleVentaRequestId;
  detalleVentaActual = null;
  if (botonEditar) botonEditar.hidden = true;
  titulo.textContent = (iniciarEdicion ? 'Editar datos de venta #' : 'Detalle de venta #') + saleId;
  contenido.textContent = 'Cargando detalle de la venta...';
  contenido.setAttribute('aria-busy', 'true');
  if (!dialogo.open) dialogo.showModal();

  fetch(API_BASE + '/api/admin/ventas/' + encodeURIComponent(saleId), {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
  .then(async function(response) {
    var data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error('El servidor devolvió información inválida para esta venta.');
    }
    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'No se pudo cargar el detalle de la venta.');
    }
    return data;
  })
  .then(function(data) {
    if (requestId !== detalleVentaRequestId || !dialogo.open) return;

    var sale = data.sale;
    var items = Array.isArray(data.items) ? data.items : [];
    var details = document.createElement('dl');
    details.className = 'lista-detalle-servicio detalle-venta-datos';

    var saleTypes = {
      DOMICILIO: 'Domicilio',
      SUCURSAL: 'Venta en tienda'
    };
    var paymentMethods = {
      EFECTIVO: 'Efectivo',
      TARJETA: 'Tarjeta',
      TRANSFERENCIA: 'Transferencia'
    };
    var statuses = {
      PAGADA: 'Pagada',
      ANULADA: 'Anulada'
    };
    agregarDatoLecturaDetalleAdmin(details, 'Venta', '#' + sale.id);
    agregarDatoLecturaDetalleAdmin(details, 'Referencia de pago', sale.reference);
    agregarDatoLecturaDetalleAdmin(details, 'Cliente', sale.clientName);
    agregarDatoLecturaDetalleAdmin(details, 'Correo', sale.clientEmail);
    agregarDatoLecturaDetalleAdmin(details, 'Teléfono', sale.phone);
    agregarDatoLecturaDetalleAdmin(details, 'Fecha', sale.date);
    agregarDatoLecturaDetalleAdmin(details, 'Estado', statuses[sale.status] || sale.status);
    agregarDatoLecturaDetalleAdmin(
      details,
      'Método de pago',
      paymentMethods[sale.paymentMethod] || sale.paymentMethod,
    );
    agregarDatoLecturaDetalleAdmin(
      details,
      'Tipo de venta',
      saleTypes[sale.saleType] || sale.saleType,
    );

    if (sale.saleType === 'DOMICILIO') {
      agregarDatoLecturaDetalleAdmin(details, 'Ciudad de entrega', sale.city);
      agregarDatoLecturaDetalleAdmin(details, 'Dirección de entrega', sale.address);
      agregarDatoLecturaDetalleAdmin(details, 'Número de guía', sale.trackingNumber);
    }
    if (sale.receipt) {
      agregarDatoLecturaDetalleAdmin(details, 'Comprobante', sale.receipt);
    }

    var productsTitle = document.createElement('h3');
    productsTitle.className = 'detalle-venta-seccion-titulo';
    productsTitle.textContent = 'Productos de la venta';

    var tableWrapper = document.createElement('div');
    tableWrapper.className = 'tabla-responsive';
    var table = document.createElement('table');
    table.className = 'tabla-panel';
    table.innerHTML =
      '<thead><tr><th>Producto</th><th>Cantidad</th><th>Precio unitario</th><th>Subtotal</th></tr></thead>' +
      '<tbody></tbody>';
    var tableBody = table.querySelector('tbody');
    if (items.length) {
      items.forEach(function(item) {
        var row = document.createElement('tr');
        [
          item.productName || 'Producto',
          Number(item.quantity || 0).toLocaleString('es-CO'),
          '$ ' + Number(item.unitPrice || 0).toLocaleString('es-CO'),
          '$ ' + Number(item.subtotal || 0).toLocaleString('es-CO')
        ].forEach(function(value) {
          var cell = document.createElement('td');
          cell.textContent = String(value);
          row.appendChild(cell);
        });
        tableBody.appendChild(row);
      });
    } else {
      var emptyRow = document.createElement('tr');
      var emptyCell = document.createElement('td');
      emptyCell.colSpan = 4;
      emptyCell.className = 'texto-vacio';
      emptyCell.textContent = 'Esta venta no tiene productos asociados.';
      emptyRow.appendChild(emptyCell);
      tableBody.appendChild(emptyRow);
    }
    tableWrapper.appendChild(table);

    var total = document.createElement('p');
    total.className = 'detalle-venta-total';
    total.textContent =
      'Total de la venta: $ ' + Number(sale.total || 0).toLocaleString('es-CO');

    detalleVentaActual = {
      sale: sale,
      elements: [details, productsTitle, tableWrapper, total]
    };
    if (iniciarEdicion) {
      mostrarFormularioEdicionVenta();
    } else {
      contenido.replaceChildren.apply(contenido, detalleVentaActual.elements);
      if (botonEditar) botonEditar.hidden = false;
    }
    contenido.setAttribute('aria-busy', 'false');
  })
  .catch(function(error) {
    if (requestId !== detalleVentaRequestId || !dialogo.open) return;
    console.error('Error al cargar el detalle de la venta:', error);
    contenido.textContent = error.message || 'No se pudo cargar el detalle de la venta.';
    contenido.setAttribute('aria-busy', 'false');
    mostrarToast('error', contenido.textContent);
  });
}

function mostrarFormularioEdicionVenta() {
  if (!detalleVentaActual) return;

  var sale = detalleVentaActual.sale;
  var contenido = document.getElementById('modalDetalleVentaContenido');
  var botonEditar = document.getElementById('btnEditarDetalleVenta');
  if (!contenido) return;
  if (botonEditar) botonEditar.hidden = true;

  var formulario = document.createElement('form');
  formulario.id = 'formEditarVenta';
  formulario.className = 'form-edicion-detalle';

  var campos = [
    { name: 'firstName', label: 'Nombre(s) del cliente (actualiza su cuenta)', type: 'text', maxLength: 30, value: sale.clientFirstName, required: true },
    { name: 'lastName', label: 'Apellidos del cliente', type: 'text', maxLength: 30, value: sale.clientLastName, required: true },
    { name: 'date', label: 'Fecha de venta', type: 'datetime-local', value: String(sale.date || '').replace(' ', 'T'), required: true },
    { name: 'status', label: 'Estado', type: 'select', value: sale.status, options: [
      { value: 'PAGADA', label: 'Pagada' },
      { value: 'ANULADA', label: 'Anulada' }
    ] },
    { name: 'total', label: 'Total de la venta', type: 'number', value: Number(sale.total || 0), min: '0', max: '99999999.999999', step: '0.01', required: true },
    { name: 'phone', label: 'Teléfono de contacto', type: 'text', maxLength: 20, value: sale.phone }
  ];
  if (sale.saleType === 'DOMICILIO') {
    campos.push(
      { name: 'city', label: 'Ciudad de entrega', type: 'text', maxLength: 100, value: sale.city },
      { name: 'address', label: 'Dirección de entrega', type: 'text', maxLength: 180, value: sale.address },
      { name: 'trackingNumber', label: 'Número de guía', type: 'text', maxLength: 30, value: sale.trackingNumber }
    );
  }

  campos.forEach(function(campo) {
    var contenedor = document.createElement('label');
    contenedor.className = 'campo-edicion-detalle';
    contenedor.textContent = campo.label;
    var control = campo.type === 'select'
      ? document.createElement('select')
      : document.createElement('input');
    control.name = campo.name;
    if (campo.type === 'select') {
      campo.options.forEach(function(optionData) {
        var option = document.createElement('option');
        option.value = optionData.value;
        option.textContent = optionData.label;
        control.appendChild(option);
      });
    } else {
      control.type = campo.type;
      if (campo.maxLength) control.maxLength = campo.maxLength;
      if (campo.min !== undefined) control.min = campo.min;
      if (campo.max !== undefined) control.max = campo.max;
      if (campo.step !== undefined) control.step = campo.step;
    }
    control.value = campo.value === undefined ? '' : campo.value;
    control.required = Boolean(campo.required);
    contenedor.appendChild(control);
    formulario.appendChild(contenedor);
  });

  var acciones = document.createElement('div');
  acciones.className = 'acciones-edicion-venta';
  var cancelar = document.createElement('button');
  cancelar.type = 'button';
  cancelar.className = 'btn-cancelar';
  cancelar.textContent = 'Cancelar';
  cancelar.addEventListener('click', cancelarEdicionVenta);
  var guardar = document.createElement('button');
  guardar.type = 'submit';
  guardar.className = 'boton-amarillo';
  guardar.textContent = 'Guardar cambios';
  acciones.append(cancelar, guardar);
  formulario.appendChild(acciones);
  formulario.addEventListener('submit', guardarEdicionVentaAdmin);

  contenido.replaceChildren(formulario);
}

function cancelarEdicionVenta() {
  var contenido = document.getElementById('modalDetalleVentaContenido');
  var botonEditar = document.getElementById('btnEditarDetalleVenta');
  if (!contenido || !detalleVentaActual) return;
  contenido.replaceChildren.apply(contenido, detalleVentaActual.elements);
  if (botonEditar) botonEditar.hidden = false;
}

async function guardarEdicionVentaAdmin(evento) {
  evento.preventDefault();
  if (!detalleVentaActual) return;

  var formulario = evento.currentTarget;
  var botonGuardar = formulario.querySelector('button[type="submit"]');
  var saleId = detalleVentaActual.sale.id;
  var body = {
    firstName: formulario.elements.firstName.value,
    lastName: formulario.elements.lastName.value,
    date: formulario.elements.date.value,
    status: formulario.elements.status.value,
    total: Number(formulario.elements.total.value),
    phone: formulario.elements.phone.value,
    city: formulario.elements.city ? formulario.elements.city.value : '',
    address: formulario.elements.address ? formulario.elements.address.value : '',
    trackingNumber: formulario.elements.trackingNumber
      ? formulario.elements.trackingNumber.value
      : ''
  };
  if (botonGuardar) botonGuardar.disabled = true;

  try {
    var response = await fetch(API_BASE + '/api/admin/ventas/' + encodeURIComponent(saleId), {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    var data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error('El servidor devolvió una respuesta inválida al guardar la venta.');
    }
    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'No se pudieron guardar los cambios de la venta.');
    }

    modalDetalleVenta?.close();
    mostrarToast('success', data.message || 'Datos de la venta actualizados.');
    cargarDashboard();
  } catch (error) {
    console.error('Error al editar la venta:', error);
    mostrarToast('error', error.message || 'No se pudieron guardar los cambios.');
    if (botonGuardar) botonGuardar.disabled = false;
  }
}

var modalDetalleVenta = document.getElementById('modalDetalleVenta');
document.getElementById('btnCerrarDetalleVenta')?.addEventListener('click', function() {
  modalDetalleVenta?.close();
});
document.getElementById('btnCerrarDetalleVentaPie')?.addEventListener('click', function() {
  modalDetalleVenta?.close();
});
document.getElementById('btnEditarDetalleVenta')?.addEventListener('click', mostrarFormularioEdicionVenta);
modalDetalleVenta?.addEventListener('click', function(evento) {
  if (evento.target === modalDetalleVenta) modalDetalleVenta.close();
});
modalDetalleVenta?.addEventListener('close', function() {
  detalleVentaRequestId++;
  detalleVentaActual = null;
  var botonEditar = document.getElementById('btnEditarDetalleVenta');
  if (botonEditar) botonEditar.hidden = true;
});

var adminDeliveryState = {
  units: [],
  expandedDelivered: false,
};
var adminDeliverySerialState = null;
var ADMIN_DELIVERY_LIMIT = 10;

async function cargarConfirmacionPagosAdmin() {
  var tablero = document.getElementById('tableroConfirmacionPagos');
  if (!tablero) return;
  try {
    var response = await fetch(API_BASE + '/api/admin/delivery-units', {
      headers: { 'Authorization': 'Bearer ' + sessionToken },
    });
    var data = await response.json().catch(function() { return {}; });
    if (!response.ok || !data.ok) throw new Error(data.message || 'No se pudieron cargar los pedidos.');
    adminDeliveryState.units = Array.isArray(data.units) ? data.units : [];
    renderizarConfirmacionPagosAdmin();
  } catch (error) {
    console.error('Error cargando confirmación de pagos:', error);
    tablero.innerHTML = '<p class="taller-vacio">No se pudieron cargar los productos.</p>';
  }
}

function formatearFechaEntregaAdmin(value) {
  var date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-CO', { day: '2-digit', month: 'short' });
}

function matchesConfirmacionPago(unit, search) {
  if (!search) return true;
  return [
    unit.ticket,
    unit.supplierOrder,
    unit.client,
    unit.phone,
    unit.product,
    unit.serial,
  ].join(' ').toLocaleLowerCase('es').includes(search);
}

function createAdminDeliveryCard(unit) {
  var card = document.createElement('article');
  card.className = 'tarjeta-taller tarjeta-entrega';
  card.dataset.unitId = String(unit.id);

  var top = document.createElement('div');
  top.className = 'tarjeta-taller-superior';
  var ticket = document.createElement('span');
  ticket.className = 'ticket-taller';
  ticket.textContent = unit.ticket;
  if (unit.supplierOrder) {
    ticket.textContent = unit.ticket + ' · ' + unit.supplierOrder;
  }
  var type = document.createElement('span');
  type.className = 'tipo-taller';
  type.textContent = unit.deliveryType === 'DOMICILIO' ? 'Domicilio' : 'Mostrador';
  top.append(ticket, type);

  var product = document.createElement('strong');
  product.textContent = unit.product;

  var serial = document.createElement('p');
  serial.className = 'serial-entrega';
  if (unit.serial) {
    serial.textContent = 'S/N ' + unit.serial;
  } else {
    serial.textContent = unit.requiresSerial ? 'Serial pendiente' : 'No requiere serial';
    serial.classList.add('serial-entrega-vacio');
  }

  var bottom = document.createElement('div');
  bottom.className = 'tarjeta-taller-inferior';
  var client = document.createElement('small');
  client.textContent = unit.phone ? unit.client + ' · ' + unit.phone : unit.client;
  var date = document.createElement('span');
  var dateMap = {
    PENDIENTE: ['Pedido', 'soldAt'],
    PEDIDO: ['Pedido', 'orderedAt'],
    RECIBIDO: ['Llegó', 'receivedAt'],
    ENTREGADO: ['Entregado', 'deliveredAt'],
  };
  var dateInfo = dateMap[unit.status] || ['Vendido', 'soldAt'];
  date.textContent = dateInfo[0] + ' ' + formatearFechaEntregaAdmin(unit[dateInfo[1]] || unit.soldAt);
  bottom.append(client, date);

  card.append(top, product, serial, bottom);

  var flow = {
    PENDIENTE: { action: 'order', label: 'Marcar como pedido' },
    PEDIDO: { action: 'receive', label: 'Registrar llegada' },
    RECIBIDO: { action: 'deliver', label: 'Entregar al cliente' },
  }[unit.status];

  if (flow) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'boton-tabla boton-avanzar-taller';
    button.dataset.deliveryUnitAction = unit.id;
    button.dataset.deliveryAction = flow.action;
    button.textContent = flow.label + ' →';
    card.appendChild(button);
  }
  return card;
}

function renderizarConfirmacionPagosAdmin() {
  var tablero = document.getElementById('tableroConfirmacionPagos');
  var searchInput = document.getElementById('buscadorConfirmacionPagos');
  if (!tablero) return;
  var search = String(searchInput?.value || '').trim().toLocaleLowerCase('es');

  var scrollByStatus = {};
  tablero.querySelectorAll('.columna-taller').forEach(function(column) {
    scrollByStatus[column.dataset.status] =
      column.querySelector('.lista-taller')?.scrollTop || 0;
  });
  tablero.replaceChildren();

  var columns = [
    { status: 'PENDIENTE', title: 'Por pedir', description: 'Vendidos por encargo; falta pedirlos al proveedor', tone: 'naranja' },
    { status: 'PEDIDO', title: 'Pedido al proveedor', description: 'En camino a la tienda', tone: 'azul' },
    { status: 'RECIBIDO', title: 'Listo para entregar', description: 'En tienda, esperando al cliente', tone: 'verde' },
    { status: 'ENTREGADO', title: 'Entregado', description: 'Últimos 7 días; la garantía ya corre', tone: 'gris', limited: true },
  ];

  columns.forEach(function(column) {
    var columnUnits = adminDeliveryState.units.filter(function(unit) {
      return unit.status === column.status;
    });
    var units = columnUnits.filter(function(unit) {
      return matchesConfirmacionPago(unit, search);
    });
    var visibleUnits = column.limited && !search && !adminDeliveryState.expandedDelivered
      ? units.slice(0, ADMIN_DELIVERY_LIMIT)
      : units;

    var section = document.createElement('section');
    section.className = 'columna-taller columna-' + column.tone;
    section.dataset.status = column.status;

    var header = document.createElement('header');
    header.className = 'cabecera-columna-taller';
    header.innerHTML =
      '<h3><span class="punto-columna-taller"></span>' +
      escaparHtmlAdmin(column.title) +
      '<span class="contador-columna-taller">' +
      (search ? units.length + ' / ' + columnUnits.length : units.length) +
      '</span></h3><p>' + escaparHtmlAdmin(column.description) + '</p>';

    var list = document.createElement('div');
    list.className = 'lista-taller';
    if (!units.length) {
      var empty = document.createElement('p');
      empty.className = 'taller-vacio';
      empty.textContent = search && columnUnits.length ? 'Sin resultados' : 'Sin productos';
      list.appendChild(empty);
    }
    visibleUnits.forEach(function(unit) {
      list.appendChild(createAdminDeliveryCard(unit));
    });

    if (column.limited && !search && units.length > ADMIN_DELIVERY_LIMIT) {
      var toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'boton-ver-mas-taller';
      toggle.textContent = adminDeliveryState.expandedDelivered
        ? 'Ver menos'
        : 'Ver más (' + (units.length - ADMIN_DELIVERY_LIMIT) + ')';
      toggle.addEventListener('click', function() {
        adminDeliveryState.expandedDelivered = !adminDeliveryState.expandedDelivered;
        renderizarConfirmacionPagosAdmin();
      });
      list.appendChild(toggle);
    }

    section.append(header, list);
    tablero.appendChild(section);
    list.scrollTop = scrollByStatus[column.status] || 0;
  });
}

function openAdminDeliverySerial(unit, action) {
  adminDeliverySerialState = { unit: unit, action: action };
  var dialog = document.getElementById('modalSerialConfirmacionPago');
  var input = document.getElementById('serialConfirmacionPago');
  var error = document.getElementById('errorSerialConfirmacionPago');
  error.textContent = '';
  error.hidden = true;
  input.classList.remove('campo-invalido');
  input.removeAttribute('aria-invalid');
  document.getElementById('modalSerialConfirmacionPagoTitulo').textContent =
    action === 'receive' ? 'Registrar llegada del proveedor' : 'Entregar al cliente';
  document.getElementById('descripcionSerialConfirmacionPago').textContent =
    action === 'receive'
      ? 'Escanea el número de serie de la caja que llegó para ' + unit.ticket + ' (' + unit.client + ').'
      : unit.serial
        ? 'Escanea el serial de la caja para confirmar que es la unidad de ' + unit.client + '.'
        : 'Escanea el número de serie del producto que se lleva ' + unit.client + '.';
  input.value =
    action === 'deliver' && unit.serial ? unit.serial : '';
  document.getElementById('btnConfirmarSerialConfirmacionPago').textContent =
    action === 'receive' ? 'Registrar en tienda' : 'Entregar';
  if (!dialog.open) dialog.showModal();
  input.focus();
}

async function advanceAdminDeliveryUnit(unitId, button) {
  var unit = adminDeliveryState.units.find(function(item) {
    return Number(item.id) === unitId;
  });
  if (!unit) return;
  var flow = {
    PENDIENTE: 'order',
    PEDIDO: 'receive',
    RECIBIDO: 'deliver',
  }[unit.status];
  if (!flow) return;

  if ((flow === 'receive' && unit.requiresSerial) ||
      (flow === 'deliver' && (unit.requiresSerial || unit.serial))) {
    openAdminDeliverySerial(unit, flow);
    return;
  }

  if (button) {
    button.disabled = true;
    button.closest('.tarjeta-taller')?.classList.add('actualizando');
  }
  try {
    var response = await fetch(API_BASE + '/api/admin/delivery-units/' + unitId, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionToken,
      },
      body: JSON.stringify({ action: flow }),
    });
    var data = await response.json().catch(function() { return {}; });
    if (!response.ok || !data.ok) throw new Error(data.message || 'No se pudo actualizar la unidad.');
    mostrarToast('success', data.message);
    await cargarConfirmacionPagosAdmin();
  } catch (error) {
    mostrarToast('error', error.message || 'No se pudo actualizar la unidad.');
  } finally {
    if (button) {
      button.disabled = false;
      button.closest('.tarjeta-taller')?.classList.remove('actualizando');
    }
  }
}

function configurarConfirmacionPagosAdmin() {
  var tablero = document.getElementById('tableroConfirmacionPagos');
  var buscador = document.getElementById('buscadorConfirmacionPagos');
  if (!tablero || !buscador) return;
  buscador.addEventListener('input', renderizarConfirmacionPagosAdmin);
  tablero.addEventListener('click', function(evento) {
    var button = evento.target.closest('[data-delivery-unit-action]');
    if (button) {
      advanceAdminDeliveryUnit(Number(button.dataset.deliveryUnitAction), button);
    }
  });

  var dialog = document.getElementById('modalSerialConfirmacionPago');
  var form = document.getElementById('formSerialConfirmacionPago');
  var input = document.getElementById('serialConfirmacionPago');
  var errorMessage = document.getElementById('errorSerialConfirmacionPago');
  var mostrarError = function(mensaje) {
    errorMessage.textContent = mensaje;
    errorMessage.hidden = false;
    input.classList.add('campo-invalido');
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', errorMessage.id);
  };
  var limpiarError = function() {
    errorMessage.textContent = '';
    errorMessage.hidden = true;
    input.classList.remove('campo-invalido');
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };
  var cerrar = function() {
    adminDeliverySerialState = null;
    limpiarError();
    dialog.close();
  };
  document.getElementById('btnCerrarSerialConfirmacionPago')?.addEventListener('click', cerrar);
  document.getElementById('btnCancelarSerialConfirmacionPago')?.addEventListener('click', cerrar);
  dialog.addEventListener('click', function(evento) {
    if (evento.target === dialog) cerrar();
  });
  input.addEventListener('input', limpiarError);
  form.addEventListener('submit', async function(evento) {
    evento.preventDefault();
    if (!adminDeliverySerialState) return;
    var serial = String(input.value || '').trim();
    if (serial.length < 3) {
      mostrarError('Ingresa un número de serie de al menos 3 caracteres.');
      input.focus();
      return;
    }
    limpiarError();
    var boton = document.getElementById('btnConfirmarSerialConfirmacionPago');
    boton.disabled = true;
    try {
      var response = await fetch(
        API_BASE + '/api/admin/delivery-units/' + adminDeliverySerialState.unit.id,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + sessionToken,
          },
          body: JSON.stringify({
            action: adminDeliverySerialState.action,
            serial: serial,
          }),
        },
      );
      var data = await response.json().catch(function() { return {}; });
      if (!response.ok || !data.ok) throw new Error(data.message || 'No se pudo actualizar la unidad.');
      cerrar();
      mostrarToast('success', data.message);
      await cargarConfirmacionPagosAdmin();
    } catch (error) {
      mostrarError(error.message || 'No se pudo actualizar la unidad.');
    } finally {
      boton.disabled = false;
    }
  });
}

function cargarDashboard() {
  var periodSelect = document.getElementById('filtroPeriodoVentas');
  var selectedPeriod = periodSelect ? periodSelect.value : '7';
  var dashboardUrl = API_BASE + '/api/dashboard/admin?period=' + encodeURIComponent(selectedPeriod);

  fetch(dashboardUrl, {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { status: res.status, data: data };
    });
  })
  .then(function(response) {
    var data = response.data;
    if (response.status === 401) {
      localStorage.removeItem('sessionToken');
      sessionStorage.removeItem('sessionToken');
      sessionStorage.removeItem('wiiu_usuario_activo');
      window.location.replace('../Login.html');
      return;
    }
    if (!response.status || response.status >= 400 || !data.ok) {
      var errorMessage = data.message || 'No se pudo cargar el panel del administrador.';
      console.warn('Dashboard respondió con error:', response.status, errorMessage);
      mostrarToast('error', errorMessage);
      return;
    }

    cargarConfirmacionPagosAdmin();

    detallesOrdenServicio.clear();

    if (data.categories) categoriasDisponibles = data.categories;
    if (data.brands) marcasDisponibles = data.brands;
    if (data.clients) clientesDisponibles = data.clients;
    if (data.users) usuariosDisponibles = data.users;
    if (data.roles) rolesDisponibles = data.roles;
    if (data.technicians) tecnicosDisponibles = data.technicians;
    if (data.inventory) productosDisponibles = data.inventory;


    // Resumen: indicadores principales.
    var el;
    el = document.getElementById('homeVentasTotales');
    if (el) el.textContent = '$ ' + Number(data.summary.salesTotal || 0).toLocaleString('es-CO');

    el = document.getElementById('homePedidosTotales');
    if (el) el.textContent = data.summary.ordersCount || 0;

    el = document.getElementById('homeClientesNuevos');
    if (el) el.textContent = data.summary.clientsCount || 0;

    renderizarGraficoVentas(data.salesTrend);
    // Productos más vendidos: ranking de ventas.
    if (data.topProducts && data.topProducts.length > 0) {
      var contenedorTop = document.getElementById('contenedorTopProductos');
      if (contenedorTop) {
        contenedorTop.replaceChildren();
        for (var t = 0; t < Math.min(data.topProducts.length, 3); t++) {
          const p = data.topProducts[t];
          const nombreProducto = String(p.nombre || 'Producto');
          const itemProducto = document.createElement('div');
          itemProducto.className = 'item-producto-top';

          const puesto = document.createElement('span');
          puesto.className = 'puesto-numero';
          puesto.textContent = '#' + (t + 1);
          itemProducto.appendChild(puesto);

          const cajaImagen = document.createElement('div');
          cajaImagen.className = 'imagen-caja';
          let urlImagen = String(p.imagen_url || '').trim();
          if (urlImagen) {
            if (
              !/^(?:https?:)?\/\//i.test(urlImagen) &&
              !/^data:image\//i.test(urlImagen) &&
              urlImagen.charAt(0) !== '/'
            ) {
              urlImagen = '../../' + urlImagen.replace(/^(?:\.\.\/|\.\/)+/, '');
            }

            const imagenProducto = document.createElement('img');
            imagenProducto.src = urlImagen;
            imagenProducto.alt = 'Imagen de ' + nombreProducto;
            imagenProducto.onerror = function() {
              this.remove();
              cajaImagen.textContent = 'WiiU';
            };
            cajaImagen.appendChild(imagenProducto);
          } else {
            cajaImagen.textContent = 'WiiU';
          }
          itemProducto.appendChild(cajaImagen);

          const nombre = document.createElement('p');
          nombre.className = 'nombre-producto';
          nombre.textContent = nombreProducto;
          itemProducto.appendChild(nombre);

          const cantidad = document.createElement('small');
          cantidad.textContent = p.cantidad + ' unidades';
          itemProducto.appendChild(cantidad);

          const total = document.createElement('h4');
          total.textContent = '$ ' + Number(p.total).toLocaleString('es-CO');
          itemProducto.appendChild(total);

          contenedorTop.appendChild(itemProducto);
        }
      }
    }

    // Pedidos: registros recientes.
    var pedidosInicio = Array.isArray(data.orders) ? data.orders : [];
    var botonVerVentasHome = document.getElementById('pedidosVerVentasHome');
    if (botonVerVentasHome) botonVerVentasHome.hidden = pedidosInicio.length <= elementosPorPaginaAdmin;
    if (pedidosInicio.length) {
      poblarTabla('tablaPedidosBody', pedidosInicio, function(row) {
        var estadoClase = row.estado === 'PAGADA'
          ? 'etiqueta-verde'
          : row.estado === 'ANULADA'
            ? 'etiqueta-rojo'
            : 'etiqueta-naranja';
        var saleId = Number(row.id_venta);
        var botonAnular = row.estado === 'ANULADA'
          ? '<button class="boton-icono" type="button" disabled title="La venta ya está anulada" aria-label="Venta anulada"><i class="fi fi-rr-ban"></i></button>'
          : '<button class="boton-icono rojo" type="button" title="Anular venta" aria-label="Anular venta #' +
            escaparHtmlAdmin(row.id_venta) + '" onclick="anularVentaAdmin(' + saleId +
            ')"><i class="fi fi-rr-ban"></i></button>';
        return '<td><strong>#' + escaparHtmlAdmin(row.orderNumber || row.id_venta) + '</strong></td><td>' + escaparHtmlAdmin(row.nombre + ' ' + row.apellido) + '<small>Cliente #' + escaparHtmlAdmin(row.clientId) + '</small></td><td>' + escaparHtmlAdmin(row.date) + '</td><td><span class="' + estadoClase + '">' + escaparHtmlAdmin(row.estado) + '</span></td><td>$ ' + Number(row.total).toLocaleString('es-CO') + '</td><td>' + botonAnular + '</td>';
      });
    } else {
      document.getElementById('tablaPedidosBody').innerHTML =
        '<tr><td colspan="6" class="texto-vacio">No hay pedidos registrados en la base de datos</td></tr>';
    }

    var ventas = pedidosInicio;
    var ventasIngresos = document.getElementById('ventasIngresos');
    if (ventasIngresos) {
      ventasIngresos.textContent =
        '$ ' + Number(data.summary.salesTotal || 0).toLocaleString('es-CO');
    }
    var ventasPagadas = document.getElementById('ventasPagadas');
    if (ventasPagadas) {
      ventasPagadas.textContent = String(data.summary.ordersCount || 0);
    }
    var ventasRegistradas = document.getElementById('ventasRegistradas');
    if (ventasRegistradas) {
      ventasRegistradas.textContent = String(ventas.length);
    }
    if (ventas.length) {
      poblarTabla('tablaVentasBody', ventas, function(row) {
        var estado = String(row.estado || '');
        var saleId = Number(row.id_venta);
        var estadoClase = estado === 'PAGADA'
          ? 'etiqueta-verde'
          : estado === 'ANULADA'
            ? 'etiqueta-rojo'
            : 'etiqueta-naranja';
        var cliente = [row.nombre, row.apellido].filter(Boolean).join(' ');
        var botonAnular = estado === 'ANULADA'
          ? '<button type="button" class="boton-icono rojo" disabled title="La venta ya está anulada" aria-label="Venta anulada"><i class="fi fi-rr-ban"></i></button>'
          : '<button type="button" class="boton-icono rojo" title="Anular venta" aria-label="Anular venta #' +
            escaparHtmlAdmin(row.id_venta) + '" onclick="anularVentaAdmin(' + saleId +
            ')"><i class="fi fi-rr-ban"></i></button>';
        return '<td><strong>Venta #' + escaparHtmlAdmin(row.id_venta) + '</strong></td>' +
          '<td>' + escaparHtmlAdmin(cliente) + '</td>' +
          '<td>' + escaparHtmlAdmin(row.date) + '</td>' +
          '<td><span class="' + estadoClase + '">' + escaparHtmlAdmin(estado) + '</span></td>' +
          '<td>$ ' + Number(row.total || 0).toLocaleString('es-CO') + '</td>' +
          '<td><div class="acciones-venta">' +
          '<button type="button" class="btn-mas-informacion" aria-label="Ver detalle de venta #' +
          escaparHtmlAdmin(row.id_venta) + '" title="Ver detalle" onclick="mostrarDetalleVenta(' +
          saleId + ')"><i class="fi fi-rr-eye" aria-hidden="true"></i></button>' +
          '<button type="button" class="boton-icono editar" title="Editar datos de venta" aria-label="Editar datos de venta #' +
          escaparHtmlAdmin(row.id_venta) + '" onclick="mostrarDetalleVenta(' + saleId +
          ', true)"><i class="fi fi-rr-edit"></i></button>' + botonAnular +
          '</div></td>';
      });
    } else {
      document.getElementById('tablaVentasBody').innerHTML =
        '<tr><td colspan="6" class="texto-vacio">No hay ventas registradas en la tienda.</td></tr>';
    }
    inventarioNotificaciones = (data.inventory || []).filter(function(producto) {
      return producto.status === 'ACTIVO';
    });
    if (notificacionesInicializadas) {
      actualizarNotificaciones(
        ventasNotificaciones,
        inventarioNotificaciones,
        citasNotificaciones,
      );
    }

    // Inventario: productos y existencias.
    if (data.inventory) {
      poblarTabla('tablaInventarioBody', data.inventory, function(row) {
        var stockTexto = row.stock + ' uds';
        var stockActual = Number(row.stock);
        var stockMinimo = Number(row.minStock || 3);
        var productoActivo = row.status === 'ACTIVO';
        var estadoClase = !productoActivo || stockActual <= 0
          ? 'etiqueta-rojo'
          : stockActual <= stockMinimo
            ? 'etiqueta-naranja'
            : 'etiqueta-verde';
        var estadoTexto = !productoActivo
          ? 'Suspendido'
          : stockActual <= 0
            ? 'Agotado'
            : stockActual <= stockMinimo
              ? 'Stock bajo'
              : 'Disponible';
        var productId = Number(row.id);
        var nextStatus = productoActivo ? 'INACTIVO' : 'ACTIVO';
        var actionLabel = productoActivo ? 'Suspender' : 'Reactivar';
        var actionIcon = productoActivo ? 'fi-rr-ban' : 'fi-rr-refresh';
        var imageUrl = String(row.imageUrl || '').trim();
        var imagePreview = imageUrl
          ? '<img class="miniatura-producto-inventario" src="' + escaparHtmlAdmin(imageUrl) + '" alt="" loading="lazy" decoding="async" onerror="this.hidden=true">'
          : '<span class="miniatura-producto-inventario miniatura-sin-imagen" aria-hidden="true">—</span>';
        var editButton = productoActivo
          ? '<button class="boton-icono editar" type="button" title="Editar" aria-label="Editar ' + escaparHtmlAdmin(row.name) + '" onclick="abrirModal(\'inventario\', ' + productId + ')"><i class="fi fi-rr-edit"></i></button>'
          : '';
        return '<td><div class="producto-inventario-fila">' + imagePreview + '<strong>' + escaparHtmlAdmin(row.name) + '</strong></div></td><td>' + escaparHtmlAdmin(row.sku) + '</td><td>' + escaparHtmlAdmin(row.category) + '</td><td>$ ' + Number(row.price).toLocaleString('es-CO') + '</td><td>' + stockTexto + '</td><td>' + escaparHtmlAdmin(row.warranty || '12 Meses') + '</td><td><span class="' + estadoClase + '">' + estadoTexto + '</span></td><td>' + editButton + '<button class="boton-icono ' + (productoActivo ? 'rojo' : 'reactivar') + '" type="button" title="' + actionLabel + ' producto" aria-label="' + actionLabel + ' ' + escaparHtmlAdmin(row.name) + '" onclick="cambiarEstadoProductoAdmin(' + productId + ', \'' + nextStatus + '\')"><i class="fi ' + actionIcon + '"></i></button></td>';
      });
      el = document.getElementById('invTotalProductos');
      if (el) el.textContent = data.inventory.length + ' items';

      el = document.getElementById('invValorStock');
      if (el) {
        var valorTotal = 0;
        for (var vi = 0; vi < data.inventory.length; vi++) {
          valorTotal += Number(data.inventory[vi].price) * Number(data.inventory[vi].stock);
        }
        el.textContent = '$ ' + valorTotal.toLocaleString('es-CO');
      }

      el = document.getElementById('invStockBajo');
      if (el) {
        var alertas = 0;
        for (var si = 0; si < data.inventory.length; si++) {
          if (
            data.inventory[si].status === 'ACTIVO' &&
            Number(data.inventory[si].stock) <= Number(data.inventory[si].minStock || 3)
          ) alertas++;
        }
        el.textContent = alertas + ' alertas';
      }
    }

    // Garantías: seguimiento de coberturas.
    if (data.warranties) {
      poblarTabla('tablaGarantiasBody', data.warranties, function(row) {
        var estadosSeguimiento = [
          ['RECIBIDA', 'Recibida'],
          ['EN_REVISION', 'En revisión'],
          ['APROBADA', 'Aprobada'],
          ['RECHAZADA', 'Rechazada'],
          ['CERRADA', 'Cerrada']
        ];
        var estadoActual = estadosSeguimiento.some(function(estado) {
          return estado[0] === row.workflowStatus;
        }) ? row.workflowStatus : 'RECIBIDA';
        var etiquetaEstado = estadosSeguimiento.find(function(estado) {
          return estado[0] === estadoActual;
        })[1];
        var estadoClase = estadoActual === 'APROBADA'
          ? 'etiqueta-verde'
          : estadoActual === 'RECHAZADA'
            ? 'etiqueta-rojo'
            : estadoActual === 'CERRADA'
              ? 'etiqueta-azul'
              : 'etiqueta-naranja';
        var rawId = Number(String(row.id).replace('GAR-', ''));
        var productLabel = row.quantity > 1
          ? row.product + ' (x' + row.quantity + ')'
          : row.product;
        var puedeCambiarEstado = Number(row.canChangeStatus) === 1;
        var opcionesEstado = estadosSeguimiento.map(function(estado) {
          return '<option value="' + estado[0] + '"' +
            (estado[0] === estadoActual ? ' selected' : '') + '>' +
            estado[1] + '</option>';
        }).join('');
        var estadoCobertura = puedeCambiarEstado
          ? '<select class="select-estado-garantia" data-warranty-id="' + rawId + '" data-saved-status="' + estadoActual + '" aria-label="Estado de garantía ' + escaparHtmlAdmin(row.id) + '">' +
            opcionesEstado +
            '</select>'
          : '<span class="' + estadoClase + '">' + escaparHtmlAdmin(etiquetaEstado) + '</span>';
        var descripcionCambio = puedeCambiarEstado
          ? '<textarea class="input-descripcion-garantia" rows="2" maxlength="500" aria-label="Descripción del cambio de estado de ' + escaparHtmlAdmin(row.id) + '" placeholder="Describe el motivo del cambio">' + escaparHtmlAdmin(row.statusDescription || '') + '</textarea>'
          : escaparHtmlAdmin(row.statusDescription || '—');
        var accionCobertura = puedeCambiarEstado
          ? '<button type="button" class="boton-amarillo boton-guardar-garantia" data-warranty-id="' + rawId + '" disabled>Guardar</button>'
          : '<span aria-label="La garantía venció; no se puede cambiar su estado">—</span>';
        return '<td><strong>' + escaparHtmlAdmin(row.id) + '</strong></td>' +
          '<td>' + escaparHtmlAdmin(row.client) + '</td>' +
          '<td>' + escaparHtmlAdmin(productLabel) + '<br>' + serialAdminHtml(row.serial) + '</td>' +
          '<td>' + escaparHtmlAdmin(String(row.deliveryDate || row.buyDate).substring(0, 10)) +
            '<br><small>Compra: ' + escaparHtmlAdmin(String(row.buyDate).substring(0, 10)) + '</small></td>' +
          '<td>' + escaparHtmlAdmin(String(row.expDate).substring(0, 10)) + '</td>' +
          '<td>' + estadoCobertura + '</td>' +
          '<td>' + descripcionCambio + '</td>' +
          '<td>' + accionCobertura + '</td>';
      });
    }
    if (Array.isArray(data.warrantyRequests)) {
      var requestsTbody = document.getElementById('tablaSolicitudesGarantiaBody');
      if (requestsTbody && data.warrantyRequests.length === 0) {
        requestsTbody.innerHTML = '<tr><td colspan="7" class="texto-vacio">Aún no hay solicitudes de garantía.</td></tr>';
      } else {
        var requestStatuses = [
          ['RECIBIDA', 'Recibida'],
          ['EN_REVISION', 'En revisión'],
          ['APROBADA', 'Aprobada'],
          ['RECHAZADA', 'Rechazada'],
          ['CERRADA', 'Cerrada']
        ];
        poblarTabla('tablaSolicitudesGarantiaBody', data.warrantyRequests, function(row) {
          var requestId = Number(row.id);
          var status = requestStatuses.some(function(option) {
            return option[0] === row.status;
          }) ? row.status : 'RECIBIDA';
          var statusOptions = requestStatuses.map(function(option) {
            return '<option value="' + option[0] + '"' + (option[0] === status ? ' selected' : '') + '>' + option[1] + '</option>';
          }).join('');
          return '<td><strong>' + escaparHtmlAdmin(row.reference) + '</strong></td>' +
            '<td>' + escaparHtmlAdmin(row.client) + '</td>' +
            '<td><strong>' + escaparHtmlAdmin(row.orderNumber) + '</strong><br>' + escaparHtmlAdmin(row.product) + '<br>' + serialAdminHtml(row.serial) + '</td>' +
            '<td>' + escaparHtmlAdmin(row.requestedAt) + '<br><small>Vence: ' + escaparHtmlAdmin(row.warrantyExpiresAt) + '</small></td>' +
            '<td class="descripcion-solicitud-garantia">' + escaparHtmlAdmin(row.description) + '</td>' +
            '<td><select class="select-estado-solicitud" data-saved-status="' + status + '" aria-label="Estado de solicitud ' + requestId + '">' + statusOptions + '</select></td>' +
            '<td><button type="button" class="boton-amarillo boton-guardar-solicitud" data-request-id="' + requestId + '" disabled>Guardar</button></td>';
        });
      }
    }

    // Mantenimientos: órdenes de servicio.
    var maintenanceRows = (data.maintenance || []).slice();
    (data.appointments || []).filter(function(appointment) {
      return appointment.serviceType === 'MANTENIMIENTO';
    }).forEach(function(appointment) {
      var appointmentTicket = 'MNT-CIT-' + Number(appointment.id);
      maintenanceRows.unshift(Object.assign({}, appointment, {
        source: 'appointment',
        reference: appointmentTicket,
        maintenanceOrder: appointmentTicket
      }));
    });
    if (data.maintenance || data.appointments) {
      poblarTabla('tablaMantenimientosBody', maintenanceRows, function(row) {
        if (row.source === 'appointment') {
          var precioCita = row.price == null ? 'Pendiente' : '$ ' + Number(row.price).toLocaleString('es-CO');
          return '<td><strong>' + escaparHtmlAdmin(row.reference) + '</strong></td><td>' + escaparHtmlAdmin(row.equipment) + '</td><td>' + escaparHtmlAdmin(row.client) + '</td><td>' + escaparHtmlAdmin(row.appointmentDate) + '</td><td>' + escaparHtmlAdmin(precioCita) + '</td><td>' + escaparHtmlAdmin(row.tech || 'Sin asignar') + '</td><td>' + crearEtiquetaEstadoServicioAdmin(row.status, nombreEstadoCitaAdmin(row.status)) + '</td><td class="acciones-servicio">' + crearDetalleOrdenServicio(row, 'mantenimientos') + '</td>';
        }
        return '<td><strong>' + escaparHtmlAdmin(row.maintenanceOrder) + '</strong></td><td>' + escaparHtmlAdmin(row.equipment) + '</td><td>' + escaparHtmlAdmin(row.client) + '</td><td>' + escaparHtmlAdmin(row.createdAt) + '</td><td>$ ' + Number(row.cost).toLocaleString('es-CO') + '</td><td>' + escaparHtmlAdmin(row.tech || 'No asignado') + '</td><td>' + crearEtiquetaEstadoServicioAdmin(row.status, row.status) + '</td><td class="acciones-servicio">' + crearDetalleOrdenServicio(row, 'mantenimientos') + '</td>';
      });
    }

    // Reparaciones: órdenes de taller.
    var repairRows = (data.repairs || []).slice();
    (data.appointments || []).filter(function(appointment) {
      return appointment.serviceType === 'REPARACION';
    }).forEach(function(appointment) {
      var appointmentTicket = 'REP-CIT-' + Number(appointment.id);
      repairRows.unshift(Object.assign({}, appointment, {
        source: 'appointment',
        reference: appointmentTicket,
        ticket: appointmentTicket,
        device: appointment.equipment
      }));
    });
    if (data.repairs || data.appointments) {
      poblarTabla('tablaReparacionBody', repairRows, function(row) {
        if (row.source === 'appointment') {
          var precioCita = row.price == null ? 'Pendiente' : '$ ' + Number(row.price).toLocaleString('es-CO');
          return '<td><strong>' + escaparHtmlAdmin(row.reference) + '</strong></td><td>' + escaparHtmlAdmin(row.equipment) + '</td><td>' + escaparHtmlAdmin(row.client) + '</td><td>' + escaparHtmlAdmin(row.appointmentDate) + '</td><td>' + escaparHtmlAdmin(precioCita) + '</td><td>' + escaparHtmlAdmin(row.tech || 'Sin asignar') + '</td><td>' + escaparHtmlAdmin(nombreEstadoCitaAdmin(row.status)) + '</td><td class="acciones-servicio">' + crearDetalleOrdenServicio(row, 'reparaciones') + '</td>';
        }
        return '<td><strong>' + escaparHtmlAdmin(row.ticket) + '</strong></td><td>' + escaparHtmlAdmin(row.device) + '</td><td>' + escaparHtmlAdmin(row.client) + '</td><td>' + escaparHtmlAdmin(row.createdAt) + '</td><td>$ ' + Number(row.price).toLocaleString('es-CO') + '</td><td>' + escaparHtmlAdmin(row.tech || 'No asignado') + '</td><td>' + escaparHtmlAdmin(row.status) + '</td><td class="acciones-servicio">' + crearDetalleOrdenServicio(row, 'reparaciones') + '</td>';
      });
    }

    // Descuentos: promociones disponibles.
    if (data.discounts) {
      descuentosDisponibles = data.discounts;
      poblarTabla('tablaDescuentosBody', data.discounts, function(row) {
        var estadoClase = row.status === 'Activo' ? 'etiqueta-verde' : 'etiqueta-rojo';
        var discountId = Number(row.id);
        return '<td><strong>' + escaparHtmlAdmin(row.code) + '</strong></td><td>Porcentaje</td><td>' + escaparHtmlAdmin(row.percent) + '</td><td>' + escaparHtmlAdmin(row.starts || '') + '</td><td>' + escaparHtmlAdmin(row.expires) + '</td><td><span class="' + estadoClase + '">' + escaparHtmlAdmin(row.status) + '</span></td><td><button class="boton-icono editar" type="button" title="Editar descuento" aria-label="Editar descuento ' + escaparHtmlAdmin(row.code) + '" onclick="abrirModal(\'descuentos\', ' + discountId + ')"><i class="fi fi-rr-edit"></i></button><button class="boton-icono rojo" type="button" title="Suspender descuento" aria-label="Suspender descuento ' + escaparHtmlAdmin(row.code) + '" onclick="suspenderDescuentoAdmin(' + discountId + ')"><i class="fi fi-rr-ban"></i></button></td>';
      });
      el = document.getElementById('descActivos');
      if (el) el.textContent = data.discounts.filter(function(row) {
        return row.status === 'Activo';
      }).length;
    }

    // Usuarios: cuentas registradas.
    if (data.users) {
      poblarTabla('tablaClientesBody', data.users, function(row) {
        var id = Number(row.id);
        var activo = row.status === 'ACTIVO';
        var esCuentaActual = id === Number(data.currentAdminId);
        var fechaRegistro = row.createdAt || 'N/A';
        var botonEstado = esCuentaActual
          ? '<button class="boton-icono" type="button" disabled title="No puedes suspender tu propia cuenta"><i class="fi fi-rr-ban"></i></button>'
          : '<button class="boton-icono ' + (activo ? 'rojo' : 'reactivar') + '" type="button" title="' +
            (activo ? 'Suspender usuario' : 'Reactivar usuario') +
            '" aria-label="' + (activo ? 'Suspender usuario' : 'Reactivar usuario') +
            '" onclick="cambiarEstadoUsuarioAdmin(' + id + ', \'' +
            (activo ? 'INACTIVO' : 'ACTIVO') + '\')"><i class="fi ' +
            (activo ? 'fi-rr-ban' : 'fi-rr-refresh') + '"></i></button>';
        return '<td><strong>USR-' + id + '</strong></td>' +
          '<td>' + escaparHtmlAdmin(row.name || '') + '</td>' +
          '<td>' + escaparHtmlAdmin(row.phone || 'N/A') + '</td>' +
          '<td>' + escaparHtmlAdmin(row.email || '') + '</td>' +
          '<td>' + escaparHtmlAdmin(row.city || 'N/A') + '</td>' +
          '<td>$ ' + Number(row.totalSpent || 0).toLocaleString('es-CO') + '</td>' +
          '<td>' + escaparHtmlAdmin(row.role || 'Sin rol') + '</td>' +
          '<td><span class="' + (activo ? 'etiqueta-verde' : 'etiqueta-rojo') + '">' +
            (activo ? 'Activo' : 'Suspendido') + '</span></td>' +
          '<td>' + escaparHtmlAdmin(fechaRegistro) + '</td>' +
          '<td><button class="boton-icono editar" type="button" title="Editar usuario" aria-label="Editar usuario" onclick="abrirModal(\'clientes\', ' +
            id + ')"><i class="fi fi-rr-edit"></i></button>' + botonEstado + '</td>';
      });

      var usuariosActivos = data.users.filter(function(user) {
        return user.status === 'ACTIVO';
      }).length;
      var mesActual = new Date().toISOString().slice(0, 7);
      var usuariosNuevos = data.users.filter(function(user) {
        return String(user.createdAt || '').slice(0, 7) === mesActual;
      }).length;
      el = document.getElementById('cliTotal');
      if (el) el.textContent = data.users.length;
      el = document.getElementById('cliActivos');
      if (el) el.textContent = usuariosActivos;
      el = document.getElementById('cliNuevos');
      if (el) el.textContent = usuariosNuevos;
    }

    // Reseñas: opiniones de clientes.
    var resenas = Array.isArray(data.reviews) ? data.reviews : [];
    var tbodyResenas = document.getElementById('tablaResenasBody');
    if (tbodyResenas && resenas.length === 0) {
      tbodyResenas.innerHTML = '<tr><td colspan="8" class="texto-vacio">No hay reseñas registradas en la base de datos</td></tr>';
    }
    poblarTabla('tablaResenasBody', resenas, function(row) {
      var estrellas = Math.max(1, Math.min(5, Number(row.rating) || 0));
      var id = Number(row.id);
      var resenaActiva = row.status !== 'SUSPENDIDO';
      var siguienteEstado = resenaActiva ? 'SUSPENDIDO' : 'ACTIVO';
      var accion = resenaActiva ? 'Suspender' : 'Reactivar';
      return '<td><strong>RES-' + id + '</strong></td>' +
        '<td>' + escaparHtmlAdmin(row.client || 'Cliente') +
          (row.verified ? '<br><small>✔ Compra verificada</small>' : '') + '</td>' +
        '<td>' + escaparHtmlAdmin(row.product || '') + '</td>' +
        '<td title="' + estrellas + ' de 5 estrellas">' + '★'.repeat(estrellas) + '☆'.repeat(5 - estrellas) + ' (' + estrellas + ')</td>' +
        '<td>' + escaparHtmlAdmin(row.comment || '') + '</td>' +
        '<td>' + escaparHtmlAdmin(row.date || '') + '</td>' +
        '<td><span class="' + (resenaActiva ? 'etiqueta-verde' : 'etiqueta-rojo') + '">' + (resenaActiva ? 'Publicada' : 'Suspendida') + '</span></td>' +
        '<td><button class="boton-icono ' + (resenaActiva ? 'rojo' : 'reactivar') + '" type="button" title="' + accion + ' reseña" aria-label="' + accion + ' reseña RES-' + id + '" onclick="cambiarEstadoResenaAdmin(' + id + ', \'' + siguienteEstado + '\')"><i class="fi ' + (resenaActiva ? 'fi-rr-ban' : 'fi-rr-refresh') + '"></i></button></td>';
    });
    el = document.getElementById('resTotal');
    if (el) el.textContent = resenas.length;
    el = document.getElementById('resPromedio');
    if (el) {
      var resenasPublicadas = resenas.filter(function(row) { return row.status !== 'SUSPENDIDO'; });
      var sumaEstrellas = resenasPublicadas.reduce(function(total, row) { return total + (Number(row.rating) || 0); }, 0);
      el.textContent = (resenasPublicadas.length ? sumaEstrellas / resenasPublicadas.length : 0).toFixed(1) + ' ★';
    }
    el = document.getElementById('resVerificadas');
    if (el) el.textContent = resenas.filter(function(row) { return Boolean(row.verified); }).length;

    // Resumen financiero: ventas y metas.
    resumenFinancieroActual = data.summary.monthlyFinancial;
    if (!resumenFinancieroActual) {
      console.error('El backend no devolvió summary.monthlyFinancial.');
      ['finIngresos', 'finGastos', 'finUtilidad', 'finMargen'].forEach(function(id) {
        el = document.getElementById(id);
        if (el) el.textContent = '—';
      });
      mostrarToast(
        'error',
        'El backend está usando una versión anterior. Reinícialo para cargar el resumen financiero.'
      );
      return;
    }

    el = document.getElementById('finIngresos');
    if (el) el.textContent =
      '$ ' + Number(resumenFinancieroActual.income || 0).toLocaleString('es-CO');

    el = document.getElementById('finGastos');
    if (el) el.textContent =
      '$ ' + Number(resumenFinancieroActual.expenses || 0).toLocaleString('es-CO');

    el = document.getElementById('finUtilidad');
    if (el) el.textContent =
      '$ ' + Number(resumenFinancieroActual.result || 0).toLocaleString('es-CO');

    el = document.getElementById('finMargen');
    if (el) {
      el.textContent = Number(resumenFinancieroActual.marginPercent || 0)
        .toLocaleString('es-CO', { maximumFractionDigits: 1 }) + '%';
    }

    mostrarToast('success', 'Datos del panel cargados correctamente');
  })
  .catch(function(err) {
    console.error('Error al cargar el dashboard:', err);
    mostrarToast('error', 'No se pudieron cargar los datos del servidor. Verifica que MySQL esté corriendo.');
  });
}

// Tablas: renderizado de registros.
function poblarTabla(idTbody, datos, generarFila) {
  var tbody = document.getElementById(idTbody);
  if (!tbody) return;

  if (!datos || datos.length === 0) return;

  tbody.innerHTML = '';

  for (var i = 0; i < datos.length; i++) {
    var fila = document.createElement('tr');
    fila.innerHTML = generarFila(datos[i]);
    aplicarEtiquetasMoviles(fila);
    tbody.appendChild(fila);
  }
}

function aplicarEtiquetasMoviles(fila) {
  if (!fila) return;
  var tabla = fila.closest('table');
  if (!tabla) return;
  var encabezados = Array.from(tabla.querySelectorAll('thead th'));
  Array.from(fila.children).forEach(function(celda, indice) {
    if (encabezados[indice]) {
      celda.dataset.label = encabezados[indice].textContent.trim();
    }
  });
}

// Guardado: envío de cambios.
async function subirImagenProducto(file) {
  var response = await fetch(API_BASE + '/api/admin/product-images', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + sessionToken,
      'Content-Type': file.type
    },
    body: file
  });
  var data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error('El servidor devolvió una respuesta inválida al subir la imagen.');
  }
  if (!response.ok || !data.ok || !data.imageUrl) {
    throw new Error(data.message || 'No se pudo subir la imagen.');
  }
  return data.imageUrl;
}

function actualizarVistaPreviaImagenInventario(input) {
  var preview = document.getElementById('preview_imagen_principal');
  var imageUrl = document.getElementById('campo_imagen_principal');
  var fileInput = document.getElementById('archivo_imagen_principal');
  if (!preview || !imageUrl || !fileInput) return;

  if (input && input.type === 'text') {
    fileInput.value = '';
  }

  if (preview.dataset.objectUrl) {
    URL.revokeObjectURL(preview.dataset.objectUrl);
    delete preview.dataset.objectUrl;
  }

  var file = input && input.files && input.files[0] ||
    fileInput.files && fileInput.files[0];
  if (file) {
    var objectUrl = URL.createObjectURL(file);
    preview.dataset.objectUrl = objectUrl;
    preview.src = objectUrl;
    preview.hidden = false;
    return;
  }

  var imagePath = imageUrl.value.trim();
  preview.hidden = !imagePath;
  preview.src = imagePath;
}

var inventarioGuardando = false;

async function guardarDatos(evento) {
  evento.preventDefault();
  if (tipoModalActual === 'inventario' && inventarioGuardando) return;
  if (tipoModalActual === 'ventas' && ventaGuardando) return;
  limpiarErroresModal();
  var formulario = document.getElementById('formularioDinamico');
  var hayErrores = formulario ? !validarCamposObligatorios(formulario) : false;

  var c1Input = document.getElementById('campo1');
  var c2Input = document.getElementById('campo2');
  var c3Input = document.getElementById('campo3');
  var c4Input = document.getElementById('campo4');
  var cMarcaInput = document.getElementById('campo_marca');

  var c1 = c1Input ? c1Input.value.trim() : '';
  var c2 = c2Input ? c2Input.value.trim() : '';
  var c3 = c3Input ? c3Input.value.trim() : '';
  var c4 = c4Input ? c4Input.value.trim() : '';
  var cMarca = cMarcaInput ? cMarcaInput.value.trim() : 'General';

  var url = '';
  var metodo = 'POST';
  var payload = {};

  if (tipoModalActual === 'inventario') {
    var imagenPrincipal = document.getElementById('campo_imagen_principal');
    var imagen2 = document.getElementById('campo_imagen_2');
    var imagen3 = document.getElementById('campo_imagen_3');
    var imagen4 = document.getElementById('campo_imagen_4');
    var archivoImagenPrincipal = document.getElementById('archivo_imagen_principal');
    var archivoImagen2 = document.getElementById('archivo_imagen_2');
    var archivoImagen3 = document.getElementById('archivo_imagen_3');
    var archivoImagen4 = document.getElementById('archivo_imagen_4');
    var colorInput = document.getElementById('campo_color');
    var archivosImagenes = [
      { input: archivoImagenPrincipal, campo: imagenPrincipal },
      { input: archivoImagen2, campo: imagen2 },
      { input: archivoImagen3, campo: imagen3 },
      { input: archivoImagen4, campo: imagen4 }
    ];
    var descripcion = document.getElementById('campo_descripcion');


    if (!c1 || c1.length < 3 || c1.length > 100) {
      marcarErrorCampo(c1Input, 'El nombre debe tener entre 3 y 100 caracteres.');
      hayErrores = true;
    }
    if (!c2 || c2.length > 40) {
      marcarErrorCampo(c2Input, 'Selecciona una categoría válida.');
      hayErrores = true;
    }
    if (!cMarca || cMarca.length > 20) {
      marcarErrorCampo(cMarcaInput, 'Selecciona una marca válida.');
      hayErrores = true;
    }
    if (colorInput && colorInput.value.trim().length > 15) {
      marcarErrorCampo(colorInput, 'El color debe tener máximo 15 caracteres.');
      hayErrores = true;
    }
    var precioProd = Number(c3);
    if (!Number.isFinite(precioProd) || precioProd <= 0 || precioProd > 99999999.999999) {
      marcarErrorCampo(c3Input, 'Ingresa un precio mayor a 0 y dentro del límite permitido.');
      hayErrores = true;
    }
    var stockProd = Number(c4);
    if (c4 === '' || !Number.isSafeInteger(stockProd) || stockProd < 0 || stockProd > 2147483647) {
      marcarErrorCampo(c4Input, 'Ingresa una cantidad entera entre 0 y 2.147.483.647.');
      hayErrores = true;
    }
    var archivoPrincipal = archivoImagenPrincipal &&
      archivoImagenPrincipal.files && archivoImagenPrincipal.files[0];
    if (!imagenPrincipal || (!imagenPrincipal.value.trim() && !archivoPrincipal)) {
      marcarErrorCampo(imagenPrincipal, 'Indica una ruta o sube una imagen principal.');
      hayErrores = true;
    }
    archivosImagenes.forEach(function(imagen) {
      var file = imagen.input.files && imagen.input.files[0];
      if (!file) return;
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
        marcarErrorCampo(imagen.input, 'Usa una imagen JPG, PNG, WEBP o GIF.');
        hayErrores = true;
      } else if (file.size > 5 * 1024 * 1024) {
        marcarErrorCampo(imagen.input, 'La imagen no puede superar 5 MB.');
        hayErrores = true;
      }
    });
    if (!descripcion || !descripcion.value.trim() || descripcion.value.trim().length > 100) {
      marcarErrorCampo(descripcion, 'La descripción es obligatoria y debe tener máximo 100 caracteres.');
      hayErrores = true;
    }
    [imagenPrincipal, imagen2, imagen3, imagen4].forEach(function(imagen) {
      if (imagen && imagen.value.trim().length > 255) {
        marcarErrorCampo(imagen, 'La ruta o URL no puede superar 255 caracteres.');
        hayErrores = true;
      }
    });


    if (hayErrores) {
      mostrarToast('error', 'Por favor corrige los campos señalados en rojo');
      return;
    }

    inventarioGuardando = true;
    try {
      var hayImagenesLocales = archivosImagenes.some(function(imagen) {
        return imagen.input.files && imagen.input.files.length > 0;
      });
      if (hayImagenesLocales) mostrarToast('info', 'Subiendo imágenes del producto...');
      for (var imagenLocal of archivosImagenes) {
        var archivoLocal = imagenLocal.input.files && imagenLocal.input.files[0];
        if (archivoLocal) {
          try {
            imagenLocal.campo.value = await subirImagenProducto(archivoLocal);
          } catch (error) {
            marcarErrorCampo(imagenLocal.input, error.message || 'No se pudo subir esta imagen.');
            throw error;
          }
        }
      }
    } catch (error) {
      inventarioGuardando = false;
      console.error('Error al subir imagen del producto:', error);
      mostrarToast('error', error.message || 'No se pudo subir la imagen.');
      return;
    }

    url = productoInventarioEdicion
      ? API_BASE + '/api/admin/productos/' + encodeURIComponent(productoInventarioEdicion.id)
      : API_BASE + '/api/admin/productos';
    if (productoInventarioEdicion) metodo = 'PUT';
    payload = {
      name: c1,
      category: c2,
      publisher: cMarca,
      color: colorInput ? colorInput.value.trim() : '',
      requiresSerial: document.getElementById('campo_requiere_serial').value !== '0',
      price: precioProd,
      stock: stockProd,

      imageUrl: imagenPrincipal.value.trim(),
      imageUrl2: imagen2.value.trim(),
      imageUrl3: imagen3.value.trim(),
      imageUrl4: imagen4.value.trim(),
      description: descripcion.value.trim()
    };

  } else if (tipoModalActual === 'ventas') {
    var clienteVentaInput = document.getElementById('ventaClienteBuscar');
    var clienteVentaId = Number(document.getElementById('ventaCliente').value);
    var metodoPagoVentaInput = document.getElementById('ventaMetodoPago');
    var tipoVentaInput = document.getElementById('ventaTipo');
    var tipoVenta = tipoVentaInput.value;
    var ciudadVentaInput = document.getElementById('ventaCiudad');
    var direccionVentaInput = document.getElementById('ventaDireccion');
    var notasVentaInput = document.getElementById('ventaNotas');
    var lineasVenta = [];

    if (!clientesDisponibles.some(function(cliente) {
      return Number(cliente.id) === clienteVentaId;
    })) {
      marcarErrorCampo(clienteVentaInput, 'Selecciona un cliente de la lista.');
      hayErrores = true;
    }
    if (!['EFECTIVO', 'TARJETA', 'TRANSFERENCIA'].includes(metodoPagoVentaInput.value)) {
      marcarErrorCampo(metodoPagoVentaInput, 'Selecciona un método de pago válido.');
      hayErrores = true;
    }
    if (!['SUCURSAL', 'DOMICILIO'].includes(tipoVenta)) {
      marcarErrorCampo(tipoVentaInput, 'Selecciona un tipo de venta válido.');
      hayErrores = true;
    }
    if (tipoVenta === 'DOMICILIO') {
      if (!ciudadVentaInput.value.trim() || ciudadVentaInput.value.trim().length > 100) {
        marcarErrorCampo(ciudadVentaInput, 'Ingresa una ciudad de entrega válida.');
        hayErrores = true;
      }
      if (!direccionVentaInput.value.trim() || direccionVentaInput.value.trim().length > 180) {
        marcarErrorCampo(direccionVentaInput, 'Ingresa una dirección de entrega válida.');
        hayErrores = true;
      }
    }
    if (notasVentaInput.value.trim().length > 300) {
      marcarErrorCampo(notasVentaInput, 'Las notas no pueden superar 300 caracteres.');
      hayErrores = true;
    }

    document.querySelectorAll('#listaLineasVenta .fila-linea-venta').forEach(function(fila) {
      var productoInput = fila.querySelector('.venta-producto');
      var cantidadInput = fila.querySelector('.venta-cantidad');
      var productId = Number(productoInput.value);
      var quantity = Number(cantidadInput.value);
      var productoActivo = productosDisponibles.some(function(producto) {
        return Number(producto.id) === productId && producto.status === 'ACTIVO';
      });

      if (!productoActivo) {
        marcarErrorCampo(productoInput, 'Selecciona un producto activo.');
        hayErrores = true;
      }
      if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647) {
        marcarErrorCampo(cantidadInput, 'La cantidad debe ser un número entero mayor a 0.');
        hayErrores = true;
      }
      if (productoActivo && Number.isSafeInteger(quantity) && quantity > 0) {
        lineasVenta.push({ productId: productId, quantity: quantity });
      }
    });

    if (lineasVenta.length < 1 || lineasVenta.length > 50) {
      mostrarToast('error', 'La venta debe incluir entre 1 y 50 productos.');
      return;
    }
    if (hayErrores) {
      mostrarToast('error', 'Por favor corrige los datos de la venta.');
      document.querySelector('#formularioDinamico .campo-invalido')?.focus();
      return;
    }

    url = API_BASE + '/api/admin/ventas';
    payload = {
      clientId: clienteVentaId,
      paymentMethod: metodoPagoVentaInput.value,
      saleType: tipoVenta,
      city: ciudadVentaInput.value.trim(),
      address: direccionVentaInput.value.trim(),
      notes: notasVentaInput.value.trim(),
      items: lineasVenta
    };

  } else if (tipoModalActual === 'mantenimientos') {
    var tipoEquipoMntInput = document.getElementById('campo_tipo_equipo');
    var marcaEquipoMntInput = document.getElementById('campo_marca_equipo');
    var serialMntInput = document.getElementById('campo_serie_equipo');
    var trabajoMntInput = document.getElementById('campo_detalle');
    var diagnosticoMntInput = document.getElementById('campo_diagnostico');
    if (!c1 || c1.length < 3 || c1.length > 100) {
      marcarErrorCampo(c1Input, 'Indica el equipo o consola (3 a 100 caracteres).');
      hayErrores = true;
    }
    if (!tipoEquipoMntInput.value) {
      marcarErrorCampo(tipoEquipoMntInput, 'Selecciona el tipo de equipo.');
      hayErrores = true;
    }
    if (!marcaEquipoMntInput.value.trim() || marcaEquipoMntInput.value.trim().length > 20) {
      marcarErrorCampo(marcaEquipoMntInput, 'La marca es obligatoria y debe tener máximo 20 caracteres.');
      hayErrores = true;
    }
    if (serialMntInput.value.trim().length > 40) {
      marcarErrorCampo(serialMntInput, 'El número de serie no puede superar 40 caracteres.');
      hayErrores = true;
    }
    if (!c2) {
      marcarErrorCampo(c2Input, 'Selecciona el cliente propietario.');
      hayErrores = true;
    }
    if (!c3) {
      marcarErrorCampo(c3Input, 'Selecciona el técnico responsable.');
      hayErrores = true;
    }
    if (!trabajoMntInput.value.trim() || trabajoMntInput.value.trim().length < 3 || trabajoMntInput.value.trim().length > 100) {
      marcarErrorCampo(trabajoMntInput, 'Describe el trabajo solicitado (3 a 100 caracteres).');
      hayErrores = true;
    }
    if (diagnosticoMntInput.value.trim().length > 100) {
      marcarErrorCampo(diagnosticoMntInput, 'El diagnóstico no puede superar 100 caracteres.');
      hayErrores = true;
    }
    var costoMnt = Number(c4);
    if (!Number.isSafeInteger(costoMnt) || costoMnt <= 0 || costoMnt > 99999999) {
      marcarErrorCampo(c4Input, 'Ingresa un costo entero entre 1 y 99.999.999.');
      hayErrores = true;
    }

    if (hayErrores) {
      mostrarToast('error', 'Por favor corrige los campos del mantenimiento');
      return;
    }

    url = API_BASE + '/api/admin/mantenimientos';
    payload = {
      equipment: c1,
      equipmentType: tipoEquipoMntInput.value,
      brand: marcaEquipoMntInput.value.trim(),
      serialNumber: serialMntInput.value.trim(),
      clientId: Number(c2),
      technicianId: Number(c3),
      serviceDescription: trabajoMntInput.value.trim(),
      diagnosis: diagnosticoMntInput.value.trim(),
      cost: costoMnt,
    };

  } else if (tipoModalActual === 'reparacion') {
    var tipoEquipoRepInput = document.getElementById('campo_tipo_equipo');
    var marcaEquipoRepInput = document.getElementById('campo_marca_equipo');
    var serialEquipoRepInput = document.getElementById('campo_serie_equipo');
    var diagnosticoRepInput = document.getElementById('campo_diagnostico');
    var tecnicoRepInput = document.getElementById('campo_tecnico');
    if (!c1 || c1.length < 3 || c1.length > 100) {
      marcarErrorCampo(c1Input, 'Indica el dispositivo a reparar (3 a 100 caracteres).');
      hayErrores = true;
    }
    if (!tipoEquipoRepInput.value) {
      marcarErrorCampo(tipoEquipoRepInput, 'Selecciona el tipo de equipo.');
      hayErrores = true;
    }
    if (!marcaEquipoRepInput.value.trim() || marcaEquipoRepInput.value.trim().length > 20) {
      marcarErrorCampo(marcaEquipoRepInput, 'La marca es obligatoria y debe tener máximo 20 caracteres.');
      hayErrores = true;
    }
    if (serialEquipoRepInput.value.trim().length > 40) {
      marcarErrorCampo(serialEquipoRepInput, 'El número de serie no puede superar 40 caracteres.');
      hayErrores = true;
    }
    if (!c2 || c2.length < 4 || c2.length > 100) {
      marcarErrorCampo(c2Input, 'Describe la falla reportada (4 a 100 caracteres).');
      hayErrores = true;
    }
    if (diagnosticoRepInput.value.trim().length > 100) {
      marcarErrorCampo(diagnosticoRepInput, 'El diagnóstico no puede superar 100 caracteres.');
      hayErrores = true;
    }
    if (!c3) {
      marcarErrorCampo(c3Input, 'Selecciona el cliente vinculado.');
      hayErrores = true;
    }
    if (!tecnicoRepInput.value) {
      marcarErrorCampo(tecnicoRepInput, 'Selecciona el técnico responsable.');
      hayErrores = true;
    }
    var precioRep = Number(c4);
    if (!Number.isSafeInteger(precioRep) || precioRep <= 0 || precioRep > 99999999) {
      marcarErrorCampo(c4Input, 'Ingresa un presupuesto entero entre 1 y 99.999.999.');
      hayErrores = true;
    }

    if (hayErrores) {
      mostrarToast('error', 'Por favor completa todos los campos de reparación');
      return;
    }

    url = API_BASE + '/api/admin/reparaciones';
    payload = {
      equipment: c1,
      equipmentType: tipoEquipoRepInput.value,
      brand: marcaEquipoRepInput.value.trim(),
      serialNumber: serialEquipoRepInput.value.trim(),
      serviceDescription: c2,
      diagnosis: diagnosticoRepInput.value.trim(),
      clientId: Number(c3),
      technicianId: Number(tecnicoRepInput.value),
      cost: precioRep
    };

  } else if (tipoModalActual === 'descuentos') {
    var codigoDescuentoInput = document.getElementById('campo1');
    var codigoDescuento = codigoDescuentoInput ? codigoDescuentoInput.value.trim().toUpperCase() : '';
    var fechaInicioInput = document.getElementById('campo_fecha_inicio');
    var fechaFinInput = document.getElementById('campo_fecha_fin');
    var fechaInicio = fechaInicioInput ? fechaInicioInput.value : '';
    var fechaFin = fechaFinInput ? fechaFinInput.value : '';
    var numPercent = Number(c2);
    if (!/^[A-Z0-9_-]{3,30}$/.test(codigoDescuento)) {
      marcarErrorCampo(codigoDescuentoInput, 'El código debe tener 3 a 30 caracteres: letras, números, guion o guion bajo.');
      hayErrores = true;
    }
    if (!Number.isInteger(numPercent) || numPercent < 1 || numPercent > 99) {
      marcarErrorCampo(c2Input, 'El porcentaje debe ser un valor entero entre 1 y 99.');
      hayErrores = true;
    }
    if (!c3 || c3.length < 3 || c3.length > 150) {
      marcarErrorCampo(c3Input, 'Ingresa una descripción del cupón (3 a 150 caracteres).');
      hayErrores = true;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaInicio)) {
      marcarErrorCampo(fechaInicioInput, 'Selecciona una fecha de inicio válida.');
      hayErrores = true;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaFin) || (fechaInicio && fechaFin <= fechaInicio)) {
      marcarErrorCampo(fechaFinInput, 'La fecha de fin debe ser posterior a la fecha de inicio.');
      hayErrores = true;
    }

    if (hayErrores) {
      mostrarToast('error', 'Por favor corrige los datos del descuento');
      return;
    }

    if (descuentoEdicion) {
      url = API_BASE + '/api/admin/descuentos/' + encodeURIComponent(descuentoEdicion.id);
      metodo = 'PUT';
      payload = {
        code: codigoDescuento,
        percent: numPercent,
        desc: c3,
        startDate: fechaInicio,
        endDate: fechaFin
      };
    } else {
      url = API_BASE + '/api/admin/descuentos';
      payload = {
        code: codigoDescuento,
        percent: numPercent,
        limit: 100,
        desc: c3,
        startDate: fechaInicio,
        endDate: fechaFin
      };
    }

  } else if (tipoModalActual === 'clientes') {
    if (usuarioEdicion) {
      var regexNombre = /^[\p{L}][\p{L}\s'-]{1,29}$/u;
      var nombreInput = document.getElementById('campo_nombre');
      var apellidoInput = document.getElementById('campo_apellido');
      var nombre = nombreInput.value.normalize('NFC').trim().replace(/\s+/g, ' ');
      var apellido = apellidoInput.value.normalize('NFC').trim().replace(/\s+/g, ' ');
      if (!regexNombre.test(nombre)) {
        marcarErrorCampo(nombreInput, 'Ingresa un nombre de 2 a 30 letras.');
        hayErrores = true;
      }
      if (!regexNombre.test(apellido)) {
        marcarErrorCampo(apellidoInput, 'Ingresa un apellido de 2 a 30 letras.');
        hayErrores = true;
      }
      var regexTel = /^[0-9+\-\s()]{7,20}$/;
      var digitosTelefono = c2.replace(/\D/g, '');
      if (!regexTel.test(c2) || digitosTelefono.length < 7 || digitosTelefono.length > 15) {
        marcarErrorCampo(c2Input, 'Ingresa un teléfono válido con 7 a 15 dígitos.');
        hayErrores = true;
      }
      var regexEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!c3 || c3.length > 120 || !regexEmail.test(c3)) {
        marcarErrorCampo(c3Input, 'Ingresa un correo válido de máximo 120 caracteres (ej. usuario@dominio.com).');
        hayErrores = true;
      }

      var departamentoInput = document.getElementById('campo_departamento');
      var ciudadInput = document.getElementById('campo_ciudad');
      var direccionInput = document.getElementById('campo_direccion');
      var rolInput = document.getElementById('campo_rol');
      var departamento = departamentoInput ? departamentoInput.value.trim() : '';
      var ciudad = ciudadInput ? ciudadInput.value.trim() : '';
      var direccion = direccionInput ? direccionInput.value.trim() : '';
      var rolId = Number(rolInput && rolInput.value);

      if (!departamento || departamento.length > 30) {
        marcarErrorCampo(departamentoInput, 'Ingresa un departamento de máximo 30 caracteres.');
        hayErrores = true;
      }
      if (ciudad.length > 30) {
        marcarErrorCampo(ciudadInput, 'La ciudad no puede superar 30 caracteres.');
        hayErrores = true;
      }
      if (direccion.length > 40) {
        marcarErrorCampo(direccionInput, 'La dirección no puede superar 40 caracteres.');
        hayErrores = true;
      }
      if (!Number.isSafeInteger(rolId) || rolId < 1) {
        marcarErrorCampo(rolInput, 'Selecciona un rol válido.');
        hayErrores = true;
      }
      if (hayErrores) {
        mostrarToast('error', 'Por favor corrige los datos del usuario');
        return;
      }

      url = API_BASE + '/api/admin/usuarios/' + encodeURIComponent(usuarioEdicion.id);
      metodo = 'PUT';
      payload = {
        firstName: nombre,
        lastName: apellido,
        phone: c2,
        email: c3,
        department: departamento,
        city: ciudad,
        address: direccion,
        roleId: rolId
      };
    } else {
      if (hayErrores) {
        mostrarToast('error', 'Completa todos los campos obligatorios.');
        document.querySelector('#formularioDinamico .campo-invalido')?.focus();
        return;
      }
      if (!validarNuevoClienteAdmin()) return;

      url = API_BASE + '/api/admin/clientes';
      payload = {
        firstName: document.getElementById('cliente-nombre').value.trim(),
        lastName: document.getElementById('cliente-apellido').value.trim(),
        birthDate: document.getElementById('cliente-nacimiento').value,
        documentType: document.getElementById('cliente-tipo-documento').value,
        documentNumber: document.getElementById('cliente-numero-documento').value.trim(),
        email: document.getElementById('cliente-correo').value.trim().toLowerCase(),
        confirmEmail: document.getElementById('cliente-confirmar-correo').value.trim().toLowerCase(),
        password: document.getElementById('cliente-contrasena').value,
        confirmPassword: document.getElementById('cliente-confirmar-contrasena').value,
        phone: formatearTelefonoClienteAdmin('cliente-telefono', 'cliente-prefijo-telefono'),
        secondaryPhone: formatearTelefonoClienteAdmin('cliente-telefono-secundario', 'cliente-prefijo-secundario'),
        department: document.getElementById('cliente-departamento').value,
        city: document.getElementById('cliente-ciudad').value,
        address: document.getElementById('cliente-direccion').value.trim(),
        postalCode: document.getElementById('cliente-codigo-postal').value.trim(),
        acceptedTerms: document.getElementById('cliente-terminos').checked,
        sameBillingAddress: document.getElementById('cliente-misma-direccion').checked
      };
    }

  } else if (tipoModalActual === 'pedidos') {
    var clientId = Number(c1);
    if (!Number.isSafeInteger(clientId) || clientId <= 0) {
      marcarErrorCampo(c1Input, 'Selecciona un cliente comprador.');
      hayErrores = true;
    }
    var totalPedido = Number(c2);
    if (!Number.isFinite(totalPedido) || totalPedido < 1000 || totalPedido > 99999999.999999 || totalPedido % 500 !== 0) {
      marcarErrorCampo(c2Input, 'Ingresa un total desde $1.000, en incrementos de $500.');
      hayErrores = true;
    }

    if (hayErrores) {
      mostrarToast('error', 'Por favor ingresa un total de pedido válido');
      return;
    }

    url = API_BASE + '/api/admin/pedidos';
    payload = {
      clientId: clientId,
      total: totalPedido
    };
  }

  if (!url) {
    cerrarModal();
    return;
  }

  mostrarToast('info', 'Guardando en la base de datos...');
  if (tipoModalActual === 'ventas') ventaGuardando = true;

  fetch(url, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify(payload)
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { ok: res.ok, data: data };
    });
  })
  .then(function(response) {
    var data = response.data;
    if (response.ok && data.ok) {
      var tipoRegistro = tipoModalActual;
      mostrarToast('success', '✅ ' + (data.message || 'Registro guardado exitosamente'));
      cerrarModal();
      cargarDashboard();
    } else {
      mostrarErroresRespuestaModal(data);
    }
  })
  .catch(function(err) {
    console.error('Error al guardar en BD:', err);
    mostrarToast('error', err.message || 'Error de conexión con el servidor');
  })
  .finally(function() {
    inventarioGuardando = false;
    ventaGuardando = false;
  });
}

// Acciones de tabla: operaciones sobre filas.
async function cambiarEstadoUsuarioAdmin(id, status) {
  var suspension = status === 'INACTIVO';
  var pregunta = suspension
    ? '¿Suspender este usuario? No podrá iniciar sesión mientras esté suspendido.'
    : '¿Reactivar este usuario y permitirle iniciar sesión nuevamente?';
  if (!(await window.mostrarConfirmacion(pregunta, {
    titulo: suspension ? 'Suspender usuario' : 'Reactivar usuario',
    textoConfirmar: suspension ? 'Sí, suspender' : 'Sí, reactivar'
  }))) return;

  fetch(API_BASE + '/api/admin/usuarios/' + encodeURIComponent(id) + '/estado', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify({ status: status })
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { ok: res.ok, data: data };
    });
  })
  .then(function(response) {
    if (!response.ok || !response.data.ok) {
      mostrarToast('error', response.data.message || 'No se pudo cambiar el estado del usuario.');
      return;
    }
    mostrarToast('success', response.data.message);
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al cambiar el estado del usuario:', error);
    mostrarToast('error', 'No se pudo conectar con el servidor para cambiar el estado.');
  });
}

async function cambiarEstadoProductoAdmin(id, status) {
  if (!['ACTIVO', 'INACTIVO'].includes(status)) {
    mostrarToast('error', 'El estado del producto no es válido.');
    return;
  }

  var suspension = status === 'INACTIVO';
  var pregunta = suspension
    ? '¿Suspender este producto? Dejará de estar disponible en la tienda.'
    : '¿Reactivar este producto para que vuelva a estar disponible en la tienda?';
  if (!(await window.mostrarConfirmacion(pregunta, {
    titulo: suspension ? 'Suspender producto' : 'Reactivar producto',
    textoConfirmar: suspension ? 'Sí, suspender' : 'Sí, reactivar'
  }))) return;

  fetch(API_BASE + '/api/admin/productos/' + encodeURIComponent(id) + '/estado', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify({ status: status })
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { ok: res.ok, data: data };
    });
  })
  .then(function(response) {
    if (!response.ok || !response.data.ok) {
      mostrarToast('error', response.data.message || 'No se pudo cambiar el estado del producto.');
      return;
    }
    mostrarToast('success', response.data.message);
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al cambiar el estado del producto:', error);
    mostrarToast('error', 'No se pudo conectar con el servidor para cambiar el estado del producto.');
  });
}

async function cambiarEstadoResenaAdmin(id, status) {
  if (!['ACTIVO', 'SUSPENDIDO'].includes(status)) {
    mostrarToast('error', 'El estado de la reseña no es válido.');
    return;
  }

  var suspension = status === 'SUSPENDIDO';
  var pregunta = suspension
    ? '¿Suspender esta reseña? Dejará de mostrarse en la tienda y no contará en el promedio.'
    : '¿Reactivar esta reseña para que vuelva a mostrarse en la tienda?';
  if (!(await window.mostrarConfirmacion(pregunta, {
    titulo: suspension ? 'Suspender reseña' : 'Reactivar reseña',
    textoConfirmar: suspension ? 'Sí, suspender' : 'Sí, reactivar'
  }))) return;

  fetch(API_BASE + '/api/admin/resenas/' + encodeURIComponent(id) + '/estado', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + sessionToken
    },
    body: JSON.stringify({ status: status })
  })
  .then(function(res) {
    return res.json().then(function(data) {
      return { ok: res.ok, data: data };
    });
  })
  .then(function(response) {
    if (!response.ok || !response.data.ok) {
      mostrarToast('error', response.data.message || 'No se pudo cambiar el estado de la reseña.');
      return;
    }
    mostrarToast('success', response.data.message);
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al cambiar el estado de la reseña:', error);
    mostrarToast('error', 'No se pudo conectar con el servidor para cambiar el estado de la reseña.');
  });
}

async function suspenderDescuentoAdmin(id) {
  if (!(await window.mostrarConfirmacion(
    '¿Suspender este descuento? El registro se conservará en la base de datos.',
    { titulo: 'Suspender descuento', textoConfirmar: 'Sí, suspender' }
  ))) return;

  fetch(API_BASE + '/api/admin/descuentos/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
  .then(function(response) {
    return response.json().then(function(data) {
      return { ok: response.ok, data: data };
    });
  })
  .then(function(result) {
    if (!result.ok || !result.data.ok) {
      mostrarToast('error', result.data.message || 'No se pudo suspender el descuento.');
      return;
    }
    mostrarToast('success', result.data.message);
    cargarDashboard();
  })
  .catch(function(error) {
    console.error('Error al suspender el descuento:', error);
    mostrarToast('error', 'No se pudo conectar con el servidor para suspender el descuento.');
  });
}

function insertarFila(idTbody, contenidoHtml) {
  var tbody = document.getElementById(idTbody);
  if (!tbody) return;

  var vacio = tbody.querySelector('.texto-vacio');
  if (vacio) {
    tbody.innerHTML = "";
  }

  var nuevaFila = document.createElement('tr');
  nuevaFila.innerHTML = contenidoHtml;
  tbody.appendChild(nuevaFila);
}

async function eliminarFila(boton) {
  if (await window.mostrarConfirmacion(
    "¿Estás seguro de que deseas eliminar este registro?",
    { titulo: "Eliminar registro", textoConfirmar: "Sí, eliminar" }
  )) {
    var fila = boton.closest('tr');
    var tbody = fila.parentElement;
    fila.remove();

    if (tbody.getElementsByTagName('tr').length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="texto-vacio">No hay registros en la base de datos</td></tr>';
    }
    mostrarToast('success', 'Registro eliminado');
  }
}

// Eliminación de productos: baja del inventario.
async function anularVentaAdmin(id) {
  var saleId = Number(id);
  if (!Number.isSafeInteger(saleId) || saleId <= 0) {
    mostrarToast('error', 'No se pudo identificar la venta que quieres anular.');
    return;
  }
  if (!(await window.mostrarConfirmacion(
    '¿Anular esta venta? Se conservará el registro, pero dejará de contar como venta pagada.',
    { titulo: 'Anular venta', textoConfirmar: 'Sí, anular' }
  ))) {
    return;
  }

  fetch(API_BASE + '/api/admin/pedidos/' + encodeURIComponent(saleId), {
    method: 'DELETE',
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
  .then(function(response) {
    return response.json().then(function(data) {
      return { ok: response.ok, data: data };
    });
  })
  .then(function(result) {
    if (!result.ok || !result.data.ok) {
      throw new Error(result.data.message || 'No se pudo anular la venta.');
    }
    mostrarToast('success', result.data.message || 'Venta anulada correctamente.');
    cargarDashboard();
    cargarNotificacionesAdmin();
  })
  .catch(function(error) {
    console.error('Error al anular la venta:', error);
    mostrarToast('error', error.message || 'No se pudo anular la venta.');
  });
}

async function eliminarFilaDB(boton, recurso, id) {
  if (!(await window.mostrarConfirmacion(
    "¿Estás seguro de que deseas eliminar este registro de la base de datos?",
    { titulo: "Eliminar registro", textoConfirmar: "Sí, eliminar" }
  ))) return;

  fetch(API_BASE + '/api/admin/' + recurso + '/' + id, {
    method: 'DELETE',
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
  .then(function(res) { return res.json(); })
  .then(function(data) {
    if (data.ok) {
      mostrarToast('success', 'Registro eliminado de la base de datos');
      cargarDashboard();
    } else {
      mostrarToast('error', data.message || 'Error al eliminar');
    }
  })
  .catch(function(err) {
    console.error('Error:', err);
    mostrarToast('error', 'Error de conexión al eliminar');
  });
}

function cambiarEstadoGarantiaAdmin(boton, id, status, description) {
  boton.disabled = true;
  return fetch(API_BASE + '/api/admin/garantias/' + encodeURIComponent(id) + '/estado', {
    method: 'PATCH',
    headers: {
      'Authorization': 'Bearer ' + sessionToken,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ status: status, description: description })
  })
    .then(function(response) {
      return response.text().then(function(text) {
        var data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch (error) {
          data = null;
        }
        if (!data) {
          if (response.status === 404) {
            throw new Error(
              'No se encontró la ruta para cambiar el estado de la garantía. Reinicia el backend e inténtalo de nuevo.'
            );
          }
          throw new Error('El servidor devolvió una respuesta inesperada. Inténtalo de nuevo.');
        }
        if (!response.ok || !data.ok) {
          throw new Error(data.message || 'No se pudo actualizar el estado de la garantía.');
        }
        return data;
      });
    })
    .then(function(data) {
      mostrarToast('success', data.message || 'Estado de garantía actualizado.');
      cargarDashboard();
    })
    .catch(function(error) {
      console.error('Error actualizando estado de garantía:', error);
      var mensaje = error instanceof TypeError
        ? 'No se pudo conectar con el servidor. Verifica que el backend esté iniciado.'
        : error.message || 'No se pudo actualizar el estado de la garantía.';
      mostrarToast('error', mensaje);
    })
    .finally(function() {
      if (boton.isConnected) boton.disabled = false;
    });
}

function configurarOrdenamientoUsuarios() {
  var tabla = document.getElementById('tablaUsuarios');
  var tbody = document.getElementById('tablaClientesBody');
  if (!tabla || !tbody) return;

  tabla.querySelectorAll('.boton-orden-tabla').forEach(function(boton) {
    boton.addEventListener('click', function() {
      var encabezado = boton.closest('th');
      if (!encabezado) return;

      var indiceColumna = Array.prototype.indexOf.call(
        encabezado.parentElement.children,
        encabezado
      );
      var descendente = encabezado.getAttribute('aria-sort') === 'ascending';
      var direccion = descendente ? 'descending' : 'ascending';
      var multiplicador = descendente ? -1 : 1;
      var tipo = boton.dataset.sortType;
      var filas = Array.from(tbody.querySelectorAll('tr')).filter(function(fila) {
        return !fila.querySelector('.texto-vacio');
      });
      var comparadorTexto = new Intl.Collator('es', {
        numeric: true,
        sensitivity: 'base'
      });

      filas.sort(function(filaA, filaB) {
        var valorA = filaA.cells[indiceColumna]?.textContent.trim() || '';
        var valorB = filaB.cells[indiceColumna]?.textContent.trim() || '';

        if (tipo === 'number') {
          var numeroA = Number(valorA.replace(/\D/g, ''));
          var numeroB = Number(valorB.replace(/\D/g, ''));
          if (Number.isFinite(numeroA) && Number.isFinite(numeroB)) {
            return (numeroA - numeroB) * multiplicador;
          }
        }

        if (tipo === 'date') {
          var fechaA = Date.parse(valorA);
          var fechaB = Date.parse(valorB);
          var fechaAValida = Number.isFinite(fechaA);
          var fechaBValida = Number.isFinite(fechaB);
          if (fechaAValida !== fechaBValida) return fechaAValida ? -1 : 1;
          if (fechaAValida) return (fechaA - fechaB) * multiplicador;
        }

        return comparadorTexto.compare(valorA, valorB) * multiplicador;
      });

      tabla.querySelectorAll('thead th[aria-sort]').forEach(function(otroEncabezado) {
        otroEncabezado.setAttribute('aria-sort', 'none');
      });
      encabezado.setAttribute('aria-sort', direccion);
      filas.forEach(function(fila) {
        tbody.appendChild(fila);
      });
    });
  });
}

function configurarOrdenamientoTodasLasTablas() {
  document.querySelectorAll('.tabla-panel').forEach(function(tabla) {
    tabla.querySelectorAll('thead th').forEach(function(encabezado) {
      var esUltimaColumna = encabezado === encabezado.parentElement.lastElementChild;
      var esTablaMantenimientos = tabla.closest('#seccion-mantenimientos');
      if (esTablaMantenimientos && esUltimaColumna) return;
      encabezado.setAttribute('title', 'Ordenar por ' + encabezado.textContent.trim());
      encabezado.setAttribute('aria-sort', 'none');
    });

    tabla.addEventListener('click', function(evento) {
      var encabezado = evento.target.closest('thead th');
      if (!encabezado || !tabla.contains(encabezado)) return;
      var esUltimaColumna = encabezado === encabezado.parentElement.lastElementChild;
      var esTablaMantenimientos = tabla.closest('#seccion-mantenimientos');
      if (esTablaMantenimientos && esUltimaColumna) return;

      var tbody = tabla.tBodies[0];
      if (!tbody) return;
      var indice = Array.prototype.indexOf.call(encabezado.parentElement.children, encabezado);
      var descendente = encabezado.getAttribute('aria-sort') === 'ascending';

      tabla.querySelectorAll('thead th').forEach(function(otro) {
        otro.setAttribute('aria-sort', 'none');
      });
      encabezado.setAttribute('aria-sort', descendente ? 'descending' : 'ascending');

      var filas = Array.from(tbody.rows).filter(function(fila) {
        return !fila.querySelector('.texto-vacio') && fila.cells[indice];
      });
      var collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

      filas.sort(function(a, b) {
        var textoA = (a.cells[indice].textContent || '').trim();
        var textoB = (b.cells[indice].textContent || '').trim();
        var numeroA = Number(textoA.replace(/[^0-9,-]/g, '').replace(',', '.'));
        var numeroB = Number(textoB.replace(/[^0-9,-]/g, '').replace(',', '.'));
        var comparacion;

        if (textoA && textoB && Number.isFinite(numeroA) && Number.isFinite(numeroB)
          && /[$%]|\d[.,]\d/.test(textoA) && /[$%]|\d[.,]\d/.test(textoB)) {
          comparacion = numeroA - numeroB;
        } else {
          var fechaA = Date.parse(textoA);
          var fechaB = Date.parse(textoB);
          if (Number.isFinite(fechaA) && Number.isFinite(fechaB)) {
            comparacion = fechaA - fechaB;
          } else {
            comparacion = collator.compare(textoA, textoB);
          }
        }
        return descendente ? -comparacion : comparacion;
      });

      filas.forEach(function(fila) {
        tbody.appendChild(fila);
      });
    });
  });
}

// Respaldos: creación y restauración de copias.
function formatearTamanoBackup(bytes) {
  var valor = Number(bytes) || 0;
  if (valor < 1024) return valor + ' B';
  if (valor < 1024 * 1024) return (valor / 1024).toFixed(1) + ' KB';
  return (valor / (1024 * 1024)).toFixed(1) + ' MB';
}

function crearBackup() {
  var boton = document.getElementById('btnCrearBackup');
  if (boton) {
    boton.disabled = true;
    boton.textContent = 'Creando respaldo...';
  }

  fetch(API_BASE + '/api/admin/backups', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok || !data.ok) {
          throw new Error(data.message || 'No se pudo crear el respaldo.');
        }
        return data;
      });
    })
    .then(function(data) {
      mostrarToast('success', data.message);
      window.setTimeout(function() {
        window.location.reload();
      }, 1000);
    })
    .catch(function(error) {
      console.error('Error creando respaldo:', error);
      mostrarToast('error', error.message);
    })
    .finally(function() {
      if (boton) {
        boton.disabled = false;
        boton.innerHTML = '<i class="fi fi-rr-disk"></i> Crear respaldo';
      }
    });
}

function cargarBackups() {
  var cuerpo = document.getElementById('tablaBackupsBody');
  if (!cuerpo) return;
  cuerpo.innerHTML = '<tr><td colspan="4" class="texto-vacio">Cargando respaldos...</td></tr>';

  fetch(API_BASE + '/api/admin/backups', {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok) throw new Error(data.message || 'No se pudieron cargar los respaldos.');
        return data;
      });
    })
    .then(function(data) {
      var backups = Array.isArray(data.backups) ? data.backups : [];
      var cantidad = document.getElementById('backupCantidad');
      var tamano = document.getElementById('backupTamano');
      var ultimo = document.getElementById('backupUltimo');
      var total = backups.reduce(function(sum, backup) {
        return sum + (Number(backup.size) || 0);
      }, 0);
      if (cantidad) cantidad.textContent = String(backups.length);
      if (tamano) tamano.textContent = formatearTamanoBackup(total);
      if (ultimo) {
        if (!backups.length) {
          ultimo.textContent = 'Sin respaldos';
        } else {
          var fecha = new Date(backups[0].createdAt);
          ultimo.textContent = Number.isNaN(fecha.getTime())
            ? backups[0].filename
            : fecha.toLocaleString('es-CO');
        }
      }

      if (!backups.length) {
        cuerpo.innerHTML = '<tr><td colspan="4" class="texto-vacio">No hay copias de seguridad disponibles.</td></tr>';
        return;
      }

      cuerpo.replaceChildren();
      backups.forEach(function(backup) {
        var fila = document.createElement('tr');
        var fecha = new Date(backup.createdAt);

        var celdaNombre = document.createElement('td');
        var esPreRestauracion = /^backup_pre_restore_/.test(backup.filename);
        var tipoBackup = document.createElement('span');
        tipoBackup.className = esPreRestauracion ? 'etiqueta-naranja' : 'etiqueta-verde';
        tipoBackup.textContent = esPreRestauracion ? 'Antes de restaurar' : 'Manual';
        tipoBackup.title = esPreRestauracion
          ? 'Copia automática del estado anterior a una restauración. Sirve para deshacerla.'
          : 'Respaldo creado con el botón "Crear respaldo".';
        celdaNombre.appendChild(tipoBackup);
        celdaNombre.appendChild(document.createElement('br'));
        celdaNombre.appendChild(document.createTextNode(backup.filename));
        var ubicacionesBackup = [];
        if (backup.storedInDatabase) ubicacionesBackup.push('MySQL');
        if (backup.storedLocally) ubicacionesBackup.push('PC');
        if (ubicacionesBackup.length) {
          var estadoUbicaciones = document.createElement('small');
          estadoUbicaciones.className = 'backup-ubicaciones';
          estadoUbicaciones.textContent = ubicacionesBackup.join(' · ');
          celdaNombre.appendChild(document.createElement('br'));
          celdaNombre.appendChild(estadoUbicaciones);
        }
        fila.appendChild(celdaNombre);

        var celdaFecha = document.createElement('td');
        celdaFecha.textContent = Number.isNaN(fecha.getTime())
          ? backup.createdAt
          : fecha.toLocaleString('es-CO');
        fila.appendChild(celdaFecha);

        var celdaTamano = document.createElement('td');
        celdaTamano.textContent = formatearTamanoBackup(backup.size);
        fila.appendChild(celdaTamano);

        var celdaAcciones = document.createElement('td');
        var contenedor = document.createElement('div');
        contenedor.className = 'acciones-backup';

        var botonDescargar = document.createElement('button');
        botonDescargar.type = 'button';
        botonDescargar.className = 'boton-backup';
        botonDescargar.textContent = 'Descargar';
        botonDescargar.addEventListener('click', function() {
          descargarBackup(backup.filename);
        });

        var botonRestaurar = document.createElement('button');
        botonRestaurar.type = 'button';
        botonRestaurar.className = 'boton-backup';
        botonRestaurar.textContent = 'Restaurar';
        botonRestaurar.addEventListener('click', function() {
          restaurarBackup(backup.filename);
        });

        var botonEliminar = document.createElement('button');
        botonEliminar.type = 'button';
        botonEliminar.className = 'boton-backup danger';
        botonEliminar.textContent = 'Eliminar';
        botonEliminar.addEventListener('click', function() {
          eliminarBackup(backup.filename);
        });

        contenedor.appendChild(botonDescargar);
        contenedor.appendChild(botonRestaurar);
        contenedor.appendChild(botonEliminar);
        celdaAcciones.appendChild(contenedor);
        fila.appendChild(celdaAcciones);
        cuerpo.appendChild(fila);
      });
    })
    .catch(function(error) {
      console.error('Error cargando respaldos:', error);
      cuerpo.innerHTML = '<tr><td colspan="4" class="texto-vacio">No se pudieron cargar los respaldos.</td></tr>';
      mostrarToast('error', error.message);
    });
}

function descargarBackup(filename) {
  fetch(API_BASE + '/api/admin/backups/' + encodeURIComponent(filename) + '/download', {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      if (!response.ok) throw new Error('No se pudo descargar el respaldo.');
      return response.blob();
    })
    .then(function(blob) {
      var url = URL.createObjectURL(blob);
      var enlace = document.createElement('a');
      enlace.href = url;
      enlace.download = filename;
      document.body.appendChild(enlace);
      enlace.click();
      enlace.remove();
      URL.revokeObjectURL(url);
    })
    .catch(function(error) {
      console.error('Error descargando respaldo:', error);
      mostrarToast('error', error.message);
    });
}

async function restaurarBackup(filename) {
  if (!(await window.mostrarConfirmacion(
    'Esto reemplazará los datos actuales por los del respaldo ' + filename + '.\n\n' +
    'Antes de restaurar se guardará automáticamente una copia del estado actual ' +
    '(aparecerá como "Antes de restaurar") por si necesitas deshacerlo. ¿Deseas continuar?',
    { titulo: 'Restaurar respaldo', textoConfirmar: 'Sí, restaurar' }
  ))) return;

  var botonesBackup = document.querySelectorAll('#tablaBackupsBody .boton-backup');
  botonesBackup.forEach(function(boton) { boton.disabled = true; });
  mostrarToast('info', 'Restaurando respaldo, no cierres esta página...');

  fetch(API_BASE + '/api/admin/backups/' + encodeURIComponent(filename) + '/restore', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok || !data.ok) {
          var mensaje = data.message || 'No se pudo restaurar el respaldo.';
          if (data.details) mensaje += ' ' + data.details;
          throw new Error(mensaje);
        }
        return data;
      });
    })
    .then(function(data) {
      mostrarToast('success', data.message);
      window.setTimeout(function() {
        window.location.reload();
      }, 1000);
    })
    .catch(function(error) {
      console.error('Error restaurando respaldo:', error);
      mostrarToast('error', error.message);
      botonesBackup.forEach(function(boton) { boton.disabled = false; });
    });
}

async function eliminarBackup(filename) {
  if (!(await window.mostrarConfirmacion(
    '¿Eliminar definitivamente el respaldo ' + filename + '?',
    { titulo: 'Eliminar respaldo', textoConfirmar: 'Sí, eliminar' }
  ))) return;

  fetch(API_BASE + '/api/admin/backups/' + encodeURIComponent(filename), {
    method: 'DELETE',
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok) throw new Error(data.message || 'No se pudo eliminar el respaldo.');
        return data;
      });
    })
    .then(function(data) {
      mostrarToast('success', data.message);
      cargarBackups();
    })
    .catch(function(error) {
      console.error('Error eliminando respaldo:', error);
      mostrarToast('error', error.message);
    });
}

// Inicialización: eventos y carga inicial.
document.addEventListener('DOMContentLoaded', function() {
  configurarMenuLateral();
  window.matchMedia('(max-width: 768px)').addEventListener('change', configurarMenuLateral);
  document
    .getElementById('btnLimpiarNotificaciones')
    ?.addEventListener('click', limpiarNotificacionesAdmin);
  configurarOrdenamientoUsuarios();
  configurarOrdenamientoTodasLasTablas();
  configurarPaginacionAdmin();
  configurarAccionesSolicitudesGarantia();
  configurarAccionesGarantias();
  configurarPedidosProveedor();
  configurarModalProveedor();
  configurarConfirmacionPagosAdmin();
  cargarConfirmacionPagosAdmin();
  cargarDashboard();
  cargarReporteAdmin('weekly');
  cargarNotificacionesAdmin();
  window.setInterval(cargarNotificacionesAdmin, 15000);
  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) {
      cargarNotificacionesAdmin();
      cargarConfirmacionPagosAdmin();
    }
  });
});

// Pedidos a proveedor: agrupa por producto las unidades vendidas por encargo para
// registrar en una sola orden de compra las que se le piden al proveedor.
var pedidosProveedorEstado = {
  suppliers: [],
  pendingUnits: [],
  orders: [],
  seleccionadas: new Set(),
  costos: new Map()
};

function formatearPesosAdmin(valor) {
  return '$ ' + Number(valor || 0).toLocaleString('es-CO', { maximumFractionDigits: 0 });
}

function cargarPedidosProveedor() {
  fetch(API_BASE + '/api/admin/supplier-orders', {
    headers: { 'Authorization': 'Bearer ' + sessionToken }
  })
    .then(function(response) {
      return response.json().catch(function() { return {}; }).then(function(data) {
        if (!response.ok || !data.ok) {
          throw new Error(data.message || 'No se pudieron cargar los pedidos a proveedor.');
        }
        return data;
      });
    })
    .then(function(data) {
      var unidadesVigentes = new Set(data.pendingUnits.map(function(unidad) {
        return Number(unidad.id);
      }));
      // Al recargar se conservan las selecciones que siguen pendientes.
      pedidosProveedorEstado.seleccionadas.forEach(function(id) {
        if (!unidadesVigentes.has(id)) pedidosProveedorEstado.seleccionadas.delete(id);
      });
      pedidosProveedorEstado.suppliers = data.suppliers || [];
      pedidosProveedorEstado.pendingUnits = data.pendingUnits || [];
      pedidosProveedorEstado.orders = data.orders || [];
      renderSelectsPedidoProveedor();
      renderUnidadesPorPedir();
      renderHistorialPedidosProveedor();
      renderResumenPedidosProveedor();
    })
    .catch(function(error) {
      console.error('Error cargando pedidos a proveedor:', error);
      document.getElementById('listaUnidadesPorPedir').innerHTML =
        '<p class="texto-vacio">' + escaparHtmlAdmin(error.message) + '</p>';
      mostrarToast('error', error.message);
    });
}

function renderSelectsPedidoProveedor() {
  var selectProveedor = document.getElementById('provProveedor');
  var proveedorActual = selectProveedor.value;

  if (!pedidosProveedorEstado.suppliers.length) {
    selectProveedor.innerHTML = '<option value="">No hay proveedores: regístralo con el botón +</option>';
  } else {
    selectProveedor.innerHTML = '<option value="">Selecciona un proveedor</option>' +
      pedidosProveedorEstado.suppliers.map(function(proveedor) {
        return '<option value="' + Number(proveedor.id) + '">' +
          escaparHtmlAdmin(proveedor.name) + ' (' + escaparHtmlAdmin(proveedor.document) + ')' +
          '</option>';
      }).join('');
    if (proveedorActual) selectProveedor.value = proveedorActual;
  }
}

function obtenerGruposPorPedir() {
  var grupos = new Map();
  pedidosProveedorEstado.pendingUnits.forEach(function(unidad) {
    var grupo = grupos.get(unidad.productId);
    if (!grupo) {
      grupo = { productId: Number(unidad.productId), product: unidad.product, sku: unidad.sku, units: [] };
      grupos.set(unidad.productId, grupo);
    }
    grupo.units.push(unidad);
  });
  return Array.from(grupos.values());
}

function renderUnidadesPorPedir() {
  var contenedor = document.getElementById('listaUnidadesPorPedir');
  var grupos = obtenerGruposPorPedir();
  if (!grupos.length) {
    contenedor.innerHTML = '<p class="texto-vacio">No hay productos vendidos por encargo pendientes de pedir.</p>';
    actualizarTotalPedidoProveedor();
    return;
  }

  contenedor.innerHTML = grupos.map(function(grupo) {
    var seleccionadas = grupo.units.filter(function(unidad) {
      return pedidosProveedorEstado.seleccionadas.has(Number(unidad.id));
    }).length;
    var costo = pedidosProveedorEstado.costos.get(grupo.productId);
    var filas = grupo.units.map(function(unidad) {
      var id = Number(unidad.id);
      var nota = unidad.status === 'PEDIDO'
        ? '<span class="etiqueta-azul">La tienda lo marcó como pedido</span>'
        : '';
      return '<label class="unidad-por-pedir">' +
        '<input type="checkbox" data-unidad-proveedor="' + id + '"' +
          (pedidosProveedorEstado.seleccionadas.has(id) ? ' checked' : '') + '>' +
        '<span><strong>' + escaparHtmlAdmin(unidad.ticket) + '</strong> · ' +
          escaparHtmlAdmin(unidad.client) + ' · vendido ' + escaparHtmlAdmin(unidad.soldAt) +
        '</span>' + nota +
      '</label>';
    }).join('');

    return '<fieldset class="grupo-por-pedir" data-producto-proveedor="' + grupo.productId + '">' +
      '<legend class="cabecera-grupo-por-pedir">' +
        '<label class="todo-grupo-por-pedir">' +
          '<input type="checkbox" data-grupo-proveedor="' + grupo.productId + '"' +
            (seleccionadas === grupo.units.length ? ' checked' : '') + '>' +
          '<span><strong>' + escaparHtmlAdmin(grupo.product) + '</strong> ' +
          '<small>' + escaparHtmlAdmin(grupo.sku) + '</small></span>' +
        '</label>' +
        '<span class="contador-grupo-por-pedir">' + seleccionadas + ' de ' + grupo.units.length + ' unidad(es)</span>' +
        '<label class="costo-grupo-por-pedir">Costo unitario ' +
          '<input type="number" min="0" max="99999999" step="1" inputmode="numeric" ' +
            'data-costo-proveedor="' + grupo.productId + '" placeholder="$" ' +
            'value="' + (costo === undefined ? '' : escaparHtmlAdmin(costo)) + '">' +
        '</label>' +
      '</legend>' +
      '<div class="unidades-grupo-por-pedir">' + filas + '</div>' +
    '</fieldset>';
  }).join('');

  contenedor.querySelectorAll('[data-grupo-proveedor]').forEach(function(casilla) {
    var grupo = grupos.find(function(item) {
      return item.productId === Number(casilla.dataset.grupoProveedor);
    });
    var seleccionadas = grupo.units.filter(function(unidad) {
      return pedidosProveedorEstado.seleccionadas.has(Number(unidad.id));
    }).length;
    casilla.indeterminate = seleccionadas > 0 && seleccionadas < grupo.units.length;
  });
  actualizarTotalPedidoProveedor();
}

function obtenerLineasPedidoProveedor() {
  return obtenerGruposPorPedir()
    .map(function(grupo) {
      var unitIds = grupo.units
        .map(function(unidad) { return Number(unidad.id); })
        .filter(function(id) { return pedidosProveedorEstado.seleccionadas.has(id); });
      var costoTexto = pedidosProveedorEstado.costos.get(grupo.productId);
      return {
        productId: grupo.productId,
        product: grupo.product,
        unitIds: unitIds,
        unitCost: costoTexto === undefined || costoTexto === '' ? NaN : Number(costoTexto)
      };
    })
    .filter(function(linea) { return linea.unitIds.length > 0; });
}

function actualizarTotalPedidoProveedor() {
  var lineas = obtenerLineasPedidoProveedor();
  var resumen = document.getElementById('resumenPedidoProveedor');
  var boton = document.getElementById('botonRegistrarPedidoProveedor');
  var unidades = lineas.reduce(function(total, linea) { return total + linea.unitIds.length; }, 0);
  var faltanCostos = lineas.some(function(linea) {
    return !Number.isFinite(linea.unitCost) || linea.unitCost < 0;
  });
  var total = lineas.reduce(function(suma, linea) {
    return suma + (Number.isFinite(linea.unitCost) ? linea.unitCost * linea.unitIds.length : 0);
  }, 0);

  if (!unidades) {
    resumen.textContent = 'Selecciona las unidades que vas a pedir.';
  } else {
    resumen.textContent = unidades + ' unidad(es) de ' + lineas.length + ' producto(s) · Total ' +
      formatearPesosAdmin(total) + (faltanCostos ? ' · falta el costo de algún producto' : '');
  }
  boton.disabled = !unidades || faltanCostos || !pedidosProveedorEstado.suppliers.length;
}

function renderHistorialPedidosProveedor() {
  var tbody = document.getElementById('tablaPedidosProveedorBody');
  if (!pedidosProveedorEstado.orders.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="texto-vacio">Aún no hay pedidos a proveedor.</td></tr>';
    return;
  }
  poblarTabla('tablaPedidosProveedorBody', pedidosProveedorEstado.orders, function(orden) {
    var productos = orden.lines.map(function(linea) {
      return escaparHtmlAdmin(linea.quantity + ' × ' + linea.product);
    }).join('<br>') || '—';
    var enlazadas = orden.lines.reduce(function(total, linea) { return total + linea.linkedUnits; }, 0);
    var recibidas = orden.lines.reduce(function(total, linea) { return total + linea.receivedUnits; }, 0);
    var estadoRecepcion;
    if (orden.status === 'ANULADA') {
      estadoRecepcion = '<span class="etiqueta-rojo">Anulada</span>';
    } else if (!enlazadas) {
      estadoRecepcion = '<span class="etiqueta-azul">Compra de stock</span>';
    } else if (recibidas >= enlazadas) {
      estadoRecepcion = '<span class="etiqueta-verde">' + recibidas + ' / ' + enlazadas + ' recibidas</span>';
    } else {
      estadoRecepcion = '<span class="etiqueta-naranja">' + recibidas + ' / ' + enlazadas + ' recibidas</span>';
    }
    var notas = orden.notes ? '<br><small>' + escaparHtmlAdmin(orden.notes) + '</small>' : '';
    return '<td><strong>' + escaparHtmlAdmin(orden.reference) + '</strong></td>' +
      '<td>' + escaparHtmlAdmin(orden.createdAt) + '</td>' +
      '<td>' + escaparHtmlAdmin(orden.supplier) + notas + '</td>' +
      '<td>' + productos + '</td>' +
      '<td>' + estadoRecepcion + '</td>' +
      '<td>' + formatearPesosAdmin(orden.total) + '<br><small>' +
        escaparHtmlAdmin(String(orden.paymentMethod || '').toLowerCase()) + '</small></td>';
  });
}

function renderResumenPedidosProveedor() {
  var enCamino = pedidosProveedorEstado.orders.reduce(function(total, orden) {
    if (orden.status === 'ANULADA') return total;
    return total + orden.lines.reduce(function(suma, linea) {
      return suma + Math.max(linea.linkedUnits - linea.receivedUnits, 0);
    }, 0);
  }, 0);
  var mesActual = new Date().toISOString().slice(0, 7);
  var compradoMes = pedidosProveedorEstado.orders.reduce(function(total, orden) {
    return orden.status !== 'ANULADA' && String(orden.createdAt).slice(0, 7) === mesActual
      ? total + Number(orden.total)
      : total;
  }, 0);
  document.getElementById('provUnidadesPorPedir').textContent =
    String(pedidosProveedorEstado.pendingUnits.length);
  document.getElementById('provUnidadesEnCamino').textContent = String(enCamino);
  document.getElementById('provCompradoMes').textContent = formatearPesosAdmin(compradoMes);
}

async function registrarPedidoProveedor(event) {
  event.preventDefault();
  var boton = document.getElementById('botonRegistrarPedidoProveedor');
  var proveedorId = document.getElementById('provProveedor').value;
  var lineas = obtenerLineasPedidoProveedor();
  if (!proveedorId) {
    mostrarToast('error', 'Selecciona el proveedor al que le haces el pedido.');
    document.getElementById('provProveedor').focus();
    return;
  }
  if (!lineas.length) {
    mostrarToast('error', 'Selecciona al menos una unidad para pedir.');
    return;
  }
  var sinCosto = lineas.find(function(linea) {
    return !Number.isFinite(linea.unitCost) || linea.unitCost < 0;
  });
  if (sinCosto) {
    mostrarToast('error', 'Ingresa el costo unitario de ' + sinCosto.product + '.');
    var campoCosto = document.querySelector('[data-costo-proveedor="' + sinCosto.productId + '"]');
    if (campoCosto) campoCosto.focus();
    return;
  }

  boton.disabled = true;
  try {
    var response = await fetch(API_BASE + '/api/admin/supplier-orders', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        supplierId: Number(proveedorId),
        paymentMethod: document.getElementById('provMetodoPago').value,
        notes: document.getElementById('provNotas').value.trim(),
        lines: lineas.map(function(linea) {
          return { productId: linea.productId, unitCost: linea.unitCost, unitIds: linea.unitIds };
        })
      })
    });
    var data = await response.json().catch(function() { return {}; });
    if (!response.ok || !data.ok) {
      throw new Error(data.message || 'No se pudo registrar el pedido.');
    }
    lineas.forEach(function(linea) {
      linea.unitIds.forEach(function(id) { pedidosProveedorEstado.seleccionadas.delete(id); });
      pedidosProveedorEstado.costos.delete(linea.productId);
    });
    document.getElementById('provNotas').value = '';
    mostrarToast('success', data.message);
  } catch (error) {
    console.error('Error registrando pedido a proveedor:', error);
    mostrarToast('error', error.message);
  } finally {
    cargarPedidosProveedor();
  }
}

function configurarPedidosProveedor() {
  var formulario = document.getElementById('formPedidoProveedor');
  if (!formulario) return;
  formulario.addEventListener('submit', registrarPedidoProveedor);

  var lista = document.getElementById('listaUnidadesPorPedir');
  lista.addEventListener('change', function(event) {
    var casillaUnidad = event.target.closest('[data-unidad-proveedor]');
    var casillaGrupo = event.target.closest('[data-grupo-proveedor]');
    if (casillaUnidad) {
      var id = Number(casillaUnidad.dataset.unidadProveedor);
      if (casillaUnidad.checked) {
        pedidosProveedorEstado.seleccionadas.add(id);
      } else {
        pedidosProveedorEstado.seleccionadas.delete(id);
      }
      renderUnidadesPorPedir();
    } else if (casillaGrupo) {
      var productoId = Number(casillaGrupo.dataset.grupoProveedor);
      pedidosProveedorEstado.pendingUnits.forEach(function(unidad) {
        if (Number(unidad.productId) !== productoId) return;
        if (casillaGrupo.checked) {
          pedidosProveedorEstado.seleccionadas.add(Number(unidad.id));
        } else {
          pedidosProveedorEstado.seleccionadas.delete(Number(unidad.id));
        }
      });
      renderUnidadesPorPedir();
    }
  });
  // El costo se guarda mientras se escribe sin volver a dibujar la lista, para no
  // perder el foco del campo.
  lista.addEventListener('input', function(event) {
    var campoCosto = event.target.closest('[data-costo-proveedor]');
    if (!campoCosto) return;
    pedidosProveedorEstado.costos.set(Number(campoCosto.dataset.costoProveedor), campoCosto.value);
    actualizarTotalPedidoProveedor();
  });
}

function abrirModalProveedor() {
  var modal = document.getElementById('modalProveedor');
  var formulario = document.getElementById('formProveedor');
  formulario.reset();
  limpiarErroresProveedor();

  var departamento = document.getElementById('proveedorDepartamento');
  if (!departamento.options.length) {
    departamento.innerHTML = '<option value="">Selecciona un departamento</option>' +
      Object.keys(window.departamentosColombia || {}).sort(function(a, b) {
        return a.localeCompare(b, 'es');
      }).map(function(nombre) {
        return '<option value="' + escaparHtmlAdmin(nombre) + '">' + escaparHtmlAdmin(nombre) + '</option>';
      }).join('');
  }
  departamento.value = '';
  actualizarCiudadesProveedor();

  if (typeof modal.showModal === 'function') {
    modal.showModal();
  } else {
    modal.setAttribute('open', '');
  }
  document.getElementById('proveedorNombre').focus();
}

function cerrarModalProveedor() {
  var modal = document.getElementById('modalProveedor');
  if (typeof modal.close === 'function') {
    modal.close();
  } else {
    modal.removeAttribute('open');
  }
}

function actualizarCiudadesProveedor() {
  var departamento = document.getElementById('proveedorDepartamento').value;
  var ciudad = document.getElementById('proveedorCiudad');
  var ciudades = (window.departamentosColombia || {})[departamento] || [];
  ciudad.innerHTML = '<option value="">' +
    (departamento ? 'Selecciona una ciudad' : 'Primero elige el departamento') + '</option>' +
    ciudades.map(function(nombre) {
      return '<option value="' + escaparHtmlAdmin(nombre) + '">' + escaparHtmlAdmin(nombre) + '</option>';
    }).join('');
  ciudad.disabled = !departamento;
}

function limpiarErroresProveedor() {
  document.querySelectorAll('[data-error-proveedor]').forEach(function(error) {
    error.textContent = '';
    var campo = error.parentElement.querySelector('input, select');
    if (campo) campo.removeAttribute('aria-invalid');
  });
}

function mostrarErroresProveedor(errores) {
  var primerCampo = null;
  Object.keys(errores).forEach(function(clave) {
    var error = document.querySelector('[data-error-proveedor="' + clave + '"]');
    if (!error) return;
    error.textContent = errores[clave];
    var campo = error.parentElement.querySelector('input, select');
    if (campo) {
      campo.setAttribute('aria-invalid', 'true');
      if (!primerCampo) primerCampo = campo;
    }
  });
  if (primerCampo) primerCampo.focus();
  return Boolean(primerCampo);
}

function validarProveedor(datos) {
  var errores = {};
  if (datos.name.length < 3 || datos.name.length > 60) {
    errores.name = 'Ingresa el nombre o razón social (3 a 60 caracteres).';
  }
  var documentoValido = datos.documentType === 'NIT'
    ? /^\d{6,15}(-\d)?$/.test(datos.documentNumber)
    : /^\d{6,20}$/.test(datos.documentNumber);
  if (!documentoValido) {
    errores.documentNumber = datos.documentType === 'NIT'
      ? 'Ingresa el NIT con solo números, por ejemplo 900123456 o 900123456-7.'
      : 'El documento debe tener entre 6 y 20 números.';
  }
  if (!/^[+\d()\s-]{7,20}$/.test(datos.phone) || datos.phone.replace(/\D/g, '').length < 7) {
    errores.phone = 'Ingresa un teléfono válido con al menos 7 dígitos.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(datos.email)) {
    errores.email = 'Ingresa un correo electrónico válido.';
  }
  if (!datos.department) {
    errores.department = 'Selecciona el departamento del proveedor.';
  }
  if (datos.address && (datos.address.length < 5 || datos.address.length > 40)) {
    errores.address = 'La dirección debe tener entre 5 y 40 caracteres.';
  }
  return errores;
}

async function guardarProveedor(event) {
  event.preventDefault();
  limpiarErroresProveedor();
  var datos = {
    name: document.getElementById('proveedorNombre').value.trim().replace(/\s+/g, ' '),
    documentType: document.getElementById('proveedorTipoDoc').value,
    documentNumber: document.getElementById('proveedorDocumento').value.replace(/[\s.]/g, ''),
    phone: document.getElementById('proveedorTelefono').value.trim(),
    email: document.getElementById('proveedorCorreo').value.trim().toLowerCase(),
    department: document.getElementById('proveedorDepartamento').value,
    city: document.getElementById('proveedorCiudad').value,
    address: document.getElementById('proveedorDireccion').value.trim()
  };
  if (mostrarErroresProveedor(validarProveedor(datos))) return;

  var boton = document.getElementById('botonGuardarProveedor');
  boton.disabled = true;
  try {
    var response = await fetch(API_BASE + '/api/admin/proveedores', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + sessionToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(datos)
    });
    var data = await response.json().catch(function() { return {}; });
    if (!response.ok || !data.ok) {
      if (data.errors && mostrarErroresProveedor(data.errors)) return;
      throw new Error(data.message || 'No se pudo registrar el proveedor.');
    }

    pedidosProveedorEstado.suppliers.push(data.supplier);
    pedidosProveedorEstado.suppliers.sort(function(a, b) {
      return a.name.localeCompare(b.name, 'es');
    });
    renderSelectsPedidoProveedor();
    document.getElementById('provProveedor').value = String(data.supplier.id);
    actualizarTotalPedidoProveedor();
    cerrarModalProveedor();
    mostrarToast('success', data.message);
  } catch (error) {
    console.error('Error registrando proveedor:', error);
    mostrarToast('error', error.message);
  } finally {
    boton.disabled = false;
  }
}

function configurarModalProveedor() {
  var formulario = document.getElementById('formProveedor');
  if (!formulario) return;
  formulario.addEventListener('submit', guardarProveedor);
  document.getElementById('proveedorDepartamento')
    .addEventListener('change', actualizarCiudadesProveedor);
  formulario.addEventListener('input', function(event) {
    var error = event.target.parentElement.querySelector('[data-error-proveedor]');
    if (error) error.textContent = '';
    event.target.removeAttribute('aria-invalid');
  });
}
