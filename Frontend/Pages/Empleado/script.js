// Panel de empleado
const EMPLOYEE_API = "http://localhost:3000/api/employee";
const MAX_POS_UNITS_PER_PRODUCT = 99;
const employeeState = {
  products: [],
  clients: [],
  warranties: [],
  workshopOrders: [],
  units: [],
};
const cart = new Map();
let tipoRegistroActual = "";
let employeeSession = null;

try {
  employeeSession = JSON.parse(
    sessionStorage.getItem("wiiu_usuario_activo") || "null",
  );
} catch (error) {
  employeeSession = null;
}

if (!employeeSession?.token || employeeSession.rol !== "Trabajador") {
  window.location.href = "../../Pages/Login.html";
} else {
  initializeEmployeePanel();
}

function configurarOrdenamientoTodasLasTablasEmpleado() {
  document.querySelectorAll(".tabla-empleado").forEach((tabla) => {
    tabla.querySelectorAll("thead th").forEach((encabezado) => {
      encabezado.setAttribute("title", "Ordenar por " + encabezado.textContent.trim());
      encabezado.setAttribute("aria-sort", "none");
    });

    tabla.addEventListener("click", (evento) => {
      const encabezado = evento.target.closest("thead th");
      if (!encabezado || !tabla.contains(encabezado)) return;

      const tbody = tabla.tBodies[0];
      if (!tbody) return;
      const indice = Array.prototype.indexOf.call(
        encabezado.parentElement.children,
        encabezado,
      );
      const descendente = encabezado.getAttribute("aria-sort") === "ascending";

      tabla.querySelectorAll("thead th").forEach((otro) => {
        otro.setAttribute("aria-sort", "none");
      });
      encabezado.setAttribute("aria-sort", descendente ? "descending" : "ascending");

      const filas = Array.from(tbody.rows).filter(
        (fila) =>
          !fila.querySelector(".mensaje-vacio") && fila.cells[indice],
      );
      const collator = new Intl.Collator("es", {
        numeric: true,
        sensitivity: "base",
      });

      filas.sort((a, b) => {
        const textoA = (a.cells[indice].textContent || "").trim();
        const textoB = (b.cells[indice].textContent || "").trim();
        const numeroA = Number(
          textoA.replace(/[^0-9,-]/g, "").replace(",", "."),
        );
        const numeroB = Number(
          textoB.replace(/[^0-9,-]/g, "").replace(",", "."),
        );

        let comparacion;
        if (
          textoA &&
          textoB &&
          Number.isFinite(numeroA) &&
          Number.isFinite(numeroB) &&
          (/[$%]|\d[.,]\d/.test(textoA) || /^-?\d/.test(textoA))
        ) {
          comparacion = numeroA - numeroB;
        } else {
          const fechaA = Date.parse(textoA);
          const fechaB = Date.parse(textoB);
          comparacion =
            Number.isFinite(fechaA) && Number.isFinite(fechaB)
              ? fechaA - fechaB
              : collator.compare(textoA, textoB);
        }
        return descendente ? -comparacion : comparacion;
      });

      filas.forEach((fila) => tbody.appendChild(fila));
    });
  });
}

function initializeEmployeePanel() {
  configurarMenuLateral();
  configurarOrdenamientoTodasLasTablasEmpleado();
  window.matchMedia("(max-width: 768px)").addEventListener(
    "change",
    configurarMenuLateral,
  );
  const fullName = employeeSession.nombre || "Empleado";
  const initials = fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");

  document.querySelector(".info-empleado .nombre").textContent = fullName;
  document.querySelector(".avatar-cm").textContent = initials || "EM";
  document.querySelector(".info-empleado .rol").textContent =
    employeeSession.rol;

  document
    .getElementById("contenedorProductosPos")
    .addEventListener("click", (event) => {
      const button = event.target.closest("[data-add-product]");
      if (button) addProductToCart(Number(button.dataset.addProduct));
    });

  document
    .getElementById("paginacionPos")
    .addEventListener("click", (event) => {
      const button = event.target.closest("[data-pos-page]");
      if (!button || button.disabled) return;
      posPage = Number(button.dataset.posPage);
      renderProductCards();
      document.querySelector(".barra-buscar-pos").scrollIntoView({ block: "nearest" });
    });

  document
    .getElementById("posItemsContainer")
    .addEventListener("change", (event) => {
      const input = event.target.closest("[data-cart-quantity]");
      if (!input) return;
      updateCartQuantity(Number(input.dataset.cartQuantity), input.value);
    });

  document
    .getElementById("posItemsContainer")
    .addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-product]");
      if (!button) return;
      cart.delete(Number(button.dataset.removeProduct));
      renderCart();
    });

  configurarTableroTaller();
  configurarTableroEntregas();
  configurarModalSerial();
  document
    .getElementById("formBuscarSerial")
    .addEventListener("submit", buscarGarantiaPorSerial);

  document
    .getElementById("tablaGarantiasBody")
    .addEventListener("click", (event) => {
      const button = event.target.closest("[data-print-warranty]");
      if (button) printWarranty(Number(button.dataset.printWarranty));
    });

  document
    .getElementById("formEmpleado")
    .addEventListener("submit", guardarRegistroEmpleado);
  document
    .getElementById("formEmpleado")
    .addEventListener("input", filterEmployeeFormInput);

  document
    .getElementById("menuPerfil")
    .querySelector(".enlace-rojo")
    .addEventListener("click", logoutEmployee);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") cargarDatosPanel();
  });

  cargarDatosPanel();
}

function cambiarPestana(idVista, botonClickeado) {
  document.querySelectorAll(".seccion-vista").forEach((section) => {
    section.classList.toggle("activa", section.id === idVista);
  });
  document.querySelectorAll(".boton-menu").forEach((button) => {
    button.classList.toggle("activo", button === botonClickeado);
  });
  const navegacion = document.getElementById("menuNavegacion");
  const botonHamburguesa = document.querySelector(".boton-hamburguesa");
  const esMovil = window.matchMedia("(max-width: 768px)").matches;
  const panel = document.querySelector(".panel-empleado");
  if (esMovil) navegacion.classList.remove("abierto");
  const colapsado = panel.classList.contains("menu-colapsado");
  botonHamburguesa.setAttribute(
    "aria-expanded",
    String(!esMovil && !colapsado),
  );
  botonHamburguesa.setAttribute(
    "aria-label",
    esMovil
      ? "Abrir menú de navegación"
      : colapsado
        ? "Expandir menú de navegación"
        : "Contraer menú de navegación",
  );
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function toggleMenuMovil() {
  const navegacion = document.getElementById("menuNavegacion");
  const botonHamburguesa = document.querySelector(".boton-hamburguesa");
  if (window.matchMedia("(max-width: 768px)").matches) {
    const abierto = navegacion.classList.toggle("abierto");

    botonHamburguesa.setAttribute("aria-expanded", String(abierto));
    botonHamburguesa.setAttribute(
      "aria-label",
      abierto ? "Cerrar menú de navegación" : "Abrir menú de navegación",
    );
    return;
  }

  const panel = document.querySelector(".panel-empleado");
  const colapsado = panel.classList.toggle("menu-colapsado");
  botonHamburguesa.setAttribute("aria-expanded", String(!colapsado));
  botonHamburguesa.setAttribute(
    "aria-label",
    colapsado ? "Expandir menú de navegación" : "Contraer menú de navegación",
  );
  document.querySelectorAll("#menuNavegacion .boton-menu").forEach((button) => {
    const label = button.querySelector("span")?.textContent.trim();
    if (colapsado && label) {
      button.title = label;
      button.setAttribute("aria-label", label);
    } else {
      button.removeAttribute("title");
      button.removeAttribute("aria-label");
    }
  });
}

function configurarMenuLateral() {
  const panel = document.querySelector(".panel-empleado");
  const navegacion = document.getElementById("menuNavegacion");
  const botonHamburguesa = document.querySelector(".boton-hamburguesa");
  if (!panel || !navegacion || !botonHamburguesa) return;

  const esMovil = window.matchMedia("(max-width: 768px)").matches;
  const colapsado = !esMovil && panel.classList.contains("menu-colapsado");
  navegacion.classList.remove("abierto");
  botonHamburguesa.setAttribute("aria-expanded", String(!esMovil && !colapsado));
  botonHamburguesa.setAttribute(
    "aria-label",
    esMovil
      ? "Abrir menú de navegación"
      : colapsado
        ? "Expandir menú de navegación"
        : "Contraer menú de navegación",
  );
  document.querySelectorAll("#menuNavegacion .boton-menu").forEach((button) => {
    const label = button.querySelector("span")?.textContent.trim();
    if (colapsado && label) {
      button.title = label;
      button.setAttribute("aria-label", label);
    } else {
      button.removeAttribute("title");
      button.removeAttribute("aria-label");
    }
  });
}

function toggleMenuPerfil() {
  document.getElementById("menuPerfil").classList.toggle("abierto");
}

function mostrarNotificaciones() {
  showEmployeeToast("No tienes notificaciones pendientes.", "info");
}

// API
async function employeeRequest(path, options = {}) {
  const response = await fetch(`${EMPLOYEE_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${employeeSession.token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    sessionStorage.removeItem("wiiu_usuario_activo");
    sessionStorage.removeItem("sessionToken");
    localStorage.removeItem("sessionToken");
    window.location.href = "../../Pages/Login.html";
    throw new Error("Tu sesión venció. Inicia sesión nuevamente.");
  }
  if (!response.ok || !data.ok) {
    const error = new Error(data.message || "No se pudo completar la solicitud.");
    error.code = data.code;
    error.data = data;
    throw error;
  }
  return data;
}

async function cargarDatosPanel() {
  try {
    const data = await employeeRequest("/dashboard");
    employeeState.products = data.products || [];
    employeeState.clients = data.clients || [];
    employeeState.warranties = data.warranties || [];
    employeeState.workshopOrders = data.workshopOrders || [];
    employeeState.units = data.units || [];

    renderCategoryOptions();
    renderProductCards();
    renderClients();
    renderWarranties();
    renderWorkshopOrders();
    renderDeliveryBoard();
    updateDeliveryCounter();
    renderClientOptions();
    renderCart();
  } catch (error) {
    console.error("No se pudo cargar el panel del empleado:", error);
    showEmployeeToast(error.message, "error");
  }
}

function formatCurrency(value) {
  return `$ ${Number(value || 0).toLocaleString("es-CO", {
    maximumFractionDigits: 0,
  })}`;
}

function createCell(text, className = "") {
  const cell = document.createElement("td");
  cell.textContent = text ?? "";
  if (className) cell.className = className;
  return cell;
}

function createStatusCell(text, tone) {
  const cell = document.createElement("td");
  const badge = document.createElement("span");
  badge.className = `etiqueta-estado etiqueta-${tone}`;
  badge.textContent = text ?? "";
  cell.appendChild(badge);
  return cell;
}

function renderCategoryOptions() {
  const select = document.getElementById("filtroCategoriaPos");
  const selected = select.value;
  const categories = [
    ...new Set(employeeState.products.map((product) => product.category)),
  ].sort((a, b) => a.localeCompare(b, "es"));

  select.replaceChildren(new Option("Todas las categorías", ""));
  categories.forEach((category) => {
    select.add(new Option(category, category));
  });
  if (categories.includes(selected)) select.value = selected;
}

// Punto de venta
function getFilteredProducts() {
  const search = document.getElementById("buscadorPos").value
    .trim()
    .toLocaleLowerCase("es");
  const category = document.getElementById("filtroCategoriaPos").value;
  return employeeState.products.filter((product) => {
    const matchesText = `${product.name} ${product.sku} ${product.category}`
      .toLocaleLowerCase("es")
      .includes(search);
    return matchesText && (!category || product.category === category);
  });
}

const POS_PAGE_SIZE = 12;
let posPage = 1;

function renderProductCards() {
  const container = document.getElementById("contenedorProductosPos");
  const products = getFilteredProducts();
  container.replaceChildren();
  container.classList.toggle("productos-pos-lista", products.length > 0);

  const totalPages = Math.max(1, Math.ceil(products.length / POS_PAGE_SIZE));
  posPage = Math.min(Math.max(1, posPage), totalPages);
  renderPosPagination(products.length, totalPages);

  if (!products.length) {
    const message = document.createElement("p");
    message.textContent = employeeState.products.length
      ? "No hay productos que coincidan con la búsqueda."
      : "No hay productos registrados en la tienda.";
    container.appendChild(message);
    return;
  }

  const start = (posPage - 1) * POS_PAGE_SIZE;
  products.slice(start, start + POS_PAGE_SIZE).forEach((product) => {
    const card = document.createElement("article");
    card.className = "producto-pos-card";

    const name = document.createElement("strong");
    name.textContent = product.name;
    name.title = product.name;
    const category = document.createElement("small");
    category.className = "producto-pos-categoria";
    category.textContent = `${product.sku} · ${product.category}`;
    category.title = category.textContent;
    const price = document.createElement("span");
    price.className = "producto-pos-precio";
    price.textContent = formatCurrency(product.price);
    const stock = document.createElement("small");
    stock.textContent = `Stock: ${product.stock}`;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.addProduct = product.id;
    if (Number(product.stock) > 0) {
      button.textContent = "Agregar a la orden";
    } else {
      button.textContent = "Vender por encargo";
      button.className = "boton-encargo-pos";
      button.title = "Sin stock: se pedirá al proveedor";
      stock.textContent = "Sin stock · por encargo";
      stock.className = "stock-encargo-pos";
    }

    card.append(name, category, price, stock, button);
    container.appendChild(card);
  });
}

<<<<<<< Updated upstream
<<<<<<< Updated upstream
// Paginación POS
=======
// Muestra la primera, la última y las páginas cercanas a la actual; el resto se resume con "…".
>>>>>>> Stashed changes
function getPosPageNumbers(totalPages) {
  const pages = [];
  for (let page = 1; page <= totalPages; page++) {
    if (page === 1 || page === totalPages || Math.abs(page - posPage) <= 1) {
      pages.push(page);
    } else if (pages[pages.length - 1] !== "…") {
      pages.push("…");
    }
  }
  return pages;
}

function renderPosPagination(totalProducts, totalPages) {
  const nav = document.getElementById("paginacionPos");
  nav.replaceChildren();
  nav.hidden = totalPages <= 1;
  if (nav.hidden) return;

  const createButton = (label, page, options = {}) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.posPage = page;
    button.disabled = Boolean(options.disabled);
    if (options.current) {
      button.className = "actual";
      button.setAttribute("aria-current", "page");
    }
    if (options.ariaLabel) button.setAttribute("aria-label", options.ariaLabel);
    return button;
  };

  const start = (posPage - 1) * POS_PAGE_SIZE + 1;
  const end = Math.min(posPage * POS_PAGE_SIZE, totalProducts);
  const summary = document.createElement("span");
  summary.className = "resumen-paginacion-pos";
  summary.textContent = `${start}–${end} de ${totalProducts} productos`;

  const controls = document.createElement("div");
  controls.className = "controles-paginacion-pos";
  controls.appendChild(
    createButton("‹", posPage - 1, { disabled: posPage === 1, ariaLabel: "Página anterior" }),
  );
  getPosPageNumbers(totalPages).forEach((page) => {
    if (page === "…") {
      const gap = document.createElement("span");
      gap.className = "salto-paginacion-pos";
      gap.textContent = "…";
      controls.appendChild(gap);
    } else {
      controls.appendChild(
        createButton(String(page), page, {
          current: page === posPage,
          ariaLabel: `Página ${page}`,
        }),
      );
    }
  });
  controls.appendChild(
    createButton("›", posPage + 1, { disabled: posPage === totalPages, ariaLabel: "Página siguiente" }),
  );

  nav.append(summary, controls);
}

function renderClients() {
  const tbody = document.getElementById("tablaClientesBody");
  tbody.replaceChildren();
  if (!employeeState.clients.length) {
    const row = tbody.insertRow();
    const cell = createCell("No hay clientes registrados.", "mensaje-vacio");
    cell.colSpan = 4;
    row.appendChild(cell);
    return;
  }

  employeeState.clients.forEach((client) => {
    const row = tbody.insertRow();
    row.append(
      createCell(client.name),
      createCell(client.phone),
      createCell(client.email),
      createCell(formatCurrency(client.totalSpent)),
    );
  });
}

function renderClientOptions() {
  const select = document.getElementById("posCliente");
  const selected = select.value;
  select.replaceChildren(
    new Option("Cliente Mostrador (Venta Rápida)", ""),
  );
  employeeState.clients.forEach((client) => {
    select.add(new Option(client.name, String(client.id)));
  });
  if (employeeState.clients.some((client) => String(client.id) === selected)) {
    select.value = selected;
  }
}

function getWarrantyTone(status) {
  if (status === "Activa") return "verde";
  if (status === "Suspendida" || status === "Venta anulada") return "rojo";
  return "naranja";
}

async function buscarGarantiaPorSerial(event) {
  event.preventDefault();
  const input = document.getElementById("buscarSerial");
  const container = document.getElementById("resultadoSerial");
  const serial = normalizeSerial(input.value);
  container.replaceChildren();
  if (serial.length < 3) {
    container.textContent = "Escribe o escanea al menos 3 caracteres del serial.";
    return;
  }

  const button = event.currentTarget.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const { results } = await employeeRequest(
      `/units/search?serial=${encodeURIComponent(serial)}`,
    );
    if (!results.length) {
      container.textContent =
        `No hay ningún producto vendido con el serial "${serial}". ` +
        "Revisa que esté bien escrito o busca la compra por cliente en la tabla.";
      return;
    }
    results.forEach((result) => container.appendChild(createSerialResultCard(result)));
  } catch (error) {
    console.error("No se pudo buscar el serial:", error);
    container.textContent = error.message;
  } finally {
    button.disabled = false;
    input.select();
  }
}

function createSerialResultCard(result) {
  const card = document.createElement("article");
  card.className = "tarjeta-resultado-serial";

  const header = document.createElement("div");
  header.className = "cabecera-resultado-serial";
  const title = document.createElement("div");
  const product = document.createElement("strong");
  product.textContent = result.product;
  const serial = document.createElement("span");
  serial.className = "celda-serial";
  serial.textContent = `S/N ${result.serial}`;
  title.append(product, serial);
  const badge = document.createElement("span");
  badge.className = `etiqueta-estado etiqueta-${getWarrantyTone(result.status)}`;
  badge.textContent = result.status;
  header.append(title, badge);

  const details = document.createElement("dl");
  details.className = "detalles-resultado-serial";
  const addDetail = (label, value) => {
    if (!value) return;
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    details.append(term, description);
  };
  addDetail("Cliente", result.phone ? `${result.client} · ${result.phone}` : result.client);
  addDetail("Venta", result.ticket);
  addDetail("Compra", result.buyDate);
  addDetail("Entrega", result.deliveryDate);
  if (result.warrantyId) {
    const remaining =
      result.status === "Activa" && result.daysRemaining !== null
        ? ` (quedan ${result.daysRemaining} días)`
        : "";
    addDetail("Garantía", `GAR-${result.warrantyId} · vence ${result.expDate}${remaining}`);
  }
  card.append(header, details);

  if (result.warrantyId) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "boton-tabla";
    button.textContent = "Imprimir comprobante";
    button.addEventListener("click", () =>
      printWarrantyDocument({
        id: result.warrantyId,
        client: result.client,
        product: result.product,
        serial: result.serial,
        buyDate: result.buyDate,
        deliveryDate: result.deliveryDate,
        expDate: result.expDate,
        status: result.status,
      }),
    );
    card.appendChild(button);
  }
  return card;
}

function renderWarranties() {
  const tbody = document.getElementById("tablaGarantiasBody");
  tbody.replaceChildren();
  if (!employeeState.warranties.length) {
    const row = tbody.insertRow();
    const cell = createCell("No hay garantías registradas.", "mensaje-vacio");
    cell.colSpan = 8;
    row.appendChild(cell);
    return;
  }

  employeeState.warranties.forEach((warranty) => {
    const row = tbody.insertRow();
    row.append(
      createCell(`GAR-${warranty.id}`),
      createCell(warranty.client),
      createCell(
        warranty.quantity > 1
          ? `${warranty.product} (x${warranty.quantity})`
          : warranty.product,
      ),
      createCell(warranty.serial || "Sin registrar", warranty.serial ? "celda-serial" : "celda-sin-serial"),
      createCell(warranty.deliveryDate || warranty.buyDate),
      createCell(warranty.expDate),
      createStatusCell(warranty.status, getWarrantyTone(warranty.status)),
    );
    const action = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "boton-tabla";
    button.dataset.printWarranty = warranty.id;
    button.textContent = "Comprobante";
    action.appendChild(button);
    row.appendChild(action);
  });
}

// Columnas del taller
const WORKSHOP_COLUMNS = [
  { status: "Pendiente", description: "Equipos recibidos, esperando al técnico", tone: "naranja" },
  { status: "En proceso", description: "El técnico está trabajando en ellos", tone: "azul" },
  { status: "Completado", description: "Listos para entregar al cliente", tone: "verde", limited: true },
  { status: "Cancelado", description: "Órdenes que no siguieron", tone: "rojo", limited: true },
];
const WORKSHOP_COLUMN_LIMIT = 10;
const expandedWorkshopColumns = new Set();

// Estados del taller
const WORKSHOP_FLOW = {
  Pendiente: { next: "En proceso", apiStatus: "EN PROCESO", action: "Iniciar reparación" },
  "En proceso": { next: "Completado", apiStatus: "COMPLETO", action: "Marcar como listo" },
};

let draggedWorkshopOrder = null;

function getWorkshopOrderKey(order) {
  return `${order.source}-${order.id}`;
}

function findWorkshopOrder(key) {
  return employeeState.workshopOrders.find(
    (order) => getWorkshopOrderKey(order) === key,
  );
}

function getWorkshopSearch() {
  return document.getElementById("buscadorTaller").value
    .trim()
    .toLocaleLowerCase("es");
}

function matchesWorkshopSearch(order, search) {
  if (!search) return true;
  return [order.ticket, order.client, order.equipment, order.defect, order.serviceType]
    .join(" ")
    .toLocaleLowerCase("es")
    .includes(search);
}

function renderWorkshopOrders() {
  const board = document.getElementById("tableroTaller");
  const search = getWorkshopSearch();

  const scrollByStatus = {};
  board.querySelectorAll(".columna-taller").forEach((column) => {
    scrollByStatus[column.dataset.status] =
      column.querySelector(".lista-taller")?.scrollTop || 0;
  });
  board.replaceChildren();

  const sortedOrders = [...employeeState.workshopOrders].sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
  );

  WORKSHOP_COLUMNS.forEach((column) => {
    const columnOrders = sortedOrders.filter((order) => order.status === column.status);
    const orders = columnOrders.filter((order) => matchesWorkshopSearch(order, search));
    const isLimited =
      column.limited && !search && !expandedWorkshopColumns.has(column.status);
    const visibleOrders = isLimited ? orders.slice(0, WORKSHOP_COLUMN_LIMIT) : orders;

    const section = document.createElement("section");
    section.className = `columna-taller columna-${column.tone}`;
    section.dataset.status = column.status;
    section.setAttribute("aria-label", `${column.status}: ${orders.length} órdenes`);

    const header = document.createElement("header");
    header.className = "cabecera-columna-taller";
    const title = document.createElement("h3");
    const dot = document.createElement("span");
    dot.className = "punto-columna-taller";
    dot.setAttribute("aria-hidden", "true");
    const count = document.createElement("span");
    count.className = "contador-columna-taller";
    count.textContent = search
      ? `${orders.length} / ${columnOrders.length}`
      : String(orders.length);
    title.append(dot, column.status, count);
    const description = document.createElement("p");
    description.textContent = column.description;
    header.append(title, description);

    const list = document.createElement("div");
    list.className = "lista-taller";
    if (!orders.length) {
      const empty = document.createElement("p");
      empty.className = "taller-vacio";
      empty.textContent = search && columnOrders.length ? "Sin resultados" : "Sin órdenes";
      list.appendChild(empty);
    }
    visibleOrders.forEach((order) => list.appendChild(createWorkshopCard(order)));

    if (column.limited && !search && orders.length > WORKSHOP_COLUMN_LIMIT) {
      const expanded = expandedWorkshopColumns.has(column.status);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "boton-ver-mas-taller";
      toggle.dataset.toggleColumn = column.status;
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.textContent = expanded
        ? "Ver menos"
        : `Ver más (${orders.length - WORKSHOP_COLUMN_LIMIT})`;
      list.appendChild(toggle);
    }

    section.append(header, list);
    board.appendChild(section);
    list.scrollTop = scrollByStatus[column.status] || 0;
  });
}

function createWorkshopCard(order) {
  const flow = WORKSHOP_FLOW[order.status];
  const key = getWorkshopOrderKey(order);

  const card = document.createElement("article");
  card.className = "tarjeta-taller";
  card.dataset.orderKey = key;
  card.draggable = Boolean(flow);

  const top = document.createElement("div");
  top.className = "tarjeta-taller-superior";
  const ticket = document.createElement("span");
  ticket.className = "ticket-taller";
  ticket.textContent = order.ticket;
  const type = document.createElement("span");
  type.className = "tipo-taller";
  type.textContent = order.serviceType || "Servicio";
  top.append(ticket, type);

  const equipment = document.createElement("strong");
  equipment.textContent = order.equipment;
  const defect = document.createElement("p");
  defect.className = "falla-taller";
  defect.textContent = order.defect;

  const bottom = document.createElement("div");
  bottom.className = "tarjeta-taller-inferior";
  const client = document.createElement("small");
  client.textContent = order.client;
  const cost = document.createElement("span");
  cost.className = "costo-taller";
  cost.textContent = formatCurrency(order.cost);
  bottom.append(client, cost);

  card.append(top, equipment, defect, bottom);

  if (flow) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "boton-tabla boton-avanzar-taller";
    button.dataset.advanceOrder = key;
    button.textContent = `${flow.action} →`;
    card.appendChild(button);
  }
  return card;
}

function limpiarDestinosTaller() {
  document.querySelectorAll(".columna-taller").forEach((column) => {
    column.classList.remove("destino-posible", "destino-activo");
  });
}

function configurarTableroTaller() {
  const board = document.getElementById("tableroTaller");

  board.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-toggle-column]");
    if (toggle) {
      const status = toggle.dataset.toggleColumn;
      if (!expandedWorkshopColumns.delete(status)) expandedWorkshopColumns.add(status);
      renderWorkshopOrders();
      return;
    }
    const button = event.target.closest("[data-advance-order]");
    if (button) advanceWorkshopOrder(button.dataset.advanceOrder, button);
  });

  document
    .getElementById("buscadorTaller")
    .addEventListener("input", renderWorkshopOrders);

  board.addEventListener("dragstart", (event) => {
    const card = event.target.closest(".tarjeta-taller");
    const order = card && findWorkshopOrder(card.dataset.orderKey);
    const flow = order && WORKSHOP_FLOW[order.status];
    if (!flow) {
      event.preventDefault();
      return;
    }
    draggedWorkshopOrder = order;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", card.dataset.orderKey);
    card.classList.add("arrastrando");
    board
      .querySelector(`.columna-taller[data-status="${flow.next}"]`)
      ?.classList.add("destino-posible");
  });

  board.addEventListener("dragend", (event) => {
    event.target.closest(".tarjeta-taller")?.classList.remove("arrastrando");
    draggedWorkshopOrder = null;
    limpiarDestinosTaller();
  });

  board.addEventListener("dragover", (event) => {
    const column = event.target.closest(".columna-taller");
    if (!column || !column.classList.contains("destino-posible")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    column.classList.add("destino-activo");
  });

  board.addEventListener("dragleave", (event) => {
    const column = event.target.closest(".columna-taller");
    if (column && !column.contains(event.relatedTarget)) {
      column.classList.remove("destino-activo");
    }
  });

  board.addEventListener("drop", (event) => {
    const column = event.target.closest(".columna-taller");
    if (!column || !column.classList.contains("destino-posible") || !draggedWorkshopOrder) {
      return;
    }
    event.preventDefault();
    const key = getWorkshopOrderKey(draggedWorkshopOrder);
    limpiarDestinosTaller();
    advanceWorkshopOrder(key);
  });
}

<<<<<<< Updated upstream
// Carrito de venta
=======
const DELIVERY_COLUMNS = [
  { status: "PENDIENTE", title: "Por pedir", description: "Vendidos por encargo; falta pedirlos al proveedor", tone: "naranja" },
  { status: "PEDIDO", title: "Pedido al proveedor", description: "En camino a la tienda", tone: "azul" },
  { status: "RECIBIDO", title: "Listo para entregar", description: "En tienda, esperando al cliente", tone: "verde" },
  { status: "ENTREGADO", title: "Entregado", description: "Últimos 7 días; la garantía ya corre", tone: "gris", limited: true },
];

const DELIVERY_FLOW = {
  PENDIENTE: { action: "order", label: "Marcar como pedido" },
  PEDIDO: { action: "receive", label: "Registrar llegada" },
  RECIBIDO: { action: "deliver", label: "Entregar al cliente" },
};

const DELIVERY_DATE_LABELS = {
  PENDIENTE: ["Vendido", "soldAt"],
  PEDIDO: ["Pedido", "orderedAt"],
  RECIBIDO: ["Llegó", "receivedAt"],
  ENTREGADO: ["Entregado", "deliveredAt"],
};

const SERIAL_PATTERN = /^[A-Z0-9][A-Z0-9\-_/.:#]{2,59}$/;
const expandedDeliveryColumns = new Set();
let serialModalState = null;

function normalizeSerial(value) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}

function formatShortDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("es-CO", { day: "2-digit", month: "short" });
}

function findUnit(unitId) {
  return employeeState.units.find((unit) => Number(unit.id) === unitId);
}

function matchesDeliverySearch(unit, search) {
  if (!search) return true;
  return [unit.ticket, unit.supplierOrder, unit.client, unit.phone, unit.product, unit.serial]
    .join(" ")
    .toLocaleLowerCase("es")
    .includes(search);
}

function updateDeliveryCounter() {
  const counter = document.getElementById("contadorEntregas");
  const pending = employeeState.units.filter((unit) => unit.status !== "ENTREGADO").length;
  counter.hidden = pending === 0;
  counter.textContent = pending > 99 ? "99+" : String(pending);
  counter.title = `${pending} producto(s) por pedir, recibir o entregar`;
}

function renderDeliveryBoard() {
  const board = document.getElementById("tableroEntregas");
  const search = document.getElementById("buscadorEntregas").value
    .trim()
    .toLocaleLowerCase("es");

  const scrollByStatus = {};
  board.querySelectorAll(".columna-taller").forEach((column) => {
    scrollByStatus[column.dataset.status] =
      column.querySelector(".lista-taller")?.scrollTop || 0;
  });
  board.replaceChildren();

  DELIVERY_COLUMNS.forEach((column) => {
    const columnUnits = employeeState.units.filter((unit) => unit.status === column.status);
    const units = columnUnits.filter((unit) => matchesDeliverySearch(unit, search));
    const isLimited =
      column.limited && !search && !expandedDeliveryColumns.has(column.status);
    const visibleUnits = isLimited ? units.slice(0, WORKSHOP_COLUMN_LIMIT) : units;

    const section = document.createElement("section");
    section.className = `columna-taller columna-${column.tone}`;
    section.dataset.status = column.status;
    section.setAttribute("aria-label", `${column.title}: ${units.length} productos`);

    const header = document.createElement("header");
    header.className = "cabecera-columna-taller";
    const title = document.createElement("h3");
    const dot = document.createElement("span");
    dot.className = "punto-columna-taller";
    dot.setAttribute("aria-hidden", "true");
    const count = document.createElement("span");
    count.className = "contador-columna-taller";
    count.textContent = search
      ? `${units.length} / ${columnUnits.length}`
      : String(units.length);
    title.append(dot, column.title, count);
    const description = document.createElement("p");
    description.textContent = column.description;
    header.append(title, description);

    const list = document.createElement("div");
    list.className = "lista-taller";
    if (!units.length) {
      const empty = document.createElement("p");
      empty.className = "taller-vacio";
      empty.textContent = search && columnUnits.length ? "Sin resultados" : "Sin productos";
      list.appendChild(empty);
    }
    visibleUnits.forEach((unit) => list.appendChild(createDeliveryCard(unit)));

    if (column.limited && !search && units.length > WORKSHOP_COLUMN_LIMIT) {
      const expanded = expandedDeliveryColumns.has(column.status);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "boton-ver-mas-taller";
      toggle.dataset.toggleDeliveryColumn = column.status;
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.textContent = expanded
        ? "Ver menos"
        : `Ver más (${units.length - WORKSHOP_COLUMN_LIMIT})`;
      list.appendChild(toggle);
    }

    section.append(header, list);
    board.appendChild(section);
    list.scrollTop = scrollByStatus[column.status] || 0;
  });
}

function createDeliveryCard(unit) {
  const flow = DELIVERY_FLOW[unit.status];

  const card = document.createElement("article");
  card.className = "tarjeta-taller tarjeta-entrega";
  card.dataset.unitId = unit.id;

  const top = document.createElement("div");
  top.className = "tarjeta-taller-superior";
  const ticket = document.createElement("span");
  ticket.className = "ticket-taller";
  ticket.textContent = unit.ticket;
  const type = document.createElement("span");
  type.className = "tipo-taller";
  type.textContent = unit.deliveryType === "DOMICILIO" ? "Domicilio" : "Mostrador";
  if (unit.supplierOrder) {
    ticket.textContent = `${unit.ticket} · ${unit.supplierOrder}`;
    ticket.title = `Venta ${unit.ticket}, orden de compra ${unit.supplierOrder}`;
  }
  top.append(ticket, type);

  const product = document.createElement("strong");
  product.textContent = unit.product;

  const serial = document.createElement("p");
  serial.className = "serial-entrega";
  if (unit.serial) {
    serial.textContent = `S/N ${unit.serial}`;
  } else {
    serial.textContent = unit.requiresSerial ? "Serial pendiente" : "No requiere serial";
    serial.classList.add("serial-entrega-vacio");
  }

  const bottom = document.createElement("div");
  bottom.className = "tarjeta-taller-inferior";
  const client = document.createElement("small");
  client.textContent = unit.phone ? `${unit.client} · ${unit.phone}` : unit.client;
  client.title = client.textContent;
  const [dateLabel, dateField] = DELIVERY_DATE_LABELS[unit.status];
  const date = document.createElement("span");
  date.className = "fecha-entrega";
  date.textContent = `${dateLabel} ${formatShortDate(unit[dateField] || unit.soldAt)}`;
  bottom.append(client, date);

  card.append(top, product, serial, bottom);

  if (flow) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "boton-tabla boton-avanzar-taller";
    button.dataset.unitAction = unit.id;
    button.textContent = `${flow.label} →`;
    card.appendChild(button);
  }
  return card;
}

function configurarTableroEntregas() {
  document.getElementById("tableroEntregas").addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-toggle-delivery-column]");
    if (toggle) {
      const status = toggle.dataset.toggleDeliveryColumn;
      if (!expandedDeliveryColumns.delete(status)) expandedDeliveryColumns.add(status);
      renderDeliveryBoard();
      return;
    }
    const button = event.target.closest("[data-unit-action]");
    if (button) advanceUnit(Number(button.dataset.unitAction), button);
  });

  document
    .getElementById("buscadorEntregas")
    .addEventListener("input", renderDeliveryBoard);
}

async function advanceUnit(unitId, button) {
  const unit = findUnit(unitId);
  const flow = unit && DELIVERY_FLOW[unit.status];
  if (!flow) return;

  const needsSerial = unit.requiresSerial || Boolean(unit.serial);
  if (flow.action === "receive" && unit.requiresSerial) {
    openSerialModal({
      action: "receive",
      title: "Registrar llegada del proveedor",
      description: `Escanea el número de serie de la caja que llegó para ${unit.ticket} (${unit.client}).`,
      submitLabel: "Registrar en tienda",
      units: [unit],
    });
    return;
  }
  if (flow.action === "deliver" && needsSerial) {
    openSerialModal({
      action: "deliver",
      title: "Entregar al cliente",
      description: unit.serial
        ? `Escanea el serial de la caja para confirmar que es la unidad de ${unit.client}.`
        : `Escanea el número de serie del producto que se lleva ${unit.client}.`,
      submitLabel: "Entregar",
      units: [unit],
    });
    return;
  }

  button.disabled = true;
  button.closest(".tarjeta-taller")?.classList.add("actualizando");
  try {
    const result = await employeeRequest(`/units/${unitId}`, {
      method: "PATCH",
      body: JSON.stringify({ action: flow.action }),
    });
    showEmployeeToast(result.message, "success");
    await cargarDatosPanel();
  } catch (error) {
    console.error("No se pudo actualizar la unidad:", error);
    showEmployeeToast(error.message, "error");
    button.disabled = false;
    button.closest(".tarjeta-taller")?.classList.remove("actualizando");
    if (error.code === "ESTADO_CAMBIADO") await cargarDatosPanel();
  }
}

// Abre el formulario de seriales para una o varias unidades. Cada lector de código de
// barras "teclea" el serial y envía Enter: ese Enter pasa al siguiente campo vacío y
// solo envía el formulario cuando ya no quedan campos por llenar.
function openSerialModal({ action, title, description, submitLabel, cancelLabel, units }) {
  serialModalState = {
    action,
    units: units.map((unit) => ({
      id: Number(unit.id),
      product: unit.product,
      registeredSerial: unit.serial || "",
      requiresSerial: Boolean(unit.requiresSerial),
      done: false,
    })),
  };

  document.getElementById("modalSerialTitulo").textContent = title;
  document.getElementById("modalSerialDescripcion").textContent = description;
  document.getElementById("modalSerialConfirmar").textContent = submitLabel;
  document.getElementById("modalSerialCancelar").textContent = cancelLabel || "Cancelar";

  const fields = document.getElementById("modalSerialCampos");
  fields.replaceChildren();
  serialModalState.units.forEach((unit, index) => {
    const group = document.createElement("div");
    group.className = "grupo-campo campo-serial";
    group.dataset.unitId = unit.id;

    const label = document.createElement("label");
    label.htmlFor = `serial-${unit.id}`;
    label.textContent =
      units.length > 1 ? `${index + 1}. ${unit.product}` : unit.product;
    if (unit.requiresSerial || unit.registeredSerial) {
      const required = document.createElement("span");
      required.className = "obligatorio";
      required.textContent = " *";
      label.appendChild(required);
    }

    const input = document.createElement("input");
    input.type = "text";
    input.id = `serial-${unit.id}`;
    input.className = "input-serial";
    input.maxLength = 60;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = unit.requiresSerial || unit.registeredSerial
      ? "Escanea o escribe el serial"
      : "Serial (opcional)";

    group.append(label, input);
    if (unit.registeredSerial) {
      const hint = document.createElement("small");
      hint.className = "ayuda-serial";
      hint.textContent = `Serial registrado al llegar: ${unit.registeredSerial}`;
      group.appendChild(hint);
    }
    const error = document.createElement("small");
    error.className = "error-serial";
    error.setAttribute("role", "alert");
    group.appendChild(error);
    fields.appendChild(group);
  });

  document.getElementById("modalSerial").classList.add("activo");
  fields.querySelector("input")?.focus();
}

function cerrarModalSerial() {
  document.getElementById("modalSerial").classList.remove("activo");
  const hadChanges = serialModalState?.units.some((unit) => unit.done);
  serialModalState = null;
  if (hadChanges) cargarDatosPanel();
}

function setSerialFieldError(group, message) {
  group.querySelector(".error-serial").textContent = message;
  group.classList.toggle("campo-serial-error", Boolean(message));
}

// Valida en el navegador lo mismo que valida el servidor, para avisar al instante.
function validateSerialField(unit, group) {
  const serial = normalizeSerial(group.querySelector("input").value);
  const needsSerial = unit.requiresSerial || unit.registeredSerial;
  if (!serial) {
    return needsSerial ? "Escanea el número de serie." : "";
  }
  if (!SERIAL_PATTERN.test(serial)) {
    return "El serial debe tener entre 3 y 60 letras, números o guiones.";
  }
  if (unit.registeredSerial && serial !== unit.registeredSerial) {
    return "Este serial no coincide con el registrado. Revisa que sea la caja correcta.";
  }
  return "";
}

async function enviarModalSerial(event) {
  event.preventDefault();
  if (!serialModalState) return;
  const submitButton = document.getElementById("modalSerialConfirmar");
  const fields = document.getElementById("modalSerialCampos");
  const pendingUnits = serialModalState.units.filter((unit) => !unit.done);

  let firstInvalid = null;
  const seen = new Map();
  pendingUnits.forEach((unit) => {
    const group = fields.querySelector(`[data-unit-id="${unit.id}"]`);
    let message = validateSerialField(unit, group);
    const serial = normalizeSerial(group.querySelector("input").value);
    if (!message && serial) {
      if (seen.has(serial)) message = "Este serial ya se escaneó en otro producto de la lista.";
      seen.set(serial, unit.id);
    }
    setSerialFieldError(group, message);
    if (message && !firstInvalid) firstInvalid = group.querySelector("input");
  });
  if (firstInvalid) {
    firstInvalid.focus();
    firstInvalid.select();
    return;
  }

  submitButton.disabled = true;
  const { action } = serialModalState;
  let completed = 0;
  let lastMessage = "";
  for (const unit of pendingUnits) {
    const group = fields.querySelector(`[data-unit-id="${unit.id}"]`);
    const input = group.querySelector("input");
    try {
      const result = await employeeRequest(`/units/${unit.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action, serial: normalizeSerial(input.value) }),
      });
      unit.done = true;
      completed += 1;
      lastMessage = result.message;
      input.disabled = true;
      group.classList.add("campo-serial-listo");
      setSerialFieldError(group, "");
    } catch (error) {
      setSerialFieldError(group, error.message);
    }
    // Si el empleado cerró el modal mientras se guardaba, se recarga lo que alcanzó a quedar.
    if (!serialModalState) {
      submitButton.disabled = false;
      if (completed) cargarDatosPanel();
      return;
    }
  }
  submitButton.disabled = false;

  const remaining = serialModalState.units.filter((unit) => !unit.done);
  if (!remaining.length) {
    showEmployeeToast(
      completed === 1 ? lastMessage : `${completed} productos actualizados.`,
      "success",
    );
    cerrarModalSerial();
    return;
  }
  if (completed) {
    showEmployeeToast(
      `${completed} listo(s); revisa los ${remaining.length} producto(s) marcados en rojo.`,
      "warning",
    );
  }
  const firstError = fields.querySelector(".campo-serial-error input");
  firstError?.focus();
  firstError?.select();
}

function configurarModalSerial() {
  const form = document.getElementById("formSerial");
  form.addEventListener("submit", enviarModalSerial);
  form.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !event.target.matches(".input-serial")) return;
    const inputs = [...form.querySelectorAll(".input-serial:not(:disabled)")];
    const next = inputs
      .slice(inputs.indexOf(event.target) + 1)
      .find((input) => !input.value.trim());
    if (next) {
      event.preventDefault();
      next.focus();
    }
  });
  form.addEventListener("input", (event) => {
    const group = event.target.closest(".campo-serial");
    if (group) setSerialFieldError(group, "");
  });
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      document.getElementById("modalSerial").classList.contains("activo")
    ) {
      cerrarModalSerial();
    }
  });
}

>>>>>>> Stashed changes
function addProductToCart(productId) {
  const product = employeeState.products.find(
    (item) => Number(item.id) === productId,
  );
  if (!product) return;

  const currentQuantity = cart.get(productId) || 0;
  if (currentQuantity >= MAX_POS_UNITS_PER_PRODUCT) {
    showEmployeeToast(
      `Máximo ${MAX_POS_UNITS_PER_PRODUCT} unidades por producto en una venta.`,
      "error",
    );
    return;
  }
  if (currentQuantity === Math.max(Number(product.stock), 0)) {
    showEmployeeToast(
      `No hay más stock de ${product.name}: las unidades extra quedan por encargo al proveedor.`,
      "info",
    );
  }
  cart.set(productId, currentQuantity + 1);
  renderCart();
}

function getStockSplit(product, quantity) {
  const fromStock = Math.min(Math.max(Number(product.stock), 0), quantity);
  return { fromStock, backorder: quantity - fromStock };
}

function updateCartQuantity(productId, rawValue) {
  const product = employeeState.products.find(
    (item) => Number(item.id) === productId,
  );
  if (!product) {
    cart.delete(productId);
    renderCart();
    return;
  }

  const quantity = Math.min(
    MAX_POS_UNITS_PER_PRODUCT,
    Math.max(1, Math.floor(Number(rawValue) || 1)),
  );
  cart.set(productId, quantity);
  renderCart();
}

function renderCart() {
  const container = document.getElementById("posItemsContainer");
  const subtotalElement = document.getElementById("posSubtotal");
  const totalElement = document.getElementById("posTotal");
  const subtotal = [...cart.entries()].reduce((sum, [productId, quantity]) => {
    const product = employeeState.products.find(
      (item) => Number(item.id) === productId,
    );
    return sum + (product ? Number(product.price) * quantity : 0);
  }, 0);

  container.replaceChildren();
  if (!cart.size) {
    container.textContent = "Selecciona un producto del catálogo para agregar a la venta.";
  } else {
    cart.forEach((quantity, productId) => {
      const product = employeeState.products.find(
        (item) => Number(item.id) === productId,
      );
      if (!product) return;

      const item = document.createElement("div");
      item.className = "item-orden-pos";
      const name = document.createElement("span");
      name.className = "nombre-item-pos";
      name.textContent = product.name;
      const { fromStock, backorder } = getStockSplit(product, quantity);
      if (backorder > 0) {
        const origin = document.createElement("small");
        origin.className = "origen-item-pos";
        origin.textContent = fromStock
          ? `${fromStock} en tienda · ${backorder} por encargo`
          : `${backorder} por encargo`;
        name.appendChild(origin);
      }
      const quantityInput = document.createElement("input");
      quantityInput.type = "number";
      quantityInput.min = "1";
      quantityInput.max = String(MAX_POS_UNITS_PER_PRODUCT);
      quantityInput.value = String(quantity);
      quantityInput.setAttribute("aria-label", `Cantidad de ${product.name}`);
      quantityInput.dataset.cartQuantity = productId;
      const price = document.createElement("strong");
      price.textContent = formatCurrency(Number(product.price) * quantity);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "boton-quitar-pos";
      remove.dataset.removeProduct = productId;
      remove.setAttribute("aria-label", `Quitar ${product.name}`);
      remove.textContent = "×";
      item.append(name, quantityInput, price, remove);
      container.appendChild(item);
    });
  }

  subtotalElement.textContent = formatCurrency(subtotal);
  totalElement.textContent = formatCurrency(subtotal);
  document.getElementById("posDescuento").textContent = formatCurrency(0);
}

function vaciarOrden() {
  cart.clear();
  renderCart();
}

async function completarVenta() {
  if (!cart.size) {
    showEmployeeToast("Agrega al menos un producto antes de completar la venta.", "error");
    return;
  }

  const submitButton = document.querySelector(".btn-completar-venta");
  submitButton.disabled = true;
  const backorderAccepted = new Set();
  const buildItems = () =>
    [...cart.entries()].map(([productId, quantity]) => {
      const product = employeeState.products.find(
        (item) => Number(item.id) === productId,
      );
      const needsBackorder = product
        ? getStockSplit(product, quantity).backorder > 0
        : false;
      return {
        productId,
        quantity,
        backorder: needsBackorder || backorderAccepted.has(productId),
      };
    });
  const sendSale = () =>
    employeeRequest("/sales", {
      method: "POST",
      body: JSON.stringify({
        customerId: document.getElementById("posCliente").value || null,
        paymentMethod: document.querySelector('input[name="pago"]:checked').value,
        items: buildItems(),
      }),
    });

  try {
    let result;
    // El stock pudo cambiar desde que se cargó el panel: si el servidor avisa que ya
    // no alcanza, se pregunta si el faltante se vende por encargo y se reintenta.
    for (;;) {
      try {
        result = await sendSale();
        break;
      } catch (error) {
        const productId = Number(error.data?.productId);
        if (error.code !== "STOCK_INSUFICIENTE" || backorderAccepted.has(productId)) {
          throw error;
        }
        const product = employeeState.products.find(
          (item) => Number(item.id) === productId,
        );
        const available = Number(error.data.availableStock) || 0;
        const accepted = window.confirm(
          `${product ? product.name : "Un producto"} ya solo tiene ${available} unidad(es) en stock.\n` +
            "¿Vender las unidades que faltan por encargo al proveedor?",
        );
        if (!accepted) {
          showEmployeeToast("Venta cancelada. Ajusta las cantidades de la orden.", "info");
          await cargarDatosPanel();
          return;
        }
        backorderAccepted.add(productId);
      }
    }

    cart.clear();
    const backorderUnits = Number(result.sale.backorderUnits) || 0;
    showEmployeeToast(
      `Venta #${result.sale.id} registrada. Total: ${formatCurrency(result.sale.total)}.` +
        (backorderUnits
          ? ` ${backorderUnits} unidad(es) quedan por encargo al proveedor.`
          : ""),
      "success",
    );
    await cargarDatosPanel();

    const readyUnits = result.sale.readyUnits || [];
    if (readyUnits.length) {
      openSerialModal({
        action: "deliver",
        title: `Entregar productos de la venta #${result.sale.id}`,
        description:
          "Escanea el serial de cada producto que el cliente se lleva ahora; su garantía empieza hoy. " +
          'Si se lo lleva después, queda en "Pedidos y Entregas".',
        submitLabel: "Entregar ahora",
        cancelLabel: "Entregar después",
        units: readyUnits,
      });
    }
  } catch (error) {
    console.error("No se pudo completar la venta:", error);
    showEmployeeToast(error.message, "error");
  } finally {
    submitButton.disabled = false;
  }
}

function filtrarProductosPos() {
  posPage = 1;
  renderProductCards();
}

function filtrarCategoriaPos() {
  posPage = 1;
  renderProductCards();
}

function filtrarTablaGenerica(idTbody, texto) {
  const tbody = document.getElementById(idTbody);
  if (!tbody) return;
  const filter = texto.trim().toLocaleLowerCase("es");
  [...tbody.rows].forEach((row) => {
    if (row.querySelector(".mensaje-vacio")) return;
    row.hidden = !row.textContent.toLocaleLowerCase("es").includes(filter);
  });
}

// Formularios
function createField(labelText, control) {
  const wrapper = document.createElement("div");
  const isCheckbox = control.type === "checkbox";
  wrapper.className = isCheckbox
    ? "grupo-campo grupo-campo-check"
    : "grupo-campo";
  const label = document.createElement("label");
  label.htmlFor = control.id;
  label.textContent = labelText;
  if (control.required) {
    const indicator = document.createElement("span");
    indicator.className = "obligatorio";
    indicator.setAttribute("aria-hidden", "true");
    indicator.textContent = "*";
    label.append(" ", indicator);
  }
  wrapper.append(...(isCheckbox ? [control, label] : [label, control]));
  return wrapper;
}

function createInput(id, type, placeholder, required = true) {
  const input = document.createElement("input");
  input.id = id;
  input.name = id;
  input.type = type;
  input.placeholder = placeholder;
  input.required = required;
  return input;
}

function filterEmployeeFormInput(event) {
  const input = event.target;
  if (input.dataset.validation === "name") {
    input.value = input.value
      .normalize("NFC")
      .replace(/[^\p{L}\s'-]/gu, "")
      .replace(/\s+/g, " ")
      .replace(/^[\s'-]+|[\s'-]+$/g, "");
    input.setCustomValidity(validatePersonName(input.value));
  } else if (input.id === "empDocumento") {
    const documentType = document.getElementById("empTipoDocumento")?.value;
    input.value = documentType === "PAS"
      ? input.value.replace(/[^A-Za-z0-9-]/g, "").toUpperCase()
      : input.value.replace(/\D/g, "");
  } else if (input.dataset.validation === "phone") {
    input.value = input.value.replace(/[^+\d()\s-]/g, "");
  } else if (input.id === "empNacimiento") {
    input.setCustomValidity(validateBirthDate(input.value));
  } else if (input.id === "empConfirmarCorreo") {
    input.setCustomValidity("");
  } else if (input.id === "empConfirmarContrasena") {
    input.setCustomValidity("");
  }
}

function validatePersonName(value) {
  const name = String(value || "").normalize("NFC").trim();
  if (name.length < 2) return "El nombre debe tener al menos 2 caracteres.";
  if (name.length > 30) return "El nombre no puede superar 30 caracteres.";
  if (!/^[\p{L}][\p{L}\s'-]*$/u.test(name)) {
    return "Ingresa un nombre válido sin números ni símbolos.";
  }
  return "";
}

function validateBirthDate(value) {
  if (!value) return "Selecciona la fecha de nacimiento.";
  const today = new Date();
  const minimumDate = new Date("1940-01-01T00:00:00");
  const selectedDate = new Date(`${value}T00:00:00`);
  const maximumDate = new Date(today);
  maximumDate.setFullYear(maximumDate.getFullYear() - 10);

  if (Number.isNaN(selectedDate.getTime())) return "Ingresa una fecha válida.";
  if (selectedDate < minimumDate) return "La fecha de nacimiento no puede ser anterior a 1940.";
  if (selectedDate > maximumDate) return "El cliente debe tener al menos 10 años.";
  return "";
}

function createSelect(id, placeholder, options) {
  const select = document.createElement("select");
  select.id = id;
  select.name = id;
  select.required = true;
  select.add(new Option(placeholder, ""));
  options.forEach((option) => {
    select.add(new Option(option.label, option.value));
  });
  return select;
}

const COLOMBIAN_LOCATIONS = {
  "Boyacá": ["Sogamoso", "Tunja", "Duitama", "Paipa", "Chiquinquirá", "Nobsa", "Garagoa"],
  "Cundinamarca": ["Bogotá D.C.", "Soacha", "Chía", "Zipaquirá", "Facatativá", "Girardot"],
  "Antioquia": ["Medellín", "Bello", "Envigado", "Itagüí", "Rionegro", "Apartadó"],
  "Santander": ["Bucaramanga", "Floridablanca", "Girón", "Piedecuesta", "Barrancabermeja"],
  "Valle del Cauca": ["Cali", "Palmira", "Buenaventura", "Tuluá", "Buga", "Cartago"],
  "Atlántico": ["Barranquilla", "Soledad", "Malambo", "Sabanalarga", "Puerto Colombia"],
  "Tolima": ["Ibagué", "Espinal", "Melgar", "Honda", "Chaparral"],
  "Meta": ["Villavicencio", "Acacías", "Granada", "Puerto López"],
  "Norte de Santander": ["Cúcuta", "Ocaña", "Pamplona", "Los Patios", "Villa del Rosario"],
};

function getClientOptions() {
  return employeeState.clients.map((client) => ({
    value: String(client.id),
    label: client.name,
  }));
}

function abrirModalEmpleado(tipo) {
  tipoRegistroActual = tipo;
  const modal = document.getElementById("modalEmpleado");
  const title = document.getElementById("modalEmpleadoTitulo");
  const fields = document.getElementById("modalEmpleadoCampos");
  const form = document.getElementById("formEmpleado");
  const modalBox = modal.querySelector(".caja-modal-empleado");
  fields.replaceChildren();
  fields.classList.remove("campos-cliente-completo");
  modalBox.classList.remove("modal-cliente-amplio");
  form.reset();

  if (tipo === "taller") {
    title.textContent = "Ingresar Orden a Taller Técnico";
    const clients = getClientOptions();
    const clientSelect = createSelect("empCliente", "Selecciona un cliente", clients);
    const equipmentType = createSelect("empTipoEquipo", "Selecciona el tipo de equipo", [
      { value: "Portatil", label: "Portátil" },
      { value: "Torre", label: "Torre / PC de escritorio" },
      { value: "Consola", label: "Consola" },
      { value: "Control", label: "Control" },
      { value: "All in one", label: "All in one" },
    ]);
    const serviceType = createSelect("empTipoServicio", "Selecciona el servicio", [
      { value: "Reparacion", label: "Reparación" },
      { value: "Mantenimiento preventivo", label: "Mantenimiento preventivo" },
    ]);
    const device = createInput("empDispositivo", "text", "Ej. Wii U, portátil o consola");
    device.minLength = 3;
    device.maxLength = 100;
    const defect = document.createElement("textarea");
    defect.id = "empFalla";
    defect.name = "empFalla";
    defect.placeholder = "Describe la falla o el trabajo solicitado";
    defect.required = true;
    defect.minLength = 3;
    defect.maxLength = 100;
    const cost = createInput("empPresupuesto", "number", "Ej. 65000");
    cost.min = "1";
    cost.max = "99999999";
    cost.step = "1";
    fields.append(
      createField("Cliente", clientSelect),
      createField("Tipo de equipo", equipmentType),
      createField("Tipo de servicio", serviceType),
      createField("Dispositivo", device),
      createField("Falla reportada", defect),
      createField("Presupuesto estimado ($)", cost),
    );
    form.querySelector('[type="submit"]').disabled = !clients.length;
  } else if (tipo === "cliente") {
    title.textContent = "Registrar Nuevo Cliente";
    modal.querySelector(".caja-modal-empleado").classList.add("modal-cliente-amplio");
    const name = createInput("empNombre", "text", "Ej. Carlos");
    name.minLength = 2;
    name.maxLength = 30;
    name.dataset.validation = "name";
    const lastName = createInput("empApellido", "text", "Ej. Ramírez");
    lastName.minLength = 2;
    lastName.maxLength = 30;
    lastName.dataset.validation = "name";
    const birthDate = createInput("empNacimiento", "date", "");
    birthDate.min = "1940-01-01";
    birthDate.max = new Date(new Date().setFullYear(new Date().getFullYear() - 10))
      .toISOString().slice(0, 10);
    birthDate.setAttribute("lang", "es");
    const documentType = createSelect("empTipoDocumento", "Tipo de documento", [
      { value: "CC", label: "Cédula de ciudadanía" },
      { value: "TI", label: "Tarjeta de identidad" },
      { value: "CE", label: "Cédula de extranjería" },
      { value: "PAS", label: "Pasaporte" },
      { value: "NIT", label: "NIT" },
    ]);
    documentType.value = "CC";
    const documentNumber = createInput("empDocumento", "text", "Ej. 1075654321");
    documentNumber.maxLength = 20;
    documentNumber.minLength = 6;
    documentNumber.inputMode = "numeric";
    documentNumber.pattern = "[0-9]{6,20}";
    documentNumber.dataset.validation = "document";
    documentType.addEventListener("change", () => {
      if (documentType.value === "PAS") {
        documentNumber.inputMode = "text";
        documentNumber.pattern = "[A-Za-z0-9-]{5,20}";
        documentNumber.placeholder = "Ej. AB123456";
      } else {
        documentNumber.inputMode = "numeric";
        documentNumber.pattern = "[0-9]{6,20}";
        documentNumber.placeholder = "Ej. 1075654321";
      }
      documentNumber.value = "";
      documentNumber.setCustomValidity("");
    });
    const department = createSelect(
      "empDepartamento",
      "Selecciona un departamento",
      Object.keys(COLOMBIAN_LOCATIONS).map((name) => ({ value: name, label: name })),
    );
    department.value = "Boyacá";
    const city = createSelect("empCiudad", "Selecciona municipio / ciudad", []);
    const address = createInput("empDireccion", "text", "Ej. Carrera 11 #14-14 Local 126");
    address.minLength = 5;
    address.maxLength = 40;
    const postalCode = createInput("empCodigoPostal", "text", "Ej. 152210", false);
    postalCode.maxLength = 20;
    postalCode.inputMode = "numeric";
    const phone = createInput("empTelefono", "tel", "Ej. 3123456789");
    phone.pattern = "[0-9 +()-]{7,20}";
    phone.inputMode = "tel";
    phone.maxLength = 20;
    phone.dataset.validation = "phone";
    const secondaryPhone = createInput("empTelefonoSecundario", "tel", "Ej. 6087701234", false);
    secondaryPhone.pattern = "[0-9 +()-]{7,20}";
    secondaryPhone.inputMode = "tel";
    secondaryPhone.maxLength = 20;
    secondaryPhone.dataset.validation = "phone";
    const email = createInput("empCorreo", "email", "Ej. cliente@email.com");
    email.maxLength = 120;
    const confirmEmail = createInput("empConfirmarCorreo", "email", "Repite el correo electrónico");
    confirmEmail.maxLength = 120;
    const password = createInput("empContrasena", "password", "Mínimo 8 caracteres");
    password.minLength = 8;
    password.maxLength = 128;
    const confirmPassword = createInput("empConfirmarContrasena", "password", "Repite la contraseña");
    confirmPassword.minLength = 8;
    confirmPassword.maxLength = 128;
    const sameBillingAddress = document.createElement("input");
    sameBillingAddress.type = "checkbox";
    sameBillingAddress.id = "empMismaDireccion";
    sameBillingAddress.checked = true;
    const sameBillingField = createField("Usar la misma dirección para facturación", sameBillingAddress);
    const acceptedTerms = document.createElement("input");
    acceptedTerms.type = "checkbox";
    acceptedTerms.id = "empAceptarTerminos";
    acceptedTerms.required = true;
    const termsField = createField(
      "El cliente acepta los términos, condiciones y la política de tratamiento de datos",
      acceptedTerms,
    );

    function updateCities() {
      city.replaceChildren(new Option("Selecciona municipio / ciudad", ""));
      (COLOMBIAN_LOCATIONS[department.value] || []).forEach((cityName) => {
        city.add(new Option(cityName, cityName));
      });
    }
    department.addEventListener("change", updateCities);
    updateCities();
    city.value = "Sogamoso";

    fields.append(
      createField("Nombre", name),
      createField("Apellido", lastName),
      createField("Fecha de nacimiento", birthDate),
      createField("Tipo de documento", documentType),
      createField("Número de documento", documentNumber),
      createField("Departamento", department),
      createField("Municipio / Ciudad", city),
      createField("Dirección principal", address),
      createField("Código postal (opcional)", postalCode),
      createField("Teléfono de contacto", phone),
      createField("Teléfono secundario (opcional)", secondaryPhone),
      createField("Correo electrónico", email),
      createField("Confirmar correo electrónico", confirmEmail),
      createField("Contraseña", password),
      createField("Confirmar contraseña", confirmPassword),
      sameBillingField,
      termsField,
    );
    fields.classList.add("campos-cliente-completo");
    form.querySelector('[type="submit"]').disabled = false;
  } else {
    fields.classList.remove("campos-cliente-completo");
  }

  modal.classList.add("activo");
}

function cerrarModalEmpleado() {
  document.getElementById("modalEmpleado").classList.remove("activo");
}

async function guardarRegistroEmpleado(event) {
  event.preventDefault();
  const submitButton = event.currentTarget.querySelector('[type="submit"]');
  if (!event.currentTarget.reportValidity() || submitButton.disabled) return;

  if (tipoRegistroActual === "cliente") {
    const email = document.getElementById("empCorreo");
    const confirmEmail = document.getElementById("empConfirmarCorreo");
    const password = document.getElementById("empContrasena");
    const confirmPassword = document.getElementById("empConfirmarContrasena");
    const birthDate = document.getElementById("empNacimiento");
    const documentType = document.getElementById("empTipoDocumento");
    const documentNumber = document.getElementById("empDocumento");
    const phone = document.getElementById("empTelefono");
    const secondaryPhone = document.getElementById("empTelefonoSecundario");
    const firstName = document.getElementById("empNombre");
    const lastName = document.getElementById("empApellido");

    firstName.setCustomValidity(validatePersonName(firstName.value));
    lastName.setCustomValidity(validatePersonName(lastName.value));
    birthDate.setCustomValidity(validateBirthDate(birthDate.value));
    documentNumber.setCustomValidity(
      documentType.value === "PAS"
        ? (/^[A-Za-z0-9-]{5,20}$/.test(documentNumber.value)
          ? ""
          : "Usa entre 5 y 20 caracteres alfanuméricos.")
        : (/^[0-9]{6,20}$/.test(documentNumber.value)
          ? ""
          : "El documento seleccionado debe contener solo números."),
    );
    phone.setCustomValidity(
      /^[0-9]{7,15}$/.test(phone.value.replace(/\D/g, ""))
        ? ""
        : "El teléfono debe contener entre 7 y 15 dígitos.",
    );
    secondaryPhone.setCustomValidity(
      !secondaryPhone.value ||
      /^[0-9]{7,15}$/.test(secondaryPhone.value.replace(/\D/g, ""))
        ? ""
        : "El teléfono secundario debe contener entre 7 y 15 dígitos.",
    );
    confirmEmail.setCustomValidity(
      confirmEmail.value.trim().toLowerCase() === email.value.trim().toLowerCase()
        ? ""
        : "Los correos electrónicos no coinciden.",
    );
    confirmPassword.setCustomValidity(
      confirmPassword.value === password.value
        ? ""
        : "Las contraseñas no coinciden.",
    );
    document.getElementById("empAceptarTerminos").setCustomValidity(
      document.getElementById("empAceptarTerminos").checked
        ? ""
        : "El cliente debe aceptar los términos y la política de datos.",
    );
    if (!event.currentTarget.reportValidity()) return;
  } else if (tipoRegistroActual === "taller") {
    const device = document.getElementById("empDispositivo");
    const defect = document.getElementById("empFalla");
    const cost = document.getElementById("empPresupuesto");

    device.setCustomValidity(
      device.value.trim().length >= 3
        ? ""
        : "Indica el dispositivo con al menos 3 caracteres.",
    );
    defect.setCustomValidity(
      defect.value.trim().length >= 3
        ? ""
        : "Describe la falla o el trabajo solicitado con al menos 3 caracteres.",
    );
    const costValue = Number(cost.value);
    cost.setCustomValidity(
      Number.isSafeInteger(costValue) && costValue >= 1 && costValue <= 99999999
        ? ""
        : "Ingresa un presupuesto entero entre 1 y 99.999.999.",
    );
    if (!event.currentTarget.reportValidity()) return;
  }
  submitButton.disabled = true;

  try {
    let path;
    let body;
    if (tipoRegistroActual === "taller") {
      path = "/workshop-orders";
      body = {
        customerId: document.getElementById("empCliente").value,
        equipmentType: document.getElementById("empTipoEquipo").value,
        serviceType: document.getElementById("empTipoServicio").value,
        device: document.getElementById("empDispositivo").value.trim(),
        defect: document.getElementById("empFalla").value.trim(),
        cost: document.getElementById("empPresupuesto").value,
      };
    } else if (tipoRegistroActual === "cliente") {
      path = "/clients";
      const firstNameValue = document.getElementById("empNombre").value.trim();
      const lastNameValue = document.getElementById("empApellido").value.trim();
      body = {
        name: `${firstNameValue} ${lastNameValue}`.trim(),
        firstName: firstNameValue,
        lastName: lastNameValue,
        birthDate: document.getElementById("empNacimiento").value,
        documentType: document.getElementById("empTipoDocumento").value,
        documentNumber: document.getElementById("empDocumento").value.trim(),
        department: document.getElementById("empDepartamento").value,
        city: document.getElementById("empCiudad").value,
        address: document.getElementById("empDireccion").value.trim(),
        postalCode: document.getElementById("empCodigoPostal").value.trim(),
        phone: document.getElementById("empTelefono").value.trim(),
        secondaryPhone: document.getElementById("empTelefonoSecundario").value.trim(),
        email: document.getElementById("empCorreo").value.trim(),
        confirmEmail: document.getElementById("empConfirmarCorreo").value.trim(),
        password: document.getElementById("empContrasena").value,
        confirmPassword: document.getElementById("empConfirmarContrasena").value,
        acceptedTerms: document.getElementById("empAceptarTerminos").checked,
        sameBillingAddress: document.getElementById("empMismaDireccion").checked,
      };
    } else {
      return;
    }

    const result = await employeeRequest(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    cerrarModalEmpleado();
    await cargarDatosPanel();

    const successMessage = result.message;
    showEmployeeToast(successMessage, "success");
  } catch (error) {
    console.error("No se pudo guardar el registro del empleado:", error);
    showEmployeeToast(error.message, "error");
  } finally {
    submitButton.disabled = false;
  }
}

// Taller
async function advanceWorkshopOrder(orderKey, button) {
  const order = findWorkshopOrder(orderKey);
  const flow = order && WORKSHOP_FLOW[order.status];
  if (!flow) return;

  const card = document.querySelector(`.tarjeta-taller[data-order-key="${orderKey}"]`);
  card?.classList.add("actualizando");
  if (button) button.disabled = true;
  try {
    const isAppointment = order.source === "appointment";
    const endpoint = isAppointment
      ? `/workshop-appointments/${order.id}`
      : `/workshop-orders/${order.id}`;
    const status = isAppointment && flow.apiStatus === "COMPLETO"
      ? "COMPLETADA"
      : flow.apiStatus;
    await employeeRequest(endpoint, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    await cargarDatosPanel();
    showEmployeeToast(`${order.ticket} pasó a "${flow.next}".`, "success");
  } catch (error) {
    console.error("No se pudo actualizar la orden:", error);
    showEmployeeToast(error.message, "error");
    card?.classList.remove("actualizando");
    if (button) button.disabled = false;
  }
}

// Garantías
function printWarranty(warrantyId) {
  const warranty = employeeState.warranties.find(
    (item) => Number(item.id) === warrantyId,
  );
  if (warranty) printWarrantyDocument(warranty);
}

function printWarrantyDocument(warranty) {
  const printWindow = window.open("", "_blank", "width=600,height=600");
  if (!printWindow) {
    showEmployeeToast("Permite las ventanas emergentes para imprimir el comprobante.", "error");
    return;
  }

  const document = printWindow.document;
  document.title = `Garantía GAR-${warranty.id}`;
  const heading = document.createElement("h1");
  heading.textContent = "Comprobante de garantía WiiU-Games";
  const lines = [
    `Garantía: GAR-${warranty.id}`,
    `Cliente: ${warranty.client}`,
    `Producto: ${warranty.product}`,
    `Número de serie: ${warranty.serial || "No registrado"}`,
    `Fecha de compra: ${warranty.buyDate}`,
    `Fecha de entrega (inicio de la garantía): ${warranty.deliveryDate || warranty.buyDate}`,
    `Vencimiento: ${warranty.expDate}`,
    `Estado: ${warranty.status}`,
    "La garantía cubre únicamente la unidad con el número de serie indicado.",
  ];
  document.body.appendChild(heading);
  lines.forEach((line) => {
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    document.body.appendChild(paragraph);
  });
  printWindow.focus();
  printWindow.print();
}

async function logoutEmployee(event) {
  event.preventDefault();
  if (!(await window.confirmarCierreSesion())) return;

  try {
    await fetch(`${window.location.origin}/api/session`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${employeeSession.token}` },
    });
  } catch (error) {
    console.error("No se pudo cerrar la sesión en el servidor:", error);
  } finally {
    sessionStorage.removeItem("wiiu_usuario_activo");
    sessionStorage.removeItem("sessionToken");
    localStorage.removeItem("sessionToken");
    window.location.href = "../../Pages/Login.html";
  }
}

function showEmployeeToast(message, type = "success") {
  let container = document.getElementById("notificacionesEmpleado");
  if (!container) {
    container = document.createElement("div");
    container.id = "notificacionesEmpleado";
    container.className = "contenedor-toast notificaciones-empleado";
    container.setAttribute("aria-live", "polite");
    document.body.appendChild(container);
  }
  const toast = document.createElement("div");
  const normalizedType = ["success", "error", "info", "warning"].includes(type)
    ? type
    : "info";
  const icon = document.createElement("span");
  icon.className = "toast-icono";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent =
    normalizedType === "success"
      ? "✅"
      : normalizedType === "error"
        ? "❌"
        : normalizedType === "warning"
          ? "⚠️"
          : "ℹ️";
  const content = document.createElement("span");
  content.className = "toast-mensaje";
  content.textContent = message;
  toast.className = `toast toast-${normalizedType}`;
  toast.setAttribute("role", normalizedType === "error" ? "alert" : "status");
  toast.setAttribute("aria-live", normalizedType === "error" ? "assertive" : "polite");
  toast.append(icon, content);
  container.appendChild(toast);
  window.setTimeout(() => {
    toast.style.opacity = "0";
    window.setTimeout(() => toast.remove(), 300);
  }, 3500);
}
