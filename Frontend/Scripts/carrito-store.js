(() => {
  const LEGACY_STORAGE_KEY = "wiiu_cart";

  function getActiveUser() {
    try {
      return JSON.parse(
        sessionStorage.getItem("wiiu_usuario_activo") || "null",
      );
    } catch (error) {
      return null;
    }
  }

  function getStorageKey() {
    const activeUser = getActiveUser();
    const userId = String(activeUser?.id || activeUser?.correo || "").trim();
    return userId ? `wiiu_cart_${userId}` : LEGACY_STORAGE_KEY;
  }

  function isSessionActive() {
    return Boolean(getActiveUser()?.token);
  }

  function requireSession() {
    const activeUser = getActiveUser();

    if (activeUser?.token) return true;

    const path = window.location.pathname;
    const loginPath = /\/Pages\/[^/]+$/i.test(path)
      ? "Login.html"
      : /\/Pages\//i.test(path)
        ? "../Login.html"
        : "Pages/Login.html";
    const loginUrl = new URL(loginPath, window.location.href);
    const currentPage = path.split("/").pop().toLowerCase();
    const returnTo =
      currentPage === "product.html" ? "Product.html" : "Catalog.html";
    loginUrl.searchParams.set("returnTo", returnTo);

    if (returnTo === "Product.html") {
      const productId = new URLSearchParams(window.location.search).get("id");
      if (productId) loginUrl.searchParams.set("productId", productId);
    }

    window.location.href = loginUrl.href;
    return false;
  }

  function read() {
    if (!isSessionActive()) return [];
    try {
      const storageKey = getStorageKey();
      const activeCartRaw = localStorage.getItem(storageKey);
      let cart = JSON.parse(activeCartRaw || "[]");
      if (!Array.isArray(cart)) cart = [];

      if (storageKey !== LEGACY_STORAGE_KEY) {
        const legacyCart = JSON.parse(
          localStorage.getItem(LEGACY_STORAGE_KEY) || "[]",
        );
        if (
          activeCartRaw === null &&
          Array.isArray(legacyCart) &&
          legacyCart.length
        ) {
          cart = legacyCart;
          localStorage.setItem(storageKey, JSON.stringify(cart));
          localStorage.removeItem(LEGACY_STORAGE_KEY);
        }
      }
      return Array.isArray(cart) ? cart : [];
    } catch (error) {
      console.error("No se pudo leer el carrito guardado:", error);
      return [];
    }
  }

  async function syncServer(cart) {
    const activeUser = getActiveUser();
    if (!activeUser?.token) return;
    if (String(activeUser.token).startsWith("token_")) return;

    try {
      await fetch("http://localhost:3000/api/cart", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${activeUser.token}`,
        },
        body: JSON.stringify({
          items: cart.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
          })),
        }),
      });
    } catch (error) {
      console.error("No se pudo sincronizar el carrito:", error);
    }
  }

  function write(cart) {
    if (!isSessionActive()) {
      requireSession();
      return;
    }
    localStorage.setItem(getStorageKey(), JSON.stringify(cart));
    updateCount(cart);
    window.dispatchEvent(new CustomEvent("wiiu-cart-change", { detail: cart }));
    void syncServer(cart);
  }

  function updateCount(cart = read()) {
    const total = cart.reduce(
      (sum, item) => sum + (Number(item.quantity) || 0),
      0,
    );
    document.querySelectorAll(".burbuja-carrito").forEach((badge) => {
      badge.textContent = total > 0 ? String(total) : "";
      badge.style.display = total > 0 ? "" : "none";
    });
    return total;
  }

  function add(product, quantity = 1) {
    if (!requireSession()) {
      return { ok: false, reason: "login-required" };
    }

    const productId = String(
      product?.productId ?? product?.id_producto ?? product?.id ?? "",
    );
    const name = String(product?.name ?? product?.nombre ?? "").trim();
    const price = Number(product?.price ?? product?.precio);
    const requestedQuantity = Math.floor(Number(quantity));
    const stockValue = Number(product?.stock ?? product?.stock_total);
    const stock = Number.isFinite(stockValue) ? stockValue : null;

    if (
      !productId ||
      !name ||
      !Number.isFinite(price) ||
      price < 0 ||
      !Number.isInteger(requestedQuantity) ||
      requestedQuantity < 1
    ) {
      return { ok: false, reason: "invalid" };
    }
    if (stock !== null && stock <= 0) {
      return { ok: false, reason: "unavailable" };
    }

    const cart = read();
    const existing = cart.find((item) => String(item.productId) === productId);
    const nextQuantity = (Number(existing?.quantity) || 0) + requestedQuantity;
    if (stock !== null && nextQuantity > stock) {
      return { ok: false, reason: "stock", stock };
    }

    const cartItem = {
      productId,
      name,
      price,
      imageUrl: String(
        product?.imageUrl ?? product?.imagen_url ?? "../Assets/lenovolegion.webp",
      ),
      quantity: nextQuantity,
      stock,
    };

    if (existing) {
      Object.assign(existing, cartItem);
    } else {
      cart.push(cartItem);
    }
    write(cart);
    return { ok: true, cart };
  }

  function setQuantity(productId, quantity) {
    const cart = read();
    const item = cart.find(
      (entry) => String(entry.productId) === String(productId),
    );
    if (!item) return { ok: false, reason: "not-found" };

    const nextQuantity = Math.floor(Number(quantity));
    if (!Number.isInteger(nextQuantity) || nextQuantity < 1) {
      return { ok: false, reason: "invalid" };
    }
    if (
      item.stock !== null &&
      item.stock !== undefined &&
      Number.isFinite(Number(item.stock)) &&
      nextQuantity > Number(item.stock)
    ) {
      return { ok: false, reason: "stock", stock: Number(item.stock) };
    }

    item.quantity = nextQuantity;
    write(cart);
    return { ok: true, cart };
  }

  function remove(productId) {
    write(read().filter((item) => String(item.productId) !== String(productId)));
  }

  function clear() {
    if (!isSessionActive()) return;
    localStorage.setItem(getStorageKey(), "[]");
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem("wiiu_active_discount");
    updateCount([]);
    window.dispatchEvent(new CustomEvent("wiiu-cart-change", { detail: [] }));
    void syncServer([]);
  }

  async function loadServerCart() {
    const activeUser = getActiveUser();
    if (!activeUser?.token) {
      updateCount([]);
      return;
    }
    if (String(activeUser.token).startsWith("token_")) {
      updateCount(read());
      return;
    }

    try {
      const response = await fetch("http://localhost:3000/api/cart", {
        headers: { Authorization: `Bearer ${activeUser.token}` },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) return;

      const serverCart = Array.isArray(data.cart) ? data.cart : [];
      const localCart = read();
      if (serverCart.length) {
        localStorage.setItem(getStorageKey(), JSON.stringify(serverCart));
        updateCount(serverCart);
        window.dispatchEvent(
          new CustomEvent("wiiu-cart-change", { detail: serverCart }),
        );
      } else if (localCart.length) {
        await syncServer(localCart);
      }
    } catch (error) {
      console.error("No se pudo cargar el carrito guardado:", error);
    }
  }

  window.WiiUGamesCart = {
    read,
    add,
    setQuantity,
    remove,
    clear,
    updateCount,
    requireSession,
    loadServerCart,
  };
  document.addEventListener("DOMContentLoaded", () => {
    updateCount(read());
    void loadServerCart();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === getStorageKey() || event.key === LEGACY_STORAGE_KEY) {
      updateCount(read());
    }
  });
})();
