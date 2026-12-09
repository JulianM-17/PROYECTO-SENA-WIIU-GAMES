document.addEventListener("DOMContentLoaded", () => {
  initializeProduct();
});

async function initializeProduct() {
  const productId = new URLSearchParams(window.location.search).get("id");
  const storedProducts = readProducts();
  let products = storedProducts;
  let product = products.find((item) => String(item.id) === String(productId));

  if ((!products.length || (productId && !product))) {
    const apiProducts = await loadProductsFromApi();
    if (apiProducts?.length) {
      products = apiProducts;
      product = products.find((item) => String(item.id) === String(productId));
    }
  }
  product ||= products[0] || getFallbackProduct();

  updateProductHeader(product);
  renderProductSections(product, products);
  configureCartButton(product);
  initializeReviews(product);
}

function readProducts() {
  try {
    const products = JSON.parse(localStorage.getItem("wiiu_products") || "[]");
    return Array.isArray(products) ? products.map(normalizeProduct) : [];
  } catch (error) {
    console.error("No se pudo leer el catálogo guardado:", error);
    return [];
  }
}

async function loadProductsFromApi() {
  try {
    const response = await fetch("http://localhost:3000/api/productos");
    if (!response.ok) {
      throw new Error(`La API respondió con estado ${response.status}`);
    }

    const products = await response.json();
    if (!Array.isArray(products)) {
      throw new Error("La API devolvió un catálogo con formato inválido.");
    }

    const normalizedProducts = products.map(normalizeProduct);
    try {
      localStorage.setItem("wiiu_products", JSON.stringify(normalizedProducts));
    } catch (error) {
      console.error("No se pudo guardar el catálogo de productos:", error);
    }
    return normalizedProducts;
  } catch (error) {
    console.error("No se pudo cargar el producto desde la API:", error);
    return null;
  }
}

function normalizeProduct(product) {
  const images = [
    ...(Array.isArray(product.images) ? product.images : []),
    product.imageUrl ?? product.imagen_url,
    product.imagen_url_2 ?? product.imageUrl2,
    product.imagen_url_3 ?? product.imageUrl3,
    product.imagen_url_4 ?? product.imageUrl4,
  ]
    .filter((image) => typeof image === "string" && image.trim())
    .map((image) => image.trim())
    .filter((image, index, list) => list.indexOf(image) === index);

  return {
    ...product,
    id: product.id ?? product.id_producto ?? product.productId,
    name: product.name ?? product.nombre,
    price: product.price ?? product.precio,
    imageUrl: product.imageUrl ?? product.imagen_url ?? images[0],
    images,
    description: product.description ?? product.descripcion,
    category: product.category ?? product.nombre_cat,
    brand: product.brand ?? product.nombre_marca ?? product.marca,
    condition: product.condition ?? "Nuevo sellado",
    warranty: product.warranty ?? "12 meses",
    platform: product.platform ?? product.nombre_marca,
    stock: product.stock ?? product.stock_total,
  };
}

function getFallbackProduct() {
  return {
    id: "demo",
    name: "Producto WiiU Games",
    category: "Producto",
    description:
      "Consulta la información disponible de este producto antes de comprar.",
    imageUrl: "../Assets/MSI.png",
    condition: "Consultar disponibilidad",
    warranty: "Según disponibilidad",
    platform: "Ver descripción",
    stock: 0,
  };
}

function updateProductHeader(product) {
  const description =
    product.description || "Este producto no tiene una descripción adicional.";
  const name = product.name || "Producto WiiU Games";
  const category = product.category || "Productos";

  document.title = `${name} - WiiU Games`;
  setText(".info-producto h1", name);

  const rutaEl = document.querySelector(".categoria-ruta");
  if (rutaEl) {
    rutaEl.replaceChildren();
    [
      { text: "Inicio", href: "../Index.html" },
      { text: category, href: "Catalog.html" },
      { text: name },
    ].forEach((crumb, index) => {
      if (index > 0) {
        const separator = document.createElement("span");
        separator.className = "miga-separador";
        separator.textContent = "›";
        rutaEl.append(separator);
      }

      const element = document.createElement(crumb.href ? "a" : "span");
      element.textContent = crumb.text;
      if (crumb.href) element.setAttribute("href", crumb.href);
      if (!crumb.href) element.className = "miga-activa";
      rutaEl.append(element);
    });
  }

  const price = Number(product.price);
  if (Number.isFinite(price)) {
    setText(
      ".precio-producto-hero",
      new Intl.NumberFormat("es-CO", {
        style: "currency",
        currency: "COP",
        maximumFractionDigits: 0,
      }).format(price),
    );
  }

  const stock = Number(product.stock);
  const inStock = Number.isFinite(stock) && stock > 0;
  const availability = document.querySelector(".estado-disponibilidad");
  if (availability) {
    availability.textContent = inStock
      ? "Disponible en tienda"
      : Number.isFinite(stock)
        ? "Agotado"
        : "Consulta disponibilidad";
    availability.classList.toggle("sin-stock", !inStock);
  }
  setText(
    ".unidades-disponibles",
    inStock ? `Unidades disponibles: ${stock}` : "Consulta la disponibilidad con nuestro equipo.",
  );
  const stockBadge = document.querySelector(".insignia-stock");
  if (stockBadge) {
    stockBadge.textContent = inStock ? "En stock" : "Consulta disponibilidad";
    stockBadge.classList.toggle("sin-stock", !inStock);
  }

  const image = document.querySelector(".imagen-hero");
  if (image) {
    image.alt = name;
    image.onerror = function() {
      // Si la imagen falla o no existe, asignar un fallback visual elegante
      const cat = (product.category || "").toLowerCase();
      if (cat.includes("consola")) {
        image.src = "../Assets/Consolas_Juegos.png";
      } else if (cat.includes("portatil")) {
        image.src = "../Assets/Portatiles.png";
      } else if (cat.includes("grafica")) {
        image.src = "../Assets/Tarjetas_Graficas.png";
      } else if (cat.includes("periferico") || name.toLowerCase().includes("mouse")) {
        image.src = "../Assets/Perifericos.png";
      } else if (cat.includes("almacenamiento") || name.toLowerCase().includes("ssd")) {
        image.src = "../Assets/Almacenamiento.png";
      } else if (cat.includes("monitor")) {
        image.src = "../Assets/MONITOR.png";
      } else if (cat.includes("ram")) {
        image.src = "../Assets/ram.png";
      } else if (cat.includes("procesador")) {
        image.src = "../Assets/procesadores.png";
      } else {
        image.src = "../Assets/MSI.png";
      }
    };

    image.src = resolveProductImage(product.imageUrl);
    renderProductGallery(product, image, name);
  }
}

function renderProductGallery(product, mainImage, productName) {
  const thumbnails = document.querySelector(".miniaturas-producto");
  if (!thumbnails) return;

  const images = product.images?.length
    ? product.images
    : product.imageUrl
      ? [product.imageUrl]
      : [];
  thumbnails.replaceChildren();

  images.forEach((imageUrl, index) => {
    const thumbnail = document.createElement("button");
    thumbnail.type = "button";
    thumbnail.className = "miniatura-producto";
    thumbnail.setAttribute("aria-label", `Ver imagen ${index + 1} de ${productName}`);
    thumbnail.setAttribute("aria-pressed", String(index === 0));
    if (index === 0) thumbnail.classList.add("activo");

    const image = document.createElement("img");
    image.src = resolveProductImage(imageUrl);
    image.alt = `${productName}, imagen ${index + 1}`;
    image.loading = "lazy";
    image.addEventListener("error", () => thumbnail.remove(), { once: true });
    thumbnail.append(image);

    thumbnail.addEventListener("click", () => {
      mainImage.src = resolveProductImage(imageUrl);
      mainImage.alt = image.alt;
      thumbnails.querySelectorAll(".miniatura-producto").forEach((item) => {
        const active = item === thumbnail;
        item.classList.toggle("activo", active);
        item.setAttribute("aria-pressed", String(active));
      });
    });

    thumbnails.append(thumbnail);
  });
}

function resolveProductImage(imageUrl) {
  const source = String(imageUrl || "").trim();
  if (!source) return "../Assets/MSI.png";
  return source.startsWith("http") || source.startsWith("../")
    ? source
    : `../${source}`;
}

function renderProductSections(product, products) {
  setText(
    ".texto-descripcion-producto",
    product.description || "Consulta con nuestro equipo para conocer más detalles de este producto.",
  );

  const category = normalizeRecommendationKey(product.category);
  const brand = normalizeRecommendationKey(product.brand ?? product.platform);
  const productPrice = Number(product.price);
  const recommendations = products
    .filter((item) => item.id && String(item.id) !== String(product.id))
    .map((item, index) => {
      const sameCategory =
        category &&
        normalizeRecommendationKey(item.category) === category;
      const sameBrand =
        brand &&
        normalizeRecommendationKey(item.brand ?? item.platform) === brand;
      const itemPrice = Number(item.price);
      return {
        item,
        index,
        relevance: Number(sameCategory) * 2 + Number(sameBrand),
        priceDistance:
          Number.isFinite(productPrice) &&
          Number.isFinite(itemPrice) &&
          productPrice > 0 &&
          itemPrice > 0
            ? Math.abs(itemPrice - productPrice) /
              Math.max(productPrice, itemPrice)
            : Number.POSITIVE_INFINITY,
      };
    })
    .sort(
      (left, right) =>
        right.relevance - left.relevance ||
        left.priceDistance - right.priceDistance ||
        left.index - right.index,
    )
    .map(({ item }) => item)
    .slice(0, 4);
  const container = document.querySelector("#productos-sugeridos");
  if (!container) return;

  if (recommendations.length === 0) {
    container.innerHTML = '<p class="sin-sugerencias">Por ahora no hay otros productos para mostrar.</p>';
    return;
  }

  container.innerHTML = recommendations
    .map((item) => {
      const name = escapeHtml(item.name || "Producto WiiU Games");
      const image = escapeHtml(item.imageUrl || "../Assets/lenovolegion.webp");
      const id = encodeURIComponent(String(item.id));
      const price = Number(item.price);
      const formattedPrice = Number.isFinite(price)
        ? new Intl.NumberFormat("es-CO", {
            style: "currency",
            currency: "COP",
            maximumFractionDigits: 0,
          }).format(price)
        : "Consultar precio";

      return `
        <a class="tarjeta-sugerencia" href="Product.html?id=${id}">
          <span class="imagen-sugerencia">
            <img src="${image}" alt="${name}" loading="lazy" onerror="this.src='../Assets/lenovolegion.webp'">
          </span>
          <span class="nombre-sugerencia">${name}</span>
          <span class="precio-sugerencia">${escapeHtml(formattedPrice)}</span>
        </a>
      `;
    })
    .join("");
}

function normalizeRecommendationKey(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function configureCartButton(product) {
  const button = document.querySelector(".btn-añadir");
  const quantityInput = document.querySelector("#cantidad-producto");
  if (!button) return;

  const stock = Number(product.stock ?? product.stock_total);
  if (Number.isFinite(stock)) {
    quantityInput?.setAttribute("max", String(stock));
    button.disabled = stock <= 0;
    if (stock <= 0) button.textContent = "Agotado";
  }

  let feedback = button.parentElement.querySelector(".cart-feedback");
  if (!feedback) {
    feedback = document.createElement("span");
    feedback.className = "cart-feedback";
    feedback.setAttribute("aria-live", "polite");
    button.insertAdjacentElement("afterend", feedback);
  }

  button.addEventListener("click", () => {
    if (!window.WiiUGamesCart?.requireSession?.()) return;

    const quantity = Math.floor(Number(quantityInput?.value));
    if (!Number.isInteger(quantity) || quantity < 1) {
      feedback.textContent = "Ingresa una cantidad válida.";
      return;
    }
    const result = window.WiiUGamesCart?.add(product, quantity);
    if (!result?.ok) {
      feedback.textContent =
        result?.reason === "stock"
          ? `Solo hay ${result.stock} unidades disponibles.`
          : result?.reason === "unavailable"
            ? "Este producto está agotado."
            : "No se pudo agregar el producto al carrito.";
      return;
    }
    feedback.textContent = "Producto agregado al carrito.";
    button.textContent = "Agregado al carrito";
    button.disabled = true;
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.textContent = "Añadir al carrito";
      button.disabled = Number.isFinite(stock) && stock <= 0;
    }, 1400);
  });
}

// ---------- RESEÑAS ----------
const REVIEWS_API = "http://localhost:3000/api/productos";

function readSessionUser() {
  try {
    const user = JSON.parse(sessionStorage.getItem("wiiu_usuario_activo") || "null");
    return user?.token ? user : null;
  } catch (error) {
    return null;
  }
}

function clearExpiredSession() {
  sessionStorage.removeItem("wiiu_usuario_activo");
  sessionStorage.removeItem("sessionToken");
}

function starsText(rating) {
  const value = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return "★".repeat(value) + "☆".repeat(5 - value);
}

function reviewsLabel(count) {
  return count === 1 ? "1 reseña" : `${count} reseñas`;
}

function initializeReviews(product) {
  const section = document.getElementById("resenas-producto");
  const productId = Number(product?.id);
  if (!section) return;

  // El producto de respaldo ("demo") no existe en la base de datos.
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    section.hidden = true;
    return;
  }

  const form = document.getElementById("form-resena");
  const loginPrompt = document.getElementById("resena-login");
  const loginLink = document.getElementById("enlace-login-resena");
  const comment = document.getElementById("comentario-resena");
  const counter = document.getElementById("contador-resena");
  const status = document.getElementById("estado-resena");
  const submitButton = document.getElementById("btn-publicar-resena");
  const ratingError = document.getElementById("error-calificacion");
  const commentError = document.getElementById("error-comentario");

  if (loginLink) {
    const loginUrl = new URL("Login.html", window.location.href);
    loginUrl.searchParams.set("returnTo", "Product.html");
    loginUrl.searchParams.set("productId", String(productId));
    loginLink.href = loginUrl.href;
  }

  const showFormForSession = () => {
    const hasSession = Boolean(readSessionUser());
    form.hidden = !hasSession;
    loginPrompt.hidden = hasSession;
  };

  const updateCounter = () => {
    counter.textContent = String(comment.value.length);
  };

  const fillOwnReview = (reviews) => {
    const own = reviews.find((review) => review.mine);
    if (!own) return;
    const radio = form.querySelector(`input[name="calificacion"][value="${own.rating}"]`);
    if (radio) radio.checked = true;
    comment.value = own.comment;
    updateCounter();
    setText("#titulo-form-resena", "Edita tu reseña");
    submitButton.textContent = "Actualizar reseña";
  };

  const renderReviews = (data) => {
    const count = Number(data?.count) || 0;
    const average = Number(data?.average) || 0;
    const reviews = Array.isArray(data?.reviews) ? data.reviews : [];

    setText("#resenas-promedio", average.toFixed(1));
    setText("#resenas-promedio-estrellas", starsText(average));
    setText("#resenas-total", count ? `Basado en ${reviewsLabel(count)}` : "Sin reseñas todavía");

    const summaryLink = document.getElementById("enlace-resumen-resenas");
    if (summaryLink) {
      summaryLink.dataset.estrellas = starsText(average);
      summaryLink.textContent = count
        ? `${average.toFixed(1)} (${reviewsLabel(count)})`
        : "Sin reseñas todavía";
    }

    const list = document.getElementById("lista-resenas");
    list.replaceChildren();
    if (!reviews.length) {
      const empty = document.createElement("li");
      empty.className = "resena-vacia";
      empty.textContent = "Este producto aún no tiene reseñas. ¡Sé el primero en opinar!";
      list.append(empty);
      return;
    }

    reviews.forEach((review) => {
      const item = document.createElement("li");
      item.className = "tarjeta-resena";
      if (review.mine) item.classList.add("propia");

      const header = document.createElement("div");
      header.className = "cabecera-resena";

      const author = document.createElement("strong");
      author.className = "autor-resena";
      author.textContent = review.mine ? `${review.author} (tú)` : review.author;

      const stars = document.createElement("span");
      stars.className = "estrellas-fijas";
      stars.textContent = starsText(review.rating);
      stars.setAttribute("aria-label", `${review.rating} de 5 estrellas`);

      header.append(author, stars);
      if (review.verified) {
        const badge = document.createElement("span");
        badge.className = "insignia-verificada";
        badge.textContent = "✔ Compra verificada";
        header.append(badge);
      }
      if (review.suspended) {
        item.classList.add("suspendida");
        const suspendedBadge = document.createElement("span");
        suspendedBadge.className = "insignia-suspendida";
        suspendedBadge.textContent = "Suspendida por moderación · solo tú la ves";
        header.append(suspendedBadge);
      }

      const text = document.createElement("p");
      text.className = "texto-resena";
      text.textContent = review.comment;

      const date = document.createElement("time");
      date.className = "fecha-resena";
      date.dateTime = review.date || "";
      date.textContent = review.date || "";

      item.append(header, text, date);
      list.append(item);
    });
  };

  const loadReviews = async () => {
    const session = readSessionUser();
    try {
      const response = await fetch(`${REVIEWS_API}/${productId}/resenas`, {
        headers: session ? { Authorization: `Bearer ${session.token}` } : {},
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.message || "Error al cargar reseñas");
      renderReviews(data);
      fillOwnReview(data.reviews || []);
    } catch (error) {
      console.error("No se pudieron cargar las reseñas:", error);
      const list = document.getElementById("lista-resenas");
      list.innerHTML = '<li class="resena-vacia">No se pudieron cargar las reseñas en este momento.</li>';
    }
  };

  comment.addEventListener("input", () => {
    updateCounter();
    commentError.textContent = "";
    comment.classList.remove("campo-invalido");
  });
  form.addEventListener("change", (event) => {
    if (event.target.name === "calificacion") ratingError.textContent = "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "";
    status.classList.remove("error", "exito");

    const rating = Number(form.querySelector('input[name="calificacion"]:checked')?.value);
    const text = comment.value.trim();
    let hasErrors = false;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      ratingError.textContent = "Selecciona de 1 a 5 estrellas.";
      hasErrors = true;
    }
    if (text.length < 5 || text.length > 300) {
      commentError.textContent = "El comentario debe tener entre 5 y 300 caracteres.";
      comment.classList.add("campo-invalido");
      hasErrors = true;
    }
    if (hasErrors) return;

    const session = readSessionUser();
    if (!session) {
      showFormForSession();
      return;
    }

    submitButton.disabled = true;
    try {
      const response = await fetch(`${REVIEWS_API}/${productId}/resenas`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ rating, comment: text }),
      });
      const data = await response.json().catch(() => ({}));

      if (response.status === 401) {
        clearExpiredSession();
        showFormForSession();
        return;
      }
      if (!response.ok || !data.ok) {
        if (data.errors?.rating) ratingError.textContent = data.errors.rating;
        if (data.errors?.comment) commentError.textContent = data.errors.comment;
        throw new Error(data.message || "No se pudo guardar tu reseña.");
      }

      renderReviews(data);
      fillOwnReview(data.reviews || []);
      status.textContent = data.message;
      status.classList.add("exito");
    } catch (error) {
      status.textContent =
        error instanceof TypeError
          ? "No hay conexión con el servidor. Intenta de nuevo."
          : error.message || "No se pudo guardar tu reseña.";
      status.classList.add("error");
    } finally {
      submitButton.disabled = false;
    }
  });

  showFormForSession();
  loadReviews();
}

function setText(selector, value) {
  const element = document.querySelector(selector);
  if (element) element.textContent = value;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}
