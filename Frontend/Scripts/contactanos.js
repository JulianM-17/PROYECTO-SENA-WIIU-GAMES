(function () {
  const CONTACT_MAP_QUERY = encodeURIComponent(
    'Centro Comercial Meditrópoli, Cra. 11 #14-14, Sogamoso, Boyacá, Colombia',
  );
  const CONTACT_MAP_EMBED_URL = `https://www.google.com/maps?q=${CONTACT_MAP_QUERY}&z=17&output=embed`;
  const CONTACT_MAP_DIRECTIONS_URL = `https://www.google.com/maps/dir/?api=1&destination=${CONTACT_MAP_QUERY}`;
  let contactStylesheetPromise;
  const contactScriptUrl = document.currentScript?.src;

  function getContactStylesheetPath() {
    const scriptUrl = contactScriptUrl || new URL('/Scripts/contactanos.js', window.location.origin).href;
    return new URL('../Styles/contactanos.css', scriptUrl).href;
  }

  function loadContactStylesheet() {
    const href = getContactStylesheetPath();
    const existingLink = document.querySelector(`link[href="${href}"]`);
    if (existingLink?.sheet) return Promise.resolve();
    if (contactStylesheetPromise) return contactStylesheetPromise;

    const cssLink = existingLink || document.createElement('link');
    contactStylesheetPromise = new Promise((resolve, reject) => {
      cssLink.addEventListener('load', resolve, { once: true });
      cssLink.addEventListener('error', () => {
        reject(new Error(`No se pudo cargar la hoja de estilos: ${href}`));
      }, { once: true });

      if (!existingLink) {
        cssLink.rel = 'stylesheet';
        cssLink.href = href;
        document.head.appendChild(cssLink);
      }
    });
    return contactStylesheetPromise;
  }

  function ensureContactModal() {
    loadContactStylesheet()
      .then(createContactModal)
      .catch((error) => console.error(error));
  }

  function createContactModal() {
    if (!document.getElementById('contacto-panel')) {
      const panel = document.createElement('div');
      panel.id = 'contacto-panel';
      panel.className = 'panel-lateral';
      panel.innerHTML = `
        <button id="cerrar-panel" class="btn-cerrar" type="button" aria-label="Cerrar contacto">&times;</button>
        <div class="panel-header">
          <h2>Contáctanos</h2>
          <p>
            Si tienes alguna pregunta, inquietud o comentario, no dudes en
            comunicarte con nosotros. Nuestro equipo de atención al cliente
            estará encantado de ayudarte y brindarte la asistencia que
            necesites.
          </p>
        </div>
        <div class="panel-body">
          <div class="columna-principal-contacto">
          <div class="formulario-contacto">
            <div class="input-row">
              <div class="input-group">
                <label>Nombre</label>
                <input type="text" placeholder="Tu nombre" />
              </div>
              <div class="input-group">
                <label>Gmail</label>
                <input type="email" placeholder="Ej: tuemail@gmail.com" />
              </div>
            </div>
            <div class="input-group">
              <label>Teléfono</label>
              <input type="text" placeholder="Ej: 3001234567" />
            </div>
            <div class="input-group">
              <label>Agrega tu consulta</label>
              <textarea placeholder="Escribe tu consulta aquí" rows="4"></textarea>
            </div>
            <button type="button" class="btn-enviar">Enviar Consulta</button>
          </div>
          <section class="mapa-contacto" aria-labelledby="mapa-contacto-titulo">
            <div class="mapa-contacto-cabecera">
              <h3 id="mapa-contacto-titulo">¿Dónde estamos?</h3>
              <a
                href="${CONTACT_MAP_DIRECTIONS_URL}"
                class="btn-como-llegar"
                target="_blank"
                rel="noopener noreferrer"
              >Cómo llegar</a>
            </div>
            <div class="mapa-contacto-marco">
              <iframe
                id="mapa-contacto-iframe"
                title="Mapa de WiiU-Games en el Centro Comercial Meditrópoli, Sogamoso"
                data-src="${CONTACT_MAP_EMBED_URL}"
                loading="lazy"
                referrerpolicy="no-referrer-when-downgrade"
                allowfullscreen
              ></iframe>
            </div>
          </section>
          </div>
          <div class="info-contacto">
            <div class="info-card">
              <h4>DIRECCIÓN:</h4>
              <p>Centro Comercial Meditrópoli 1, Cra. 11 #14 - 14 Local 126, Sogamoso, Boyacá</p>
            </div>
            <div class="info-card">
              <h4>WHATSAPP:</h4>
              <div class="whatsapp-contactos">
                <a
                  href="https://wa.me/573046616081?text=Hola%2C%20quiero%20hacer%20una%20consulta"
                  class="whatsapp-contactanos"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Escribir por WhatsApp al +57 304 661 6081"
                >
                  <svg class="whatsapp-icono" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M20.5 11.8a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.4-4.7a8.5 8.5 0 1 1 16.1-4Z" />
                    <path d="M9 8.5c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.8 1.8c.1.2.1.4 0 .6l-.6.7c-.2.2-.2.3-.1.5.5.9 1.2 1.6 2.1 2.1.2.1.3.1.5-.1l.7-.8c.2-.2.4-.2.6-.1l1.8.8c.3.1.4.3.4.5 0 .3-.2 1.2-.7 1.6-.5.5-1.2.7-1.9.6-1.1-.2-2.5-.8-4-2.2-1.2-1.1-2-2.5-2.2-3.5-.2-.9 0-1.7.5-2.2.3-.3.7-.4 1-.4Z" />
                  </svg>
                  <span>+57 304 661 6081</span>
                </a>
                <a
                  href="https://wa.me/573206382798?text=Hola%2C%20quiero%20hacer%20una%20consulta"
                  class="whatsapp-contactanos"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Escribir por WhatsApp al +57 320 638 2798"
                >
                  <svg class="whatsapp-icono" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M20.5 11.8a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.4-4.7a8.5 8.5 0 1 1 16.1-4Z" />
                    <path d="M9 8.5c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.8 1.8c.1.2.1.4 0 .6l-.6.7c-.2.2-.2.3-.1.5.5.9 1.2 1.6 2.1 2.1.2.1.3.1.5-.1l.7-.8c.2-.2.4-.2.6-.1l1.8.8c.3.1.4.3.4.5 0 .3-.2 1.2-.7 1.6-.5.5-1.2.7-1.9.6-1.1-.2-2.5-.8-4-2.2-1.2-1.1-2-2.5-2.2-3.5-.2-.9 0-1.7.5-2.2.3-.3.7-.4 1-.4Z" />
                  </svg>
                  <span>+57 320 638 2798</span>
                </a>
              </div>
            </div>
            <div class="info-card">
              <h4>HORARIOS:</h4>
              <p>
                Lunes-Sabado: 8:00 a.m. – 12:30 p.m. 2:00–7:00 p.m.
              </p>
            </div>
            <div class="info-card">
              <h4>CORREO ELECTRÓNICO:</h4>
              <a href="mailto:wiiugames2026@gmail.com" class="correo-contactanos">wiiugames2026@gmail.com</a>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(panel);
    }

    if (!document.getElementById('terminos-panel')) {
      const panel = document.createElement('div');
      panel.id = 'terminos-panel';
      panel.className = 'panel-lateral';
      const termsAcceptAction = document.getElementById('aceptar-terminos')
        ? '<div class="terminos-acciones"><button id="aceptar-terminos-panel" class="btn-aceptar-terminos-panel" type="button">Aceptar y Continuar</button></div>'
        : '';
      panel.innerHTML = `
        <button id="cerrar-panel-terminos" class="btn-cerrar" type="button" aria-label="Cerrar términos y condiciones">&times;</button>
        <div class="panel-header">
          <h2 id="terminos-panel-titulo">Términos y Condiciones</h2>
          <p>Conoce las condiciones de uso de los servicios y productos de WiiU-Games.</p>
        </div>
        <div class="panel-body">
          <div class="terminos-contenido">
            <article class="termino-item">
              <h3>Aceptación del Servicio</h3>
              <p>Al crear una cuenta en la plataforma de WiiU-Games, usted manifiesta su conformidad con los presentes Términos y Condiciones, así como con nuestras políticas de entrega, garantías y privacidad de datos.</p>
            </article>
            <article class="termino-item">
              <h3>Registro y Seguridad de la Cuenta</h3>
              <p>El usuario es responsable de mantener la confidencialidad de su contraseña y de toda actividad realizada desde su cuenta. WiiU-Games no se hace responsable por accesos no autorizados derivados de negligencia en el resguardo de credenciales.</p>
            </article>
            <article class="termino-item">
              <h3>Garantías de Productos y Servicios</h3>
              <p>Todos nuestros computadores gamer, portátiles y consolas cuentan con un periodo de garantía de hasta 3 años según las especificaciones del fabricante y nuestros sellos autorizados de soporte técnico.</p>
            </article>
            <article class="termino-item">
              <h3>Protección y Tratamiento de Datos</h3>
              <p>Sus datos personales y direcciones de envío serán procesados bajo estrictos protocolos de cifrado y confidencialidad conforme a la legislación vigente de protección de datos personales.</p>
            </article>
          </div>
          ${termsAcceptAction}
        </div>
      `;
      document.body.appendChild(panel);
    }

    if (!document.getElementById('contacto-overlay')) {
      const overlay = document.createElement('div');
      overlay.id = 'contacto-overlay';
      overlay.className = 'overlay';
      document.body.appendChild(overlay);
    }

    const panel = document.getElementById('contacto-panel');
    const termsPanel = document.getElementById('terminos-panel');
    const overlay = document.getElementById('contacto-overlay');
    const closeBtn = document.getElementById('cerrar-panel');
    const termsCloseBtn = document.getElementById('cerrar-panel-terminos');

    function closePanels(event) {
      if (event) event.preventDefault();
      panel.classList.remove('activo');
      termsPanel.classList.remove('activo');
      overlay.classList.remove('activo');
    }

    function openPanel(targetPanel, event) {
      if (event) event.preventDefault();
      const wasActive = targetPanel.classList.contains('activo');
      closePanels();
      if (!wasActive) {
        targetPanel.classList.add('activo');
        overlay.classList.add('activo');
        // El mapa solo se descarga la primera vez que se abre Contáctanos.
        const mapFrame = targetPanel.querySelector('#mapa-contacto-iframe');
        if (mapFrame && !mapFrame.src) mapFrame.src = mapFrame.dataset.src;
      }
    }

    document.querySelectorAll('#btn-abrir-contacto, .link-contacto, a[href*="contactanos.html"]').forEach((button) => {
      button.removeEventListener('click', button._contactModalHandler || null);
      const handler = (event) => {
        const href = button.getAttribute('href') || '';
        if (href && !href.includes('contactanos.html') && href !== '#') {
          return;
        }
        openPanel(panel, event);
      };
      button._contactModalHandler = handler;
      button.addEventListener('click', handler);
    });

    document.querySelectorAll('.link-terminos').forEach((button) => {
      button.removeEventListener('click', button._termsModalHandler || null);
      const handler = (event) => openPanel(termsPanel, event);
      button._termsModalHandler = handler;
      button.addEventListener('click', handler);
    });

    document.removeEventListener('click', document._termsLinkDelegate);
    document._termsLinkDelegate = (event) => {
      const termsLink = event.target.closest('.link-terminos');
      if (termsLink) openPanel(termsPanel, event);
    };
    document.addEventListener('click', document._termsLinkDelegate);

    closeBtn?.removeEventListener('click', closeBtn._contactCloseHandler || null);
    closeBtn._contactCloseHandler = closePanels;
    closeBtn?.addEventListener('click', closeBtn._contactCloseHandler);

    termsCloseBtn?.removeEventListener('click', termsCloseBtn._termsCloseHandler || null);
    termsCloseBtn._termsCloseHandler = closePanels;
    termsCloseBtn?.addEventListener('click', termsCloseBtn._termsCloseHandler);

    overlay?.removeEventListener('click', overlay._contactOverlayHandler || null);
    overlay._contactOverlayHandler = closePanels;
    overlay?.addEventListener('click', overlay._contactOverlayHandler);

    document.body.dataset.contactModalReady = 'true';
  }

  document.addEventListener('DOMContentLoaded', ensureContactModal);
  document.addEventListener('footer-normalized', ensureContactModal);
})();