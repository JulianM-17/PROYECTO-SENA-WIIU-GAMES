(function () {
  "use strict";

  const STORAGE_KEY = "wiiu_a11y_preferences";
  const MODES = [
    "dark-mode",
    "large-text",
    "high-contrast",
    "grayscale",
    "underline-links",
    "reduced-motion",
  ];
  let preferences = loadPreferences();
  let isMenuOpen = false;
  const largeTextElements = new Map();
  let largeTextObserver = null;
  let largeTextResizeTimer = null;
  let largeTextScale = loadLargeTextScale();
  let confirmationDialogCount = 0;

  function mostrarDialogoPersonalizado({
    titulo,
    mensaje,
    textoConfirmar,
    textoCancelar,
    icono,
  }) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "confirmacion-sesion-dialog";
      const dialogId = ++confirmationDialogCount;
      const tituloId = `confirmacion-sesion-titulo-${dialogId}`;
      const mensajeId = `confirmacion-sesion-mensaje-${dialogId}`;
      dialog.setAttribute("aria-labelledby", tituloId);
      dialog.setAttribute("aria-describedby", mensajeId);
      dialog.innerHTML = `
        <form method="dialog" class="confirmacion-sesion-contenido">
          <div class="confirmacion-sesion-cabecera">
            <span class="confirmacion-sesion-icono" aria-hidden="true">
              <i></i>
            </span>
            <div>
              <h2 id="${tituloId}"></h2>
              <p id="${mensajeId}"></p>
            </div>
          </div>
          <div class="confirmacion-sesion-acciones"></div>
        </form>
      `;

      dialog.querySelector(`#${tituloId}`).textContent = titulo;
      dialog.querySelector(`#${mensajeId}`).textContent = mensaje;
      dialog.querySelector(".confirmacion-sesion-icono i").className = icono;

      const acciones = dialog.querySelector(".confirmacion-sesion-acciones");
      if (textoCancelar) {
        const botonCancelar = document.createElement("button");
        botonCancelar.className = "confirmacion-sesion-cancelar";
        botonCancelar.type = "submit";
        botonCancelar.value = "cancel";
        botonCancelar.autofocus = true;
        botonCancelar.textContent = textoCancelar;
        acciones.appendChild(botonCancelar);
      }

      const botonConfirmar = document.createElement("button");
      botonConfirmar.className = "confirmacion-sesion-confirmar";
      botonConfirmar.type = "submit";
      botonConfirmar.value = "confirm";
      botonConfirmar.autofocus = !textoCancelar;
      botonConfirmar.textContent = textoConfirmar;
      acciones.appendChild(botonConfirmar);

      dialog.addEventListener("close", () => {
        const confirmed = dialog.returnValue === "confirm";
        dialog.remove();
        resolve(confirmed);
      });

      document.body.appendChild(dialog);
      dialog.showModal();
    });
  }

  window.mostrarConfirmacion = function (
    mensaje,
    {
      titulo = "Confirmar acción",
      textoConfirmar = "Sí, continuar",
      textoCancelar = "Cancelar",
      icono = "fi fi-rr-exclamation",
    } = {},
  ) {
    return mostrarDialogoPersonalizado({
      titulo,
      mensaje,
      textoConfirmar,
      textoCancelar,
      icono,
    });
  };

  window.mostrarMensaje = function (
    mensaje,
    {
      titulo = "Aviso",
      textoAceptar = "Entendido",
      icono = "fi fi-rr-info",
    } = {},
  ) {
    return mostrarDialogoPersonalizado({
      titulo,
      mensaje,
      textoConfirmar: textoAceptar,
      textoCancelar: "",
      icono,
    });
  };

  window.confirmarCierreSesion = function () {
    return window.mostrarConfirmacion(
      "¿Estás seguro de que deseas cerrar sesión?",
      {
        titulo: "Cerrar sesión",
        textoConfirmar: "Sí, cerrar sesión",
        icono: "fi fi-rr-sign-out-alt",
      },
    );
  };

  function loadPreferences() {
    const defaults = Object.fromEntries(MODES.map((mode) => [mode, false]));
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      const legacyMode = localStorage.getItem("wiiu_a11y_active_mode");
      if (legacyMode === "large-text") defaults["large-text"] = true;
      if (legacyMode === "high-contrast") defaults["high-contrast"] = true;
      if (legacyMode === "grayscale") defaults.grayscale = true;
      const savedScale = Number(saved["large-text-scale"]);
      if (Number.isFinite(savedScale) && savedScale === 100) {
        defaults["large-text"] = false;
      }
      return {
        ...defaults,
        ...Object.fromEntries(
          MODES.map((mode) => [mode, saved[mode] === true]),
        ),
      };
    } catch (error) {
      return defaults;
    }
  }

  function loadLargeTextScale() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      const scale = Number(saved["large-text-scale"]);
      if (Number.isFinite(scale) && scale >= 100 && scale <= 150) return scale;

      const legacyMode = localStorage.getItem("wiiu_a11y_active_mode");
      if (saved["large-text"] === true || legacyMode === "large-text") return 115;
    } catch (error) {}
    return 100;
  }

  function savePreferences() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          ...preferences,
          "large-text-scale": largeTextScale,
        }),
      );
      localStorage.removeItem("wiiu_a11y_active_mode");
    } catch (error) {}
  }

  function applyPreferences() {
    const root = document.documentElement;
    const body = document.body;
    const theme = preferences["dark-mode"] ? "dark" : "light";
    root.dataset.theme = theme;
    body.dataset.theme = theme;
    MODES.forEach((mode) => {
      const className = `a11y-mode-${mode}`;
      root.classList.toggle(className, preferences[mode]);
      body.classList.toggle(className, preferences[mode]);
    });
    applyLargeText(preferences["large-text"], largeTextScale);

    const hasActivePreference = MODES.some((mode) => preferences[mode]);
    document
      .getElementById("a11y-trigger-btn")
      ?.classList.toggle("has-active-mode", hasActivePreference);
    document.querySelectorAll(".a11y-option-item").forEach((item) => {
      item.classList.toggle(
        "selected",
        preferences[item.dataset.mode] === true,
      );
      item.setAttribute(
        "aria-pressed",
        String(preferences[item.dataset.mode] === true),
      );
    });
    updateTextSizeLabel(largeTextScale);
  }

  function updateTextSizeLabel(scale) {
    const label = document.getElementById("a11y-text-size-value");
    const slider = document.getElementById("a11y-text-size-range");
    if (label) label.textContent = `${scale}%`;
    if (slider) {
      slider.value = String(scale);
      slider.setAttribute("aria-valuetext", `${scale} por ciento`);
      slider.style.setProperty(
        "--a11y-range-progress",
        `${((scale - 100) / 50) * 100}%`,
      );
    }
  }

  function hasDirectText(element) {
    return Array.from(element.childNodes).some(
      (node) =>
        node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0,
    );
  }

  function scaleTextIn(root) {
    const elements = [
      ...(root instanceof HTMLElement ? [root] : []),
      ...root.querySelectorAll("*"),
    ].filter((element) => {
      if (!(element instanceof HTMLElement)) return false;

      const scalableControlText = element.matches(
        ".botones-inferiores-izq .btn-linea, .botones-inferiores-izq .btn-negro-secundario, .menu-lateral .boton-menu > span, .seccion-carrito button.acordeon > p, .panel-descuento .input-descuento, .panel-descuento .btn-aplicar-descuento, .panel-descuento .btn-quitar-descuento, #gridProductos .btn-agregar-carrito",
      );
      const excludedButtonSelector =
        ".boton-amarillo, .btn-linea, .btn-negro, .btn-negro-secundario, .btn-pago-amarillo, .btn-pago-naranja, .btn-pago-blanco, .btn-aplicar-descuento, .btn-quitar-descuento";

      return (
        !element.closest("#a11y-trigger-btn") &&
        !element.closest("#a11y-menu") &&
        (!element.closest("button, input, select, textarea") ||
          scalableControlText) &&
        (!element.matches("button, input, select, textarea") ||
          scalableControlText) &&
        (!element.closest(
          ".celda-cantidad-wrapper, .celda-acciones, .botones-inferiores-izq, .grupo-btn-izq, .panel-descuento",
        ) ||
          scalableControlText) &&
        (!element.matches(excludedButtonSelector) || scalableControlText) &&
        (!element.closest(excludedButtonSelector) || scalableControlText) &&
        !element.matches("script, style, noscript, template") &&
        (hasDirectText(element) ||
          element.matches(".panel-descuento .input-descuento")) &&
        !largeTextElements.has(element)
      );
    });
    const snapshots = elements.map((element) => ({
      element,
      fontSize: Number.parseFloat(window.getComputedStyle(element).fontSize),
      inlineFontSize: element.style.getPropertyValue("font-size"),
      inlinePriority: element.style.getPropertyPriority("font-size"),
    }));

    snapshots.forEach(
      ({ element, fontSize, inlineFontSize, inlinePriority }) => {
        if (!Number.isFinite(fontSize)) return;
        const scaledFontSize = fontSize * (largeTextScale / 100);
        largeTextElements.set(element, {
          baseFontSize: fontSize,
          inlineFontSize,
          inlinePriority,
        });
        element.style.setProperty(
          "font-size",
          `${scaledFontSize}px`,
          "important",
        );
      },
    );
  }

  function restoreTextIn(root, removeSnapshots = true) {
    largeTextElements.forEach(
      ({ inlineFontSize, inlinePriority }, element) => {
        if (element !== root && !root.contains(element)) return;
        if (inlineFontSize) {
          element.style.setProperty(
            "font-size",
            inlineFontSize,
            inlinePriority,
          );
        } else {
          element.style.removeProperty("font-size");
        }
        if (removeSnapshots) largeTextElements.delete(element);
      },
    );
  }

  function applyLargeTextScale() {
    largeTextElements.forEach(({ baseFontSize }, element) => {
      const scaledFontSize = baseFontSize * (largeTextScale / 100);
      element.style.setProperty(
        "font-size",
        `${scaledFontSize}px`,
        "important",
      );
    });
  }

  function hasScaledTextAncestor(element) {
    let ancestor = element.parentElement;
    while (ancestor) {
      if (largeTextElements.has(ancestor)) return true;
      ancestor = ancestor.parentElement;
    }
    return false;
  }

  function applyLargeText(enabled, scale = largeTextScale) {
    largeTextScale = scale;
    if (enabled) {
      restoreTextIn(document.body, false);
      scaleTextIn(document.body);
      applyLargeTextScale();
      if (!largeTextObserver) {
        largeTextObserver = new MutationObserver((mutations) => {
          mutations.forEach((mutation) => {
            mutation.removedNodes.forEach((node) => {
              if (
                node instanceof HTMLElement &&
                !document.body.contains(node)
              ) {
                restoreTextIn(node);
              }
            });
            mutation.addedNodes.forEach((node) => {
              const root =
                node instanceof HTMLElement ? node : mutation.target;
              if (
                root instanceof HTMLElement &&
                !root.closest("#a11y-trigger-btn") &&
                !root.parentElement?.closest("#a11y-trigger-btn") &&
                !hasScaledTextAncestor(root)
              ) {
                scaleTextIn(root);
              }
            });
          });
        });
        largeTextObserver.observe(document.body, {
          childList: true,
          subtree: true,
        });
      }
      return;
    }

    largeTextObserver?.disconnect();
    largeTextObserver = null;
    restoreTextIn(document.body);
  }

  function refreshLargeTextAfterResize() {
    if (!preferences["large-text"]) return;
    window.clearTimeout(largeTextResizeTimer);
    largeTextResizeTimer = window.setTimeout(() => {
      if (!preferences["large-text"]) return;
      document.documentElement.classList.add("a11y-text-resizing");
      restoreTextIn(document.body);
      applyLargeText(true);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          document.documentElement.classList.remove("a11y-text-resizing");
        });
      });
    }, 100);
  }

  function resetPreferences() {
    MODES.forEach((mode) => {
      preferences[mode] = false;
    });
    largeTextScale = 100;
    savePreferences();
    applyPreferences();
    const slider = document.getElementById("a11y-text-size-range");
    if (slider) {
      slider.value = "100";
      slider.style.setProperty(
        "--a11y-range-progress",
        "0%",
      );
      updateTextSizeLabel(100);
    }
  }

  function createUI() {
    if (document.getElementById("a11y-trigger-btn")) return;

    const trigger = document.createElement("button");
    trigger.id = "a11y-trigger-btn";
    trigger.type = "button";
    trigger.setAttribute("aria-label", "Abrir opciones de accesibilidad");
    trigger.setAttribute("title", "Opciones de accesibilidad");
    trigger.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1.1 0 2 .9 2 2s-.9 2-2 2-2-.9-2-2 .9-2 2-2zm9 7h-6v13h-2v-6h-2v6H9V9H3V7h18v2z"/></svg>';

    const menu = document.createElement("div");
    menu.id = "a11y-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Opciones de accesibilidad");
    menu.innerHTML = `
      <div class="a11y-menu-header">
        <span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1.1 0 2 .9 2 2s-.9 2-2 2-2-.9-2-2 .9-2 2-2zm9 7h-6v13h-2v-6h-2v6H9V9H3V7h18v2z"/></svg>Accesibilidad</span>
        <button class="a11y-menu-close" id="a11y-close-btn" type="button" aria-label="Cerrar">&times;</button>
      </div>
      <p class="a11y-menu-help">Activa una o varias ayudas para adaptar la página.</p>
      <div class="a11y-options-list">
        <button class="a11y-option-item" type="button" data-mode="dark-mode"><span><b aria-hidden="true">◐</b> Modo oscuro</span><span class="a11y-switch"></span></button>
        <div class="a11y-text-size-control">
          <div class="a11y-text-size-title">
            <span><b aria-hidden="true">A+</b> Texto grande</span>
            <strong id="a11y-text-size-value">${largeTextScale}%</strong>
          </div>
          <input
            id="a11y-text-size-range"
            class="a11y-text-size-range"
            type="range"
            min="100"
            max="150"
            step="5"
            value="${largeTextScale}"
            aria-label="Tamaño de letra"
            aria-valuetext="${largeTextScale} por ciento"
          />
          <div class="a11y-text-size-limits" aria-hidden="true">
            <span>Más pequeño</span>
            <span>Más grande</span>
          </div>
        </div>
        <button class="a11y-option-item" type="button" data-mode="high-contrast"><span><b aria-hidden="true">◑</b> Alto contraste</span><span class="a11y-switch"></span></button>
        <button class="a11y-option-item" type="button" data-mode="grayscale"><span><b aria-hidden="true">◒</b> Escala de grises</span><span class="a11y-switch"></span></button>
        <button class="a11y-option-item" type="button" data-mode="underline-links"><span><b aria-hidden="true">U</b> Subrayar enlaces</span><span class="a11y-switch"></span></button>
        <button class="a11y-option-item" type="button" data-mode="reduced-motion"><span><b aria-hidden="true">||</b> Reducir movimiento</span><span class="a11y-switch"></span></button>
      </div>
      <button class="a11y-reset-btn" id="a11y-reset-btn" type="button">Restablecer opciones</button>
    `;

    document.body.append(trigger, menu);

    const closeMenu = () => {
      isMenuOpen = false;
      menu.classList.remove("a11y-open");
      trigger.setAttribute("aria-expanded", "false");
    };

    trigger.setAttribute("aria-expanded", "false");
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      isMenuOpen = !isMenuOpen;
      menu.classList.toggle("a11y-open", isMenuOpen);
      trigger.setAttribute("aria-expanded", String(isMenuOpen));
    });

    menu.querySelector("#a11y-close-btn").addEventListener("click", closeMenu);
    menu
      .querySelector("#a11y-reset-btn")
      .addEventListener("click", resetPreferences);
    const textSizeSlider = menu.querySelector("#a11y-text-size-range");
    if (textSizeSlider) {
      textSizeSlider.style.setProperty(
        "--a11y-range-progress",
        `${((largeTextScale - 100) / 50) * 100}%`,
      );
      textSizeSlider.addEventListener("input", (event) => {
        const scale = Number(event.target.value);
        largeTextScale = scale;
        preferences["large-text"] = scale !== 100;
        textSizeSlider.style.setProperty(
          "--a11y-range-progress",
          `${((scale - 100) / 50) * 100}%`,
        );
        textSizeSlider.setAttribute("aria-valuetext", `${scale} por ciento`);
        updateTextSizeLabel(scale);
        savePreferences();
        applyPreferences();
      });
    }
    menu.querySelectorAll(".a11y-option-item").forEach((item) => {
      item.addEventListener("click", () => {
        const mode = item.dataset.mode;
        preferences[mode] = !preferences[mode];
        savePreferences();
        applyPreferences();
      });
    });

    document.addEventListener("click", (event) => {
      if (
        isMenuOpen &&
        !menu.contains(event.target) &&
        event.target !== trigger
      )
        closeMenu();
    });
  }

  function setupMobileMenu() {
    const navbar = document.querySelector(".menu-principal");
    const menu = navbar?.querySelector(".contenido-menu");
    if (!navbar || !menu || navbar.dataset.mobileMenuReady === "true") return;
    const userIcons = menu.querySelector(".iconos-usuario");
    const topBar = navbar.parentElement?.querySelector(".barra-superior");
    const topBarParent = topBar?.parentElement;
    const topBarNextSibling = topBar?.nextSibling;

    // Crea los controles para abrir y cerrar el menú en pantallas pequeñas.
    const actions = document.createElement("div");
    actions.className = "menu-movil-acciones";
    navbar.appendChild(actions);

    const menuButton = document.createElement("button");
    menuButton.className = "menu-movil-boton";
    menuButton.type = "button";
    menuButton.setAttribute("aria-label", "Abrir menú");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-controls", "menu-navegacion");
    menuButton.innerHTML = "<span></span><span></span><span></span>";
    navbar.appendChild(menuButton);
    menu.id = "menu-navegacion";

    const closeButton = document.createElement("button");
    closeButton.className = "menu-movil-cerrar";
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Cerrar menú");
    closeButton.innerHTML = "&times;";
    menu.prepend(closeButton);

    const overlay = document.createElement("button");
    overlay.className = "menu-movil-overlay";
    overlay.type = "button";
    overlay.setAttribute("aria-label", "Cerrar menú");
    document.body.appendChild(overlay);

    // Mantiene sincronizado el estado visual y accesible del menú.
    function setMenuOpen(isOpen) {
      navbar.classList.toggle("menu-movil-abierto", isOpen);
      menuButton.setAttribute("aria-expanded", String(isOpen));
      menuButton.setAttribute(
        "aria-label",
        isOpen ? "Cerrar menú" : "Abrir menú",
      );
      document.body.classList.toggle("menu-movil-bloqueo", isOpen);
    }

    // Cierra el menú al navegar, tocar fuera, pulsar Escape o volver a escritorio.
    menuButton.addEventListener("click", () => {
      setMenuOpen(!navbar.classList.contains("menu-movil-abierto"));
    });
    closeButton.addEventListener("click", () => setMenuOpen(false));
    overlay.addEventListener("click", () => setMenuOpen(false));
    menu.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setMenuOpen(false));
    });
    topBar?.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setMenuOpen(false));
    });

    // Reubica los iconos y la información superior según el tamaño de pantalla.
    function syncMobileLayout() {
      if (window.innerWidth <= 768) {
        if (userIcons && userIcons.parentElement !== actions) {
          actions.appendChild(userIcons);
        }
        if (topBar && topBar.parentElement !== menu) {
          menu.appendChild(topBar);
        }
        return;
      }

      if (userIcons && userIcons.parentElement !== menu) {
        menu.appendChild(userIcons);
      }
      if (topBar && topBar.parentElement !== topBarParent) {
        topBarParent.insertBefore(
          topBar,
          topBarNextSibling?.parentElement === topBarParent
            ? topBarNextSibling
            : null,
        );
      }
      setMenuOpen(false);
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setMenuOpen(false);
    });
    window.addEventListener("resize", syncMobileLayout);
    syncMobileLayout();

    // Evita inicializar los controles más de una vez.
    navbar.dataset.mobileMenuReady = "true";
  }

  function initialize() {
    createUI();
    applyPreferences();
    setupMobileMenu();
    setupSessionHeader();
    window.addEventListener("resize", refreshLargeTextAfterResize);

    // Ocultar burbuja del carrito si no tiene productos
    document.querySelectorAll(".burbuja-carrito").forEach((burbuja) => {
      const texto = burbuja.textContent.trim();
      if (!texto || texto === "0") {
        burbuja.textContent = "";
        burbuja.style.display = "none";
      }
    });

    setupNotificationWatcher();
  }

  function setupSessionHeader() {
    let user;
    try {
      user = JSON.parse(
        sessionStorage.getItem("wiiu_usuario_activo") || "null",
      );
    } catch (error) {
      return;
    }
    if (!user?.token) return;

    document.body.classList.add("usuario-autenticado");
    const homeLink = document.querySelector(".seccion-logo a");
    const baseUrl = homeLink?.href || document.baseURI;
    const destinations = {
      Administrador: "Pages/Administrador/index.html",
      Trabajador: "Pages/Empleado/index.html",
      Cliente: "Pages/panel_usuario.html",
      Proveedor: "Pages/panel_usuario.html",
    };
    const role = String(user.rol || "").trim().toLowerCase();
    const isAdmin = role.includes("admin");
    const isEmployee = role === "trabajador";
    const destination = new URL(
      (isAdmin ? destinations.Administrador : destinations[user.rol]) ||
        destinations.Cliente,
      baseUrl,
    ).href;
    const profileDestination = new URL("Pages/panel_usuario.html", baseUrl).href;
    const loginDestination = new URL("Pages/Login.html", baseUrl).href;
    const initials = String(user.nombre || "Usuario")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join("");
    const profilePhoto = String(user.fotoPerfil || "");
    const hasProfilePhoto =
      /^\/Assets\/uploads\/perfiles\/[a-f0-9]{32}\.(?:jpg|png|webp|gif)$/i.test(
        profilePhoto,
      );
    const existingAvatar = document.querySelector(".foto-perfil");
    const hasProfileMenu =
      isAdmin || isEmployee || ["cliente", "proveedor"].includes(role);
    const avatar = document.createElement(hasProfileMenu ? "button" : "a");
    avatar.className = "avatar-sesion";
    if (hasProfileMenu) {
      avatar.type = "button";
      avatar.setAttribute("aria-haspopup", "menu");
      avatar.setAttribute("aria-expanded", "false");
    } else {
      avatar.href = destination;
    }
    avatar.title = user.nombre || "Mi cuenta";
    avatar.setAttribute(
      "aria-label",
      hasProfileMenu
        ? `Abrir opciones de perfil de ${user.nombre || "usuario"}`
        : `Abrir cuenta de ${user.nombre || "usuario"}`,
    );
    avatar.textContent = hasProfilePhoto ? "" : initials || "U";
    avatar.classList.toggle("tiene-foto", hasProfilePhoto);
    if (hasProfilePhoto) {
      avatar.style.backgroundImage = `url("${profilePhoto}")`;
      avatar.style.backgroundPosition = "center";
      avatar.style.backgroundSize = "cover";
    }

    let profileMenu;
    if (hasProfileMenu) {
      const wrapper = document.createElement("div");
      wrapper.className = "menu-perfil-cliente";
      wrapper.appendChild(avatar);

      profileMenu = document.createElement("div");
      profileMenu.id = "menu-perfil-cliente";
      profileMenu.className = "desplegable-perfil-cliente";
      profileMenu.setAttribute("role", "menu");
      profileMenu.setAttribute("aria-hidden", "true");
      avatar.setAttribute("aria-controls", profileMenu.id);

      const panelLink = document.createElement("a");
      panelLink.href = isAdmin || isEmployee ? profileDestination : destination;
      panelLink.setAttribute("role", "menuitem");
      const panelIcon = document.createElement("i");
      panelIcon.className = "fi fi-rr-user";
      panelIcon.setAttribute("aria-hidden", "true");
      const panelLabel = document.createElement("span");
      panelLabel.textContent = isAdmin || isEmployee
        ? "Ir a mi perfil"
        : "Ir al panel de usuario";
      panelLink.append(panelIcon, panelLabel);

      if (isAdmin) {
        const adminLink = document.createElement("a");
        adminLink.href = destination;
        adminLink.setAttribute("role", "menuitem");
        const adminIcon = document.createElement("i");
        adminIcon.className = "fi fi-rr-settings";
        adminIcon.setAttribute("aria-hidden", "true");
        const adminLabel = document.createElement("span");
        adminLabel.textContent = "Ir al panel admin";
        adminLink.append(adminIcon, adminLabel);
        profileMenu.appendChild(panelLink);
        profileMenu.appendChild(adminLink);
      } else {
        profileMenu.appendChild(panelLink);
        if (isEmployee) {
          const employeeLink = document.createElement("a");
          employeeLink.href = destination;
          employeeLink.setAttribute("role", "menuitem");
          const employeeIcon = document.createElement("i");
          employeeIcon.className = "fi fi-rr-briefcase";
          employeeIcon.setAttribute("aria-hidden", "true");
          const employeeLabel = document.createElement("span");
          employeeLabel.textContent = "Ir al panel trabajador";
          employeeLink.append(employeeIcon, employeeLabel);
          profileMenu.appendChild(employeeLink);
        }
      }

      const separator = document.createElement("div");
      separator.className = "separador-perfil-cliente";
      separator.setAttribute("role", "separator");

      const logoutButton = document.createElement("button");
      logoutButton.type = "button";
      logoutButton.setAttribute("role", "menuitem");
      const logoutIcon = document.createElement("i");
      logoutIcon.className = "fi fi-rr-sign-out-alt";
      logoutIcon.setAttribute("aria-hidden", "true");
      const logoutLabel = document.createElement("span");
      logoutLabel.textContent = "Cerrar sesión";
      logoutButton.append(logoutIcon, logoutLabel);

      profileMenu.append(separator, logoutButton);
      wrapper.appendChild(profileMenu);

      avatar.addEventListener("click", () => {
        const isOpen = profileMenu.classList.toggle("abierto");
        avatar.setAttribute("aria-expanded", String(isOpen));
        profileMenu.setAttribute("aria-hidden", String(!isOpen));
      });

      document.addEventListener("click", (event) => {
        if (!wrapper.contains(event.target)) {
          profileMenu.classList.remove("abierto");
          avatar.setAttribute("aria-expanded", "false");
          profileMenu.setAttribute("aria-hidden", "true");
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          profileMenu.classList.remove("abierto");
          avatar.setAttribute("aria-expanded", "false");
          profileMenu.setAttribute("aria-hidden", "true");
          avatar.focus();
        }
      });

      logoutButton.addEventListener("click", async () => {
        if (!(await window.confirmarCierreSesion())) {
          return;
        }

        const token =
          user.token ||
          sessionStorage.getItem("sessionToken") ||
          localStorage.getItem("sessionToken");
        if (token) {
          if (["cliente", "proveedor"].includes(role)) {
            try {
              const favoritesResponse = await fetch(
                "http://localhost:3000/api/my-favorites",
                {
                  method: "DELETE",
                  headers: { Authorization: `Bearer ${token}` },
                },
              );
              const favoritesData = await favoritesResponse
                .json()
                .catch(() => ({}));
              if (!favoritesResponse.ok || !favoritesData.ok) {
                throw new Error(
                  favoritesData.message || "No se pudieron eliminar tus favoritos.",
                );
              }

              const panelData = JSON.parse(
                localStorage.getItem("wiiu_user_panel_data") || "{}",
              );
              if (
                !panelData ||
                typeof panelData !== "object" ||
                Array.isArray(panelData)
              ) {
                throw new Error("Los datos locales de favoritos no son válidos.");
              }
              panelData.favorites = [];
              localStorage.setItem(
                "wiiu_user_panel_data",
                JSON.stringify(panelData),
              );
            } catch (error) {
              console.error("No se pudieron eliminar los favoritos:", error);
              await window.mostrarMensaje(
                error.message || "No se pudieron eliminar tus favoritos.",
                { titulo: "No se pudieron eliminar los favoritos" },
              );
              return;
            }
          }

          try {
            const response = await fetch("http://localhost:3000/api/session", {
              method: "DELETE",
              headers: { Authorization: `Bearer ${token}` },
            });
            if (!response.ok && response.status !== 401) {
              console.error("No se pudo invalidar la sesión en el servidor.");
            }
          } catch (error) {
            console.error("No se pudo invalidar la sesión en el servidor:", error);
          }
        }

        sessionStorage.removeItem("wiiu_usuario_activo");
        sessionStorage.removeItem("sessionToken");
        localStorage.removeItem("sessionToken");
        // El carrito queda guardado por usuario para restaurarlo al volver a iniciar sesión.
        window.location.href = loginDestination;
      });

      if (existingAvatar) {
        existingAvatar.replaceWith(wrapper);
      } else {
        const userIcons = document.querySelector(".iconos-usuario");
        if (userIcons) userIcons.appendChild(wrapper);
      }
      return;
    }

    if (existingAvatar) {
      existingAvatar.replaceWith(avatar);
    } else {
      const userIcons = document.querySelector(".iconos-usuario");
      if (userIcons) userIcons.appendChild(avatar);
    }
  }

  function setupNotificationWatcher() {
    let updateTimer = null;

    function adjustPosition() {
      const activeToasts = document.querySelectorAll(
        ".toast, .notificacion-alerta, .toast-notification, .contenedor-notificacion .toast, .contenedor-toast .toast, #toastContainer .toast",
      );

      if (!activeToasts || activeToasts.length === 0) {
        document.documentElement.style.setProperty("--a11y-shift-y", "0px");
        return;
      }

      const toastContainers = document.querySelectorAll(
        "#toastContainer, .contenedor-notificacion, .contenedor-toast, #contenedor-toast, #contenedor-notificacion",
      );

      let maxOffset = 0;
      toastContainers.forEach((container) => {
        if (container && container.children.length > 0) {
          const rect = container.getBoundingClientRect();
          if (rect.height > maxOffset) {
            maxOffset = rect.height;
          }
        }
      });

      if (maxOffset === 0) {
        maxOffset = activeToasts.length * 66;
      }

      const shiftPx = Math.round(maxOffset + 16);
      document.documentElement.style.setProperty(
        "--a11y-shift-y",
        `-${shiftPx}px`,
      );
    }

    const observer = new MutationObserver(() => {
      clearTimeout(updateTimer);
      updateTimer = setTimeout(adjustPosition, 30);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    adjustPosition();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize);
  } else {
    initialize();
  }
})();
