const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const { strToU8, zipSync } = require("fflate");
const pool = require("./db.js");

const app = express();
// Permitir CORS solo desde el origen del cliente (localhost)
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

// Servir archivos estáticos del frontend.
// La raíz del proyecto también se sirve, así que se bloquean las carpetas privadas
// (Backend: código, .env y respaldos con toda la BD; DB: script SQL). La ruta se
// decodifica y normaliza antes de comparar para que "//", "./" o "../" no la evadan.
const CARPETAS_PRIVADAS = /^\/(backend|db)(\/|$)/i;
app.use((req, res, next) => {
  let requestPath = req.path;
  try {
    for (let i = 0; i < 5 && /%[0-9a-f]{2}/i.test(requestPath); i += 1) {
      requestPath = decodeURIComponent(requestPath);
    }
  } catch (error) {
    return res.sendStatus(400);
  }
  const normalizedPath = path.posix.normalize("/" + requestPath.replace(/\\/g, "/"));
  if (CARPETAS_PRIVADAS.test(normalizedPath)) {
    return res.sendStatus(404);
  }
  return next();
});
app.use(express.static(path.join(__dirname, "..", "Frontend")));
app.use(express.static(path.join(__dirname, "..", "Frontend", "Pages")));
app.use("/Administrador", express.static(path.join(__dirname, "..", "Frontend", "Pages", "Administrador")));
app.use(express.static(path.join(__dirname, "..")));
const PORT = process.env.PORT || 3000;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const sessions = new Map();
let warrantyRequestSchemaPromise;
let warrantyDetailIndexSchemaPromise;
let warrantyStatusSchemaPromise;
let productUnitSchemaPromise;
let automaticWarrantyCoveragePromise;
let legacyAppointmentSchemaPromise;
let backupSchemaPromise;
let customerPostalCodeSchemaPromise;
let promotionCodeSchemaPromise;
const BACKUP_DIR = path.join(__dirname, "backups");
const BACKUP_TABLE = "backup";

// Las reseñas no se borran: se suspenden. Agrega la columna en bases creadas antes del cambio.
let reviewStatusSchemaPromise = null;
async function ensureReviewStatusSchema() {
  if (!reviewStatusSchemaPromise) {
    reviewStatusSchemaPromise = (async () => {
      const [columns] = await pool.query("SHOW COLUMNS FROM resenas LIKE 'estado'");
      if (!columns.length) {
        await pool.query(
          "ALTER TABLE resenas ADD COLUMN estado ENUM('ACTIVO', 'SUSPENDIDO') NOT NULL DEFAULT 'ACTIVO' AFTER compra_verificada",
        );
      }
    })();
  }

  try {
    await reviewStatusSchemaPromise;
  } catch (error) {
    reviewStatusSchemaPromise = null;
    throw error;
  }
}

async function ensureCustomerPostalCodeSchema() {
  if (!customerPostalCodeSchemaPromise) {
    customerPostalCodeSchemaPromise = (async () => {
      const [columns] = await pool.query(
        "SHOW COLUMNS FROM usuario LIKE 'codigo_postal'",
      );
      if (!columns.length) {
        await pool.query(
          "ALTER TABLE usuario ADD COLUMN codigo_postal VARCHAR(20) NULL AFTER direccion",
        );
      }
    })();
  }

  try {
    await customerPostalCodeSchemaPromise;
  } catch (error) {
    customerPostalCodeSchemaPromise = null;
    throw error;
  }
}

async function ensurePromotionCodeSchema() {
  if (!promotionCodeSchemaPromise) {
    promotionCodeSchemaPromise = (async () => {
      const [columns] = await pool.query(
        "SHOW COLUMNS FROM promocion LIKE 'codigo'",
      );
      if (!columns.length) {
        await pool.query(
          "ALTER TABLE promocion ADD COLUMN codigo VARCHAR(30) NULL AFTER id_encargado",
        );
      }
      await pool.query(
        "UPDATE promocion SET codigo = CONCAT('PROM-', id_promocion) WHERE codigo IS NULL OR TRIM(codigo) = ''",
      );
      await pool.query(
        "CREATE UNIQUE INDEX idx_promocion_codigo ON promocion(codigo)",
      ).catch((error) => {
        if (error.code !== "ER_DUP_KEYNAME") throw error;
      });
    })();
  }

  try {
    await promotionCodeSchemaPromise;
  } catch (error) {
    promotionCodeSchemaPromise = null;
    throw error;
  }
}

async function ensureBackupDir() {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
}

async function ensureBackupTable() {
  if (!backupSchemaPromise) {
    backupSchemaPromise = (async () => {
      const [columns] = await pool.query(
        `SHOW COLUMNS FROM ${quoteIdentifier(BACKUP_TABLE)} LIKE 'contenido'`,
      );
      if (!columns.length) {
        await pool.query(
          `ALTER TABLE ${quoteIdentifier(BACKUP_TABLE)} ` +
          "ADD COLUMN `contenido` LONGTEXT NULL AFTER `ruta_almacenamiento`",
        );
      }
    })();
  }

  try {
    await backupSchemaPromise;
  } catch (error) {
    backupSchemaPromise = null;
    throw error;
  }
}

async function readBackupContent(filename) {
  try {
    return await fs.readFile(path.join(BACKUP_DIR, filename), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await ensureBackupTable();
  const [rows] = await pool.query(
    `SELECT contenido FROM ${quoteIdentifier(BACKUP_TABLE)}
     WHERE nombre_archivo = ? AND contenido IS NOT NULL
     ORDER BY id_backup DESC LIMIT 1`,
    [filename],
  );
  if (!rows.length) {
    const error = new Error("El respaldo no existe.");
    error.code = "ENOENT";
    throw error;
  }
  return rows[0].contenido;
}

function isSafeBackupFilename(filename) {
  return /^[A-Za-z0-9_-]+\.json$/.test(filename);
}

function quoteIdentifier(identifier) {
  return "`" + String(identifier).replace(/`/g, "``") + "`";
}

function normalizeMysqlDate(value) {
  if (typeof value !== "string") return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (number) => String(number).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function serializeBackupValue(key, value) {
  const originalValue = this && key ? this[key] : value;
  if (Buffer.isBuffer(originalValue)) {
    return { $type: "Buffer", data: originalValue.toString("base64") };
  }
  if (originalValue instanceof Date) {
    return { $type: "Date", data: originalValue.toISOString() };
  }
  if (typeof value === "bigint") {
    return { $type: "BigInt", data: value.toString() };
  }
  return value;
}

function deserializeBackupValue(key, value) {
  if (
    value &&
    typeof value === "object" &&
    value.$type === "Buffer" &&
    typeof value.data === "string"
  ) {
    return Buffer.from(value.data, "base64");
  }
  if (
    value &&
    typeof value === "object" &&
    value.$type === "Date" &&
    typeof value.data === "string"
  ) {
    return normalizeMysqlDate(value.data);
  }
  if (
    value &&
    typeof value === "object" &&
    value.$type === "BigInt" &&
    typeof value.data === "string"
  ) {
    return BigInt(value.data);
  }
  return value;
}

function validateBackup(backup) {
  const invalidBackup = () => {
    const error = new Error("El archivo de respaldo no es válido.");
    error.statusCode = 400;
    return error;
  };
  if (
    !backup ||
    backup.version !== 1 ||
    !Array.isArray(backup.tables) ||
    !backup.tables.length
  ) {
    throw invalidBackup();
  }

  const tableNames = new Set();
  for (const table of backup.tables) {
    if (
      !table ||
      typeof table.name !== "string" ||
      !/^[A-Za-z0-9_$]+$/.test(table.name) ||
      tableNames.has(table.name) ||
      typeof table.createSql !== "string" ||
      !new RegExp(
        "^CREATE TABLE\\s+" +
          quoteIdentifier(table.name).replace(/\$/g, "\\$") +
          "\\s*\\(",
        "i",
      ).test(table.createSql.trim()) ||
      !Array.isArray(table.rows)
    ) {
      throw invalidBackup();
    }
    tableNames.add(table.name);

    let expectedColumns = null;
    for (const row of table.rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw invalidBackup();
      const columns = Object.keys(row);
      if (
        !columns.length ||
        columns.some((column) => !/^[A-Za-z0-9_$]+$/.test(column)) ||
        (expectedColumns && columns.join("\0") !== expectedColumns.join("\0"))
      ) {
        throw invalidBackup();
      }
      expectedColumns = columns;
    }
  }
}

async function readBackupTables(connection) {
  const [tableRows] = await connection.query("SHOW TABLES");
  if (!tableRows.length) {
    throw new Error("La base de datos no tiene tablas para respaldar.");
  }

  const tableKey = Object.keys(tableRows[0])[0];
  const tables = [];
  for (const tableRow of tableRows) {
    const tableName = tableRow[tableKey];
    if (typeof tableName !== "string" || !/^[A-Za-z0-9_$]+$/.test(tableName)) {
      throw new Error("Hay una tabla con un nombre que no se puede respaldar.");
    }
    if (tableName === BACKUP_TABLE) continue;

    const [createRows] = await connection.query(`SHOW CREATE TABLE ${quoteIdentifier(tableName)}`);
    const createKey = Object.keys(createRows[0] || {}).find((key) =>
      /Create Table/i.test(key),
    );
    if (!createKey || typeof createRows[0][createKey] !== "string") {
      throw new Error(`No se pudo obtener la definición de la tabla ${tableName}.`);
    }
    const [dataRows] = await connection.query({
      sql: `SELECT * FROM ${quoteIdentifier(tableName)}`,
      dateStrings: true,
    });
    tables.push({
      name: tableName,
      createSql: createRows[0][createKey],
      rows: dataRows,
    });
  }
  if (!tables.length) {
    throw new Error("No hay tablas de la aplicación para respaldar.");
  }
  return tables;
}

async function writeBackupFile(tables, prefix) {
  await ensureBackupDir();
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const randomSuffix = crypto.randomBytes(6).toString("hex");
  const filename = `${prefix}_${stamp}_${randomSuffix}.json`;
  const filePath = path.join(BACKUP_DIR, filename);
  const temporaryPath = path.join(BACKUP_DIR, `.${filename}.tmp`);
  const backup = {
    version: 1,
    database: process.env.DB_NAME || "",
    createdAt: new Date().toISOString(),
    tables,
  };
  const content = JSON.stringify(backup, serializeBackupValue, 2);

  try {
    await fs.writeFile(
      temporaryPath,
      content,
      { encoding: "utf8", flag: "wx" },
    );
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    try {
      await fs.unlink(temporaryPath);
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") {
        console.error("Error eliminando archivo temporal de respaldo:", cleanupError);
      }
    }
    throw error;
  }

  const stats = await fs.stat(filePath);
  return {
    backup,
    filename,
    content,
    size: stats.size,
    createdAt: backup.createdAt,
  };
}

async function createConsistentBackup(prefix, userId) {
  await ensureBackupTable();
  const connection = await pool.getConnection();
  let transactionOpen = false;
  let tables;
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");
    transactionOpen = true;
    tables = await readBackupTables(connection);
    await connection.commit();
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error cerrando la transacción del respaldo:", rollbackError);
      }
    }
    throw error;
  } finally {
    connection.release();
  }

  const backupFile = await writeBackupFile(tables, prefix);
  try {
    await pool.query(
      `INSERT INTO ${quoteIdentifier(BACKUP_TABLE)}
         (id_encargado, nombre_archivo, ruta_almacenamiento, peso, tipo, estado, contenido)
       VALUES (?, ?, ?, ?, 'COMPLETO', 'EXITOSO', ?)`,
      [
        userId,
        backupFile.filename,
        path.join(BACKUP_DIR, backupFile.filename),
        backupFile.size,
        backupFile.content,
      ],
    );
  } catch (error) {
    try {
      await fs.unlink(path.join(BACKUP_DIR, backupFile.filename));
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") {
        console.error("Error eliminando respaldo local incompleto:", cleanupError);
      }
    }
    throw error;
  }
  return backupFile;
}

// Tras restaurar, las tablas pueden volver a una estructura anterior (sin columnas
// que el servidor agregó después). Se olvidan las verificaciones de esquema hechas
// para que se vuelvan a ejecutar en la siguiente petición.
function resetSchemaChecks() {
  warrantyRequestSchemaPromise = null;
  warrantyDetailIndexSchemaPromise = null;
  warrantyStatusSchemaPromise = null;
  automaticWarrantyCoveragePromise = null;
  legacyAppointmentSchemaPromise = null;
  customerPostalCodeSchemaPromise = null;
  promotionCodeSchemaPromise = null;
  reviewStatusSchemaPromise = null;
  cartSchemaPromise = null;
}

async function applyBackup(connection, backup) {
  resetSchemaChecks();
  await connection.query("SET FOREIGN_KEY_CHECKS = 0");
  try {
    for (const table of backup.tables) {
      if (table.name === BACKUP_TABLE) continue;
      const tableIdentifier = quoteIdentifier(table.name);
      await connection.query(`DROP TABLE IF EXISTS ${tableIdentifier}`);
      await connection.query(table.createSql);

      for (let index = 0; index < table.rows.length; index += 100) {
        const rows = table.rows.slice(index, index + 100);
        const columns = Object.keys(rows[0]);
        const columnIdentifiers = columns.map(quoteIdentifier).join(", ");
        const placeholders = `(${columns.map(() => "?").join(", ")})`;
        const values = rows.flatMap((row) =>
          columns.map((column) => normalizeMysqlDate(row[column])),
        );
        const insertPlaceholders = rows.map(() => placeholders).join(", ");
        await connection.query(
          `INSERT INTO ${tableIdentifier} (${columnIdentifiers}) VALUES ${insertPlaceholders}`,
          values,
        );
      }
    }
  } finally {
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    // Otra petición pudo verificar el esquema a mitad de la restauración.
    resetSchemaChecks();
  }
}

function ensureWarrantyDetailIndexes() {
  if (!warrantyDetailIndexSchemaPromise) {
    warrantyDetailIndexSchemaPromise = (async () => {
      for (const [table, indexName] of [
        ["garantia", "uq_garantia_detalle_venta"],
        ["solicitud_garantia", "uq_solicitud_garantia_detalle_venta"],
      ]) {
        const [indexRows] = await pool.query(
          `SHOW INDEX FROM ${table}
           WHERE Column_name = 'id_detalle_venta' AND Non_unique = 0`,
        );
        if (indexRows.length) continue;

        const [duplicateRows] = await pool.query(
          `SELECT id_detalle_venta
           FROM ${table}
           GROUP BY id_detalle_venta
           HAVING COUNT(*) > 1
           LIMIT 1`,
        );
        if (duplicateRows.length) {
          console.warn(
            `No se agregó ${indexName}: hay registros duplicados en ${table}.`,
          );
          continue;
        }

        try {
          await pool.query(
            `ALTER TABLE ${table} ADD UNIQUE KEY ${indexName} (id_detalle_venta)`,
          );
        } catch (error) {
          if (error.code === "ER_DUP_KEYNAME") continue;
          if (error.code === "ER_DUP_ENTRY") {
            const [newDuplicates] = await pool.query(
              `SELECT id_detalle_venta
               FROM ${table}
               GROUP BY id_detalle_venta
               HAVING COUNT(*) > 1
               LIMIT 1`,
            );
            if (newDuplicates.length) {
              console.warn(
                `No se agregó ${indexName}: hay registros duplicados en ${table}.`,
              );
              continue;
            }
          }
          throw error;
        }
      }
    })().catch((error) => {
      warrantyDetailIndexSchemaPromise = null;
      throw error;
    });
  }
  return warrantyDetailIndexSchemaPromise;
}

function ensureWarrantyRequestSchema() {
  if (!warrantyRequestSchemaPromise) {
    warrantyRequestSchemaPromise = pool
      .query(
        `CREATE TABLE IF NOT EXISTS solicitud_garantia (
           id_solicitud INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           id_usuario INT NOT NULL,
           id_detalle_venta INT NOT NULL,
           descripcion TEXT NOT NULL,
           estado ENUM(
             'RECIBIDA',
             'EN_REVISION',
             'APROBADA',
             'RECHAZADA',
             'CERRADA'
           ) NOT NULL DEFAULT 'RECIBIDA',
           fecha_solicitud DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
           CONSTRAINT fk_solicitud_garantia_usuario
             FOREIGN KEY (id_usuario) REFERENCES usuario (id_usuario),
           CONSTRAINT fk_solicitud_garantia_detalle
             FOREIGN KEY (id_detalle_venta)
             REFERENCES detalle_venta (id_detalle_venta),
           INDEX idx_solicitud_garantia_usuario_fecha
             (id_usuario, fecha_solicitud)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      )
      .then(async () => {
        const [legacySerialColumns] = await pool.query(
          "SHOW COLUMNS FROM solicitud_garantia LIKE 'numero_serie'",
        );
        if (
          legacySerialColumns.length &&
          legacySerialColumns[0].Null !== "YES"
        ) {
          await pool.query(
            "ALTER TABLE solicitud_garantia MODIFY numero_serie VARCHAR(25) NULL",
          );
        }
        await ensureWarrantyDetailIndexes();
      })
      .catch((error) => {
        warrantyRequestSchemaPromise = null;
        throw error;
      });
  }
  return warrantyRequestSchemaPromise;
}

function ensureWarrantyStatusSchema() {
  if (!warrantyStatusSchemaPromise) {
    warrantyStatusSchemaPromise = (async () => {
      const [columns] = await pool.query(
        "SHOW COLUMNS FROM garantia LIKE 'estado'",
      );
      if (!columns.length) {
        throw new Error("No se encontró la columna de estado de garantía.");
      }

      const statusType = String(columns[0].Type || "").toUpperCase();
      if (!statusType.includes("'SUSPENDIDA'")) {
        await pool.query(
          `ALTER TABLE garantia
           MODIFY estado
           ENUM('VIGENTE', 'VENCIDA', 'ANULADA', 'SUSPENDIDA')
           NOT NULL DEFAULT 'VIGENTE'`,
        );
      }
      const [descriptionColumns] = await pool.query(
        "SHOW COLUMNS FROM garantia LIKE 'descripcion_estado'",
      );
      if (!descriptionColumns.length) {
        await pool.query(
          "ALTER TABLE garantia ADD COLUMN descripcion_estado VARCHAR(500) NULL",
        );
      }
      const [trackingStatusColumns] = await pool.query(
        "SHOW COLUMNS FROM garantia LIKE 'estado_seguimiento'",
      );
      if (!trackingStatusColumns.length) {
        await pool.query(
          "ALTER TABLE garantia ADD COLUMN estado_seguimiento VARCHAR(20) NOT NULL DEFAULT 'RECIBIDA'",
        );
      }
      const [trackingDescriptionColumns] = await pool.query(
        "SHOW COLUMNS FROM garantia LIKE 'descripcion_seguimiento'",
      );
      if (!trackingDescriptionColumns.length) {
        await pool.query(
          "ALTER TABLE garantia ADD COLUMN descripcion_seguimiento VARCHAR(500) NULL",
        );
      }
    })().catch((error) => {
      warrantyStatusSchemaPromise = null;
      throw error;
    });
  }
  return warrantyStatusSchemaPromise;
}

// Cada producto físico vendido tiene una fila en unidad_producto, donde se registra
// su número de serie cuando llega del proveedor y la fecha en que se entrega al cliente.
function ensureProductUnitSchema() {
  if (!productUnitSchemaPromise) {
    productUnitSchemaPromise = (async () => {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS unidad_producto (
           id_unidad INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           id_detalle_venta INT NOT NULL,
           id_producto INT NOT NULL,
           id_detalle_compra INT NULL,
           numero_serie VARCHAR(60) NULL,
           estado ENUM('PENDIENTE', 'PEDIDO', 'RECIBIDO', 'ENTREGADO', 'ANULADO')
             NOT NULL DEFAULT 'PENDIENTE',
           fecha_pedido DATETIME NULL,
           fecha_recepcion DATETIME NULL,
           fecha_entrega DATETIME NULL,
           id_empleado_recepcion INT NULL,
           id_empleado_entrega INT NULL,
           UNIQUE KEY uq_unidad_detalle_venta (id_detalle_venta),
           UNIQUE KEY uq_unidad_serial_producto (id_producto, numero_serie),
           INDEX idx_unidad_estado (estado),
           CONSTRAINT fk_unidad_detalle_venta
             FOREIGN KEY (id_detalle_venta) REFERENCES detalle_venta (id_detalle_venta),
           CONSTRAINT fk_unidad_producto
             FOREIGN KEY (id_producto) REFERENCES producto (id_producto),
           CONSTRAINT fk_unidad_detalle_compra
             FOREIGN KEY (id_detalle_compra) REFERENCES detalle_compra (id_detalle_compra),
           CONSTRAINT fk_unidad_empleado_recepcion
             FOREIGN KEY (id_empleado_recepcion) REFERENCES usuario (id_usuario),
           CONSTRAINT fk_unidad_empleado_entrega
             FOREIGN KEY (id_empleado_entrega) REFERENCES usuario (id_usuario)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      );

      const [serialColumns] = await pool.query(
        "SHOW COLUMNS FROM producto LIKE 'requiere_serial'",
      );
      if (!serialColumns.length) {
        await pool.query(
          "ALTER TABLE producto ADD COLUMN requiere_serial TINYINT(1) NOT NULL DEFAULT 1 AFTER precio",
        );
      }
    })().catch((error) => {
      productUnitSchemaPromise = null;
      throw error;
    });
  }
  return productUnitSchemaPromise;
}

// Crea la unidad de las líneas de venta que aún no la tienen y la alinea con el
// estado de su venta. Debe correr dentro de una transacción.
async function syncProductUnits(connection) {
  await connection.query(
    `INSERT INTO unidad_producto
       (id_detalle_venta, id_producto, estado, fecha_entrega)
     SELECT
       dv.id_detalle_venta,
       dv.id_producto,
       CASE WHEN v.estado = 'ANULADA' THEN 'ANULADO' ELSE 'ENTREGADO' END,
       CASE WHEN v.estado = 'ANULADA' THEN NULL ELSE v.fecha END
     FROM detalle_venta dv
     INNER JOIN venta v ON v.id_venta = dv.id_venta
     LEFT JOIN unidad_producto u ON u.id_detalle_venta = dv.id_detalle_venta
     WHERE u.id_unidad IS NULL`,
  );
  await connection.query(
    `UPDATE unidad_producto u
     INNER JOIN detalle_venta dv ON dv.id_detalle_venta = u.id_detalle_venta
     INNER JOIN venta v ON v.id_venta = dv.id_venta
     SET u.estado = 'ANULADO'
     WHERE v.estado = 'ANULADA' AND u.estado <> 'ANULADO'`,
  );
}

function ensureLegacyAppointmentSchema() {
  if (!legacyAppointmentSchemaPromise) {
    legacyAppointmentSchemaPromise = (async () => {
      const [columns] = await pool.query(
        "SHOW COLUMNS FROM cita LIKE 'id_cita_local'",
      );
      if (!columns.length) {
        await pool.query(
          "ALTER TABLE cita ADD COLUMN id_cita_local VARCHAR(80) NULL",
        );
      }

      const [indexes] = await pool.query(
        "SHOW INDEX FROM cita WHERE Key_name = 'uq_cita_usuario_local'",
      );
      if (!indexes.length) {
        await pool.query(
          "ALTER TABLE cita ADD UNIQUE KEY uq_cita_usuario_local (id_usuario, id_cita_local)",
        );
      }
    })().catch((error) => {
      legacyAppointmentSchemaPromise = null;
      throw error;
    });
  }
  return legacyAppointmentSchemaPromise;
}

// La garantía dura 6 meses desde que la unidad se entrega al cliente, así que solo
// se crea para unidades en estado ENTREGADO.
async function insertAutomaticWarrantyCoverage(connection, detailId) {
  await connection.query(
    `INSERT INTO garantia
       (id_detalle_venta, fecha_inicio, fecha_fin, estado)
     SELECT
       dv.id_detalle_venta,
       DATE(u.fecha_entrega),
       DATE_ADD(DATE(u.fecha_entrega), INTERVAL 6 MONTH),
       CASE
         WHEN DATE_ADD(DATE(u.fecha_entrega), INTERVAL 6 MONTH) >= CURRENT_DATE()
           THEN 'VIGENTE'
         ELSE 'VENCIDA'
       END
     FROM detalle_venta dv
     INNER JOIN venta v ON v.id_venta = dv.id_venta
     INNER JOIN unidad_producto u ON u.id_detalle_venta = dv.id_detalle_venta
     LEFT JOIN garantia g
       ON g.id_detalle_venta = dv.id_detalle_venta
     WHERE dv.id_detalle_venta = ?
       AND v.estado = 'PAGADA'
       AND u.estado = 'ENTREGADO'
       AND u.fecha_entrega IS NOT NULL
       AND g.id_garantia IS NULL
     ON DUPLICATE KEY UPDATE
       id_garantia = LAST_INSERT_ID(garantia.id_garantia)`,
    [detailId],
  );
}

// Registra una fila de detalle_venta por unidad física con su unidad_producto.
// Las unidades que salen del stock ya están en la empresa (RECIBIDO); las vendidas
// por encargo (line.fromStock < line.quantity) quedan PENDIENTE de pedir al proveedor.
// El serial se registra al recibir o entregar, y la garantía empieza al entregar.
async function insertSaleUnits(connection, saleId, line, notes) {
  const totalMicros = Math.round(line.subtotal * 1_000_000);
  const baseMicros = Math.floor(totalMicros / line.quantity);
  const extraMicros = totalMicros % line.quantity;
  const unitsFromStock = line.fromStock ?? line.quantity;

  for (let unitIndex = 0; unitIndex < line.quantity; unitIndex += 1) {
    const unitSubtotal =
      (baseMicros + (unitIndex < extraMicros ? 1 : 0)) / 1_000_000;
    const [detailResult] = await connection.query(
      `INSERT INTO detalle_venta
         (id_venta, id_producto, cantidad, precio_unitario, subtotal, notas)
       VALUES (?, ?, 1, ?, ?, ?)`,
      [saleId, line.productId, line.unitPrice, unitSubtotal, notes],
    );
    const inStock = unitIndex < unitsFromStock;
    await connection.query(
      `INSERT INTO unidad_producto
         (id_detalle_venta, id_producto, estado, fecha_recepcion)
       VALUES (?, ?, ?, ${inStock ? "NOW()" : "NULL"})`,
      [detailResult.insertId, line.productId, inStock ? "RECIBIDO" : "PENDIENTE"],
    );
  }
}

function ensureAutomaticWarrantyCoverage() {
  if (!automaticWarrantyCoveragePromise) {
    automaticWarrantyCoveragePromise = (async () => {
      let connection;
      try {
        await ensureWarrantyRequestSchema();
        await ensureWarrantyStatusSchema();
        await ensureWarrantyDetailIndexes();
        await ensureProductUnitSchema();
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const [multiUnitDetails] = await connection.query(
          `SELECT
             dv.id_detalle_venta AS detailId,
             dv.id_venta AS saleId,
             dv.id_producto AS productId,
             dv.cantidad AS quantity,
             dv.precio_unitario AS unitPrice,
             dv.subtotal AS subtotal,
             dv.notas AS notes
           FROM detalle_venta dv
           INNER JOIN venta v ON v.id_venta = dv.id_venta
           WHERE v.estado = 'PAGADA' AND dv.cantidad > 1
           ORDER BY dv.id_detalle_venta
           FOR UPDATE`,
        );
        for (const detail of multiUnitDetails) {
          const quantity = Number(detail.quantity);
          const unitPrice = Number(detail.unitPrice);
          const totalMicros = Math.round(Number(detail.subtotal) * 1_000_000);
          const baseMicros = Math.floor(totalMicros / quantity);
          const extraMicros = totalMicros % quantity;
          const firstUnitSubtotal =
            (baseMicros + (extraMicros > 0 ? 1 : 0)) / 1_000_000;
          const [updateResult] = await connection.query(
            `UPDATE detalle_venta
             SET cantidad = 1, subtotal = ?
             WHERE id_detalle_venta = ? AND cantidad = ?`,
            [firstUnitSubtotal, detail.detailId, quantity],
          );
          if (!updateResult.affectedRows) {
            throw new Error(
              `No se pudo separar el detalle de venta ${detail.detailId}.`,
            );
          }

          for (let unitIndex = 1; unitIndex < quantity; unitIndex += 1) {
            const unitSubtotal =
              (baseMicros + (unitIndex < extraMicros ? 1 : 0)) / 1_000_000;
            await connection.query(
              `INSERT INTO detalle_venta
                 (id_venta, id_producto, cantidad, precio_unitario, subtotal, notas)
               VALUES (?, ?, 1, ?, ?, ?)`,
              [
                detail.saleId,
                detail.productId,
                unitPrice,
                unitSubtotal,
                detail.notes,
              ],
            );
          }
        }
        await syncProductUnits(connection);
        await connection.query(
          `UPDATE garantia g
           INNER JOIN detalle_venta dv
             ON dv.id_detalle_venta = g.id_detalle_venta
           INNER JOIN venta v ON v.id_venta = dv.id_venta
           INNER JOIN unidad_producto u
             ON u.id_detalle_venta = dv.id_detalle_venta
           SET g.fecha_inicio = DATE(u.fecha_entrega),
               g.fecha_fin = DATE_ADD(DATE(u.fecha_entrega), INTERVAL 6 MONTH),
               g.estado = CASE
                 WHEN DATE_ADD(DATE(u.fecha_entrega), INTERVAL 6 MONTH)
                      >= CURRENT_DATE()
                   THEN 'VIGENTE'
                 ELSE 'VENCIDA'
               END
           WHERE v.estado = 'PAGADA'
             AND u.estado = 'ENTREGADO'
             AND u.fecha_entrega IS NOT NULL
             AND g.estado NOT IN ('ANULADA', 'SUSPENDIDA')`,
        );
        await connection.query(
          `INSERT INTO garantia
             (id_detalle_venta, fecha_inicio, fecha_fin, estado)
           SELECT
             dv.id_detalle_venta,
             DATE(u.fecha_entrega),
             DATE_ADD(DATE(u.fecha_entrega), INTERVAL 6 MONTH),
             CASE
               WHEN DATE_ADD(DATE(u.fecha_entrega), INTERVAL 6 MONTH)
                    >= CURRENT_DATE()
                 THEN 'VIGENTE'
               ELSE 'VENCIDA'
             END
           FROM detalle_venta dv
           INNER JOIN venta v ON v.id_venta = dv.id_venta
           INNER JOIN unidad_producto u
             ON u.id_detalle_venta = dv.id_detalle_venta
           LEFT JOIN garantia g
             ON g.id_detalle_venta = dv.id_detalle_venta
           WHERE v.estado = 'PAGADA'
             AND u.estado = 'ENTREGADO'
             AND u.fecha_entrega IS NOT NULL
             AND g.id_garantia IS NULL
           ON DUPLICATE KEY UPDATE
             id_garantia = LAST_INSERT_ID(garantia.id_garantia)`,
        );
        await connection.commit();
      } catch (error) {
        if (connection) {
          try {
            await connection.rollback();
          } catch (rollbackError) {
            console.error(
              "Error revirtiendo la sincronización de garantías:",
              rollbackError.message,
            );
          }
        }
        throw error;
      } finally {
        connection?.release();
      }
    })().catch((error) => {
      automaticWarrantyCoveragePromise = null;
      throw error;
    });
  }
  return automaticWarrantyCoveragePromise;
}

function requireUserSession(req, res, next) {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  const session = token ? sessions.get(token) : null;

  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return res
      .status(401)
      .json({ ok: false, message: "Sesión no válida o vencida." });
  }

  req.userId = session.userId;
  req.sessionToken = token;
  return next();
}

let cartSchemaPromise;
async function ensureCartSchema() {
  if (!cartSchemaPromise) {
    cartSchemaPromise = (async () => {
      const [columns] = await pool.query(
        "SHOW COLUMNS FROM carrito LIKE 'cantidad'",
      );
      if (!columns.length) {
        await pool.query(
          "ALTER TABLE carrito ADD COLUMN cantidad INT NOT NULL DEFAULT 1 AFTER id_producto",
        );
      }
    })();
  }

  try {
    await cartSchemaPromise;
  } catch (error) {
    cartSchemaPromise = null;
    throw error;
  }
}

app.get("/api/cart", requireUserSession, async (req, res) => {
  try {
    await ensureCartSchema();
    const [rows] = await pool.query(
      `SELECT
         p.id_producto AS productId,
         p.nombre AS name,
         p.precio AS price,
         p.imagen_prin AS imageUrl,
         c.cantidad AS quantity,
         COALESCE(i.stock_total, 0) AS stock
       FROM carrito c
       INNER JOIN producto p ON p.id_producto = c.id_producto
       LEFT JOIN (
         SELECT i.id_producto, SUM(i.stock) AS stock_total
         FROM inventario i
         INNER JOIN sucursal s ON s.id_sucursal = i.id_sucursal
         WHERE s.estado = 'ACTIVO'
         GROUP BY i.id_producto
       ) i ON i.id_producto = p.id_producto
       WHERE c.id_usuario = ? AND p.estado = 'ACTIVO'
       ORDER BY c.id_carrito`,
      [req.userId],
    );

    const cart = rows.map((item) => ({
      productId: String(item.productId),
      name: String(item.name),
      price: Number(item.price),
      imageUrl: String(item.imageUrl || "../Assets/lenovolegion.webp"),
      quantity: Number(item.quantity),
      stock: Number(item.stock),
    }));
    return res.json({ ok: true, cart });
  } catch (error) {
    console.error("Error obteniendo el carrito:", error);
    return res.status(500).json({
      ok: false,
      message: "No se pudo cargar el carrito guardado.",
    });
  }
});

app.put("/api/cart", requireUserSession, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await ensureCartSchema();
    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items) {
      return res.status(400).json({
        ok: false,
        message: "El carrito debe incluir una lista de productos.",
      });
    }

    await connection.beginTransaction();
    await connection.query("DELETE FROM carrito WHERE id_usuario = ?", [
      req.userId,
    ]);

    for (const item of items) {
      const productId = Number(item.productId);
      const quantity = Math.floor(Number(item.quantity));
      if (
        !Number.isSafeInteger(productId) ||
        productId <= 0 ||
        !Number.isSafeInteger(quantity) ||
        quantity < 1
      ) {
        throw Object.assign(new Error("Hay datos inválidos en el carrito."), {
          statusCode: 400,
        });
      }

      const [productRows] = await connection.query(
        `SELECT p.id_producto,
                COALESCE(i.stock_total, 0) AS stock
         FROM producto p
         LEFT JOIN (
           SELECT i.id_producto, SUM(i.stock) AS stock_total
           FROM inventario i
           INNER JOIN sucursal s ON s.id_sucursal = i.id_sucursal
           WHERE s.estado = 'ACTIVO'
           GROUP BY i.id_producto
         ) i ON i.id_producto = p.id_producto
         WHERE p.id_producto = ? AND p.estado = 'ACTIVO'`,
        [productId],
      );
      if (!productRows.length) {
        throw Object.assign(new Error("Uno de los productos ya no está disponible."), {
          statusCode: 400,
        });
      }
      const stock = Number(productRows[0].stock);
      if (quantity > stock) {
        throw Object.assign(
          new Error(`Solo hay ${stock} unidades disponibles.`),
          { statusCode: 400, stock },
        );
      }

      await connection.query(
        `INSERT INTO carrito (id_usuario, id_producto, cantidad)
         VALUES (?, ?, ?)`,
        [req.userId, productId, quantity],
      );
    }

    await connection.commit();
    return res.json({ ok: true });
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error.statusCode === 400) {
      return res.status(400).json({
        ok: false,
        message: error.message,
        stock: error.stock,
      });
    }
    console.error("Error guardando el carrito:", error);
    return res.status(500).json({
      ok: false,
      message: "No se pudo guardar el carrito.",
    });
  } finally {
    connection.release();
  }
});

function crearTokenSesion(userId) {
  const now = Date.now();
  sessions.forEach((session, token) => {
    if (session.expiresAt <= now) sessions.delete(token);
  });

  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { userId, expiresAt: now + SESSION_TTL });
  return token;
}

function invalidarSesionesUsuario(userId) {
  for (const [token, session] of sessions) {
    if (session.userId === userId) sessions.delete(token);
  }
}

function obtenerPerfil(userId) {
  return pool.query(
    `SELECT
       id_usuario AS id,
       nombre,
       apellido,
       tipo_doc AS tipoDocumento,
       num_doc AS documento,
       DATE_FORMAT(fecha_nacimiento, '%Y-%m-%d') AS nacimiento,
       telefono,
       telefono_secundario AS telefonoSecundario,
       departamento,
       ciudad,
       direccion,
       correo
     FROM usuario
     WHERE id_usuario = ? AND estado = 'ACTIVO'`,
    [userId],
  );
}

app.get("/api/profile", requireUserSession, async (req, res) => {
  try {
    const [rows] = await obtenerPerfil(req.userId);
    if (!rows.length) {
      return res
        .status(404)
        .json({ ok: false, message: "Usuario no encontrado." });
    }
    return res.json({ ok: true, profile: rows[0] });
  } catch (error) {
    console.error("Error al consultar perfil:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudo cargar el perfil." });
  }
});

async function obtenerFavoritosUsuario(userId) {
  const [favorites] = await pool.query(
    `SELECT
       p.id_producto AS id,
       p.nombre,
       c.nombre_cat AS categoria,
       p.precio,
       p.imagen_prin AS img,
       COALESCE(i.stock_total, 0) AS stock_total
     FROM favorito f
     INNER JOIN producto p ON p.id_producto = f.id_producto
     INNER JOIN categoria c ON c.id_categoria = p.id_categoria
     INNER JOIN marca m ON m.id_marca = p.id_marca
     LEFT JOIN (
       SELECT i.id_producto, SUM(i.stock) AS stock_total
       FROM inventario i
       INNER JOIN sucursal s
         ON s.id_sucursal = i.id_sucursal
        AND s.estado = 'ACTIVO'
       WHERE i.estado = 'ACTIVO'
       GROUP BY i.id_producto
     ) i ON i.id_producto = p.id_producto
     WHERE f.id_usuario = ?
       AND p.estado = 'ACTIVO'
       AND c.estado = 'ACTIVO'
       AND m.estado = 'ACTIVO'
     ORDER BY f.fecha_agregado DESC, f.id_favorito DESC`,
    [userId],
  );
  return favorites;
}

app.get("/api/my-favorites", requireUserSession, async (req, res) => {
  try {
    const favorites = await obtenerFavoritosUsuario(req.userId);
    return res.json({ ok: true, favorites });
  } catch (error) {
    console.error("Error al consultar los favoritos:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudieron cargar tus favoritos." });
  }
});

app.post("/api/my-favorites", requireUserSession, async (req, res) => {
  const productId = Number(req.body?.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    return res
      .status(400)
      .json({ ok: false, message: "El producto solicitado no es válido." });
  }

  try {
    const [products] = await pool.query(
      `SELECT p.id_producto
       FROM producto p
       INNER JOIN categoria c ON c.id_categoria = p.id_categoria
       INNER JOIN marca m ON m.id_marca = p.id_marca
       WHERE p.id_producto = ?
         AND p.estado = 'ACTIVO'
         AND c.estado = 'ACTIVO'
         AND m.estado = 'ACTIVO'`,
      [productId],
    );
    if (!products.length) {
      return res
        .status(404)
        .json({ ok: false, message: "El producto no existe o no está disponible." });
    }

    await pool.query(
      `INSERT INTO favorito (id_usuario, id_producto)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE id_favorito = id_favorito`,
      [req.userId, productId],
    );
    const favorites = await obtenerFavoritosUsuario(req.userId);
    return res.json({ ok: true, favorites });
  } catch (error) {
    console.error("Error al guardar un favorito:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudo guardar el producto en favoritos." });
  }
});

app.delete("/api/my-favorites/:productId", requireUserSession, async (req, res) => {
  const productId = Number(req.params.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    return res
      .status(400)
      .json({ ok: false, message: "El producto solicitado no es válido." });
  }

  try {
    await pool.query(
      "DELETE FROM favorito WHERE id_usuario = ? AND id_producto = ?",
      [req.userId, productId],
    );
    const favorites = await obtenerFavoritosUsuario(req.userId);
    return res.json({ ok: true, favorites });
  } catch (error) {
    console.error("Error al eliminar un favorito:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudo eliminar el producto de favoritos." });
  }
});

app.delete("/api/my-favorites", requireUserSession, async (req, res) => {
  try {
    await pool.query("DELETE FROM favorito WHERE id_usuario = ?", [req.userId]);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Error al eliminar los favoritos del usuario:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudieron eliminar tus favoritos." });
  }
});

async function obtenerPedidosCliente(userId) {
  const [rows] = await pool.query(
    `SELECT
       v.id_venta AS id,
       DATE_FORMAT(v.fecha, '%Y-%m-%dT%H:%i:%s') AS createdAt,
       v.metodo_pago AS paymentMethod,
       v.nro_pago AS paymentReference,
       v.numero_guia AS trackingNumber,
       v.estado AS status,
       v.notas AS notes,
       CONCAT('GAR-', g.id_garantia) AS warrantyCode,
       DATE_FORMAT(DATE(g.fecha_inicio), '%Y-%m-%d') AS warrantyStartsAt,
       DATE_FORMAT(
         DATE(g.fecha_fin),
         '%Y-%m-%d'
       ) AS warrantyExpiresAt,
       DATEDIFF(
         DATE(g.fecha_fin),
         CURRENT_DATE()
       ) AS warrantyDaysRemaining,
       g.estado AS warrantyStatus,
       u.estado AS unitStatus,
       u.numero_serie AS serialNumber,
       dv.id_detalle_venta AS detailId,
       dv.id_producto AS productId,
       p.nombre AS productName,
       p.imagen_prin AS imageUrl,
       c.nombre_cat AS category,
       dv.cantidad AS quantity,
       dv.precio_unitario AS unitPrice,
       dv.subtotal AS lineSubtotal
     FROM venta v
     LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
     LEFT JOIN garantia g ON g.id_detalle_venta = dv.id_detalle_venta
     LEFT JOIN unidad_producto u ON u.id_detalle_venta = dv.id_detalle_venta
     LEFT JOIN producto p ON p.id_producto = dv.id_producto
     LEFT JOIN categoria c ON c.id_categoria = p.id_categoria
     WHERE v.id_usuario = ?
     ORDER BY v.fecha DESC, v.id_venta DESC, dv.id_detalle_venta`,
    [userId],
  );

  const ordersById = new Map();
  for (const row of rows) {
    let order = ordersById.get(row.id);
    if (!order) {
      const totalMatch = String(row.notes || "").match(
        /;\s*total\s+([\d.]+)\s+COP(?:\.|$)/i,
      );
      const recordedTotal = totalMatch ? Number(totalMatch[1]) : null;
      order = {
        id: row.id,
        number: row.paymentReference || `WG-${row.id}`,
        createdAt: row.createdAt,
        paymentMethod: row.paymentMethod,
        trackingNumber: row.trackingNumber,
        status: row.status,
        itemCount: 0,
        subtotal: 0,
        total: Number.isFinite(recordedTotal) ? recordedTotal : null,
        items: [],
      };
      ordersById.set(row.id, order);
    }

    if (row.detailId !== null) {
      const quantity = Number(row.quantity);
      const unitPrice = Number(row.unitPrice);
      const lineSubtotal = Number(row.lineSubtotal);
      order.itemCount += quantity;
      order.subtotal += lineSubtotal;
      order.items.push({
        detailId: row.detailId,
        productId: row.productId,
        name: row.productName || "Producto no disponible",
        imageUrl: row.imageUrl,
        category: row.category || "Sin categoría",
        warrantyStartsAt: row.warrantyStartsAt,
        warrantyExpiresAt: row.warrantyExpiresAt,
        warrantyCode: row.warrantyCode,
        warrantyDaysRemaining:
          row.warrantyDaysRemaining === null
            ? null
            : Number(row.warrantyDaysRemaining),
        warrantyStatus: row.warrantyStatus,
        unitStatus: row.unitStatus,
        serialNumber: row.serialNumber,
        warrantyActive:
          row.status === "PAGADA" &&
          row.warrantyStatus === "VIGENTE" &&
          row.warrantyDaysRemaining !== null &&
          Number(row.warrantyDaysRemaining) >= 0,
        quantity,
        unitPrice,
        subtotal: lineSubtotal,
      });
    }
  }

  return [...ordersById.values()].map((order) => {
    const unitCounts = new Map();
    for (const item of order.items) {
      const productId = String(item.productId);
      unitCounts.set(
        productId,
        (unitCounts.get(productId) || 0) + Number(item.quantity),
      );
    }

    const unitIndexes = new Map();
    for (const item of order.items) {
      const productId = String(item.productId);
      const unitNumber = (unitIndexes.get(productId) || 0) + 1;
      unitIndexes.set(productId, unitNumber);
      item.unitNumber = unitNumber;
      item.unitCount = unitCounts.get(productId);
    }

    return {
      ...order,
      subtotal: Number(order.subtotal.toFixed(2)),
      total: order.total ?? Number(order.subtotal.toFixed(2)),
    };
  });
}

app.get("/api/my-orders", requireUserSession, async (req, res) => {
  try {
    await ensureAutomaticWarrantyCoverage();
    const orders = await obtenerPedidosCliente(req.userId);
    return res.json({ ok: true, orders });
  } catch (error) {
    console.error("Error consultando pedidos del cliente:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar tus pedidos.",
    });
  }
});

app.get("/api/my-warranty-products", requireUserSession, async (req, res) => {
  try {
    await ensureWarrantyRequestSchema();
    await ensureAutomaticWarrantyCoverage();
    const orders = await obtenerPedidosCliente(req.userId);
    const purchaseRows = orders
      .filter((order) => order.status === "PAGADA")
      .flatMap((order) =>
        order.items.map((item) => ({
          detailId: item.detailId,
          saleId: order.id,
          orderNumber: order.number,
          unitReference: `${order.number}-U${item.detailId}`,
          unitNumber: item.unitNumber,
          unitCount: item.unitCount,
          purchasedAt: order.createdAt?.slice(0, 10) || "",
          warrantyCode: item.warrantyCode,
          serialNumber: item.serialNumber,
          quantity: item.quantity,
          productName: item.name,
          imageUrl: item.imageUrl,
          category: item.category,
          warrantyStartsAt: item.warrantyStartsAt,
          warrantyExpiresAt: item.warrantyExpiresAt,
          warrantyStatus: item.warrantyStatus,
          warrantyDaysRemaining: item.warrantyDaysRemaining,
          warrantyActive: item.warrantyActive,
        })),
      );
    const [requestRows] = await pool.query(
      `SELECT
         id_solicitud AS id,
         id_detalle_venta AS detailId,
         estado AS status,
         DATE_FORMAT(fecha_solicitud, '%Y-%m-%dT%H:%i:%s') AS requestedAt
       FROM solicitud_garantia
       WHERE id_usuario = ?
       ORDER BY fecha_solicitud DESC, id_solicitud DESC`,
      [req.userId],
    );
    const requestsByDetail = new Map();
    for (const request of requestRows) {
      const requests = requestsByDetail.get(request.detailId) || [];
      requests.push(request);
      requestsByDetail.set(request.detailId, requests);
    }

    const products = purchaseRows.map((purchase) => {
      const requests = requestsByDetail.get(purchase.detailId) || [];
      return {
        ...purchase,
        hasRequest: requests.length > 0,
        requestStatus: requests[0]?.status || "",
      };
    });
    return res.json({ ok: true, products });
  } catch (error) {
    console.error("Error consultando productos para garantía:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar tus productos comprados.",
    });
  }
});

app.get("/api/my-warranty-requests", requireUserSession, async (req, res) => {
  try {
    await ensureWarrantyRequestSchema();
    const [requests] = await pool.query(
      `SELECT
         sg.id_solicitud AS id,
         COALESCE(v.nro_pago, CONCAT('WG-', v.id_venta)) AS orderNumber,
         CONCAT('GAR-', g.id_garantia) AS warrantyCode,
         p.nombre AS productName,
         DATE_FORMAT(DATE(g.fecha_inicio), '%Y-%m-%d') AS warrantyStartsAt,
         DATE_FORMAT(DATE(g.fecha_fin), '%Y-%m-%d') AS warrantyExpiresAt,
         DATE_FORMAT(sg.fecha_solicitud, '%Y-%m-%d %H:%i') AS requestedAt,
         sg.descripcion AS description,
         sg.estado AS status
       FROM solicitud_garantia sg
       INNER JOIN detalle_venta dv
         ON dv.id_detalle_venta = sg.id_detalle_venta
       LEFT JOIN garantia g ON g.id_detalle_venta = dv.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = dv.id_producto
       WHERE sg.id_usuario = ?
       ORDER BY sg.fecha_solicitud DESC, sg.id_solicitud DESC`,
      [req.userId],
    );
    return res.json({ ok: true, requests });
  } catch (error) {
    console.error("Error consultando solicitudes de garantía:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar tus solicitudes de garantía.",
    });
  }
});

app.post("/api/my-warranty-requests", requireUserSession, async (req, res) => {
  const detailId = Number(req.body?.detailId);
  const description = String(req.body?.description || "").trim();

  if (!Number.isSafeInteger(detailId) || detailId <= 0) {
    return res.status(400).json({
      ok: false,
      code: "INVALID_PURCHASE",
      message: "Selecciona un producto de una compra confirmada.",
    });
  }
  if (description.length < 15 || description.length > 2000) {
    return res.status(400).json({
      ok: false,
      code: "INVALID_DESCRIPTION",
      message: "Describe el problema con entre 15 y 2000 caracteres.",
    });
  }

  let connection;
  try {
    await ensureWarrantyRequestSchema();
    await ensureAutomaticWarrantyCoverage();
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [purchaseRows] = await connection.query(
      `SELECT
         DATE_FORMAT(DATE(g.fecha_fin), '%Y-%m-%d') AS warrantyExpiresAt,
         DATEDIFF(DATE(g.fecha_fin), CURRENT_DATE()) AS warrantyDaysRemaining,
         g.estado AS warrantyStatus
       FROM detalle_venta dv
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN garantia g
         ON g.id_detalle_venta = dv.id_detalle_venta
       WHERE dv.id_detalle_venta = ?
         AND v.id_usuario = ?
         AND v.estado = 'PAGADA'
       FOR UPDATE`,
      [detailId, req.userId],
    );
    if (!purchaseRows.length) {
      await connection.rollback();
      return res.status(404).json({
        ok: false,
        code: "INVALID_PURCHASE",
        message: "No encontramos esa compra confirmada en tu cuenta.",
      });
    }
    if (Number(purchaseRows[0].warrantyDaysRemaining) < 0) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        code: "WARRANTY_EXPIRED",
        message: `El plazo de garantía de 6 meses venció el ${purchaseRows[0].warrantyExpiresAt}.`,
      });
    }
    if (purchaseRows[0].warrantyStatus !== "VIGENTE") {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        code: "WARRANTY_INACTIVE",
        message: "La garantía de esta compra no está activa para recibir solicitudes.",
      });
    }

    const [requestRows] = await connection.query(
      `SELECT id_solicitud
       FROM solicitud_garantia
       WHERE id_detalle_venta = ?
       FOR UPDATE`,
      [detailId],
    );
    if (requestRows.length > 0) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        code: "REQUEST_ALREADY_EXISTS",
        message: "Ya existe una solicitud de garantía para este producto.",
      });
    }

    const [result] = await connection.query(
      `INSERT INTO solicitud_garantia
         (id_usuario, id_detalle_venta, descripcion)
       VALUES (?, ?, ?)`,
      [req.userId, detailId, description],
    );
    await connection.commit();
    return res.status(201).json({
      ok: true,
      message: "Solicitud enviada correctamente. Nuestro equipo la revisará y podrás consultar el estado desde la sección Garantías.",
      request: {
        id: result.insertId,
        detailId,
        status: "RECIBIDA",
      },
    });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        code: "REQUEST_ALREADY_EXISTS",
        message: "Ya existe una solicitud de garantía para este producto.",
      });
    }
    console.error("Error registrando solicitud de garantía:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo registrar tu solicitud de garantía.",
    });
  } finally {
    connection?.release();
  }
});

app.put("/api/profile", requireUserSession, async (req, res) => {
  const profile = {
    nombre: String(req.body?.nombre || "").trim(),
    apellido: String(req.body?.apellido || "").trim(),
    correo: String(req.body?.correo || "")
      .trim()
      .toLowerCase(),
    telefono: String(req.body?.telefono || "").trim(),
    documento: String(req.body?.documento || "").trim(),
    nacimiento: String(req.body?.nacimiento || "").trim(),
  };
  const nombreValido = /^[\p{L}][\p{L}\s'-]*$/u;
  const fechaNacimiento = new Date(`${profile.nacimiento}T00:00:00Z`);
  const fechaValida =
    !profile.nacimiento ||
    (/^\d{4}-\d{2}-\d{2}$/.test(profile.nacimiento) &&
      !Number.isNaN(fechaNacimiento.getTime()) &&
      fechaNacimiento.toISOString().slice(0, 10) === profile.nacimiento &&
      profile.nacimiento <= new Date().toISOString().slice(0, 10));

  if (
    !nombreValido.test(profile.nombre) ||
    !nombreValido.test(profile.apellido) ||
    profile.nombre.length > 30 ||
    profile.apellido.length > 30 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.correo) ||
    profile.correo.length > 120 ||
    !/^[+\d()\s-]{7,20}$/.test(profile.telefono) ||
    !/^[\p{L}\p{N}.-]{4,20}$/u.test(profile.documento) ||
    !fechaValida
  ) {
    return res
      .status(400)
      .json({ ok: false, message: "Revisa los datos del perfil." });
  }

  try {
    await pool.query(
      `UPDATE usuario
       SET nombre = ?, apellido = ?, correo = ?, telefono = ?,
           num_doc = ?, fecha_nacimiento = ?
       WHERE id_usuario = ? AND estado = 'ACTIVO'`,
      [
        profile.nombre,
        profile.apellido,
        profile.correo,
        profile.telefono,
        profile.documento,
        profile.nacimiento || null,
        req.userId,
      ],
    );
    const [rows] = await obtenerPerfil(req.userId);
    if (!rows.length) {
      return res
        .status(404)
        .json({ ok: false, message: "Usuario no encontrado." });
    }
    return res.json({ ok: true, profile: rows[0] });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        message: "El correo o documento ya está registrado.",
      });
    }
    console.error("Error al actualizar perfil:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudo guardar el perfil." });
  }
});

app.put("/api/profile/address", requireUserSession, async (req, res) => {
  const direccion = String(req.body?.direccion || "").trim();
  const departamento = String(req.body?.departamento || "").trim();
  const ciudad = String(req.body?.ciudad || "").trim();

  if (direccion && (direccion.length < 5 || direccion.length > 40)) {
    return res.status(400).json({
      ok: false,
      message: "Ingresa una dirección válida.",
    });
  }
  if (departamento && departamento.length > 30) {
    return res.status(400).json({
      ok: false,
      message: "El departamento no puede superar 30 caracteres.",
    });
  }
  if (ciudad && ciudad.length > 30) {
    return res.status(400).json({
      ok: false,
      message: "La ciudad no puede superar 30 caracteres.",
    });
  }

  try {
    await pool.query(
      `UPDATE usuario
       SET direccion = ?, departamento = COALESCE(NULLIF(?, ''), departamento),
           ciudad = COALESCE(NULLIF(?, ''), ciudad)
       WHERE id_usuario = ? AND estado = 'ACTIVO'`,
      [direccion || null, departamento, ciudad, req.userId],
    );
    const [rows] = await obtenerPerfil(req.userId);
    if (!rows.length) {
      return res.status(404).json({ ok: false, message: "Usuario no encontrado." });
    }
    return res.json({ ok: true, profile: rows[0] });
  } catch (error) {
    console.error("Error al actualizar dirección:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo guardar la dirección.",
    });
  }
});

app.put("/api/profile/password", requireUserSession, async (req, res) => {
  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  if (
    !currentPassword ||
    newPassword.length < 8 ||
    Buffer.byteLength(newPassword, "utf8") > 72
  ) {
    return res.status(400).json({
      ok: false,
      message: "La nueva contraseña debe tener entre 8 y 72 bytes.",
    });
  }

  try {
    const [rows] = await pool.query(
      "SELECT contrasena_hash FROM usuario WHERE id_usuario = ? AND estado = 'ACTIVO'",
      [req.userId],
    );
    if (!rows.length) {
      return res
        .status(404)
        .json({ ok: false, message: "Usuario no encontrado." });
    }

    const storedPassword = rows[0].contrasena_hash || "";
    const currentPasswordMatches = storedPassword.startsWith("$2")
      ? await bcrypt.compare(currentPassword, storedPassword)
      : currentPassword === storedPassword;
    if (!currentPasswordMatches) {
      return res
        .status(400)
        .json({ ok: false, message: "La contraseña actual no es correcta." });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await pool.query(
      "UPDATE usuario SET contrasena_hash = ? WHERE id_usuario = ?",
      [passwordHash, req.userId],
    );
    return res.json({ ok: true, message: "Contraseña actualizada." });
  } catch (error) {
    console.error("Error al actualizar contraseña:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "No se pudo actualizar la contraseña." });
  }
});

app.delete("/api/session", requireUserSession, (req, res) => {
  sessions.delete(req.sessionToken);
  return res.json({ ok: true });
});

app.get("/api/my-appointments", requireUserSession, async (req, res) => {
  try {
    const [appointments] = await pool.query(
      `SELECT
         id_cita AS id,
         equipo AS equipment,
         descripcion AS description,
         telefono AS phone,
         DATE_FORMAT(fecha, '%Y-%m-%d') AS appointmentDate,
         tipo_servicio AS serviceType,
         estado AS status
       FROM cita
       WHERE id_usuario = ?
       ORDER BY fecha ASC, fecha_creacion DESC`,
      [req.userId],
    );
    return res.json({ ok: true, appointments });
  } catch (error) {
    console.error("Error al consultar las citas del usuario:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudieron cargar tus citas." });
  }
});

app.post("/api/my-appointments/import-legacy", requireUserSession, async (req, res) => {
  const legacyAppointments = req.body?.appointments;
  if (!Array.isArray(legacyAppointments) || legacyAppointments.length > 100) {
    return res.status(400).json({
      ok: false,
      message: "La lista de citas antiguas no es válida.",
    });
  }

  const normalizeValue = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/\s+/g, " ")
      .trim();
  const validStatuses = new Map([
    ["SOLICITUD RECIBIDA", "SOLICITUD RECIBIDA"],
    ["PENDIENTE", "SOLICITUD RECIBIDA"],
    ["CONFIRMADA", "CONFIRMADA"],
    ["EN PROCESO", "EN PROCESO"],
    ["COMPLETADA", "COMPLETADA"],
    ["COMPLETADO", "COMPLETADA"],
    ["FINALIZADA", "COMPLETADA"],
    ["FINALIZADO", "COMPLETADA"],
    ["CANCELADA", "CANCELADA"],
    ["CANCELADO", "CANCELADA"],
  ]);
  const validAppointments = [];
  const errors = [];

  legacyAppointments.forEach((legacyAppointment, index) => {
    const appointment =
      legacyAppointment && typeof legacyAppointment === "object"
        ? legacyAppointment
        : {};
    const localId = String(appointment.id ?? "").trim();
    const equipment = String(appointment.equipo || appointment.equipment || "").trim();
    const description = String(
      appointment.descripcion || appointment.description || "",
    ).trim();
    const phone = String(appointment.telefono || appointment.phone || "").trim();
    const appointmentDate = String(
      appointment.fecha || appointment.appointmentDate || "",
    ).trim();
    const serviceValue = normalizeValue(
      appointment.servicio || appointment.serviceType,
    );
    const statusValue = normalizeValue(
      appointment.estado || appointment.status || "SOLICITUD RECIBIDA",
    );
    const serviceType = serviceValue.includes("MANTENIMIENTO")
      ? "MANTENIMIENTO"
      : serviceValue.includes("REPARACION")
        ? "REPARACION"
        : null;
    const dateValue = new Date(`${appointmentDate}T00:00:00Z`);
    const status = validStatuses.get(statusValue);

    const validationErrors = [];
    if (!localId || localId.length > 80) {
      validationErrors.push("No tiene un identificador local válido.");
    }
    if (equipment.length < 2 || equipment.length > 100) {
      validationErrors.push("El equipo debe tener entre 2 y 100 caracteres.");
    }
    if (description.length > 1000) {
      validationErrors.push("La descripción supera los 1000 caracteres.");
    }
    if (!/^[0-9+\-\s()]{7,20}$/.test(phone)) {
      validationErrors.push("El teléfono no tiene un formato válido.");
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) ||
      Number.isNaN(dateValue.getTime()) ||
      dateValue.toISOString().slice(0, 10) !== appointmentDate
    ) {
      validationErrors.push("La fecha no es válida.");
    }
    if (!serviceType) {
      validationErrors.push("El tipo de servicio no es válido.");
    }
    if (!status) {
      validationErrors.push("El estado no es compatible.");
    }

    if (validationErrors.length) {
      errors.push({ index: index + 1, localId, messages: validationErrors });
      return;
    }

    validAppointments.push({
      localId,
      equipment,
      description: description || null,
      phone,
      appointmentDate,
      serviceType,
      status,
    });
  });

  if (!validAppointments.length) {
    return res.json({
      ok: true,
      importedCount: 0,
      resolvedIds: [],
      errors,
    });
  }

  let connection;
  try {
    await ensureLegacyAppointmentSchema();
    const [userRows] = await pool.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO'
         AND r.nombre_rol IN ('Cliente', 'Administrador', 'Trabajador')
       LIMIT 1`,
      [req.userId],
    );
    if (!userRows.length) {
      return res.status(403).json({
        ok: false,
        message: "Solo una cuenta activa puede importar citas antiguas.",
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    const resolvedIds = [];
    let importedCount = 0;
    for (const appointment of validAppointments) {
      const [existingRows] = await connection.query(
        `SELECT id_cita
         FROM cita
         WHERE id_usuario = ? AND id_cita_local = ?
         LIMIT 1`,
        [req.userId, appointment.localId],
      );
      if (!existingRows.length) {
        await connection.query(
          `INSERT INTO cita
             (id_usuario, equipo, descripcion, telefono, fecha, tipo_servicio, estado, id_cita_local)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            req.userId,
            appointment.equipment,
            appointment.description,
            appointment.phone,
            appointment.appointmentDate,
            appointment.serviceType,
            appointment.status,
            appointment.localId,
          ],
        );
        importedCount += 1;
      }
      resolvedIds.push(appointment.localId);
    }
    await connection.commit();
    return res.json({
      ok: true,
      importedCount,
      resolvedIds,
      errors,
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo importación de citas antiguas:", rollbackError.message);
      }
    }
    console.error("Error importando citas antiguas:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron importar las citas antiguas.",
    });
  } finally {
    connection?.release();
  }
});

app.patch("/api/my-appointments/:id/cancel", requireUserSession, async (req, res) => {
  const appointmentId = Number(req.params.id);
  if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) {
    return res.status(400).json({ ok: false, message: "La cita solicitada no es válida." });
  }

  try {
    const [result] = await pool.query(
      `UPDATE cita
       SET estado = 'CANCELADA'
       WHERE id_cita = ? AND id_usuario = ?
         AND estado IN ('SOLICITUD RECIBIDA', 'CONFIRMADA')`,
      [appointmentId, req.userId],
    );
    if (!result.affectedRows) {
      const [appointments] = await pool.query(
        "SELECT estado FROM cita WHERE id_cita = ? AND id_usuario = ?",
        [appointmentId, req.userId],
      );
      if (!appointments.length) {
        return res.status(404).json({ ok: false, message: "No se encontró la cita solicitada." });
      }
      return res.status(409).json({
        ok: false,
        message: "La cita ya no se puede cancelar porque está en proceso o ya fue finalizada/cancelada.",
      });
    }

    return res.json({ ok: true, message: "Tu cita fue cancelada correctamente." });
  } catch (error) {
    console.error("Error al cancelar la cita del usuario:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo cancelar la cita." });
  }
});

app.post("/api/appointments", requireUserSession, async (req, res) => {
  const equipment = String(req.body?.equipment || "").trim();
  const description = String(req.body?.description || "").trim();
  const phone = String(req.body?.phone || "").trim();
  const appointmentDate = String(req.body?.date || "").trim();
  const serviceType = String(req.body?.serviceType || "");
  const validServiceTypes = ["MANTENIMIENTO", "REPARACION"];
  const dateValue = new Date(`${appointmentDate}T00:00:00Z`);
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

  const [yearToday, monthToday, dayToday] = today.split("-").map(Number);
  const nextMonthIndex = monthToday;
  const nextMonthYear = yearToday + Math.floor(nextMonthIndex / 12);
  const nextMonth = nextMonthIndex % 12;
  const lastDayNextMonth = new Date(
    Date.UTC(nextMonthYear, nextMonth + 1, 0),
  ).getUTCDate();
  const maxAppointmentDate = [
    nextMonthYear,
    String(nextMonth + 1).padStart(2, "0"),
    String(Math.min(dayToday, lastDayNextMonth)).padStart(2, "0"),
  ].join("-");
  const isValidAppointmentDate =
    /^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) &&
    !Number.isNaN(dateValue.getTime()) &&
    dateValue.toISOString().slice(0, 10) === appointmentDate;

  if (!isValidAppointmentDate) {
    return res.status(400).json({
      ok: false,
      message: "Selecciona una fecha válida para la cita.",
    });
  }
  if (appointmentDate < today) {
    return res.status(400).json({
      ok: false,
      message: "La fecha de la cita no puede ser anterior a hoy.",
    });
  }
  if (appointmentDate > maxAppointmentDate) {
    return res.status(400).json({
      ok: false,
      message: "Solo puedes agendar con máximo un mes de anticipación.",
    });
  }
  if (dateValue.getUTCDay() === 0) {
    return res.status(400).json({
      ok: false,
      message: "No se pueden agendar citas los domingos.",
    });
  }

  if (
    equipment.length < 2 ||
    equipment.length > 100 ||
    description.length < 10 ||
    description.length > 1000 ||
    !/^\d{10}$/.test(phone) ||
    !validServiceTypes.includes(serviceType)
  ) {
    return res.status(400).json({
      ok: false,
      message: "Revisa el equipo, descripción, teléfono, fecha y tipo de servicio.",
    });
  }

  try {
    const [userRows] = await pool.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO'
         AND r.nombre_rol IN ('Cliente', 'Administrador', 'Trabajador')
       LIMIT 1`,
      [req.userId],
    );
    if (!userRows.length) {
      return res.status(403).json({
        ok: false,
        message: "Solo una cuenta activa puede agendar citas.",
      });
    }

    const [result] = await pool.query(
      `INSERT INTO cita (id_usuario, equipo, descripcion, telefono, fecha, tipo_servicio)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.userId, equipment, description, phone, appointmentDate, serviceType],
    );
    return res.status(201).json({
      ok: true,
      message: "Tu cita quedó registrada correctamente.",
      appointment: {
        id: result.insertId,
        equipment,
        description,
        phone,
        appointmentDate,
        serviceType,
        status: "SOLICITUD RECIBIDA",
      },
    });
  } catch (error) {
    console.error("Error al registrar la cita:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo registrar la cita." });
  }
});

// El negocio funciona como una sola tienda. La base de datos sigue pidiendo sucursal en
// ventas, compras, inventario y equipos, así que esos registros se guardan en la sede
// principal: la primera sucursal activa.
async function obtenerSucursalPrincipal(connection = pool) {
  const [rows] = await connection.query(
    `SELECT id_sucursal, nombre_suc, departamento, ciudad
     FROM sucursal
     WHERE estado = 'ACTIVO'
     ORDER BY id_sucursal
     LIMIT 1`,
  );
  return rows[0] || null;
}

const MENSAJE_SIN_TIENDA_ACTIVA =
  "No hay una tienda activa configurada en el sistema. Revisa la tabla sucursal.";

app.get("/api/dashboard/admin", requireAdmin, async (req, res) => {
  try {
    await ensureWarrantyRequestSchema();
    await ensureAutomaticWarrantyCoverage();
    await ensurePromotionCodeSchema();
    const salesPeriod = req.query.period === undefined ? 7 : Number(req.query.period);
    if (![7, 15, 30].includes(salesPeriod)) {
      return res.status(400).json({
        ok: false,
        message: "El rango de ventas debe ser de 7, 15 o 30 días.",
      });
    }
    const [productsCountRows] = await pool.query(
      "SELECT COUNT(*) AS total FROM producto WHERE estado = 'ACTIVO'",
    );
    const [clientsCountRows] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE r.nombre_rol = 'Cliente' AND u.estado = 'ACTIVO'`,
    );
    const [ordersCountRows] = await pool.query(
      "SELECT COUNT(*) AS total FROM venta WHERE estado = 'PAGADA'",
    );
    const [salesTotalRows] = await pool.query(
      `SELECT COALESCE(SUM(dv.subtotal), 0) AS total
       FROM detalle_venta dv
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       WHERE v.estado = 'PAGADA'`,
    );
    const [monthlyIncomeRows] = await pool.query(
      `SELECT
         DATE_FORMAT(CURRENT_DATE(), '%Y-%m') AS month,
         COUNT(DISTINCT v.id_venta) AS transactions,
         COALESCE(SUM(dv.subtotal), 0) AS total
       FROM venta v
       LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       WHERE v.estado = 'PAGADA'
         AND v.fecha >= DATE_FORMAT(CURRENT_DATE(), '%Y-%m-01')
         AND v.fecha < DATE_ADD(DATE_FORMAT(CURRENT_DATE(), '%Y-%m-01'), INTERVAL 1 MONTH)`,
    );
    const [monthlyExpenseRows] = await pool.query(
      `SELECT
         COUNT(DISTINCT c.id_compra) AS transactions,
         COALESCE(SUM(dc.subtotal), 0) AS total
       FROM compra c
       LEFT JOIN detalle_compra dc ON dc.id_compra = c.id_compra
       WHERE c.estado = 'PAGADA'
         AND c.fecha >= DATE_FORMAT(CURRENT_DATE(), '%Y-%m-01')
         AND c.fecha < DATE_ADD(DATE_FORMAT(CURRENT_DATE(), '%Y-%m-01'), INTERVAL 1 MONTH)`,
    );
    const monthlyIncome = Number(monthlyIncomeRows[0]?.total || 0);
    const monthlyExpenses = Number(monthlyExpenseRows[0]?.total || 0);
    const monthlyResult = monthlyIncome - monthlyExpenses;
    const [topProductsRows] = await pool.query(
      `SELECT p.nombre, p.imagen_prin AS imagen_url, SUM(dv.cantidad) AS cantidad, SUM(dv.subtotal) AS total
       FROM detalle_venta dv
       INNER JOIN producto p ON p.id_producto = dv.id_producto
       WHERE p.estado = 'ACTIVO'
       GROUP BY p.id_producto, p.nombre, p.imagen_prin
       ORDER BY cantidad DESC, total DESC
       LIMIT 3`,
    );
    const [salesTrendRows] = await pool.query(
      `SELECT
         DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL n.n DAY), '%Y-%m-%d') AS sale_date,
         COALESCE(SUM(dv.subtotal), 0) AS total
       FROM (
         SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
         UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9
         UNION ALL SELECT 10 UNION ALL SELECT 11 UNION ALL SELECT 12 UNION ALL SELECT 13 UNION ALL SELECT 14
         UNION ALL SELECT 15 UNION ALL SELECT 16 UNION ALL SELECT 17 UNION ALL SELECT 18 UNION ALL SELECT 19
         UNION ALL SELECT 20 UNION ALL SELECT 21 UNION ALL SELECT 22 UNION ALL SELECT 23 UNION ALL SELECT 24
         UNION ALL SELECT 25 UNION ALL SELECT 26 UNION ALL SELECT 27 UNION ALL SELECT 28 UNION ALL SELECT 29
       ) n
       LEFT JOIN venta v
         ON DATE(v.fecha) = DATE_SUB(CURDATE(), INTERVAL n.n DAY)
        AND v.estado = 'PAGADA'
       LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       WHERE n.n < ?
       GROUP BY n.n, DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL n.n DAY), '%Y-%m-%d')
       ORDER BY n.n`,
      [salesPeriod],
    );
    const [ordersRows] = await pool.query(
      `SELECT
         v.id_venta,
         v.id_usuario AS clientId,
         COALESCE(v.nro_pago, CONCAT('WG-', v.id_venta)) AS orderNumber,
         v.nro_pago AS paymentReference,
         v.metodo_pago AS paymentMethod,
         v.tipo_venta AS saleType,
         v.numero_guia AS trackingNumber,
         u.nombre,
         u.apellido,
         DATE_FORMAT(v.fecha, '%Y-%m-%d %H:%i') AS orderDate,
         v.estado,
         COALESCE(SUM(dv.subtotal), 0) AS subtotal,
         MAX(v.notas) AS notes
       FROM venta v
       INNER JOIN usuario u ON u.id_usuario = v.id_usuario
       LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       GROUP BY
         v.id_venta, v.id_usuario, v.nro_pago, v.metodo_pago, v.tipo_venta, v.numero_guia,
         u.nombre, u.apellido, v.fecha, v.estado
       ORDER BY v.fecha DESC, v.id_venta DESC`,
    );
    const [branchRows] = await pool.query(
      `SELECT id_sucursal AS id, nombre_suc AS name
       FROM sucursal
       WHERE estado = 'ACTIVO'
       ORDER BY id_sucursal`,
    );
    if (!branchRows.length) {
      return res.status(409).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    const selectedBranch = branchRows[0];
    const selectedBranchId = Number(selectedBranch.id);

    const [inventoryRows] = await pool.query(
      `SELECT
         p.id_producto AS id,
         p.nombre AS name,
         CONCAT('PRD-', p.id_producto) AS sku,
         c.nombre_cat AS category,
         p.precio AS price,
         COALESCE(i.stock_total, 0) AS stock,
         COALESCE((
           SELECT SUM(bi.stock)
           FROM inventario bi
           WHERE bi.id_producto = p.id_producto
             AND bi.id_sucursal = ?
             AND bi.estado = 'ACTIVO'
         ), 0) AS branchStock,
         3 AS minStock,
         'Nuevo Sellado' AS productCondition,
         '6 Meses' AS warranty,
         p.requiere_serial = 1 AS requiresSerial,
         p.imagen_prin AS imageUrl,
         p.imagen_2 AS imageUrl2,
         p.imagen_3 AS imageUrl3,
         p.imagen_4 AS imageUrl4,
         p.color AS color,
         p.descripcion AS description,
         'Original' AS platform,
         m.nombre_marca AS publisher,
         p.estado AS status
       FROM producto p
       INNER JOIN categoria c ON c.id_categoria = p.id_categoria
       INNER JOIN marca m ON m.id_marca = p.id_marca
       LEFT JOIN (
          SELECT i.id_producto, SUM(i.stock) AS stock_total
          FROM inventario i
          INNER JOIN sucursal s
            ON s.id_sucursal = i.id_sucursal
           AND s.estado = 'ACTIVO'
          WHERE i.estado = 'ACTIVO'
          GROUP BY i.id_producto
       ) i ON i.id_producto = p.id_producto
       ORDER BY p.nombre`,
      [selectedBranchId],
    );
    const [clientsRows] = await pool.query(
      `SELECT
         u.id_usuario AS id,
         CONCAT(u.nombre, ' ', u.apellido) AS name,
         u.telefono AS phone,
         u.correo AS email,
         COALESCE(SUM(dv.subtotal), 0) AS totalSpent,
         MAX(v.fecha) AS lastVisit
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       LEFT JOIN venta v ON v.id_usuario = u.id_usuario AND v.estado = 'PAGADA'
       LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       WHERE r.nombre_rol = 'Cliente' AND u.estado = 'ACTIVO'
       GROUP BY u.id_usuario, u.nombre, u.apellido, u.telefono, u.correo
       ORDER BY totalSpent DESC, u.nombre`,
    );
    const [usersRows] = await pool.query(
      `SELECT
         u.id_usuario AS id,
         CONCAT(u.nombre, ' ', u.apellido) AS name,
         u.nombre AS firstName,
         u.apellido AS lastName,
         u.telefono AS phone,
         u.correo AS email,
         u.departamento AS department,
         u.ciudad AS city,
         u.direccion AS address,
         DATE_FORMAT(u.fecha_ingreso, '%Y-%m-%d') AS createdAt,
         u.estado AS status,
         r.id_rol AS roleId,
         r.nombre_rol AS role,
         COALESCE(SUM(dv.subtotal), 0) AS totalSpent,
         MAX(v.fecha) AS lastVisit
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       LEFT JOIN venta v ON v.id_usuario = u.id_usuario AND v.estado = 'PAGADA'
       LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       GROUP BY
         u.id_usuario, u.nombre, u.apellido, u.telefono, u.correo,
         u.departamento, u.ciudad, u.direccion, u.fecha_ingreso,
         u.estado, r.id_rol, r.nombre_rol
       ORDER BY u.nombre, u.apellido`,
    );
    const [roleRows] = await pool.query(
      `SELECT id_rol AS id, nombre_rol AS name
       FROM rol
       WHERE estado = 'ACTIVO'
       ORDER BY id_rol`,
    );
    const [technicianRows] = await pool.query(
      `SELECT
         u.id_usuario AS id,
         CONCAT(u.nombre, ' ', u.apellido) AS name
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE r.nombre_rol = 'Trabajador' AND u.estado = 'ACTIVO'
       ORDER BY u.nombre, u.apellido`,
    );
    const [warrantyRows] = await pool.query(
      `SELECT
         CONCAT('GAR-', g.id_garantia) AS id,
         CONCAT(u.nombre, ' ', u.apellido) AS client,
         p.nombre AS product,
         dv.cantidad AS quantity,
         un.numero_serie AS serial,
         DATE(v.fecha) AS buyDate,
         DATE(un.fecha_entrega) AS deliveryDate,
         DATE(g.fecha_fin) AS expDate,
         g.estado_seguimiento AS workflowStatus,
         g.descripcion_seguimiento AS statusDescription,
         DATE(g.fecha_fin) >= CURRENT_DATE() AS canChangeStatus,
         CASE
           WHEN g.estado_seguimiento = 'RECIBIDA' THEN 'Recibida'
           WHEN g.estado_seguimiento = 'EN_REVISION' THEN 'En revisión'
           WHEN g.estado_seguimiento = 'APROBADA' THEN 'Aprobada'
           WHEN g.estado_seguimiento = 'RECHAZADA' THEN 'Rechazada'
           WHEN g.estado_seguimiento = 'CERRADA' THEN 'Cerrada'
           ELSE 'Recibida'
         END AS status
       FROM garantia g
       INNER JOIN detalle_venta dv ON dv.id_detalle_venta = g.id_detalle_venta
       INNER JOIN producto p ON p.id_producto = dv.id_producto
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN usuario u ON u.id_usuario = v.id_usuario
       LEFT JOIN unidad_producto un ON un.id_detalle_venta = dv.id_detalle_venta
       WHERE v.estado = 'PAGADA'
       ORDER BY v.fecha DESC, g.id_garantia DESC`,
    );
    const [warrantyRequestRows] = await pool.query(
      `SELECT
         sg.id_solicitud AS id,
         CONCAT('SOL-', sg.id_solicitud) AS reference,
         CONCAT(u.nombre, ' ', u.apellido) AS client,
         COALESCE(v.nro_pago, CONCAT('WG-', v.id_venta)) AS orderNumber,
         p.nombre AS product,
         un.numero_serie AS serial,
         DATE_FORMAT(sg.fecha_solicitud, '%Y-%m-%d %H:%i') AS requestedAt,
         DATE_FORMAT(DATE(g.fecha_fin), '%Y-%m-%d') AS warrantyExpiresAt,
         sg.descripcion AS description,
         sg.estado AS status
       FROM solicitud_garantia sg
       INNER JOIN usuario u ON u.id_usuario = sg.id_usuario
       INNER JOIN detalle_venta dv
         ON dv.id_detalle_venta = sg.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = dv.id_producto
       LEFT JOIN garantia g ON g.id_detalle_venta = dv.id_detalle_venta
       LEFT JOIN unidad_producto un ON un.id_detalle_venta = dv.id_detalle_venta
       ORDER BY sg.fecha_solicitud DESC, sg.id_solicitud DESC`,
    );
    const [maintenanceRows] = await pool.query(
      `SELECT
         s.id_servicio AS id,
         CONCAT('MNT-', s.id_servicio) AS maintenanceOrder,
         COALESCE(e.descripcion, e.tipo) AS equipment,
         e.tipo AS equipmentType,
         e.marca AS brand,
         e.numero_serial AS serialNumber,
         s.descripcion AS workRequested,
         COALESCE(ds.details, 'Pendiente de diagnóstico') AS details,
         CONCAT(uCliente.nombre, ' ', uCliente.apellido) AS client,
         s.id_encargado AS technicianId,
         CONCAT(uEncargado.nombre, ' ', uEncargado.apellido) AS tech,
         COALESCE(ds.cost, 0) AS cost,
         DATE_FORMAT(s.fecha_creacion, '%Y-%m-%d %H:%i') AS createdAt,
         s.estado AS statusCode,
         CASE
           WHEN s.estado = 'PENDIENTE' THEN 'En Taller'
           WHEN s.estado = 'EN PROCESO' THEN 'En Diagnóstico'
           WHEN s.estado = 'COMPLETO' THEN 'Listo para Entrega'
           ELSE 'Cancelado'
         END AS status
       FROM servicio s
       INNER JOIN tipo_servicio ts ON ts.id_tipo_servicio = s.id_tipo_servicio
       INNER JOIN equipo e ON e.id_equipo = s.id_equipo
       INNER JOIN usuario uCliente ON uCliente.id_usuario = s.id_usuario
       INNER JOIN usuario uEncargado ON uEncargado.id_usuario = s.id_encargado
       LEFT JOIN (
         SELECT
           id_servicio,
           SUM(subtotal) AS cost,
           GROUP_CONCAT(DISTINCT NULLIF(descripcion, '') SEPARATOR ' · ') AS details
         FROM detalle_servicio
         GROUP BY id_servicio
       ) ds ON ds.id_servicio = s.id_servicio
       WHERE ts.nombre = 'Mantenimiento preventivo' AND ts.estado = 'ACTIVO'
       ORDER BY s.fecha_creacion DESC
       LIMIT 10`,
    );
    const [repairRows] = await pool.query(
      `SELECT
         s.id_servicio AS id,
         CONCAT('REP-', s.id_servicio) AS ticket,
         COALESCE(e.descripcion, e.tipo) AS device,
         e.tipo AS equipmentType,
         e.marca AS brand,
         e.numero_serial AS serialNumber,
         s.descripcion AS defect,
         COALESCE(ds.details, 'Pendiente de diagnóstico') AS details,
         CONCAT(uCliente.nombre, ' ', uCliente.apellido) AS client,
         s.id_encargado AS technicianId,
         CONCAT(uEncargado.nombre, ' ', uEncargado.apellido) AS tech,
         COALESCE(ds.cost, 0) AS price,
         DATE_FORMAT(s.fecha_creacion, '%Y-%m-%d %H:%i') AS createdAt,
         s.estado AS statusCode,
         CASE
           WHEN s.estado = 'PENDIENTE' THEN 'En Taller'
           WHEN s.estado = 'EN PROCESO' THEN 'En Reparación'
           WHEN s.estado = 'COMPLETO' THEN 'Completada'
           ELSE 'Cancelada'
         END AS status
       FROM servicio s
       INNER JOIN tipo_servicio ts ON ts.id_tipo_servicio = s.id_tipo_servicio
       INNER JOIN equipo e ON e.id_equipo = s.id_equipo
       INNER JOIN usuario uCliente ON uCliente.id_usuario = s.id_usuario
       INNER JOIN usuario uEncargado ON uEncargado.id_usuario = s.id_encargado
       LEFT JOIN (
         SELECT
           id_servicio,
           SUM(subtotal) AS cost,
           GROUP_CONCAT(DISTINCT NULLIF(descripcion, '') SEPARATOR ' · ') AS details
         FROM detalle_servicio
         GROUP BY id_servicio
       ) ds ON ds.id_servicio = s.id_servicio
       WHERE ts.nombre = 'Reparacion'
       ORDER BY s.fecha_creacion DESC
       LIMIT 10`,
    );
    const [appointmentRows] = await pool.query(
      `SELECT
         c.id_cita AS id,
         CONCAT('CIT-', c.id_cita) AS reference,
         CONCAT(u.nombre, ' ', u.apellido) AS client,
         c.id_tecnico AS technicianId,
         CONCAT(uTecnico.nombre, ' ', uTecnico.apellido) AS tech,
         c.equipo AS equipment,
         c.descripcion AS description,
         c.telefono AS phone,
         DATE_FORMAT(c.fecha, '%Y-%m-%d') AS appointmentDate,
         c.precio AS price,
         c.tipo_servicio AS serviceType,
         c.estado AS status
       FROM cita c
       INNER JOIN usuario u ON u.id_usuario = c.id_usuario
       LEFT JOIN usuario uTecnico ON uTecnico.id_usuario = c.id_tecnico
       ORDER BY c.fecha ASC, c.fecha_creacion DESC`,
    );
    const [discountRows] = await pool.query(
      `SELECT
         pr.id_promocion AS id,
         COALESCE(pr.codigo, CONCAT('PROM-', pr.id_promocion)) AS code,
         pr.descripcion AS discountDescription,
         CONCAT(ROUND(((p.precio - pr.precio) / NULLIF(p.precio, 0)) * 100), '%') AS percent,
         ROUND(((p.precio - pr.precio) / NULLIF(p.precio, 0)) * 100) AS percentValue,
         DATE_FORMAT(pr.fecha_inicio, '%d/%m/%Y') AS starts,
         DATE_FORMAT(pr.fecha_inicio, '%Y-%m-%d') AS startDate,
         DATE_FORMAT(pr.fecha_fin, '%d/%m/%Y') AS expires,
         DATE_FORMAT(pr.fecha_fin, '%Y-%m-%d') AS endDate,
         CASE
           WHEN pr.estado <> 'ACTIVO' THEN 'Inactivo'
           WHEN pr.fecha_fin < NOW() THEN 'Expirado'
           ELSE 'Activo'
         END AS status
       FROM promocion pr
       INNER JOIN producto p ON p.id_producto = pr.id_producto
       ORDER BY pr.fecha_fin DESC`,
    );

    const [categoryRows] = await pool.query(
      "SELECT id_categoria, nombre_cat, descripcion_cat FROM categoria WHERE estado = 'ACTIVO' ORDER BY nombre_cat",
    );
    const [brandRows] = await pool.query(
      "SELECT id_marca, nombre_marca, descripcion_marca FROM marca WHERE estado = 'ACTIVO' ORDER BY nombre_marca",
    );

    await ensureReviewStatusSchema();
    const [reviewRows] = await pool.query(
      `SELECT r.id_resenas AS id,
              r.estado AS status,
              CONCAT(u.nombre, ' ', u.apellido) AS client,
              p.nombre AS product,
              r.calificacion AS rating,
              r.comentario AS comment,
              r.compra_verificada AS verified,
              DATE_FORMAT(r.fecha_creacion, '%Y-%m-%d') AS date
       FROM resenas r
       INNER JOIN usuario u ON u.id_usuario = r.id_usuario
       INNER JOIN producto p ON p.id_producto = r.id_producto
       ORDER BY r.fecha_creacion DESC, r.id_resenas DESC`
    );

    const orders = (ordersRows || []).map((row) => {
      const totalMatch = String(row.notes || "").match(
        /;\s*total\s+([\d.]+)\s+COP(?:\.|$)/i,
      );
      const recordedTotal = totalMatch ? Number(totalMatch[1]) : null;
      return {
        id_venta: row.id_venta,
        clientId: row.clientId,
        orderNumber: row.orderNumber,
        paymentReference: row.paymentReference,
        paymentMethod: row.paymentMethod,
        saleType: row.saleType,
        trackingNumber: row.trackingNumber,
        nombre: row.nombre,
        apellido: row.apellido,
        date: row.orderDate,
        estado: row.estado,
        total: Number.isFinite(recordedTotal)
          ? recordedTotal
          : Number(row.subtotal || 0),
      };
    });

    res.json({
      ok: true,
      summary: {
        productsCount: Number(productsCountRows[0]?.total || 0),
        clientsCount: Number(clientsCountRows[0]?.total || 0),
        ordersCount: Number(ordersCountRows[0]?.total || 0),
        salesTotal: Number(salesTotalRows[0]?.total || 0),
        monthlyFinancial: {
          month: monthlyIncomeRows[0]?.month,
          income: monthlyIncome,
          expenses: monthlyExpenses,
          result: monthlyResult,
          marginPercent: monthlyIncome > 0
            ? (monthlyResult / monthlyIncome) * 100
            : 0,
          salesCount: Number(monthlyIncomeRows[0]?.transactions || 0),
          purchasesCount: Number(monthlyExpenseRows[0]?.transactions || 0),
        },
      },
      topProducts: topProductsRows || [],
      salesTrend: (salesTrendRows || []).map((point) => ({
        date: point.sale_date,
        value: Number(point.total || 0),
      })),
      orders,
      inventory: inventoryRows || [],
      branches: branchRows,
      selectedBranchId,
      clients: clientsRows || [],
      users: usersRows || [],
      roles: roleRows || [],
      currentAdminId: req.userId,
      technicians: technicianRows || [],
      warranties: warrantyRows || [],
      warrantyRequests: warrantyRequestRows || [],
      maintenance: maintenanceRows || [],
      repairs: repairRows || [],
      appointments: appointmentRows || [],
      discounts: discountRows || [],
      categories: categoryRows || [],
      brands: brandRows || [],
      reviews: reviewRows || [],
    });
  } catch (error) {
    console.error("Error cargando dashboard del administrador:", error.message, error.stack);
    res.status(500).json({
      ok: false,
      message: "No se pudo cargar el dashboard del administrador.",
      error: error.message,
    });
  }
});

const REPORT_PERIODS = new Set(["weekly", "fortnightly", "annual"]);
const REPORT_FIELDS = new Set([
  "total",
  "orders",
  "average",
  "periodSales",
  "topProducts",
]);

async function consultarReporteVentasAdmin(period) {
  const isAnnual = period === "annual";
  const days = period === "weekly" ? 7 : 15;
  const periodFormat = isAnnual ? "%Y-%m" : "%Y-%m-%d";
  const startDateSql = isAnnual
    ? "MAKEDATE(YEAR(CURDATE()), 1)"
    : `DATE_SUB(CURDATE(), INTERVAL ${days - 1} DAY)`;
  const dateRangeFilter =
    `v.fecha >= ${startDateSql} AND v.fecha < DATE_ADD(CURDATE(), INTERVAL 1 DAY)`;
  const [rangeRows] = await pool.query(
    `SELECT DATE_FORMAT(${startDateSql}, '%Y-%m-%d') AS startDate,
            DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS endDate`,
  );
  const [salesRows] = await pool.query(
    `SELECT
       DATE_FORMAT(DATE(v.fecha), ?) AS period,
       COUNT(DISTINCT v.id_venta) AS orderCount,
       COALESCE(SUM(dv.subtotal), 0) AS total
     FROM venta v
     LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
     WHERE v.estado = 'PAGADA' AND ${dateRangeFilter}
     GROUP BY period
     ORDER BY period`,
    [periodFormat],
  );
  const [productRows] = await pool.query(
    `SELECT
       p.nombre AS name,
       SUM(dv.cantidad) AS quantity,
       SUM(dv.subtotal) AS total
     FROM venta v
     INNER JOIN detalle_venta dv ON dv.id_venta = v.id_venta
     INNER JOIN producto p ON p.id_producto = dv.id_producto
     WHERE v.estado = 'PAGADA' AND ${dateRangeFilter}
     GROUP BY p.id_producto, p.nombre
     ORDER BY quantity DESC, total DESC
     LIMIT 10`,
  );
  const total = salesRows.reduce(
    (sum, row) => sum + Number(row.total || 0),
    0,
  );
  const orderCount = salesRows.reduce(
    (sum, row) => sum + Number(row.orderCount || 0),
    0,
  );
  const groupedSales = new Map(
    salesRows.map((row) => [
      String(row.period),
      {
        total: Number(row.total || 0),
        orderCount: Number(row.orderCount || 0),
      },
    ]),
  );
  const salesByPeriod = [];
  const startDate = new Date(`${rangeRows[0].startDate}T00:00:00Z`);
  const endDate = new Date(`${rangeRows[0].endDate}T00:00:00Z`);
  if (isAnnual) {
    const month = new Date(Date.UTC(startDate.getUTCFullYear(), 0, 1));
    while (month <= endDate) {
      const key = month.toISOString().slice(0, 7);
      const values = groupedSales.get(key) || { total: 0, orderCount: 0 };
      salesByPeriod.push({ period: key, ...values });
      month.setUTCMonth(month.getUTCMonth() + 1);
    }
  } else {
    const day = new Date(startDate);
    while (day <= endDate) {
      const key = day.toISOString().slice(0, 10);
      const values = groupedSales.get(key) || { total: 0, orderCount: 0 };
      salesByPeriod.push({ period: key, ...values });
      day.setUTCDate(day.getUTCDate() + 1);
    }
  }
  const labels = {
    weekly: "Semanal",
    fortnightly: "Quincenal",
    annual: `Anual ${String(rangeRows[0].startDate).slice(0, 4)}`,
  };

  return {
    period,
    label: labels[period],
    startDate: rangeRows[0].startDate,
    endDate: rangeRows[0].endDate,
    total,
    orderCount,
    averageOrder: orderCount ? total / orderCount : 0,
    salesByPeriod,
    topProducts: productRows.map((row) => ({
      name: row.name,
      quantity: Number(row.quantity || 0),
      total: Number(row.total || 0),
    })),
  };
}

app.get("/api/admin/reports/sales", requireAdmin, async (req, res) => {
  const period = String(req.query.period || "weekly");
  if (!REPORT_PERIODS.has(period)) {
    return res.status(400).json({
      ok: false,
      message: "Selecciona un periodo semanal, quincenal o anual.",
    });
  }
  try {
    const report = await consultarReporteVentasAdmin(period);
    return res.json({ ok: true, report });
  } catch (error) {
    console.error("Error cargando el reporte de ventas:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo cargar el reporte de ventas.",
    });
  }
});

function escaparXmlReporte(value) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function crearExcelReporteVentas(report, selectedFields) {
  const rows = [];
  const mergedRanges = [];
  function addRow(values, styles, height) {
    const rowNumber = rows.length + 1;
    const styleForCell = (index) =>
      Array.isArray(styles) ? styles[index] : styles;
    const cells = values.map((value, index) => {
      const reference = `${String.fromCharCode(65 + index)}${rowNumber}`;
      const style = styleForCell(index);
      const styleAttribute = style === undefined ? "" : ` s="${style}"`;
      if (value === "") return `<c r="${reference}"${styleAttribute}/>`;
      if (typeof value === "number" && Number.isFinite(value)) {
        return `<c r="${reference}"${styleAttribute}><v>${value}</v></c>`;
      }
      return `<c r="${reference}" t="inlineStr"${styleAttribute}><is><t xml:space="preserve">${escaparXmlReporte(value)}</t></is></c>`;
    }).join("");
    const heightAttribute = height ? ` ht="${height}" customHeight="1"` : "";
    rows.push(`<row r="${rowNumber}"${heightAttribute}>${cells}</row>`);
    return rowNumber;
  }

  function addMergedRow(value, style, height) {
    const rowNumber = addRow([value, "", ""], style, height);
    mergedRanges.push(`A${rowNumber}:C${rowNumber}`);
    return rowNumber;
  }

  function addSection(title) {
    addMergedRow(title, 3, 23);
  }

  function addTableHeader(values) {
    addRow(values, 4, 21);
  }

  function addDataRow(values, rowIndex, columnTypes) {
    const stripe = rowIndex % 2 === 0;
    const styles = values.map((value, index) => {
      const type = columnTypes[index] || "text";
      if (type === "currency") return stripe ? 7 : 8;
      if (type === "number") return stripe ? 9 : 10;
      return stripe ? 5 : 6;
    });
    addRow(values, styles);
  }

  addMergedRow("WIIU-GAMES | REPORTE DE VENTAS", 1, 34);
  addMergedRow(
    `${report.label} · ${report.startDate} al ${report.endDate}`,
    2,
    22,
  );
  addRow([]);

  const summaryRows = [];
  if (selectedFields.has("total")) {
    summaryRows.push(["Ventas totales", report.total, "currency"]);
  }
  if (selectedFields.has("orders")) {
    summaryRows.push(["Pedidos pagados", report.orderCount, "number"]);
  }
  if (selectedFields.has("average")) {
    summaryRows.push(["Ticket promedio", report.averageOrder, "currency"]);
  }
  if (summaryRows.length) {
    addSection("RESUMEN");
    addTableHeader(["Indicador", "Resultado"]);
    summaryRows.forEach((item, index) => {
      addDataRow([item[0], item[1]], index, ["text", item[2]]);
    });
    addRow([]);
  }

  if (selectedFields.has("periodSales")) {
    addSection(report.period === "annual" ? "VENTAS POR MES" : "VENTAS POR DÍA");
    const includeOrderColumn = selectedFields.has("orders");
    addTableHeader([
      report.period === "annual" ? "Mes" : "Fecha",
      "Ventas",
      ...(includeOrderColumn ? ["Pedidos pagados"] : []),
    ]);
    report.salesByPeriod.forEach((item, index) => {
      const periodLabel = report.period === "annual"
        ? new Intl.DateTimeFormat("es-CO", {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          }).format(new Date(`${item.period}-01T00:00:00Z`))
        : item.period;
      const values = [periodLabel, item.total];
      const types = ["text", "currency"];
      if (includeOrderColumn) {
        values.push(item.orderCount);
        types.push("number");
      }
      addDataRow(values, index, types);
    });
    addRow([]);
  }

  if (selectedFields.has("topProducts")) {
    addSection("PRODUCTOS MÁS VENDIDOS");
    addTableHeader(["Producto", "Unidades", "Ventas"]);
    report.topProducts.forEach((product, index) => {
      const name = String(product.name || "");
      addDataRow(
        [/^[=+\-@]/.test(name) ? `'${name}` : name, product.quantity, product.total],
        index,
        ["text", "number", "currency"],
      );
    });
  }

  const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <dimension ref="A1:C${rows.length}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols><col min="1" max="1" width="34" customWidth="1"/><col min="2" max="2" width="22" customWidth="1"/><col min="3" max="3" width="20" customWidth="1"/></cols>
  <sheetData>${rows.join("")}</sheetData>
  <mergeCells count="${mergedRanges.length}">${mergedRanges.map((range) => `<mergeCell ref="${range}"/>`).join("")}</mergeCells>
  <pageMargins left="0.35" right="0.35" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
  <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot; #,##0"/></numFmts>
  <fonts count="4">
    <font><sz val="10"/><name val="Aptos"/></font>
    <font><b/><sz val="18"/><color rgb="FFFFFFFF"/><name val="Aptos Display"/></font>
    <font><i/><sz val="10"/><color rgb="FF475569"/><name val="Aptos"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF101B32"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF263858"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF3B5B82"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top/><bottom style="thin"><color rgb="FFE2E8F0"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="11">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="3" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Reporte de ventas" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
  const rootRelationshipsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
  const workbookRelationshipsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
  const created = new Date().toISOString();
  const corePropertiesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:creator>WiiU-Games</dc:creator><dc:title>${escaparXmlReporte(`Reporte ${report.label}`)}</dc:title>
  <dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>
</cp:coreProperties>`;
  const appPropertiesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>WiiU-Games</Application>
</Properties>`;
  return zipSync({
    "[Content_Types].xml": strToU8(contentTypesXml),
    "_rels/.rels": strToU8(rootRelationshipsXml),
    "docProps/app.xml": strToU8(appPropertiesXml),
    "docProps/core.xml": strToU8(corePropertiesXml),
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRelationshipsXml),
    "xl/styles.xml": strToU8(stylesXml),
    "xl/worksheets/sheet1.xml": strToU8(worksheetXml),
  }, { level: 6 });
}

app.post("/api/admin/reports/sales/export", requireAdmin, async (req, res) => {
  const period = String(req.body?.period || "");
  const fields = req.body?.fields;
  if (!REPORT_PERIODS.has(period)) {
    return res.status(400).json({
      ok: false,
      message: "Selecciona un periodo semanal, quincenal o anual.",
    });
  }
  if (
    !Array.isArray(fields) ||
    fields.length === 0 ||
    fields.some((field) => typeof field !== "string" || !REPORT_FIELDS.has(field))
  ) {
    return res.status(400).json({
      ok: false,
      message: "Selecciona al menos un dato válido para el reporte.",
    });
  }

  try {
    const report = await consultarReporteVentasAdmin(period);
    const selectedFields = new Set(fields);
    const buffer = crearExcelReporteVentas(report, selectedFields);
    const filename =
      `reporte-${report.period}-${report.startDate}-${report.endDate}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`,
    );
    return res.send(Buffer.from(buffer));
  } catch (error) {
    console.error("Error generando el Excel del reporte:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo generar el archivo Excel.",
    });
  }
});

app.post("/api/admin/ventas", requireAdmin, async (req, res) => {
  const clientId = Number(req.body?.clientId);
  const paymentMethod = String(req.body?.paymentMethod || "").toUpperCase();
  const saleType = String(req.body?.saleType || "SUCURSAL").toUpperCase();
  const city = String(req.body?.city || "").trim();
  const address = String(req.body?.address || "").trim();
  const notes = String(req.body?.notes || "").trim();
  const requestedItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const items = new Map();

  if (!Number.isSafeInteger(clientId) || clientId <= 0) {
    return res.status(400).json({ ok: false, message: "Selecciona un cliente válido." });
  }

  if (!["EFECTIVO", "TARJETA", "TRANSFERENCIA"].includes(paymentMethod)) {
    return res.status(400).json({ ok: false, message: "Selecciona un método de pago válido." });
  }
  if (!["SUCURSAL", "DOMICILIO"].includes(saleType)) {
    return res.status(400).json({ ok: false, message: "Selecciona un tipo de venta válido." });
  }
  if (
    notes.length > 300 ||
    (saleType === "DOMICILIO" &&
      (!city || city.length > 100 || !address || address.length > 180))
  ) {
    return res.status(400).json({
      ok: false,
      message: "Verifica la ciudad, dirección y notas de la venta.",
    });
  }
  if (!requestedItems.length || requestedItems.length > 50) {
    return res.status(400).json({
      ok: false,
      message: "La venta debe incluir entre 1 y 50 productos.",
    });
  }
  for (const item of requestedItems) {
    const productId = Number(item?.productId);
    const quantity = Number(item?.quantity);
    if (
      !Number.isSafeInteger(productId) ||
      productId <= 0 ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > 2147483647
    ) {
      return res.status(400).json({
        ok: false,
        message: "Hay un producto o cantidad inválida en la venta.",
      });
    }
    items.set(productId, (items.get(productId) || 0) + quantity);
  }
  if ([...items.values()].some((quantity) => quantity > 2147483647)) {
    return res.status(400).json({
      ok: false,
      message: "La cantidad total de un producto supera el límite permitido.",
    });
  }

  let connection;
  try {
    await ensureWarrantyRequestSchema();
    await ensureWarrantyDetailIndexes();
    await ensureProductUnitSchema();
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const mainBranch = await obtenerSucursalPrincipal(connection);
    if (!mainBranch) {
      await connection.rollback();
      return res.status(409).json({ ok: false, message: MENSAJE_SIN_TIENDA_ACTIVA });
    }
    const branchId = Number(mainBranch.id_sucursal);

    const [clientRows] = await connection.query(
      `SELECT u.id_usuario, u.telefono
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Cliente'
       LIMIT 1
       FOR UPDATE`,
      [clientId],
    );
    if (!clientRows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: "El cliente no está activo." });
    }

    const saleLines = [];
    for (const [productId, quantity] of [...items].sort(
      ([leftId], [rightId]) => leftId - rightId,
    )) {
      const [productRows] = await connection.query(
        `SELECT nombre, precio
         FROM producto
         WHERE id_producto = ? AND estado = 'ACTIVO'
         LIMIT 1
         FOR UPDATE`,
        [productId],
      );
      if (!productRows.length) {
        await connection.rollback();
        return res.status(404).json({
          ok: false,
          message: "Uno de los productos no está activo.",
        });
      }
      const [inventoryRows] = await connection.query(
        `SELECT i.id_sucursal AS branchId, i.stock
         FROM inventario i
         INNER JOIN sucursal s
           ON s.id_sucursal = i.id_sucursal AND s.estado = 'ACTIVO'
         WHERE i.id_producto = ? AND i.estado = 'ACTIVO'
         ORDER BY i.id_sucursal
         FOR UPDATE`,
        [productId],
      );
      const availableStock = inventoryRows.reduce(
        (total, inventory) => total + Number(inventory.stock),
        0,
      );
      if (availableStock < quantity) {
        await connection.rollback();
        return res.status(409).json({
          ok: false,
          message: `Stock insuficiente para ${productRows[0].nombre}.`,
        });
      }

      const unitPrice = Number(productRows[0].precio);
      const subtotal = Number((unitPrice * quantity).toFixed(2));
      if (!Number.isFinite(subtotal) || subtotal > 99999999.999999) {
        await connection.rollback();
        return res.status(400).json({
          ok: false,
          message: `El subtotal de ${productRows[0].nombre} supera el límite permitido.`,
        });
      }
      saleLines.push({
        productId,
        quantity,
        unitPrice,
        subtotal,
        inventoryRows: [...inventoryRows].sort((left, right) => {
          const leftIsBranch = Number(left.branchId) === branchId;
          const rightIsBranch = Number(right.branchId) === branchId;
          return Number(rightIsBranch) - Number(leftIsBranch) ||
            Number(left.branchId) - Number(right.branchId);
        }),
      });
    }

    const total = Number(
      saleLines.reduce((sum, line) => sum + line.subtotal, 0).toFixed(2),
    );
    if (!Number.isFinite(total) || total > 99999999.999999) {
      await connection.rollback();
      return res.status(400).json({
        ok: false,
        message: "El total de la venta supera el límite permitido.",
      });
    }

    const paymentReference = `PAGO-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
    const [saleResult] = await connection.query(
      `INSERT INTO venta
         (id_usuario, id_empleado, id_sucursal, metodo_pago, nro_pago, telefono,
          tipo_venta, ciudad, direccion_entrega, notas, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PAGADA')`,
      [
        clientId,
        req.userId,
        branchId,
        paymentMethod,
        paymentReference,
        clientRows[0].telefono,
        saleType,
        saleType === "DOMICILIO" ? city : null,
        saleType === "DOMICILIO" ? address : null,
        notes || "Venta manual desde panel de administración",
      ],
    );

    for (const line of saleLines) {
      await insertSaleUnits(
        connection,
        saleResult.insertId,
        line,
        "Venta manual desde panel de administración",
      );
      let remainingQuantity = line.quantity;
      for (const inventory of line.inventoryRows) {
        if (remainingQuantity === 0) break;
        const quantityToDeduct = Math.min(
          Number(inventory.stock),
          remainingQuantity,
        );
        if (quantityToDeduct <= 0) continue;

        const [inventoryResult] = await connection.query(
          `UPDATE inventario
           SET stock = stock - ?
           WHERE id_producto = ? AND id_sucursal = ?
             AND estado = 'ACTIVO' AND stock >= ?`,
          [quantityToDeduct, line.productId, inventory.branchId, quantityToDeduct],
        );
        if (!inventoryResult.affectedRows) {
          throw new Error("No se pudo descontar el stock del producto.");
        }
        remainingQuantity -= quantityToDeduct;
      }
      if (remainingQuantity > 0) {
        throw new Error("El stock cambió durante el registro de la venta.");
      }
    }

    await connection.commit();
    return res.status(201).json({
      ok: true,
      message: "Venta registrada correctamente.",
      sale: { id: saleResult.insertId, reference: paymentReference, total },
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo nueva venta:", rollbackError.message);
      }
    }
    console.error("Error al registrar venta desde administración:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo registrar la venta.",
    });
  } finally {
    connection?.release();
  }
});

app.get("/api/admin/ventas/:id", requireAdmin, async (req, res) => {
  const saleId = Number(req.params.id);
  if (!Number.isSafeInteger(saleId) || saleId <= 0) {
    return res.status(400).json({ ok: false, message: "ID de venta inválido." });
  }

  try {
    const [saleRows] = await pool.query(
      `SELECT
         v.id_venta AS id,
         COALESCE(v.nro_pago, CONCAT('WG-', v.id_venta)) AS reference,
         CONCAT(u.nombre, ' ', u.apellido) AS clientName,
         u.nombre AS clientFirstName,
         u.apellido AS clientLastName,
         u.correo AS clientEmail,
         v.id_usuario AS clientId,
         COALESCE(v.telefono, u.telefono) AS phone,
         DATE_FORMAT(v.fecha, '%Y-%m-%d %H:%i') AS date,
         v.estado AS status,
         v.metodo_pago AS paymentMethod,
         v.tipo_venta AS saleType,
         v.ciudad AS city,
         v.direccion_entrega AS address,
         v.numero_guia AS trackingNumber,
         v.comprobante AS receipt,
         s.nombre_suc AS branchName,
         v.notas AS notes
       FROM venta v
       INNER JOIN usuario u ON u.id_usuario = v.id_usuario
       INNER JOIN sucursal s ON s.id_sucursal = v.id_sucursal
       WHERE v.id_venta = ?
       LIMIT 1`,
      [saleId],
    );
    if (!saleRows.length) {
      return res.status(404).json({ ok: false, message: "No se encontró la venta solicitada." });
    }

    const [itemRows] = await pool.query(
      `SELECT
         dv.id_detalle_venta AS id,
         dv.id_producto AS productId,
         p.nombre AS productName,
         dv.cantidad AS quantity,
         dv.precio_unitario AS unitPrice,
         dv.subtotal AS subtotal
       FROM detalle_venta dv
       INNER JOIN producto p ON p.id_producto = dv.id_producto
       WHERE dv.id_venta = ?
       ORDER BY dv.id_detalle_venta`,
      [saleId],
    );
    const sale = saleRows[0];
    const totalMatch = String(sale.notes || "").match(
      /;\s*total\s+([\d.]+)\s+COP(?:\.|$)/i,
    );
    const recordedTotal = totalMatch ? Number(totalMatch[1]) : null;
    const itemSubtotal = itemRows.reduce(
      (total, item) => total + Number(item.subtotal || 0),
      0,
    );

    return res.json({
      ok: true,
      sale: {
        id: sale.id,
        reference: sale.reference,
        clientName: sale.clientName,
        clientFirstName: sale.clientFirstName,
        clientLastName: sale.clientLastName,
        clientEmail: sale.clientEmail,
        clientId: sale.clientId,
        phone: sale.phone,
        date: sale.date,
        status: sale.status,
        paymentMethod: sale.paymentMethod,
        saleType: sale.saleType,
        city: sale.city,
        address: sale.address,
        trackingNumber: sale.trackingNumber,
        receipt: sale.receipt,
        branchName: sale.branchName,
        total: Number.isFinite(recordedTotal) ? recordedTotal : itemSubtotal,
      },
      items: itemRows.map((item) => ({
        ...item,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        subtotal: Number(item.subtotal),
      })),
    });
  } catch (error) {
    console.error("Error consultando detalle de venta:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo cargar el detalle de la venta.",
    });
  }
});

app.put("/api/admin/ventas/:id", requireAdmin, async (req, res) => {
  const saleId = Number(req.params.id);
  if (!Number.isSafeInteger(saleId) || saleId <= 0) {
    return res.status(400).json({ ok: false, message: "ID de venta inválido." });
  }

  const firstName = String(req.body?.firstName || "").normalize("NFC").trim();
  const lastName = String(req.body?.lastName || "").normalize("NFC").trim();
  const phone = req.body?.phone;
  const city = req.body?.city;
  const address = req.body?.address;
  const trackingNumber = req.body?.trackingNumber;
  const status = req.body?.status;
  const total = req.body?.total;
  const dateInput = req.body?.date;
  const dateMatch =
    typeof dateInput === "string" &&
    dateInput.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  const parsedDate = dateMatch
    ? new Date(Date.UTC(
        Number(dateMatch[1]),
        Number(dateMatch[2]) - 1,
        Number(dateMatch[3]),
        Number(dateMatch[4]),
        Number(dateMatch[5]),
      ))
    : null;
  const validDate = Boolean(
    dateMatch &&
    Number(dateMatch[1]) >= 1000 &&
    Number(dateMatch[2]) >= 1 &&
    Number(dateMatch[2]) <= 12 &&
    Number(dateMatch[3]) >= 1 &&
    Number(dateMatch[4]) <= 23 &&
    Number(dateMatch[5]) <= 59 &&
    parsedDate.getUTCFullYear() === Number(dateMatch[1]) &&
    parsedDate.getUTCMonth() + 1 === Number(dateMatch[2]) &&
    parsedDate.getUTCDate() === Number(dateMatch[3]) &&
    parsedDate.getUTCHours() === Number(dateMatch[4]) &&
    parsedDate.getUTCMinutes() === Number(dateMatch[5]),
  );
  const validName = /^[\p{L}][\p{L}\s'-]*$/u;
  const validTotal =
    typeof total === "number" &&
    Number.isFinite(total) &&
    total >= 0 &&
    total <= 99999999.999999;
  if (
    !validName.test(firstName) ||
    firstName.length > 30 ||
    !validName.test(lastName) ||
    lastName.length > 30 ||
    typeof phone !== "string" ||
    phone.trim().length > 20 ||
    typeof city !== "string" ||
    city.trim().length > 100 ||
    typeof address !== "string" ||
    address.trim().length > 180 ||
    typeof trackingNumber !== "string" ||
    trackingNumber.trim().length > 30 ||
    !validDate ||
    !["PAGADA", "ANULADA"].includes(status) ||
    !validTotal
  ) {
    return res.status(400).json({
      ok: false,
      message: "Revisa el nombre, la fecha, el estado, el total y los datos de contacto.",
    });
  }

  const totalMicros = Math.round(total * 1000000);
  const formatMicros = (value) => {
    const whole = Math.floor(value / 1000000);
    const fraction = String(value % 1000000).padStart(6, "0");
    return `${whole}.${fraction}`;
  };
  const formatNoteTotal = (value) => {
    const [whole, fraction] = formatMicros(value).split(".");
    return `${whole}.${fraction.replace(/0+$/, "")}`.replace(/\.$/, "");
  };
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [saleRows] = await connection.query(
      `SELECT id_usuario, tipo_venta, notas
       FROM venta
       WHERE id_venta = ?
       LIMIT 1
       FOR UPDATE`,
      [saleId],
    );
    if (!saleRows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: "No se encontró la venta solicitada." });
    }

    const [detailRows] = await connection.query(
      `SELECT id_detalle_venta, cantidad, subtotal
       FROM detalle_venta
       WHERE id_venta = ?
       ORDER BY id_detalle_venta
       FOR UPDATE`,
      [saleId],
    );
    const currentNotes = String(saleRows[0].notas || "");
    const recordedTotalMatch = currentNotes.match(
      /;\s*total\s+([\d.]+)\s+COP(?:\.|$)/i,
    );
    const currentTotal = recordedTotalMatch
      ? Number(recordedTotalMatch[1])
      : detailRows.reduce((sum, item) => sum + Number(item.subtotal || 0), 0);
    let updatedNotes = saleRows[0].notas;

    if (Math.round(currentTotal * 1000000) !== totalMicros) {
      if (!detailRows.length) {
        await connection.rollback();
        return res.status(409).json({
          ok: false,
          message: "No se puede cambiar el total de una venta sin productos asociados.",
        });
      }

      const currentSubtotalMicros = detailRows.map((item) =>
        Math.max(0, Math.round(Number(item.subtotal || 0) * 1000000)),
      );
      const subtotalWeight = currentSubtotalMicros.reduce((sum, value) => sum + value, 0);
      const quantityWeight = detailRows.reduce(
        (sum, item) => sum + Number(item.cantidad),
        0,
      );
      let allocatedMicros = 0;
      for (let index = 0; index < detailRows.length; index += 1) {
        const detail = detailRows[index];
        const weight = subtotalWeight > 0
          ? currentSubtotalMicros[index]
          : Number(detail.cantidad);
        const weightTotal = subtotalWeight > 0 ? subtotalWeight : quantityWeight;
        const subtotalMicros = index === detailRows.length - 1
          ? totalMicros - allocatedMicros
          : Math.round(totalMicros * weight / weightTotal);
        allocatedMicros += subtotalMicros;
        const unitPriceMicros = Math.round(subtotalMicros / Number(detail.cantidad));
        await connection.query(
          `UPDATE detalle_venta
           SET precio_unitario = ?, subtotal = ?
           WHERE id_detalle_venta = ?`,
          [
            formatMicros(unitPriceMicros),
            formatMicros(subtotalMicros),
            detail.id_detalle_venta,
          ],
        );
      }

      if (recordedTotalMatch) {
        updatedNotes = currentNotes.replace(
          /(; *total +)[0-9.]+( +COP(?:[.]|$))/i,
          `$1${formatNoteTotal(totalMicros)}$2`,
        );
        if (updatedNotes.length > 300) {
          await connection.rollback();
          return res.status(400).json({
            ok: false,
            message: "El total nuevo no cabe en las notas registradas de la venta.",
          });
        }
      }
    }

    const mysqlDate = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]} ${dateMatch[4]}:${dateMatch[5]}:00`;
    await connection.query(
      `UPDATE usuario
       SET nombre = ?, apellido = ?
       WHERE id_usuario = ?`,
      [firstName, lastName, saleRows[0].id_usuario],
    );
    await connection.query(
      `UPDATE venta
       SET fecha = ?, estado = ?, telefono = ?, notas = ?,
           ciudad = IF(tipo_venta = 'DOMICILIO', ?, ciudad),
           direccion_entrega = IF(tipo_venta = 'DOMICILIO', ?, direccion_entrega),
           numero_guia = IF(tipo_venta = 'DOMICILIO', ?, numero_guia)
       WHERE id_venta = ?`,
      [
        mysqlDate,
        status,
        phone.trim() || null,
        updatedNotes,
        city.trim() || null,
        address.trim() || null,
        trackingNumber.trim() || null,
        saleId,
      ],
    );
    await connection.commit();
    return res.json({ ok: true, message: "Datos de la venta actualizados correctamente." });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo la edición de la venta:", rollbackError.message);
      }
    }
    console.error("Error actualizando datos de venta:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron actualizar los datos de la venta.",
    });
  } finally {
    connection?.release();
  }
});

function obtenerRutasPorRol(rol) {
  const rutas = {
    Administrador: "Administrador/index.html",
    Cliente: "panel_usuario.html",
    Trabajador: "Empleado/index.html",
    Proveedor: "panel_usuario.html",
  };

  return rutas[rol] || "panel_usuario.html";
}

app.post("/api/login", async (req, res) => {
  try {
    const email = (req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!email || !password) {
      return res
        .status(400)
        .json({ ok: false, message: "Correo y contraseña son obligatorios." });
    }

    const [rows] = await pool.query(
      `SELECT u.id_usuario, u.nombre, u.apellido, u.correo, u.contrasena_hash, r.nombre_rol
       FROM usuario u
       INNER JOIN rol r ON u.id_rol = r.id_rol
       WHERE u.correo = ? AND u.estado = 'ACTIVO'`,
      [email],
    );

    if (!rows.length) {
      return res.status(401).json({
        ok: false,
        message: "No existe ninguna cuenta registrada con este correo.",
      });
    }

    const usuario = rows[0];
    const hashGuardado = usuario.contrasena_hash || "";
    let passwordMatches = false;

    if (hashGuardado && hashGuardado.startsWith("$2")) {
      passwordMatches = await bcrypt.compare(password, hashGuardado);
    } else {
      passwordMatches = hashGuardado === password;
    }

    if (!passwordMatches) {
      return res
        .status(401)
        .json({ ok: false, message: "La contraseña ingresada es incorrecta." });
    }

    const nombreCompleto = `${usuario.nombre} ${usuario.apellido}`.trim();
    return res.json({
      ok: true,
      sessionToken: crearTokenSesion(usuario.id_usuario),
      user: {
        id: usuario.id_usuario,
        email: usuario.correo,
        nombre: nombreCompleto,
        rol: usuario.nombre_rol,
      },
      redirectTo: obtenerRutasPorRol(usuario.nombre_rol),
    });
  } catch (error) {
    console.error("Error en login:", error.message);
    return res
      .status(500)
      .json({ ok: false, message: "Ocurrió un error al iniciar sesión." });
  }
});

app.post("/api/purchases", requireUserSession, async (req, res) => {
  const paymentMethods = {
    tarjeta: "TARJETA",
    pse: "TRANSFERENCIA",
    billetera: "TRANSFERENCIA",
    efectivo: "EFECTIVO",
    transferencia: "TRANSFERENCIA",
  };
  const paymentMethod = Object.hasOwn(paymentMethods, req.body?.method)
    ? paymentMethods[req.body.method]
    : null;
  const requestedItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const items = new Map();

  if (requestedItems.length > 50) {
    return res.status(400).json({
      ok: false,
      message: "El pedido no puede contener más de 50 productos.",
    });
  }

  for (const item of requestedItems) {
    const productId = Number(item?.productId);
    const quantity = Number(item?.quantity);
    if (
      !Number.isSafeInteger(productId) ||
      productId <= 0 ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    ) {
      return res.status(400).json({
        ok: false,
        message: "Hay un producto o una cantidad inválida en el pedido.",
      });
    }
    items.set(productId, (items.get(productId) || 0) + quantity);
  }

  if (
    !paymentMethod ||
    !items.size ||
    items.size > 50 ||
    [...items.values()].some((quantity) => !Number.isSafeInteger(quantity))
  ) {
    return res.status(400).json({
      ok: false,
      message: "El pedido requiere productos y un método de pago válido.",
    });
  }

  let connection;
  try {
    await ensureWarrantyRequestSchema();
    await ensureWarrantyDetailIndexes();
    await ensureProductUnitSchema();
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [customerRows] = await connection.query(
      `SELECT u.telefono, u.departamento, u.ciudad, u.direccion
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO'
         AND r.nombre_rol IN ('Cliente', 'Administrador', 'Trabajador')
       FOR UPDATE`,
      [req.userId],
    );
    if (!customerRows.length) {
      await revertirTransaccionEmpleado(connection);
      return res.status(403).json({
        ok: false,
        message: "Solo una cuenta activa puede realizar compras.",
      });
    }
    if (!String(customerRows[0].direccion || "").trim()) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({
        ok: false,
        message: "Agrega una dirección de envío a tu perfil antes de realizar la compra.",
      });
    }

    const [branchRows] = await connection.query(
      `SELECT id_sucursal
       FROM sucursal
       WHERE estado = 'ACTIVO'
       ORDER BY id_sucursal
       LIMIT 1`,
    );
    if (!branchRows.length) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({
        ok: false,
        message: "No hay una sucursal activa para registrar la venta.",
      });
    }

    const saleLines = [];
    for (const [productId, quantity] of [...items].sort(
      ([leftId], [rightId]) => leftId - rightId,
    )) {
      const [productRows] = await connection.query(
        `SELECT p.id_producto, p.nombre, p.precio
         FROM producto p
         INNER JOIN categoria c ON c.id_categoria = p.id_categoria
         INNER JOIN marca m ON m.id_marca = p.id_marca
         WHERE p.id_producto = ?
           AND p.estado = 'ACTIVO'
           AND c.estado = 'ACTIVO'
           AND m.estado = 'ACTIVO'
         FOR UPDATE`,
        [productId],
      );
      if (!productRows.length) {
        await revertirTransaccionEmpleado(connection);
        return res.status(409).json({
          ok: false,
          message: "Uno de los productos ya no está disponible.",
        });
      }

      const [inventoryRows] = await connection.query(
        `SELECT i.id_sucursal AS branchId, i.stock
         FROM inventario i
         INNER JOIN sucursal s
           ON s.id_sucursal = i.id_sucursal
          AND s.estado = 'ACTIVO'
         WHERE i.id_producto = ? AND i.estado = 'ACTIVO'
         ORDER BY i.id_sucursal
         FOR UPDATE`,
        [productId],
      );
      const totalStock = inventoryRows.reduce(
        (sum, inventory) => sum + Number(inventory.stock),
        0,
      );
      if (totalStock < quantity) {
        await revertirTransaccionEmpleado(connection);
        return res.status(409).json({
          ok: false,
          message: `No hay existencias suficientes de ${productRows[0].nombre}.`,
        });
      }

      const unitPrice = Number(productRows[0].precio);
      saleLines.push({
        productId,
        name: productRows[0].nombre,
        quantity,
        unitPrice,
        subtotal: Number((unitPrice * quantity).toFixed(2)),
        inventoryRows,
      });
    }

    const subtotal = Number(
      saleLines.reduce((sum, line) => sum + line.subtotal, 0).toFixed(2),
    );
    const requestedDiscountCode = String(req.body?.discountCode || "")
      .trim()
      .toUpperCase();
    let discount = null;
    if (requestedDiscountCode) {
      await ensurePromotionCodeSchema();
      const [promotionRows] = await connection.query(
        `SELECT
           COALESCE(pr.codigo, CONCAT('PROM-', pr.id_promocion)) AS code,
           ROUND(((p.precio - pr.precio) / NULLIF(p.precio, 0)) * 100) AS percent
         FROM promocion pr
         INNER JOIN producto p ON p.id_producto = pr.id_producto
         WHERE COALESCE(pr.codigo, CONCAT('PROM-', pr.id_promocion)) = ?
           AND pr.estado = 'ACTIVO'
           AND pr.fecha_inicio <= NOW()
           AND pr.fecha_fin >= NOW()
         FOR UPDATE`,
        [requestedDiscountCode],
      );
      const promotion = promotionRows[0];
      const percent = Number(promotion?.percent);
      if (!promotion || promotion.code !== requestedDiscountCode ||
          !Number.isInteger(percent) || percent < 1 || percent > 99) {
        await revertirTransaccionEmpleado(connection);
        return res.status(400).json({
          ok: false,
          message: "El código de descuento no es válido o ya venció.",
        });
      }
      discount = { code: promotion.code, percent };
    }

    const subtotalCents = Math.round(subtotal * 100);
    const discountCents = discount
      ? Math.round(subtotalCents * discount.percent / 100)
      : 0;
    let remainingDiscountCents = discountCents;
    let remainingSubtotalCents = subtotalCents;
    saleLines.forEach((line, index) => {
      const lineCents = Math.round(line.subtotal * 100);
      const lineDiscountCents = index === saleLines.length - 1
        ? remainingDiscountCents
        : remainingSubtotalCents
          ? Math.round(remainingDiscountCents * lineCents / remainingSubtotalCents)
          : 0;
      line.subtotal = (lineCents - lineDiscountCents) / 100;
      remainingDiscountCents -= lineDiscountCents;
      remainingSubtotalCents -= lineCents;
    });

    const discountAmount = discountCents / 100;
    const discountedSubtotal = (subtotalCents - discountCents) / 100;
    const shipping = 25000;
    const taxes = Number((discountedSubtotal * 0.19).toFixed(2));
    const total = Number((discountedSubtotal + shipping + taxes).toFixed(2));
    const paymentReference = `PAGO-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
    const notes =
      `Compra web. Subtotal ${subtotal}; ` +
      `descuento ${
        discount ? `${discount.code} (${discount.percent}%) ${discountAmount}` : "ninguno"
      }; envío ${shipping}; ` +
      `IVA ${taxes}; total ${total} COP.`;

    const [saleResult] = await connection.query(
      `INSERT INTO venta
         (id_usuario, id_sucursal, metodo_pago, nro_pago, telefono,
          tipo_venta, ciudad, direccion_entrega, notas, estado)
       VALUES (?, ?, ?, ?, ?, 'SUCURSAL', ?, ?, ?, 'PAGADA')`,
      [
        req.userId,
        branchRows[0].id_sucursal,
        paymentMethod,
        paymentReference,
        customerRows[0].telefono,
        customerRows[0].ciudad,
        customerRows[0].direccion,
        notes,
      ],
    );

    for (const line of saleLines) {
      await insertSaleUnits(
        connection,
        saleResult.insertId,
        line,
        "Compra web",
      );

      let remainingQuantity = line.quantity;
      for (const inventory of line.inventoryRows) {
        if (remainingQuantity === 0) break;
        const quantityToDeduct = Math.min(
          Number(inventory.stock),
          remainingQuantity,
        );
        if (quantityToDeduct <= 0) continue;

        const [inventoryResult] = await connection.query(
          `UPDATE inventario
           SET stock = stock - ?
           WHERE id_producto = ? AND id_sucursal = ?
             AND estado = 'ACTIVO' AND stock >= ?`,
          [
            quantityToDeduct,
            line.productId,
            inventory.branchId,
            quantityToDeduct,
          ],
        );
        if (!inventoryResult.affectedRows) {
          throw new Error("No se pudo descontar el stock del producto.");
        }
        remainingQuantity -= quantityToDeduct;
      }
      if (remainingQuantity > 0) {
        throw new Error("El stock cambió durante el registro de la compra.");
      }
    }

    await ensureCartSchema();
    await connection.query("DELETE FROM carrito WHERE id_usuario = ?", [
      req.userId,
    ]);

    await connection.commit();
    return res.status(201).json({
      ok: true,
      purchase: {
        id: saleResult.insertId,
        orderNumber: paymentReference,
        createdAt: new Date().toISOString(),
        method: req.body.method,
        status: "PAGADA",
        items: saleLines.map(({ name, quantity, unitPrice }) => ({
          name,
          quantity,
          unitPrice,
        })),
        discount: discount
          ? { ...discount, amount: discountAmount }
          : null,
        totals: {
          subtotal,
          discount: discountAmount,
          shipping,
          taxes,
          total,
        },
        shippingAddress: {
          address: customerRows[0].direccion,
          city: customerRows[0].ciudad,
          department: customerRows[0].departamento,
        },
      },
    });
  } catch (error) {
    if (connection) await revertirTransaccionEmpleado(connection);
    console.error("Error registrando compra web:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo registrar la compra. Intenta nuevamente.",
    });
  } finally {
    connection?.release();
  }
});

// Obtener productos activos y su stock total en todas las sucursales.
app.get("/api/productos", async (req, res) => {
  try {
    await ensureReviewStatusSchema();
    const [productos] = await pool.query(`
      SELECT 
        p.id_producto, 
        p.nombre, 
        p.precio, 
        p.imagen_prin AS imagen_url,
        p.imagen_2 AS imagen_url_2,
        p.imagen_3 AS imagen_url_3,
        p.imagen_4 AS imagen_url_4,
        p.descripcion,
        m.nombre_marca,
        c.nombre_cat,
        COALESCE(i.stock_total, 0) AS stock_total,
        COALESCE(r.promedio_resenas, 0) AS promedio_resenas,
        COALESCE(r.total_resenas, 0) AS total_resenas
      FROM producto p
      INNER JOIN marca m ON p.id_marca = m.id_marca
      INNER JOIN categoria c ON p.id_categoria = c.id_categoria
      LEFT JOIN (
        SELECT id_producto,
               ROUND(AVG(calificacion), 1) AS promedio_resenas,
               COUNT(*) AS total_resenas
        FROM resenas
        WHERE estado = 'ACTIVO'
        GROUP BY id_producto
      ) r ON p.id_producto = r.id_producto
      LEFT JOIN (
        SELECT i.id_producto, SUM(i.stock) AS stock_total
        FROM inventario i
        INNER JOIN sucursal s
          ON s.id_sucursal = i.id_sucursal
         AND s.estado = 'ACTIVO'
        WHERE i.estado = 'ACTIVO'
        GROUP BY i.id_producto
      ) i ON p.id_producto = i.id_producto
      WHERE p.estado = 'ACTIVO'
        AND m.estado = 'ACTIVO'
        AND c.estado = 'ACTIVO'
      ORDER BY p.nombre
    `);
    res.json(productos);
  } catch (error) {
    console.error("Error al obtener productos:", error.message);
    res.status(500).json({ error: "Error al obtener productos" });
  }
});

// Endpoint para listar categorías
app.get("/api/categorias", async (req, res) => {
  try {
    const [categorias] = await pool.query(
      'SELECT * FROM categoria WHERE estado = "ACTIVO"',
    );
    res.json(categorias);
  } catch (error) {
    console.error("Error al obtener categorías:", error.message);
    res.status(500).json({ error: "Error al obtener categorías" });
  }
});

// Endpoint para listar marcas
app.get("/api/marcas", async (req, res) => {
  try {
    const [marcas] = await pool.query(
      'SELECT * FROM marca WHERE estado = "ACTIVO"',
    );
    res.json(marcas);
  } catch (error) {
    console.error("Error al obtener marcas:", error.message);
    res.status(500).json({ error: "Error al obtener marcas" });
  }
});

const catalogosAdmin = {
  categorias: {
    table: "categoria",
    idColumn: "id_categoria",
    nameColumn: "nombre_cat",
    descriptionColumn: "descripcion_cat",
    maxNameLength: 40,
    defaultDescription: "Categoría",
  },
  marcas: {
    table: "marca",
    idColumn: "id_marca",
    nameColumn: "nombre_marca",
    descriptionColumn: "descripcion_marca",
    maxNameLength: 20,
    defaultDescription: "Marca",
  },
};

function obtenerCatalogoAdmin(tipo) {
  return catalogosAdmin[tipo] || null;
}

app.get("/api/admin/catalogos", requireAdmin, async (req, res) => {
  try {
    const [categorias] = await pool.query(
      `SELECT id_categoria, nombre_cat, descripcion_cat, estado
       FROM categoria ORDER BY nombre_cat`,
    );
    const [marcas] = await pool.query(
      `SELECT id_marca, nombre_marca, descripcion_marca, estado
       FROM marca ORDER BY nombre_marca`,
    );
    return res.json({ ok: true, categorias, marcas });
  } catch (error) {
    console.error("Error al cargar marcas y categorías:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar las marcas y categorías.",
    });
  }
});

app.post("/api/admin/catalogos/:tipo", requireAdmin, async (req, res) => {
  const config = obtenerCatalogoAdmin(req.params.tipo);
  if (!config) {
    return res.status(404).json({ ok: false, message: "Tipo de catálogo inválido." });
  }

  const nombre = String(req.body?.nombre || "").trim();
  const descripcion = String(req.body?.descripcion || "").trim() ||
    `${config.defaultDescription} ${nombre}`;
  if (!nombre || nombre.length > config.maxNameLength) {
    return res.status(400).json({
      ok: false,
      message: `El nombre es obligatorio y debe tener máximo ${config.maxNameLength} caracteres.`,
    });
  }
  if (descripcion.length > 100) {
    return res.status(400).json({
      ok: false,
      message: "La descripción debe tener máximo 100 caracteres.",
    });
  }

  try {
    const [duplicados] = await pool.query(
      `SELECT ${config.idColumn} AS id FROM ${config.table}
       WHERE LOWER(TRIM(${config.nameColumn})) = LOWER(?) LIMIT 1`,
      [nombre],
    );
    if (duplicados.length) {
      return res.status(409).json({
        ok: false,
        message: "Ya existe una marca o categoría con ese nombre.",
      });
    }

    const [result] = await pool.query(
      `INSERT INTO ${config.table}
         (${config.nameColumn}, ${config.descriptionColumn}, estado)
       VALUES (?, ?, 'ACTIVO')`,
      [nombre, descripcion],
    );
    return res.status(201).json({
      ok: true,
      id: result.insertId,
      message: `${config.defaultDescription} creada correctamente.`,
    });
  } catch (error) {
    console.error(`Error al crear ${req.params.tipo}:`, error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo crear el registro.",
    });
  }
});

app.put("/api/admin/catalogos/:tipo/:id", requireAdmin, async (req, res) => {
  const config = obtenerCatalogoAdmin(req.params.tipo);
  const id = Number(req.params.id);
  if (!config) {
    return res.status(404).json({ ok: false, message: "Tipo de catálogo inválido." });
  }
  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, message: "ID de catálogo inválido." });
  }

  const nombre = String(req.body?.nombre || "").trim();
  const descripcion = String(req.body?.descripcion || "").trim() ||
    `${config.defaultDescription} ${nombre}`;
  if (!nombre || nombre.length > config.maxNameLength) {
    return res.status(400).json({
      ok: false,
      message: `El nombre es obligatorio y debe tener máximo ${config.maxNameLength} caracteres.`,
    });
  }
  if (descripcion.length > 100) {
    return res.status(400).json({
      ok: false,
      message: "La descripción debe tener máximo 100 caracteres.",
    });
  }

  try {
    const [registros] = await pool.query(
      `SELECT ${config.idColumn} AS id FROM ${config.table}
       WHERE ${config.idColumn} = ? LIMIT 1`,
      [id],
    );
    if (!registros.length) {
      return res.status(404).json({ ok: false, message: "Registro no encontrado." });
    }

    const [duplicados] = await pool.query(
      `SELECT ${config.idColumn} AS id FROM ${config.table}
       WHERE LOWER(TRIM(${config.nameColumn})) = LOWER(?)
         AND ${config.idColumn} <> ? LIMIT 1`,
      [nombre, id],
    );
    if (duplicados.length) {
      return res.status(409).json({
        ok: false,
        message: "Ya existe una marca o categoría con ese nombre.",
      });
    }

    await pool.query(
      `UPDATE ${config.table}
       SET ${config.nameColumn} = ?, ${config.descriptionColumn} = ?
       WHERE ${config.idColumn} = ?`,
      [nombre, descripcion, id],
    );
    return res.json({
      ok: true,
      message: `${config.defaultDescription} actualizada correctamente.`,
    });
  } catch (error) {
    console.error(`Error al actualizar ${req.params.tipo}:`, error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo actualizar el registro.",
    });
  }
});

app.patch("/api/admin/catalogos/:tipo/:id/estado", requireAdmin, async (req, res) => {
  const config = obtenerCatalogoAdmin(req.params.tipo);
  const id = Number(req.params.id);
  const estado = String(req.body?.estado || "");
  if (!config) {
    return res.status(404).json({ ok: false, message: "Tipo de catálogo inválido." });
  }
  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, message: "ID de catálogo inválido." });
  }
  if (!["ACTIVO", "INACTIVO"].includes(estado)) {
    return res.status(400).json({ ok: false, message: "Estado de catálogo inválido." });
  }

  try {
    const [registros] = await pool.query(
      `SELECT ${config.idColumn} AS id FROM ${config.table}
       WHERE ${config.idColumn} = ? LIMIT 1`,
      [id],
    );
    if (!registros.length) {
      return res.status(404).json({ ok: false, message: "Registro no encontrado." });
    }

    await pool.query(
      `UPDATE ${config.table} SET estado = ? WHERE ${config.idColumn} = ?`,
      [estado, id],
    );
    return res.json({
      ok: true,
      message: estado === "ACTIVO"
        ? `${config.defaultDescription} reactivada correctamente.`
        : `${config.defaultDescription} suspendida correctamente.`,
    });
  } catch (error) {
    console.error(`Error al cambiar estado de ${req.params.tipo}:`, error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo cambiar el estado del registro.",
    });
  }
});

// Endpoints CRUD para el panel admin


async function revertirTransaccionEmpleado(connection) {
  try {
    await connection.rollback();
  } catch (error) {
    console.error("Error revirtiendo transacción de empleado:", error.message);
  }
}

app.get("/api/employee/dashboard", requireEmployee, async (req, res) => {
  try {
    await ensureAutomaticWarrantyCoverage();
    const branch = await obtenerSucursalPrincipal();
    if (!branch) {
      return res.status(409).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    const [products, clients, warranties, workshopOrders, workshopAppointments, units] = await Promise.all([
        pool.query(
          `SELECT
             p.id_producto AS id,
             p.nombre AS name,
             CONCAT('PRD-', p.id_producto) AS sku,
             c.nombre_cat AS category,
             p.precio AS price,
             COALESCE(i.stock_total, 0) AS stock,
             p.imagen_prin AS imageUrl
           FROM producto p
           INNER JOIN categoria c ON c.id_categoria = p.id_categoria
           LEFT JOIN (
             SELECT i.id_producto, SUM(i.stock) AS stock_total
             FROM inventario i
             INNER JOIN sucursal s
               ON s.id_sucursal = i.id_sucursal
              AND s.estado = 'ACTIVO'
             WHERE i.estado = 'ACTIVO'
             GROUP BY i.id_producto
           ) i ON i.id_producto = p.id_producto
           WHERE p.estado = 'ACTIVO'
           ORDER BY p.nombre`,
        ),
        pool.query(
          `SELECT
             u.id_usuario AS id,
             CONCAT(u.nombre, ' ', u.apellido) AS name,
             u.telefono AS phone,
             u.correo AS email,
             COALESCE(SUM(CASE WHEN v.estado = 'PAGADA' THEN dv.subtotal ELSE 0 END), 0) AS totalSpent
           FROM usuario u
           INNER JOIN rol r ON r.id_rol = u.id_rol
           LEFT JOIN venta v ON v.id_usuario = u.id_usuario
           LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
           WHERE r.nombre_rol = 'Cliente' AND u.estado = 'ACTIVO'
           GROUP BY u.id_usuario, u.nombre, u.apellido, u.telefono, u.correo
           ORDER BY u.nombre, u.apellido`,
        ),
        pool.query(
          `SELECT
             g.id_garantia AS id,
             CONCAT(u.nombre, ' ', u.apellido) AS client,
             p.nombre AS product,
             dv.cantidad AS quantity,
             un.numero_serie AS serial,
             DATE_FORMAT(v.fecha, '%Y-%m-%d') AS buyDate,
             DATE_FORMAT(un.fecha_entrega, '%Y-%m-%d') AS deliveryDate,
             DATE_FORMAT(g.fecha_fin, '%Y-%m-%d') AS expDate,
             DATE(g.fecha_fin) >= CURRENT_DATE() AS canChangeStatus,
             CASE
               WHEN DATE(g.fecha_fin) < CURRENT_DATE() THEN 'Vencida'
               WHEN g.estado IN ('ANULADA', 'SUSPENDIDA') THEN 'Suspendida'
               WHEN g.estado = 'VIGENTE' THEN 'Activa'
               ELSE 'Vencida'
             END AS status
           FROM garantia g
           INNER JOIN detalle_venta dv ON dv.id_detalle_venta = g.id_detalle_venta
           INNER JOIN venta v ON v.id_venta = dv.id_venta
           INNER JOIN usuario u ON u.id_usuario = v.id_usuario
           INNER JOIN producto p ON p.id_producto = dv.id_producto
           LEFT JOIN unidad_producto un ON un.id_detalle_venta = dv.id_detalle_venta
           WHERE v.estado = 'PAGADA'
           ORDER BY g.fecha_inicio DESC`,
        ),
        pool.query(
          `SELECT
             s.id_servicio AS id,
             'service' AS source,
             s.id_tipo_servicio AS serviceTypeId,
             ts.nombre AS serviceType,
             CASE
               WHEN ts.nombre = 'Reparacion' THEN CONCAT('REP-', s.id_servicio)
               ELSE CONCAT('MNT-', s.id_servicio)
             END AS ticket,
             COALESCE(e.descripcion, e.tipo) AS equipment,
             s.descripcion AS defect,
             CONCAT(u.nombre, ' ', u.apellido) AS client,
             COALESCE(ds.cost, 0) AS cost,
             s.fecha_creacion AS createdAt,
             CASE
               WHEN s.estado = 'PENDIENTE' THEN 'Pendiente'
               WHEN s.estado = 'EN PROCESO' THEN 'En proceso'
               WHEN s.estado = 'COMPLETO' THEN 'Completado'
               ELSE 'Cancelado'
             END AS status
           FROM servicio s
           INNER JOIN tipo_servicio ts ON ts.id_tipo_servicio = s.id_tipo_servicio
           INNER JOIN equipo e ON e.id_equipo = s.id_equipo
           INNER JOIN usuario u ON u.id_usuario = s.id_usuario
           LEFT JOIN (
             SELECT id_servicio, SUM(subtotal) AS cost
             FROM detalle_servicio
             GROUP BY id_servicio
           ) ds ON ds.id_servicio = s.id_servicio
           WHERE s.id_encargado = ?
           ORDER BY s.fecha_creacion DESC`,
          [req.userId],
        ),
        pool.query(
          `SELECT
             c.id_cita AS id,
             'appointment' AS source,
             c.tipo_servicio AS serviceType,
             CONCAT('CIT-', c.id_cita) AS ticket,
             c.equipo AS equipment,
             COALESCE(c.descripcion, 'Sin descripción') AS defect,
             CONCAT(u.nombre, ' ', u.apellido) AS client,
             COALESCE(c.precio, 0) AS cost,
             c.fecha_creacion AS createdAt,
             CASE
               WHEN c.estado IN ('SOLICITUD RECIBIDA', 'CONFIRMADA') THEN 'Pendiente'
               WHEN c.estado = 'EN PROCESO' THEN 'En proceso'
               WHEN c.estado = 'COMPLETADA' THEN 'Completado'
               ELSE 'Cancelado'
             END AS status
           FROM cita c
           INNER JOIN usuario u ON u.id_usuario = c.id_usuario
           WHERE c.id_tecnico = ?
           ORDER BY c.fecha DESC, c.fecha_creacion DESC`,
          [req.userId],
        ),
        // Unidades vendidas en la sucursal que faltan por pedir, recibir o entregar,
        // más las entregadas por un empleado en los últimos 7 días.
        pool.query(
          `SELECT
             un.id_unidad AS id,
             v.id_venta AS saleId,
             CONCAT('VTA-', v.id_venta) AS ticket,
             p.nombre AS product,
             p.requiere_serial = 1 AS requiresSerial,
             un.numero_serie AS serial,
             un.estado AS status,
             CONCAT(cl.nombre, ' ', cl.apellido) AS client,
             COALESCE(v.telefono, cl.telefono) AS phone,
             v.tipo_venta AS deliveryType,
             v.fecha AS soldAt,
             un.fecha_pedido AS orderedAt,
             un.fecha_recepcion AS receivedAt,
             un.fecha_entrega AS deliveredAt,
             CONCAT('OC-', dco.id_compra) AS supplierOrder
           FROM unidad_producto un
           INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
           INNER JOIN venta v ON v.id_venta = dv.id_venta
           INNER JOIN producto p ON p.id_producto = un.id_producto
           INNER JOIN usuario cl ON cl.id_usuario = v.id_usuario
           LEFT JOIN detalle_compra dco ON dco.id_detalle_compra = un.id_detalle_compra
           WHERE v.estado = 'PAGADA'
             AND (
               un.estado IN ('PENDIENTE', 'PEDIDO', 'RECIBIDO')
               OR (
                 un.estado = 'ENTREGADO'
                 AND un.id_empleado_entrega IS NOT NULL
                 AND un.fecha_entrega >= NOW() - INTERVAL 7 DAY
               )
             )
           ORDER BY v.fecha DESC, un.id_unidad`,
        ),
      ]);

    return res.json({
      ok: true,
      branch: {
        id: branch.id_sucursal,
        name: branch.nombre_suc,
        city: branch.ciudad,
      },
      products: products[0],
      clients: clients[0],
      warranties: warranties[0],
      workshopOrders: [...workshopOrders[0], ...workshopAppointments[0]],
      units: units[0].map((unit) => ({
        ...unit,
        requiresSerial: Boolean(unit.requiresSerial),
      })),
    });
  } catch (error) {
    console.error("Error cargando el panel de empleado:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo cargar la información del panel de empleado.",
    });
  }
});

app.post("/api/employee/clients", requireEmployee, async (req, res) => {
  const legacyName = String(req.body?.name || "").normalize("NFC").trim().replace(/\s+/g, " ");
  const legacyNameParts = legacyName.split(/\s+/);
  const firstName =
    String(req.body?.firstName || legacyNameParts.shift() || "")
      .normalize("NFC")
      .trim()
      .replace(/\s+/g, " ");
  const lastName =
    String(req.body?.lastName || legacyNameParts.join(" ") || "")
      .normalize("NFC")
      .trim()
      .replace(/\s+/g, " ");
  const birthDate = String(req.body?.birthDate || "").trim();
  const documentType = String(req.body?.documentType || "CC").trim().toUpperCase();
  const documentNumber = String(req.body?.documentNumber || "").trim();
  const phone = String(req.body?.phone || "").trim();
  const secondaryPhone = String(req.body?.secondaryPhone || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const confirmEmail = String(req.body?.confirmEmail || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const confirmPassword = String(req.body?.confirmPassword || "");
  const department = String(req.body?.department || "").trim();
  const city = String(req.body?.city || "").trim();
  const address = String(req.body?.address || "").trim();
  const postalCode = String(req.body?.postalCode || "").trim();
  const namePattern = /^[\p{L}][\p{L}\s'-]*$/u;
  const validDocumentTypes = ["CC", "TI", "PAS", "NIT", "CE"];
  const birth = new Date(`${birthDate}T00:00:00Z`);
  const birthValid =
    /^\d{4}-\d{2}-\d{2}$/.test(birthDate) &&
    !Number.isNaN(birth.getTime()) &&
    birth.toISOString().slice(0, 10) === birthDate &&
    birthDate >= "1940-01-01" &&
    birthDate <= new Date(new Date().setFullYear(new Date().getFullYear() - 10)).toISOString().slice(0, 10);

  if (
    firstName.length < 2 ||
    firstName.length > 30 ||
    lastName.length < 2 ||
    lastName.length > 30 ||
    !namePattern.test(firstName) ||
    !namePattern.test(lastName)
  ) {
    return res.status(400).json({ ok: false, message: "Ingresa un nombre y apellido válidos." });
  }
  if (!birthValid) {
    return res.status(400).json({ ok: false, message: "Selecciona una fecha de nacimiento válida." });
  }
  if (!validDocumentTypes.includes(documentType)) {
    return res.status(400).json({ ok: false, message: "Selecciona un tipo de documento válido." });
  }
  const validDocumentNumber =
    documentType === "PAS"
      ? /^[A-Za-z0-9-]{5,20}$/.test(documentNumber)
      : /^[0-9]{6,20}$/.test(documentNumber);
  if (!validDocumentNumber) {
    return res.status(400).json({
      ok: false,
      message: documentType === "PAS"
        ? "El pasaporte debe tener entre 5 y 20 caracteres alfanuméricos."
        : "El documento seleccionado debe contener solo números.",
    });
  }
  const phoneDigits = phone.replace(/\D/g, "");
  const secondaryPhoneDigits = secondaryPhone.replace(/\D/g, "");
  if (!/^[+\d()\s-]{7,20}$/.test(phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
    return res.status(400).json({ ok: false, message: "Ingresa un teléfono válido de 7 a 15 dígitos." });
  }
  if (secondaryPhone && (!/^[+\d()\s-]{7,20}$/.test(secondaryPhone) || secondaryPhoneDigits.length < 7 || secondaryPhoneDigits.length > 15)) {
    return res.status(400).json({ ok: false, message: "Ingresa un teléfono secundario válido." });
  }
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 120 ||
    email !== confirmEmail
  ) {
    return res.status(400).json({ ok: false, message: "Ingresa correos electrónicos válidos y coincidentes." });
  }
  if (password.length < 8 || password.length > 128 || password !== confirmPassword) {
    return res.status(400).json({ ok: false, message: "La contraseña debe tener entre 8 y 128 caracteres y coincidir." });
  }
  if (!department || !city || department.length > 30 || city.length > 30) {
    return res.status(400).json({ ok: false, message: "Selecciona departamento y municipio." });
  }
  if (address.length < 5 || address.length > 40) {
    return res.status(400).json({ ok: false, message: "Ingresa una dirección válida." });
  }
  if (postalCode.length > 20) {
    return res.status(400).json({ ok: false, message: "El código postal no puede superar 20 caracteres." });
  }
  if (req.body?.acceptedTerms !== true) {
    return res.status(400).json({
      ok: false,
      message: "El cliente debe aceptar los términos y la política de datos.",
    });
  }

  const fullName = `${firstName} ${lastName}`.trim();

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const branch = await obtenerSucursalPrincipal();
    if (!branch) {
      return res.status(409).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }
    const [roleRows] = await pool.query(
      "SELECT id_rol FROM rol WHERE nombre_rol = 'Cliente' AND estado = 'ACTIVO' LIMIT 1",
    );
    if (!roleRows.length) {
      return res.status(500).json({ ok: false, message: "No se encontró el rol de cliente." });
    }
    const [emailRows] = await pool.query(
      "SELECT id_usuario FROM usuario WHERE correo = ? LIMIT 1",
      [email],
    );
    if (emailRows.length) {
      return res.status(409).json({ ok: false, message: "El correo ya está registrado." });
    }
    const [documentRows] = await pool.query(
      "SELECT id_usuario FROM usuario WHERE num_doc = ? LIMIT 1",
      [documentNumber],
    );
    if (documentRows.length) {
      return res.status(409).json({ ok: false, message: "El número de documento ya está registrado." });
    }

    await ensureCustomerPostalCodeSchema();
    const [result] = await pool.query(
      `INSERT INTO usuario
         (id_rol, nombre, apellido, tipo_doc, num_doc, fecha_nacimiento,
          telefono, telefono_secundario, departamento, ciudad, direccion, codigo_postal,
          correo, contrasena_hash, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        roleRows[0].id_rol,
        firstName,
        lastName,
        documentType,
        documentNumber,
        birthDate,
        phone,
        secondaryPhone || null,
        department,
        city,
        address,
        postalCode || null,
        email,
        passwordHash,
      ],
    );

    return res.status(201).json({
      ok: true,
      message: "Cliente registrado.",
      client: {
        id: result.insertId,
        name: fullName,
        phone,
        email,
        totalSpent: 0,
      },
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        message: "Ya existe una cuenta con ese correo.",
      });
    }
    console.error("Error registrando cliente desde panel de empleado:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo registrar el cliente." });
  }
});

app.get("/api/admin/notifications", requireAdmin, async (req, res) => {
  try {
    await ensureLegacyAppointmentSchema();
    await ensureWarrantyRequestSchema();
    const [sales] = await pool.query(
      `SELECT
         v.id_venta AS id,
         COALESCE(v.nro_pago, CONCAT('WG-', v.id_venta)) AS orderNumber,
         CONCAT(u.nombre, ' ', u.apellido) AS client,
         v.estado AS status,
         DATE_FORMAT(v.fecha, '%Y-%m-%d %H:%i:%s') AS createdAt,
         COALESCE(SUM(dv.subtotal), 0) AS total
       FROM (
         SELECT id_venta, id_usuario, estado, fecha
           , nro_pago
         FROM venta
           WHERE estado = 'PAGADA'
         ORDER BY fecha DESC, id_venta DESC
         LIMIT 50
       ) v
       INNER JOIN usuario u ON u.id_usuario = v.id_usuario
       LEFT JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       GROUP BY v.id_venta, v.nro_pago, u.nombre, u.apellido, v.estado, v.fecha
       ORDER BY v.fecha DESC, v.id_venta DESC`,
    );
    const [appointments] = await pool.query(
      `SELECT
         c.id_cita AS id,
         CONCAT(u.nombre, ' ', u.apellido) AS client,
         c.tipo_servicio AS serviceType,
         c.estado AS status,
         c.equipo AS equipment,
         DATE_FORMAT(c.fecha_creacion, '%Y-%m-%d %H:%i:%s') AS createdAt
       FROM cita c
       INNER JOIN usuario u ON u.id_usuario = c.id_usuario
       WHERE c.id_cita_local IS NULL
       ORDER BY c.fecha_creacion DESC, c.id_cita DESC
       LIMIT 50`,
    );
    const [warrantyRequests] = await pool.query(
      `SELECT
         sg.id_solicitud AS id,
         CONCAT(u.nombre, ' ', u.apellido) AS client,
         p.nombre AS product,
         sg.descripcion AS description,
         sg.estado AS status,
         COALESCE(v.nro_pago, CONCAT('WG-', v.id_venta)) AS orderNumber,
         DATE_FORMAT(sg.fecha_solicitud, '%Y-%m-%d %H:%i:%s') AS createdAt
       FROM solicitud_garantia sg
       INNER JOIN usuario u ON u.id_usuario = sg.id_usuario
       INNER JOIN detalle_venta dv
         ON dv.id_detalle_venta = sg.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = dv.id_producto
       ORDER BY sg.fecha_solicitud DESC, sg.id_solicitud DESC
       LIMIT 50`,
    );
    return res.json({ ok: true, sales, appointments, warrantyRequests });
  } catch (error) {
    console.error("Error al consultar notificaciones del administrador:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar las notificaciones.",
    });
  }
});

app.post("/api/employee/workshop-orders", requireEmployee, async (req, res) => {
  const customerId = Number(req.body?.customerId);
  const device = String(req.body?.device || "").trim();
  const defect = String(req.body?.defect || "").trim();
  const equipmentType = String(req.body?.equipmentType || "");
  const serviceType = String(req.body?.serviceType || "");
  const cost = Number(req.body?.cost);
  const validEquipmentTypes = ["Portatil", "Torre", "Consola", "Control", "All in one"];
  const validServiceTypes = ["Reparacion", "Mantenimiento preventivo"];

  if (
    !Number.isSafeInteger(customerId) ||
    customerId <= 0 ||
    device.length < 3 ||
    device.length > 100 ||
    defect.length < 3 ||
    defect.length > 100 ||
    !validEquipmentTypes.includes(equipmentType) ||
    !validServiceTypes.includes(serviceType) ||
    !Number.isSafeInteger(cost) ||
    cost <= 0 ||
    cost > 99999999
  ) {
    return res.status(400).json({ ok: false, message: "Revisa los datos de la orden de taller." });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const branch = await obtenerSucursalPrincipal(connection);
    if (!branch) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    const [clientRows] = await connection.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Cliente'
       LIMIT 1`,
      [customerId],
    );
    if (!clientRows.length) {
      await revertirTransaccionEmpleado(connection);
      return res.status(404).json({ ok: false, message: "No se encontró el cliente seleccionado." });
    }

    const [serviceTypeRows] = await connection.query(
      "SELECT id_tipo_servicio FROM tipo_servicio WHERE nombre = ? AND estado = 'ACTIVO' LIMIT 1",
      [serviceType],
    );
    if (!serviceTypeRows.length) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({ ok: false, message: "El tipo de servicio no está disponible." });
    }

    const serial = `EMP-${req.userId}-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
    const [equipmentResult] = await connection.query(
      `INSERT INTO equipo
         (id_usuario, id_sucursal, tipo, marca, numero_serial, descripcion, estado)
       VALUES (?, ?, ?, 'No especificada', ?, ?, 'ACTIVO')`,
      [customerId, branch.id_sucursal, equipmentType, serial, device],
    );
    const [serviceResult] = await connection.query(
      `INSERT INTO servicio
         (nombre, descripcion, id_usuario, id_encargado, id_tipo_servicio, id_equipo, estado)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDIENTE')`,
      [
        `${serviceType}: ${device}`.substring(0, 100),
        defect,
        customerId,
        req.userId,
        serviceTypeRows[0].id_tipo_servicio,
        equipmentResult.insertId,
      ],
    );
    await connection.query(
      `INSERT INTO detalle_servicio
         (id_servicio, id_producto, descripcion, cantidad, precio_unitario, estado)
       VALUES (?, NULL, ?, 1, ?, 'PENDIENTE')`,
      [serviceResult.insertId, defect, cost],
    );
    await connection.commit();

    return res.status(201).json({
      ok: true,
      message: "Orden de taller registrada.",
      workshopOrder: {
        id: serviceResult.insertId,
        ticket: serviceType === "Reparacion"
          ? `REP-${serviceResult.insertId}`
          : `MNT-${serviceResult.insertId}`,
        serviceType,
        equipment: device,
        defect,
        cost,
        status: "Pendiente",
      },
    });
  } catch (error) {
    if (connection) await revertirTransaccionEmpleado(connection);
    console.error("Error registrando orden de taller:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo registrar la orden de taller." });
  } finally {
    connection?.release();
  }
});

app.patch("/api/employee/workshop-orders/:id", requireEmployee, async (req, res) => {
  const serviceId = Number(req.params.id);
  const requestedStatus = String(req.body?.status || "");
  const statusLabels = {
    "EN PROCESO": "En proceso",
    COMPLETO: "Completado",
  };
  const previousStatusByTransition = {
    "EN PROCESO": "PENDIENTE",
    COMPLETO: "EN PROCESO",
  };
  if (
    !Number.isSafeInteger(serviceId) ||
    serviceId <= 0 ||
    !Object.hasOwn(statusLabels, requestedStatus)
  ) {
    return res.status(400).json({ ok: false, message: "El estado solicitado no es válido." });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const previousStatus = previousStatusByTransition[requestedStatus];
    const [result] = await connection.query(
      `UPDATE servicio
       SET estado = ?
       WHERE id_servicio = ? AND id_encargado = ? AND estado = ?`,
      [requestedStatus, serviceId, req.userId, previousStatus],
    );
    if (!result.affectedRows) {
      await revertirTransaccionEmpleado(connection);
      return res.status(404).json({ ok: false, message: "No se encontró una orden activa asignada." });
    }

    await connection.query(
      `UPDATE detalle_servicio
       SET estado = ?
       WHERE id_servicio = ? AND estado <> 'CANCELADO'`,
      [requestedStatus, serviceId],
    );
    await connection.commit();
    return res.json({
      ok: true,
      message: "Estado de la orden actualizado.",
      status: statusLabels[requestedStatus],
    });
  } catch (error) {
    if (connection) await revertirTransaccionEmpleado(connection);
    console.error("Error actualizando orden de taller:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar la orden." });
  } finally {
    connection?.release();
  }
});

app.patch("/api/employee/workshop-appointments/:id", requireEmployee, async (req, res) => {
  const appointmentId = Number(req.params.id);
  const requestedStatus = String(req.body?.status || "");
  const statusLabels = {
    "EN PROCESO": "En proceso",
    COMPLETADA: "Completado",
  };
  const previousStatuses = {
    "EN PROCESO": ["SOLICITUD RECIBIDA", "CONFIRMADA"],
    COMPLETADA: ["EN PROCESO"],
  };
  if (
    !Number.isSafeInteger(appointmentId) ||
    appointmentId <= 0 ||
    !Object.hasOwn(statusLabels, requestedStatus)
  ) {
    return res.status(400).json({ ok: false, message: "El estado solicitado no es válido." });
  }

  try {
    const [result] = await pool.query(
      `UPDATE cita
       SET estado = ?
       WHERE id_cita = ? AND id_tecnico = ? AND estado IN (?)`,
      [
        requestedStatus,
        appointmentId,
        req.userId,
        previousStatuses[requestedStatus],
      ],
    );
    if (!result.affectedRows) {
      return res.status(404).json({
        ok: false,
        message: "No se encontró una cita activa asignada a este técnico.",
      });
    }

    return res.json({
      ok: true,
      message: "Estado de la cita actualizado.",
      status: statusLabels[requestedStatus],
    });
  } catch (error) {
    console.error("Error actualizando cita de taller:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar la cita." });
  }
});

// Los lectores de código de barras envían el serial tal cual; se guardan sin espacios
// y en mayúsculas para que "abc 123" y "ABC123" cuenten como el mismo serial.
function normalizeSerialNumber(value) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}

const SERIAL_NUMBER_PATTERN = /^[A-Z0-9][A-Z0-9\-_/.:#]{2,59}$/;

// Flujo de una unidad vendida en la sucursal:
//   order:   PENDIENTE -> PEDIDO     (se pidió al proveedor)
//   receive: PENDIENTE/PEDIDO -> RECIBIDO (llegó a la tienda; se escanea el serial)
//   deliver: RECIBIDO -> ENTREGADO   (se entrega al cliente; empieza la garantía)
// Si la unidad ya tiene serial, al entregarla se escanea de nuevo para confirmar
// que es la caja correcta.
app.patch("/api/employee/units/:id", requireEmployee, async (req, res) => {
  const unitId = Number(req.params.id);
  const action = String(req.body?.action || "");
  const serial = normalizeSerialNumber(req.body?.serial);
  const allowedFrom = {
    order: ["PENDIENTE"],
    receive: ["PENDIENTE", "PEDIDO"],
    deliver: ["RECIBIDO"],
  };
  if (!Number.isSafeInteger(unitId) || unitId <= 0 || !Object.hasOwn(allowedFrom, action)) {
    return res.status(400).json({ ok: false, message: "La acción solicitada no es válida." });
  }
  if (serial && !SERIAL_NUMBER_PATTERN.test(serial)) {
    return res.status(400).json({
      ok: false,
      code: "SERIAL_INVALIDO",
      message: "El número de serie debe tener entre 3 y 60 letras, números o guiones.",
    });
  }

  let connection;
  try {
    await ensureAutomaticWarrantyCoverage();
    connection = await pool.getConnection();
    const branch = await obtenerSucursalPrincipal(connection);
    if (!branch) {
      return res.status(409).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    await connection.beginTransaction();
    const [unitRows] = await connection.query(
      `SELECT
         un.id_unidad AS id,
         un.id_detalle_venta AS detailId,
         un.estado AS status,
         un.numero_serie AS serial,
         p.requiere_serial = 1 AS requiresSerial,
         p.nombre AS product
       FROM unidad_producto un
       INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = un.id_producto
       WHERE un.id_unidad = ? AND v.estado = 'PAGADA'
       FOR UPDATE`,
      [unitId],
    );
    const unit = unitRows[0];
    if (!unit) {
      await revertirTransaccionEmpleado(connection);
      return res.status(404).json({ ok: false, message: "No se encontró esa unidad." });
    }
    if (!allowedFrom[action].includes(unit.status)) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({
        ok: false,
        code: "ESTADO_CAMBIADO",
        message: "Esta unidad ya cambió de estado. Actualiza el tablero.",
      });
    }

    const requiresSerial = Boolean(unit.requiresSerial);
    if (action === "order") {
      await connection.query(
        `UPDATE unidad_producto
         SET estado = 'PEDIDO', fecha_pedido = NOW()
         WHERE id_unidad = ?`,
        [unitId],
      );
    } else if (action === "receive") {
      if (requiresSerial && !serial) {
        await revertirTransaccionEmpleado(connection);
        return res.status(400).json({
          ok: false,
          code: "SERIAL_REQUERIDO",
          message: `Escanea el número de serie de ${unit.product}.`,
        });
      }
      await connection.query(
        `UPDATE unidad_producto
         SET estado = 'RECIBIDO',
             numero_serie = ?,
             fecha_pedido = COALESCE(fecha_pedido, NOW()),
             fecha_recepcion = NOW(),
             id_empleado_recepcion = ?
         WHERE id_unidad = ?`,
        [serial || null, req.userId, unitId],
      );
    } else {
      if (unit.serial && serial !== unit.serial) {
        await revertirTransaccionEmpleado(connection);
        return res.status(409).json({
          ok: false,
          code: "SERIAL_NO_COINCIDE",
          message: serial
            ? "Ese serial no corresponde a esta unidad. Revisa que sea la caja correcta."
            : "Escanea el serial de la caja para confirmar que es la unidad correcta.",
        });
      }
      if (!unit.serial && requiresSerial && !serial) {
        await revertirTransaccionEmpleado(connection);
        return res.status(400).json({
          ok: false,
          code: "SERIAL_REQUERIDO",
          message: `Escanea el número de serie de ${unit.product} antes de entregarlo.`,
        });
      }
      await connection.query(
        `UPDATE unidad_producto
         SET estado = 'ENTREGADO',
             numero_serie = COALESCE(numero_serie, ?),
             fecha_entrega = NOW(),
             id_empleado_entrega = ?
         WHERE id_unidad = ?`,
        [serial || null, req.userId, unitId],
      );
      await insertAutomaticWarrantyCoverage(connection, unit.detailId);
    }

    await connection.commit();

    let warranty = null;
    if (action === "deliver") {
      try {
        const [warrantyRows] = await pool.query(
          `SELECT
             id_garantia AS id,
             DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS startsAt,
             DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS expiresAt
           FROM garantia
           WHERE id_detalle_venta = ?`,
          [unit.detailId],
        );
        warranty = warrantyRows[0] || null;
      } catch (error) {
        console.error("No se pudo consultar la garantía creada:", error.message);
      }
    }
    const messages = {
      order: `${unit.product} quedó marcado como pedido al proveedor.`,
      receive: `${unit.product} quedó registrado en tienda.`,
      deliver: warranty
        ? `${unit.product} entregado. Garantía hasta el ${warranty.expiresAt}.`
        : `${unit.product} entregado.`,
    };
    return res.json({ ok: true, message: messages[action], warranty });
  } catch (error) {
    if (connection) await revertirTransaccionEmpleado(connection);
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        code: "SERIAL_DUPLICADO",
        message: "Ese número de serie ya está registrado en otra unidad de este producto.",
      });
    }
    console.error("Error actualizando unidad de producto:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar la unidad." });
  } finally {
    connection?.release();
  }
});

// Cuando un cliente vuelve con un producto, se escanea su serial para saber de qué
// venta salió y si la garantía sigue vigente.
app.get("/api/employee/units/search", requireEmployee, async (req, res) => {
  const serial = normalizeSerialNumber(req.query.serial);
  if (serial.length < 3 || serial.length > 60) {
    return res.status(400).json({
      ok: false,
      message: "Escribe o escanea al menos 3 caracteres del serial.",
    });
  }

  try {
    await ensureAutomaticWarrantyCoverage();
    const likePattern = `%${serial.replace(/[\\%_]/g, "\\$&")}%`;
    const [rows] = await pool.query(
      `SELECT
         un.id_unidad AS id,
         un.numero_serie AS serial,
         un.estado AS unitStatus,
         p.nombre AS product,
         CONCAT('VTA-', v.id_venta) AS ticket,
         v.estado AS saleStatus,
         CONCAT(cl.nombre, ' ', cl.apellido) AS client,
         COALESCE(v.telefono, cl.telefono) AS phone,
         DATE_FORMAT(v.fecha, '%Y-%m-%d') AS buyDate,
         DATE_FORMAT(un.fecha_entrega, '%Y-%m-%d') AS deliveryDate,
         g.id_garantia AS warrantyId,
         DATE_FORMAT(g.fecha_fin, '%Y-%m-%d') AS expDate,
         DATEDIFF(DATE(g.fecha_fin), CURRENT_DATE()) AS daysRemaining,
         g.estado AS warrantyStatus
       FROM unidad_producto un
       INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = un.id_producto
       INNER JOIN usuario cl ON cl.id_usuario = v.id_usuario
       LEFT JOIN garantia g ON g.id_detalle_venta = dv.id_detalle_venta
       WHERE un.numero_serie LIKE ?
       ORDER BY un.numero_serie = ? DESC, v.fecha DESC
       LIMIT 10`,
      [likePattern, serial],
    );

    const results = rows.map((row) => {
      let status;
      if (row.saleStatus === "ANULADA" || row.unitStatus === "ANULADO") {
        status = "Venta anulada";
      } else if (row.unitStatus !== "ENTREGADO" || !row.warrantyId) {
        status = "Aún no entregado";
      } else if (Number(row.daysRemaining) < 0) {
        status = "Vencida";
      } else if (row.warrantyStatus === "VIGENTE") {
        status = "Activa";
      } else {
        status = "Suspendida";
      }
      return {
        ...row,
        daysRemaining: row.daysRemaining === null ? null : Number(row.daysRemaining),
        status,
      };
    });
    return res.json({ ok: true, results });
  } catch (error) {
    console.error("Error buscando serial:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo buscar el serial." });
  }
});

app.post("/api/employee/sales", requireEmployee, async (req, res) => {
  const paymentMethods = {
    Efectivo: "EFECTIVO",
    Nequi: "TRANSFERENCIA",
    Tarjeta: "TARJETA",
  };
  const paymentMethod = paymentMethods[req.body?.paymentMethod];
  const customerId =
    req.body?.customerId === null || req.body?.customerId === ""
      ? null
      : Number(req.body?.customerId);
  const requestedItems = Array.isArray(req.body?.items) ? req.body.items : [];
  // productId -> { quantity, backorder }. backorder indica que el empleado aceptó
  // pedir al proveedor las unidades que no haya en stock.
  const items = new Map();
  const MAX_UNITS_PER_PRODUCT = 99;

  for (const item of requestedItems) {
    const productId = Number(item?.productId);
    const quantity = Number(item?.quantity);
    if (
      !Number.isSafeInteger(productId) ||
      productId <= 0 ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    ) {
      return res.status(400).json({ ok: false, message: "Hay un producto o cantidad inválida en la venta." });
    }
    const current = items.get(productId) || { quantity: 0, backorder: false };
    items.set(productId, {
      quantity: current.quantity + quantity,
      backorder: current.backorder || item?.backorder === true,
    });
  }

  if (
    !paymentMethod ||
    !items.size ||
    items.size > 50 ||
    [...items.values()].some(
      ({ quantity }) => !Number.isSafeInteger(quantity) || quantity > MAX_UNITS_PER_PRODUCT,
    )
  ) {
    return res.status(400).json({ ok: false, message: "La venta requiere productos y un método de pago válido." });
  }
  if (customerId !== null && (!Number.isSafeInteger(customerId) || customerId <= 0)) {
    return res.status(400).json({ ok: false, message: "El cliente seleccionado no es válido." });
  }

  let connection;
  try {
    await ensureWarrantyRequestSchema();
    await ensureWarrantyDetailIndexes();
    await ensureProductUnitSchema();
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const branch = await obtenerSucursalPrincipal(connection);
    if (!branch) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    let saleCustomerId = customerId;
    let customerPhone = null;
    if (saleCustomerId === null) {
      const walkInDocument = `MOSTRADOR-${branch.id_sucursal}`;
      const [walkInRows] = await connection.query(
        "SELECT id_usuario, telefono FROM usuario WHERE num_doc = ? LIMIT 1",
        [walkInDocument],
      );
      if (walkInRows.length) {
        saleCustomerId = walkInRows[0].id_usuario;
        customerPhone = walkInRows[0].telefono;
      } else {
        const [roleRows] = await connection.query(
          "SELECT id_rol FROM rol WHERE nombre_rol = 'Cliente' AND estado = 'ACTIVO' LIMIT 1",
        );
        if (!roleRows.length) {
          await revertirTransaccionEmpleado(connection);
          return res.status(500).json({ ok: false, message: "No se encontró el rol de cliente." });
        }
        const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 12);
        const [walkInResult] = await connection.query(
          `INSERT INTO usuario
             (id_rol, nombre, apellido, tipo_doc, num_doc, telefono, departamento,
              ciudad, direccion, correo, contrasena_hash, estado)
           VALUES (?, 'Cliente', 'Mostrador', 'CC', ?, '0000000', ?, ?, ?, ?, ?, 'ACTIVO')`,
          [
            roleRows[0].id_rol,
            walkInDocument,
            branch.departamento,
            branch.ciudad,
            branch.nombre_suc,
            `mostrador-${branch.id_sucursal}@wiiu.local`,
            passwordHash,
          ],
        );
        saleCustomerId = walkInResult.insertId;
        customerPhone = "0000000";
      }
    } else {
      const [customerRows] = await connection.query(
        `SELECT u.id_usuario, u.telefono
         FROM usuario u
         INNER JOIN rol r ON r.id_rol = u.id_rol
         WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Cliente'
         LIMIT 1`,
        [saleCustomerId],
      );
      if (!customerRows.length) {
        await revertirTransaccionEmpleado(connection);
        return res.status(404).json({ ok: false, message: "No se encontró el cliente seleccionado." });
      }
      customerPhone = customerRows[0].telefono;
    }

    const saleLines = [];
    for (const [productId, { quantity, backorder }] of [...items].sort(
      ([leftId], [rightId]) => leftId - rightId,
    )) {
      const [productRows] = await connection.query(
        `SELECT nombre, precio
         FROM producto
         WHERE id_producto = ? AND estado = 'ACTIVO'
         FOR UPDATE`,
        [productId],
      );
      if (!productRows.length) {
        await revertirTransaccionEmpleado(connection);
        return res.status(404).json({
          ok: false,
          message: "Uno de los productos ya no está disponible.",
        });
      }
      const product = productRows[0];
      const [inventoryRows] = await connection.query(
        `SELECT i.id_sucursal AS branchId, i.stock
         FROM inventario i
         INNER JOIN sucursal s
           ON s.id_sucursal = i.id_sucursal
          AND s.estado = 'ACTIVO'
         WHERE i.id_producto = ? AND i.estado = 'ACTIVO'
         ORDER BY i.id_sucursal
         FOR UPDATE`,
        [productId],
      );
      const totalStock = inventoryRows.reduce(
        (sum, inventory) => sum + Number(inventory.stock),
        0,
      );
      const fromStock = Math.min(Math.max(totalStock, 0), quantity);
      if (fromStock < quantity && !backorder) {
        await revertirTransaccionEmpleado(connection);
        return res.status(409).json({
          ok: false,
          code: "STOCK_INSUFICIENTE",
          productId,
          availableStock: fromStock,
          message:
            `Solo hay ${fromStock} unidad(es) de ${product.nombre} en stock. ` +
            "Agrégalo por encargo si el cliente acepta esperar al proveedor.",
        });
      }
      const prioritizedInventoryRows = [...inventoryRows].sort((left, right) => {
        const leftIsBranch = Number(left.branchId) === Number(branch.id_sucursal);
        const rightIsBranch = Number(right.branchId) === Number(branch.id_sucursal);
        return Number(rightIsBranch) - Number(leftIsBranch) ||
          Number(left.branchId) - Number(right.branchId);
      });
      const unitPrice = Number(product.precio);
      saleLines.push({
        productId,
        quantity,
        fromStock,
        unitPrice,
        subtotal: Number((unitPrice * quantity).toFixed(2)),
        inventoryRows: prioritizedInventoryRows,
      });
    }

    const total = Number(
      saleLines.reduce((sum, line) => sum + line.subtotal, 0).toFixed(2),
    );
    const [saleResult] = await connection.query(
      `INSERT INTO venta
         (id_usuario, id_empleado, id_sucursal, metodo_pago, telefono,
          tipo_venta, notas, estado)
       VALUES (?, ?, ?, ?, ?, 'SUCURSAL', 'Venta desde POS de empleado', 'PAGADA')`,
      [
        saleCustomerId,
        req.userId,
        branch.id_sucursal,
        paymentMethod,
        customerPhone,
      ],
    );

    for (const line of saleLines) {
      await insertSaleUnits(
        connection,
        saleResult.insertId,
        line,
        "Venta desde POS de empleado",
      );
      let remainingQuantity = line.fromStock;
      for (const inventory of line.inventoryRows) {
        if (remainingQuantity === 0) break;
        const quantityToDeduct = Math.min(
          Number(inventory.stock),
          remainingQuantity,
        );
        if (quantityToDeduct <= 0) continue;

        const [inventoryResult] = await connection.query(
          `UPDATE inventario
           SET stock = stock - ?
           WHERE id_producto = ? AND id_sucursal = ?
             AND estado = 'ACTIVO' AND stock >= ?`,
          [
            quantityToDeduct,
            line.productId,
            inventory.branchId,
            quantityToDeduct,
          ],
        );
        if (!inventoryResult.affectedRows) {
          throw new Error("No se pudo descontar el stock global del producto.");
        }
        remainingQuantity -= quantityToDeduct;
      }

      if (remainingQuantity > 0) {
        throw new Error("El stock global cambió durante el registro de la venta.");
      }
    }

    await connection.commit();
    const backorderUnits = saleLines.reduce(
      (sum, line) => sum + (line.quantity - line.fromStock),
      0,
    );
    // Las unidades que salieron del stock pueden entregarse en el mismo momento.
    // La venta ya quedó guardada: si esta consulta falla, se entregan desde el tablero.
    let readyUnits = [];
    try {
      [readyUnits] = await pool.query(
        `SELECT
           un.id_unidad AS id,
           p.nombre AS product,
           p.requiere_serial = 1 AS requiresSerial
         FROM unidad_producto un
         INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
         INNER JOIN producto p ON p.id_producto = un.id_producto
         WHERE dv.id_venta = ? AND un.estado = 'RECIBIDO'
         ORDER BY un.id_unidad`,
        [saleResult.insertId],
      );
    } catch (error) {
      console.error("No se pudieron consultar las unidades listas:", error.message);
    }
    return res.status(201).json({
      ok: true,
      message: "Venta registrada.",
      sale: {
        id: saleResult.insertId,
        total,
        paymentMethod: req.body.paymentMethod,
        backorderUnits,
        readyUnits: readyUnits.map((unit) => ({
          ...unit,
          requiresSerial: Boolean(unit.requiresSerial),
        })),
      },
    });
  } catch (error) {
    if (connection) await revertirTransaccionEmpleado(connection);
    console.error("Error registrando venta desde POS:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo completar la venta." });
  } finally {
    connection?.release();
  }
});

// ---------- PEDIDOS A PROVEEDOR ----------

// Unidades vendidas por encargo que aún no tienen una compra al proveedor: las que
// siguen PENDIENTE y las que la tienda marcó como pedidas sin registrar la compra.
const UNIT_WITHOUT_PURCHASE_CONDITION = `(
  un.estado = 'PENDIENTE'
  OR (un.estado = 'PEDIDO' AND un.id_detalle_compra IS NULL)
)`;

const SUPPLIER_PAYMENT_METHODS = new Set(["EFECTIVO", "TARJETA", "TRANSFERENCIA"]);

app.get("/api/admin/supplier-orders", requireAdmin, async (req, res) => {
  try {
    await ensureAutomaticWarrantyCoverage();
    const [[suppliers], [pendingUnits], [orders], [orderLines]] = await Promise.all([
      pool.query(
        `SELECT
           u.id_usuario AS id,
           TRIM(CONCAT(u.nombre, ' ', u.apellido)) AS name,
           CONCAT(u.tipo_doc, ' ', u.num_doc) AS document
         FROM usuario u
         INNER JOIN rol r ON r.id_rol = u.id_rol
         WHERE r.nombre_rol = 'Proveedor' AND u.estado = 'ACTIVO'
         ORDER BY u.nombre, u.apellido`,
      ),
      pool.query(
        `SELECT
           un.id_unidad AS id,
           un.estado AS status,
           un.id_producto AS productId,
           p.nombre AS product,
           CONCAT('PRD-', p.id_producto) AS sku,
           CONCAT('VTA-', v.id_venta) AS ticket,
           CONCAT(cl.nombre, ' ', cl.apellido) AS client,
           DATE_FORMAT(v.fecha, '%Y-%m-%d') AS soldAt
         FROM unidad_producto un
         INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
         INNER JOIN venta v ON v.id_venta = dv.id_venta
         INNER JOIN producto p ON p.id_producto = un.id_producto
         INNER JOIN usuario cl ON cl.id_usuario = v.id_usuario
         WHERE v.estado = 'PAGADA' AND ${UNIT_WITHOUT_PURCHASE_CONDITION}
         ORDER BY p.nombre, v.fecha, un.id_unidad`,
      ),
      pool.query(
        `SELECT
           c.id_compra AS id,
           CONCAT('OC-', c.id_compra) AS reference,
           DATE_FORMAT(c.fecha, '%Y-%m-%d %H:%i') AS createdAt,
           TRIM(CONCAT(pr.nombre, ' ', pr.apellido)) AS supplier,
           c.metodo_pago AS paymentMethod,
           c.notas AS notes,
           c.estado AS status,
           COALESCE(SUM(dc.subtotal), 0) AS total
         FROM compra c
         INNER JOIN usuario pr ON pr.id_usuario = c.id_proveedor
         LEFT JOIN detalle_compra dc ON dc.id_compra = c.id_compra
         GROUP BY c.id_compra, c.fecha, pr.nombre, pr.apellido,
                  c.metodo_pago, c.notas, c.estado
         ORDER BY c.fecha DESC, c.id_compra DESC
         LIMIT 100`,
      ),
      pool.query(
        `SELECT
           dc.id_compra AS orderId,
           p.nombre AS product,
           dc.cantidad AS quantity,
           dc.precio_unitario AS unitCost,
           COUNT(un.id_unidad) AS linkedUnits,
           SUM(un.estado IN ('RECIBIDO', 'ENTREGADO')) AS receivedUnits,
           SUM(un.estado = 'ENTREGADO') AS deliveredUnits
         FROM detalle_compra dc
         INNER JOIN producto p ON p.id_producto = dc.id_producto
         LEFT JOIN unidad_producto un ON un.id_detalle_compra = dc.id_detalle_compra
         WHERE dc.id_compra IN (
           SELECT id_compra FROM (
             SELECT id_compra FROM compra ORDER BY fecha DESC, id_compra DESC LIMIT 100
           ) recientes
         )
         GROUP BY dc.id_detalle_compra, dc.id_compra, p.nombre, dc.cantidad, dc.precio_unitario
         ORDER BY dc.id_detalle_compra`,
      ),
    ]);

    const linesByOrder = new Map();
    for (const line of orderLines) {
      const lines = linesByOrder.get(line.orderId) || [];
      lines.push({
        product: line.product,
        quantity: Number(line.quantity),
        unitCost: Number(line.unitCost),
        linkedUnits: Number(line.linkedUnits),
        receivedUnits: Number(line.receivedUnits || 0),
        deliveredUnits: Number(line.deliveredUnits || 0),
      });
      linesByOrder.set(line.orderId, lines);
    }

    return res.json({
      ok: true,
      suppliers,
      pendingUnits,
      orders: orders.map((order) => ({
        ...order,
        total: Number(order.total),
        lines: linesByOrder.get(order.id) || [],
      })),
    });
  } catch (error) {
    console.error("Error cargando pedidos a proveedor:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar los pedidos a proveedor.",
    });
  }
});

// Un proveedor se guarda como usuario con rol Proveedor, pero no necesita entrar a la
// página: se le asigna una contraseña aleatoria que nadie conoce. La razón social se
// reparte entre nombre y apellido (30 caracteres cada uno) sin cortar palabras.
function dividirRazonSocial(razonSocial) {
  if (razonSocial.length <= 30) return [razonSocial, ""];
  const corte = razonSocial.lastIndexOf(" ", 30);
  if (corte < 1) return null;
  const nombre = razonSocial.slice(0, corte).trim();
  const apellido = razonSocial.slice(corte + 1).trim();
  return apellido.length <= 30 ? [nombre, apellido] : null;
}

app.post("/api/admin/proveedores", requireAdmin, async (req, res) => {
  const razonSocial = String(req.body?.name || "").normalize("NFC").trim().replace(/\s+/g, " ");
  const tipoDocumento = String(req.body?.documentType || "").trim().toUpperCase();
  const numeroDocumento = String(req.body?.documentNumber || "").replace(/[\s.]/g, "").trim();
  const telefono = String(req.body?.phone || "").trim();
  const correo = String(req.body?.email || "").trim().toLowerCase();
  const departamento = String(req.body?.department || "").trim();
  const ciudad = String(req.body?.city || "").trim();
  const direccion = String(req.body?.address || "").normalize("NFC").trim();
  const errors = {};

  const partesNombre = dividirRazonSocial(razonSocial);
  if (razonSocial.length < 3 || razonSocial.length > 60 || !partesNombre) {
    errors.name = "Ingresa el nombre o razón social (3 a 60 caracteres).";
  } else if (!/^[\p{L}\p{N}][\p{L}\p{N}\s.,&'()-]*$/u.test(razonSocial)) {
    errors.name = "La razón social solo puede tener letras, números y . , & ' ( ) -";
  }
  if (!["NIT", "CC", "CE"].includes(tipoDocumento)) {
    errors.documentType = "Selecciona NIT, cédula o cédula de extranjería.";
  }
  // El NIT puede llevar dígito de verificación: 900123456-7.
  const documentoValido = tipoDocumento === "NIT"
    ? /^\d{6,15}(-\d)?$/.test(numeroDocumento)
    : /^\d{6,20}$/.test(numeroDocumento);
  if (!documentoValido) {
    errors.documentNumber = tipoDocumento === "NIT"
      ? "Ingresa el NIT con solo números, por ejemplo 900123456 o 900123456-7."
      : "El documento debe tener entre 6 y 20 números.";
  }
  if (!/^[+\d()\s-]{7,20}$/.test(telefono) || telefono.replace(/\D/g, "").length < 7) {
    errors.phone = "Ingresa un teléfono válido con al menos 7 dígitos.";
  }
  if (correo.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
    errors.email = "Ingresa un correo electrónico válido.";
  }
  if (!departamento || departamento.length > 30) {
    errors.department = "Selecciona el departamento del proveedor.";
  }
  if (ciudad.length > 30) {
    errors.city = "La ciudad puede tener máximo 30 caracteres.";
  }
  if (direccion && (direccion.length < 5 || direccion.length > 40)) {
    errors.address = "La dirección debe tener entre 5 y 40 caracteres.";
  }
  if (Object.keys(errors).length) {
    return res.status(400).json({
      ok: false,
      message: Object.values(errors)[0],
      errors,
    });
  }

  try {
    const [roleRows] = await pool.query(
      "SELECT id_rol FROM rol WHERE nombre_rol = 'Proveedor' AND estado = 'ACTIVO' LIMIT 1",
    );
    if (!roleRows.length) {
      return res.status(500).json({ ok: false, message: "No se encontró el rol de proveedor activo." });
    }

    const [existentes] = await pool.query(
      `SELECT u.num_doc, u.correo, r.nombre_rol
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.num_doc = ? OR u.correo = ?
       LIMIT 1`,
      [numeroDocumento, correo],
    );
    if (existentes.length) {
      const existente = existentes[0];
      const campo = existente.num_doc === numeroDocumento ? "documentNumber" : "email";
      const dato = campo === "documentNumber" ? "este documento" : "este correo";
      const message = existente.nombre_rol === "Proveedor"
        ? `Ya hay un proveedor registrado con ${dato}.`
        : `Ya hay un usuario (${existente.nombre_rol.toLowerCase()}) registrado con ${dato}.`;
      return res.status(409).json({ ok: false, message, errors: { [campo]: message } });
    }

    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);
    const [nombre, apellido] = partesNombre;
    const [result] = await pool.query(
      `INSERT INTO usuario
         (id_rol, nombre, apellido, tipo_doc, num_doc, telefono, departamento,
          ciudad, direccion, correo, contrasena_hash, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        roleRows[0].id_rol,
        nombre,
        apellido,
        tipoDocumento,
        numeroDocumento,
        telefono,
        departamento,
        ciudad || null,
        direccion || null,
        correo,
        passwordHash,
      ],
    );
    return res.status(201).json({
      ok: true,
      message: `Proveedor ${razonSocial} registrado.`,
      supplier: {
        id: result.insertId,
        name: razonSocial,
        document: `${tipoDocumento} ${numeroDocumento}`,
      },
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        message: "Ya hay un usuario registrado con ese documento o correo.",
      });
    }
    console.error("Error registrando proveedor:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo registrar el proveedor." });
  }
});

// Registra la compra al proveedor de las unidades vendidas por encargo. Cada línea
// agrupa las unidades de un producto: genera un detalle_compra y esas unidades pasan a
// PEDIDO enlazadas a él, para saber qué compra trajo cada serial.
// La pantalla no maneja sucursales: compra.id_sucursal se toma de la venta de cada
// unidad, y si las unidades vienen de ventas de distintas sedes se crea una compra por sede.
app.post("/api/admin/supplier-orders", requireAdmin, async (req, res) => {
  const supplierId = Number(req.body?.supplierId);
  const paymentMethod = String(req.body?.paymentMethod || "").toUpperCase();
  const notes = String(req.body?.notes || "").normalize("NFC").trim();
  const requestedLines = Array.isArray(req.body?.lines) ? req.body.lines : [];

  const errors = {};
  if (!Number.isSafeInteger(supplierId) || supplierId < 1) {
    errors.supplierId = "Selecciona un proveedor.";
  }
  if (!SUPPLIER_PAYMENT_METHODS.has(paymentMethod)) {
    errors.paymentMethod = "Selecciona un método de pago válido.";
  }
  if (notes.length > 200) {
    errors.notes = "Las notas pueden tener máximo 200 caracteres.";
  }

  const lines = [];
  const seenUnitIds = new Set();
  const seenProducts = new Set();
  if (!requestedLines.length || requestedLines.length > 50) {
    errors.lines = "Selecciona entre 1 y 50 productos para pedir.";
  }
  for (const rawLine of requestedLines.slice(0, 50)) {
    const productId = Number(rawLine?.productId);
    const unitCost = Number(rawLine?.unitCost);
    const unitIds = Array.isArray(rawLine?.unitIds) ? rawLine.unitIds.map(Number) : [];
    if (!Number.isSafeInteger(productId) || productId < 1 || seenProducts.has(productId)) {
      errors.lines = "Hay un producto repetido o inválido en el pedido.";
      break;
    }
    if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > 99999999) {
      errors.lines = "Ingresa un costo unitario válido para cada producto.";
      break;
    }
    if (
      !unitIds.length ||
      unitIds.length > 99 ||
      unitIds.some((id) => !Number.isSafeInteger(id) || id < 1 || seenUnitIds.has(id))
    ) {
      errors.lines = "Cada producto debe incluir entre 1 y 99 unidades vendidas, sin repetir.";
      break;
    }
    seenProducts.add(productId);
    unitIds.forEach((id) => seenUnitIds.add(id));
    lines.push({ productId, unitCost: Number(unitCost.toFixed(2)), unitIds });
  }

  if (Object.keys(errors).length) {
    return res.status(400).json({
      ok: false,
      message: Object.values(errors)[0],
      errors,
    });
  }

  let connection;
  try {
    await ensureAutomaticWarrantyCoverage();
    connection = await pool.getConnection();

    const [supplierRows] = await connection.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND r.nombre_rol = 'Proveedor' AND u.estado = 'ACTIVO'`,
      [supplierId],
    );
    if (!supplierRows.length) {
      return res.status(400).json({
        ok: false,
        message: "El proveedor seleccionado no existe o está inactivo.",
        errors: { supplierId: "Selecciona un proveedor activo." },
      });
    }
    await connection.beginTransaction();
    const allUnitIds = [...seenUnitIds];
    const [unitRows] = await connection.query(
      `SELECT
         un.id_unidad AS id,
         un.id_producto AS productId,
         v.id_sucursal AS branchId
       FROM unidad_producto un
       INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       WHERE un.id_unidad IN (?)
         AND v.estado = 'PAGADA'
         AND ${UNIT_WITHOUT_PURCHASE_CONDITION}
       FOR UPDATE`,
      [allUnitIds],
    );
    const unitById = new Map(unitRows.map((row) => [Number(row.id), row]));
    const invalidLine = lines.find((line) =>
      line.unitIds.some((id) => Number(unitById.get(id)?.productId) !== line.productId),
    );
    if (unitRows.length !== allUnitIds.length || invalidLine) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        code: "UNIDADES_CAMBIARON",
        message:
          "Algunas unidades ya se pidieron o se anularon. Actualiza la lista e inténtalo de nuevo.",
      });
    }

    // Agrupa por sede: con una sola sede activa queda una única compra.
    const linesByBranch = new Map();
    for (const line of lines) {
      for (const unitId of line.unitIds) {
        const branchId = Number(unitById.get(unitId).branchId);
        const branchLines = linesByBranch.get(branchId) || new Map();
        const branchLine = branchLines.get(line.productId) || {
          productId: line.productId,
          unitCost: line.unitCost,
          unitIds: [],
        };
        branchLine.unitIds.push(unitId);
        branchLines.set(line.productId, branchLine);
        linesByBranch.set(branchId, branchLines);
      }
    }

    let total = 0;
    const references = [];
    for (const [branchId, branchLines] of linesByBranch) {
      const [purchaseResult] = await connection.query(
        `INSERT INTO compra (id_admin, id_proveedor, id_sucursal, metodo_pago, notas, estado)
         VALUES (?, ?, ?, ?, ?, 'PAGADA')`,
        [req.userId, supplierId, branchId, paymentMethod, notes || null],
      );
      references.push(`OC-${purchaseResult.insertId}`);

      for (const line of branchLines.values()) {
        const quantity = line.unitIds.length;
        const subtotal = Number((line.unitCost * quantity).toFixed(2));
        total += subtotal;
        const [detailResult] = await connection.query(
          `INSERT INTO detalle_compra (id_compra, id_producto, cantidad, precio_unitario, subtotal)
           VALUES (?, ?, ?, ?, ?)`,
          [purchaseResult.insertId, line.productId, quantity, line.unitCost, subtotal],
        );
        await connection.query(
          `UPDATE unidad_producto
           SET estado = 'PEDIDO',
               fecha_pedido = COALESCE(fecha_pedido, NOW()),
               id_detalle_compra = ?
           WHERE id_unidad IN (?)`,
          [detailResult.insertId, line.unitIds],
        );
      }
    }

    await connection.commit();
    return res.status(201).json({
      ok: true,
      message: `Pedido ${references.join(", ")} registrado con ${allUnitIds.length} unidad(es).`,
      order: {
        references,
        total: Number(total.toFixed(2)),
        units: allUnitIds.length,
      },
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo pedido a proveedor:", rollbackError.message);
      }
    }
    console.error("Error registrando pedido a proveedor:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo registrar el pedido al proveedor.",
    });
  } finally {
    connection?.release();
  }
});

// ---------- PRODUCTOS ----------

const productImageTypes = new Map([
  ["image/jpeg", { extension: "jpg", signature: (buffer) => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff }],
  ["image/png", { extension: "png", signature: (buffer) => buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }],
  ["image/webp", { extension: "webp", signature: (buffer) => buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP" }],
  ["image/gif", { extension: "gif", signature: (buffer) => buffer.length >= 6 && ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6)) }],
]);
const parseProductImage = express.raw({
  type: Array.from(productImageTypes.keys()),
  limit: "5mb",
});
const productImageDirectory = path.join(__dirname, "..", "Frontend", "Assets", "uploads");

app.post(
  "/api/admin/product-images",
  requireAdmin,
  (req, res, next) => {
    parseProductImage(req, res, (error) => {
      if (!error) return next();
      if (error.status === 413) {
        return res.status(413).json({ ok: false, message: "La imagen no puede superar 5 MB." });
      }
      return next(error);
    });
  },
  async (req, res) => {
    const mimeType = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const imageType = productImageTypes.get(mimeType);
    const imageBuffer = req.body;
    if (!imageType || !Buffer.isBuffer(imageBuffer) || !imageBuffer.length) {
      return res.status(400).json({ ok: false, message: "Selecciona un archivo de imagen válido." });
    }
    if (!imageType.signature(imageBuffer)) {
      return res.status(415).json({ ok: false, message: "El contenido del archivo no coincide con su formato de imagen." });
    }

    const fileName = `${crypto.randomBytes(16).toString("hex")}.${imageType.extension}`;
    try {
      await fs.mkdir(productImageDirectory, { recursive: true });
      await fs.writeFile(path.join(productImageDirectory, fileName), imageBuffer, { flag: "wx" });
      return res.status(201).json({
        ok: true,
        imageUrl: `../Assets/uploads/${fileName}`,
        message: "Imagen subida correctamente.",
      });
    } catch (error) {
      console.error("Error al guardar la imagen del producto:", error.message);
      return res.status(500).json({ ok: false, message: "No se pudo guardar la imagen." });
    }
  },
);

// Crear producto
app.post("/api/admin/productos", requireAdmin, async (req, res) => {
  try {
    await ensureProductUnitSchema();
    const {
      name,
      category,
      publisher,
      price,
      stock,
      imageUrl,
      imageUrl2,
      imageUrl3,
      imageUrl4,
      color,
      description,
    } = req.body;
    const branch = await obtenerSucursalPrincipal();
    if (!branch) {
      return res.status(400).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    const nameValue = String(name || "").trim();
    const categoryValue = String(category || "").trim();
    const publisherValue = String(publisher || "").trim();
    const priceValue = Number(price);
    const stockValue = Number(stock);
    const imageValue = String(imageUrl || "").trim();
    const colorValue = String(color || "").trim();
    const descriptionValue = String(description || "").trim();
    const errors = {};
    if (nameValue.length < 3 || nameValue.length > 100) {
      errors.name = "El nombre debe tener entre 3 y 100 caracteres.";
    }
    if (!categoryValue || categoryValue.length > 40) {
      errors.category = "Selecciona una categoría de máximo 40 caracteres.";
    }
    if (!publisherValue || publisherValue.length > 20) {
      errors.publisher = "Selecciona una marca de máximo 20 caracteres.";
    }
    if (!Number.isFinite(priceValue) || priceValue <= 0 || priceValue > 99999999.999999) {
      errors.price = "Ingresa un precio mayor a 0 y dentro del límite permitido.";
    }
    if (!Number.isSafeInteger(stockValue) || stockValue < 0 || stockValue > 2147483647) {
      errors.stock = "Ingresa una cantidad entera entre 0 y 2.147.483.647.";
    }
    if (!imageValue || imageValue.length > 255) {
      errors.imageUrl = "La imagen principal es obligatoria y no puede superar 255 caracteres.";
    }
    if (colorValue.length > 15) {
      errors.color = "El color no puede superar 15 caracteres.";
    }
    for (const field of ["imageUrl2", "imageUrl3", "imageUrl4"]) {
      if (String(req.body?.[field] || "").trim().length > 255) {
        errors[field] = "La ruta o URL no puede superar 255 caracteres.";
      }
    }
    if (!descriptionValue || descriptionValue.length > 100) {
      errors.description = "La descripción es obligatoria y debe tener máximo 100 caracteres.";
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({
        ok: false,
        message: "Revisa los campos obligatorios del producto.",
        errors,
      });
    }

    const publisherName = publisherValue;
    const categoryName = categoryValue;
    const [marcaRows] = await pool.query(
      `SELECT id_marca, estado FROM marca
       WHERE LOWER(TRIM(nombre_marca)) = LOWER(?)
       ORDER BY (estado = 'ACTIVO') DESC LIMIT 1`,
      [publisherName],
    );
    const [catRows] = await pool.query(
      `SELECT id_categoria, estado FROM categoria
       WHERE LOWER(TRIM(nombre_cat)) = LOWER(?)
       ORDER BY (estado = 'ACTIVO') DESC LIMIT 1`,
      [categoryName],
    );
    if (marcaRows.length && marcaRows[0].estado !== "ACTIVO") {
      return res.status(409).json({
        ok: false,
        message: "La marca seleccionada está suspendida. Reactívala antes de crear productos con ella.",
      });
    }
    if (catRows.length && catRows[0].estado !== "ACTIVO") {
      return res.status(409).json({
        ok: false,
        message: "La categoría seleccionada está suspendida. Reactívala antes de crear productos con ella.",
      });
    }

    let marcaId;
    if (marcaRows.length > 0) {
      marcaId = marcaRows[0].id_marca;
    } else {
      const [insertMarca] = await pool.query(
        "INSERT INTO marca (nombre_marca, descripcion_marca, estado) VALUES (?, ?, 'ACTIVO')",
        [publisherName.substring(0, 20), `Marca ${publisherName}`],
      );
      marcaId = insertMarca.insertId;
    }

    let catId;
    if (catRows.length > 0) {
      catId = catRows[0].id_categoria;
    } else {
      const [insertCat] = await pool.query(
        "INSERT INTO categoria (nombre_cat, descripcion_cat, estado) VALUES (?, ?, 'ACTIVO')",
        [categoryName.substring(0, 40), `Categoría ${categoryName}`],
      );
      catId = insertCat.insertId;
    }

    const [insertProduct] = await pool.query(
      `INSERT INTO producto
         (id_marca, id_categoria, nombre, imagen_prin, imagen_2, imagen_3, imagen_4, color, descripcion, precio, requiere_serial, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        marcaId,
        catId,
        nameValue.substring(0, 100),
        imageValue.substring(0, 255),
        String(imageUrl2 || "").trim().substring(0, 255) || null,
        String(imageUrl3 || "").trim().substring(0, 255) || null,
        String(imageUrl4 || "").trim().substring(0, 255) || null,
        colorValue || null,
        descriptionValue.substring(0, 100),
        priceValue,
        req.body?.requiresSerial === false ? 0 : 1,
      ],
    );

    const productId = insertProduct.insertId;

    // Agregar el stock inicial a la sucursal seleccionada.
    const stockVal = stockValue;
    if (stockVal > 0) {
      await pool.query(
        `INSERT INTO inventario (id_sucursal, id_producto, stock, estado)
         VALUES (?, ?, ?, 'ACTIVO')
         ON DUPLICATE KEY UPDATE stock = stock + VALUES(stock)`,
        [branch.id_sucursal, productId, stockVal],
      );
    }

    return res.status(201).json({
      ok: true,
      message: "Producto creado exitosamente.",
      productId,
    });
  } catch (error) {
    console.error("Error al crear producto:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo crear el producto." });
  }
});

// Actualizar producto
app.put("/api/admin/productos/:id", requireAdmin, async (req, res) => {
  try {
    await ensureProductUnitSchema();
    const productId = Number(req.params.id);
    const {
      name,
      category,
      publisher,
      price,
      stock,
      imageUrl,
      imageUrl2,
      imageUrl3,
      imageUrl4,
      color,
      description,
    } = req.body;
    const branch = await obtenerSucursalPrincipal();
    if (!branch) {
      return res.status(400).json({
        ok: false,
        message: MENSAJE_SIN_TIENDA_ACTIVA,
      });
    }

    if (!Number.isSafeInteger(productId) || productId < 1) {
      return res.status(400).json({ ok: false, message: "Producto inválido." });
    }
    const nameValue = String(name || "").trim();
    const categoryValue = String(category || "").trim();
    const publisherValue = String(publisher || "").trim();
    const priceValue = Number(price);
    const stockValue = Number(stock);
    const imageValue = String(imageUrl || "").trim();
    const colorValue = String(color || "").trim();
    const descriptionValue = String(description || "").trim();
    const errors = {};
    if (nameValue.length < 3 || nameValue.length > 100) {
      errors.name = "El nombre debe tener entre 3 y 100 caracteres.";
    }
    if (!categoryValue || categoryValue.length > 40) {
      errors.category = "Selecciona una categoría de máximo 40 caracteres.";
    }
    if (!publisherValue || publisherValue.length > 20) {
      errors.publisher = "Selecciona una marca de máximo 20 caracteres.";
    }
    if (!Number.isFinite(priceValue) || priceValue <= 0 || priceValue > 99999999.999999) {
      errors.price = "Ingresa un precio mayor a 0 y dentro del límite permitido.";
    }
    if (!Number.isSafeInteger(stockValue) || stockValue < 0 || stockValue > 2147483647) {
      errors.stock = "Ingresa una cantidad entera entre 0 y 2.147.483.647.";
    }
    if (!imageValue || imageValue.length > 255) {
      errors.imageUrl = "La imagen principal es obligatoria y no puede superar 255 caracteres.";
    }
    if (colorValue.length > 15) {
      errors.color = "El color no puede superar 15 caracteres.";
    }
    for (const field of ["imageUrl2", "imageUrl3", "imageUrl4"]) {
      if (String(req.body?.[field] || "").trim().length > 255) {
        errors[field] = "La ruta o URL no puede superar 255 caracteres.";
      }
    }
    if (!descriptionValue || descriptionValue.length > 100) {
      errors.description = "La descripción es obligatoria y debe tener máximo 100 caracteres.";
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({
        ok: false,
        message: "Revisa los campos obligatorios del producto.",
        errors,
      });
    }

    const [existingProductRows] = await pool.query(
      "SELECT id_producto FROM producto WHERE id_producto = ? AND estado = 'ACTIVO'",
      [productId],
    );
    if (!existingProductRows.length) {
      return res.status(404).json({ ok: false, message: "Producto no encontrado." });
    }

    let catId = null;
    if (category && String(category).trim().length > 0) {
      const categoryName = String(category).trim();
      const [catRows] = await pool.query(
        `SELECT id_categoria FROM categoria
         WHERE LOWER(TRIM(nombre_cat)) = LOWER(?)
         ORDER BY (estado = 'ACTIVO') DESC LIMIT 1`,
        [categoryName],
      );
      if (catRows.length > 0) {
        catId = catRows[0].id_categoria;
      } else {
        const [insertCat] = await pool.query(
          "INSERT INTO categoria (nombre_cat, descripcion_cat, estado) VALUES (?, ?, 'ACTIVO')",
          [categoryName.substring(0, 40), `Categoría ${categoryName}`],
        );
        catId = insertCat.insertId;
      }
    }

    let brandId = null;
    if (publisher && String(publisher).trim().length > 0) {
      const publisherName = String(publisher).trim();
      const [brandRows] = await pool.query(
        `SELECT id_marca FROM marca
         WHERE LOWER(TRIM(nombre_marca)) = LOWER(?)
         ORDER BY (estado = 'ACTIVO') DESC LIMIT 1`,
        [publisherName],
      );
      if (brandRows.length > 0) {
        brandId = brandRows[0].id_marca;
      } else {
        const [insertBrand] = await pool.query(
          "INSERT INTO marca (nombre_marca, descripcion_marca, estado) VALUES (?, ?, 'ACTIVO')",
          [publisherName.substring(0, 20), `Marca ${publisherName}`],
        );
        brandId = insertBrand.insertId;
      }
    }

    const updates = ["nombre = ?", "precio = ?", "descripcion = ?"];
    const updateValues = [
      nameValue.substring(0, 100),
      priceValue,
      descriptionValue.substring(0, 100),
    ];
    if (typeof req.body?.requiresSerial === "boolean") {
      updates.push("requiere_serial = ?");
      updateValues.push(req.body.requiresSerial ? 1 : 0);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, "color")) {
      updates.push("color = ?");
      updateValues.push(colorValue || null);
    }
    const imageFields = [
      ["imageUrl", "imagen_prin"],
      ["imageUrl2", "imagen_2"],
      ["imageUrl3", "imagen_3"],
      ["imageUrl4", "imagen_4"],
    ];
    imageFields.forEach(([bodyField, column]) => {
      if (!Object.prototype.hasOwnProperty.call(req.body, bodyField)) return;
      const imagePath = String(req.body[bodyField] || "").trim();
      if (column === "imagen_prin" && !imagePath) return;
      updates.push(`${column} = ?`);
      updateValues.push(imagePath || null);
    });
    if (catId) {
      updates.push("id_categoria = ?");
      updateValues.push(catId);
    }
    if (brandId) {
      updates.push("id_marca = ?");
      updateValues.push(brandId);
    }
    updateValues.push(productId);
    await pool.query(
      `UPDATE producto
       SET ${updates.join(", ")}
       WHERE id_producto = ? AND estado = 'ACTIVO'`,
      updateValues,
    );

    // Actualizar el stock de la sucursal seleccionada.
    const stockVal = stockValue;
    await pool.query(
      `INSERT INTO inventario (id_sucursal, id_producto, stock, estado)
       VALUES (?, ?, ?, 'ACTIVO')
       ON DUPLICATE KEY UPDATE stock = ?, estado = 'ACTIVO'`,
      [branch.id_sucursal, productId, stockVal, stockVal],
    );

    return res.json({ ok: true, message: "Producto actualizado." });
  } catch (error) {
    console.error("Error al actualizar producto:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar el producto." });
  }
});

app.patch("/api/admin/productos/:id/estado", requireAdmin, async (req, res) => {
  const productId = Number(req.params.id);
  const status = String(req.body?.status || "");
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    return res.status(400).json({ ok: false, message: "ID de producto inválido." });
  }
  if (!["ACTIVO", "INACTIVO"].includes(status)) {
    return res.status(400).json({ ok: false, message: "Estado de producto inválido." });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [productRows] = await connection.query(
      "SELECT id_producto FROM producto WHERE id_producto = ? FOR UPDATE",
      [productId],
    );
    if (!productRows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: "Producto no encontrado." });
    }

    await connection.query(
      "UPDATE producto SET estado = ? WHERE id_producto = ?",
      [status, productId],
    );
    await connection.query(
      "UPDATE inventario SET estado = ? WHERE id_producto = ?",
      [status, productId],
    );
    await connection.commit();
    return res.json({
      ok: true,
      message: status === "INACTIVO" ? "Producto suspendido." : "Producto reactivado.",
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo suspensión de producto:", rollbackError.message);
      }
    }
    console.error("Error cambiando estado del producto:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo cambiar el estado del producto.",
    });
  } finally {
    connection?.release();
  }
});

// Eliminar producto (soft delete)
app.delete("/api/admin/productos/:id", requireAdmin, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    await pool.query(
      "UPDATE producto SET estado = 'INACTIVO' WHERE id_producto = ?",
      [productId],
    );
    await pool.query(
      "UPDATE inventario SET estado = 'INACTIVO' WHERE id_producto = ?",
      [productId],
    );
    return res.json({ ok: true, message: "Producto eliminado." });
  } catch (error) {
    console.error("Error al eliminar producto:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo eliminar el producto." });
  }
});

// ---------- CLIENTES ----------

// Registro de usuarios (público)
app.post("/api/usuarios", async (req, res) => {
  try {
    const nombre = String(req.body?.nombre || "").trim();
    const apellido = String(req.body?.apellido || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const telefono = String(req.body?.telefono || "").trim();
    const telefonoSecundario = String(req.body?.telefono_secundario || "").trim();
    const direccion = String(req.body?.direccion || "").trim();
    const codigoPostal = String(req.body?.codigoPostal || "").trim();
    const departamento = String(req.body?.departamento || "").trim();
    const ciudad = String(req.body?.ciudad || "").trim();
    const nacimiento = String(req.body?.nacimiento || "").trim();
    const tipoDocumento = String(req.body?.tipoDocumento || "CC").trim().toUpperCase();
    const numeroDocumento = String(req.body?.numeroDocumento || "").trim();

    if (!nombre || !apellido || !email || !password || !tipoDocumento || !numeroDocumento) {
      return res.status(400).json({ ok: false, message: "Datos obligatorios faltantes." });
    }
    const nombreValido = /^[\p{L}][\p{L}\s'-]*$/u;
    if (
      nombre.length < 2 ||
      nombre.length > 30 ||
      apellido.length < 2 ||
      apellido.length > 30 ||
      !nombreValido.test(nombre) ||
      !nombreValido.test(apellido)
    ) {
      return res.status(400).json({ ok: false, message: "Ingresa un nombre y apellido válidos." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
      return res.status(400).json({ ok: false, message: "Formato de correo inválido." });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ ok: false, message: "La contraseña debe tener entre 8 y 128 caracteres." });
    }
    if (!/^[+\d()\s-]{7,20}$/.test(telefono) || !/\d{7,}/.test(telefono.replace(/\D/g, ""))) {
      return res.status(400).json({ ok: false, message: "Ingresa un teléfono válido." });
    }
    if (telefonoSecundario && (!/^[+\d()\s-]{7,20}$/.test(telefonoSecundario) || !/\d{7,}/.test(telefonoSecundario.replace(/\D/g, "")))) {
      return res.status(400).json({ ok: false, message: "Ingresa un teléfono secundario válido." });
    }
    if (direccion.length < 5 || direccion.length > 40) {
      return res.status(400).json({ ok: false, message: "Ingresa una dirección válida." });
    }
    if (codigoPostal.length > 20) {
      return res.status(400).json({ ok: false, message: "El código postal no puede superar 20 caracteres." });
    }
    if (!departamento || !ciudad || departamento.length > 30 || ciudad.length > 30) {
      return res.status(400).json({ ok: false, message: "Selecciona departamento y municipio." });
    }
    const fechaNacimiento = new Date(`${nacimiento}T00:00:00Z`);
    const fechaValida =
      /^\d{4}-\d{2}-\d{2}$/.test(nacimiento) &&
      !Number.isNaN(fechaNacimiento.getTime()) &&
      fechaNacimiento.toISOString().slice(0, 10) === nacimiento &&
      nacimiento >= "1940-01-01" &&
      nacimiento <= new Date(new Date().setFullYear(new Date().getFullYear() - 10)).toISOString().slice(0, 10);
    if (!fechaValida) {
      return res.status(400).json({ ok: false, message: "Selecciona una fecha de nacimiento válida." });
    }
    const tiposDocumentoValidos = ["CC", "TI", "PAS", "NIT", "CE"];
    if (!tiposDocumentoValidos.includes(tipoDocumento)) {
      return res.status(400).json({ ok: false, message: "Selecciona un tipo de documento válido." });
    }
    const documentoValido = tipoDocumento === "PAS"
      ? /^[A-Za-z0-9-]{5,20}$/.test(numeroDocumento)
      : /^[0-9]{6,20}$/.test(numeroDocumento);
    if (!documentoValido) {
      return res.status(400).json({
        ok: false,
        message: tipoDocumento === "PAS"
          ? "El pasaporte debe tener entre 5 y 20 caracteres alfanuméricos."
          : "El documento seleccionado debe contener entre 6 y 20 números.",
      });
    }
    const [documentoExistente] = await pool.query(
      "SELECT id_usuario FROM usuario WHERE num_doc = ? LIMIT 1",
      [numeroDocumento],
    );
    if (documentoExistente.length) {
      return res.status(409).json({ ok: false, message: "El número de documento ya está registrado." });
    }

    const [roleRows] = await pool.query(
      "SELECT id_rol FROM rol WHERE nombre_rol = 'Cliente' AND estado = 'ACTIVO' LIMIT 1",
    );
    if (!roleRows.length) {
      return res.status(500).json({ ok: false, message: "No se encontró el rol de cliente." });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await ensureCustomerPostalCodeSchema();
    const [result] = await pool.query(
      `INSERT INTO usuario
         (id_rol, nombre, apellido, tipo_doc, num_doc, telefono, telefono_secundario,
          departamento, ciudad, direccion, codigo_postal, fecha_nacimiento,
          correo, contrasena_hash, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        roleRows[0].id_rol,
        nombre,
        apellido,
        tipoDocumento,
        numeroDocumento,
        telefono.substring(0, 20),
        telefonoSecundario.substring(0, 20) || null,
        departamento,
        ciudad,
        direccion,
        codigoPostal || null,
        nacimiento || null,
        email,
        passwordHash,
      ],
    );
    return res.status(201).json({ ok: true, message: "Usuario registrado exitosamente.", userId: result.insertId });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ ok: false, message: "El correo ya está registrado." });
    }
    console.error("Error al registrar usuario:", error.message);
    return res.status(500).json({ ok: false, message: "Error interno al registrar usuario." });
  }
});

app.post("/api/admin/clientes", requireAdmin, async (req, res) => {
  try {
    const nombre = String(req.body?.firstName || "").normalize("NFC").trim().replace(/\s+/g, " ");
    const apellido = String(req.body?.lastName || "").normalize("NFC").trim().replace(/\s+/g, " ");
    const nacimiento = String(req.body?.birthDate || "").trim();
    const tipoDocumento = String(req.body?.documentType || "").trim().toUpperCase();
    const numeroDocumento = String(req.body?.documentNumber || "").trim();
    const correo = String(req.body?.email || "").trim().toLowerCase();
    const confirmarCorreo = String(req.body?.confirmEmail || "").trim().toLowerCase();
    const contrasena = String(req.body?.password || "");
    const confirmarContrasena = String(req.body?.confirmPassword || "");
    const telefono = String(req.body?.phone || "").trim();
    const telefonoSecundario = String(req.body?.secondaryPhone || "").trim();
    const departamento = String(req.body?.department || "").trim();
    const ciudad = String(req.body?.city || "").trim();
    const direccion = String(req.body?.address || "").trim();
    const codigoPostal = String(req.body?.postalCode || "").trim();
    const errors = {};

    const namePattern = /^[\p{L}][\p{L}\s'-]*$/u;
    if (nombre.length < 2 || nombre.length > 30 || !namePattern.test(nombre)) {
      errors.firstName = "Ingresa un nombre válido de 2 a 30 caracteres.";
    }
    if (apellido.length < 2 || apellido.length > 30 || !namePattern.test(apellido)) {
      errors.lastName = "Ingresa un apellido válido de 2 a 30 caracteres.";
    }

    const fechaNacimiento = new Date(`${nacimiento}T00:00:00Z`);
    const fechaLimiteEdad = new Date();
    fechaLimiteEdad.setFullYear(fechaLimiteEdad.getFullYear() - 10);
    const fechaMaxima = [
      fechaLimiteEdad.getFullYear(),
      String(fechaLimiteEdad.getMonth() + 1).padStart(2, "0"),
      String(fechaLimiteEdad.getDate()).padStart(2, "0"),
    ].join("-");
    const fechaNacimientoValida =
      /^\d{4}-\d{2}-\d{2}$/.test(nacimiento) &&
      !Number.isNaN(fechaNacimiento.getTime()) &&
      fechaNacimiento.toISOString().slice(0, 10) === nacimiento &&
      nacimiento >= "1940-01-01" &&
      nacimiento <= fechaMaxima;
    if (!fechaNacimientoValida) {
      errors.birthDate = "Selecciona una fecha válida entre 1940 y la fecha límite permitida (mínimo 10 años).";
    }
    const tiposDocumentoValidos = ["CC", "TI", "CE", "PAS", "NIT"];
    if (!tiposDocumentoValidos.includes(tipoDocumento)) {
      errors.documentType = "Selecciona un tipo de documento válido.";
    }
    const documentoValido = tipoDocumento === "PAS"
      ? /^[A-Za-z0-9-]{5,20}$/.test(numeroDocumento)
      : /^[0-9]{6,20}$/.test(numeroDocumento);
    if (!documentoValido) {
      errors.documentNumber = tipoDocumento === "PAS"
        ? "El pasaporte debe tener entre 5 y 20 caracteres alfanuméricos."
        : "El documento debe contener entre 6 y 20 números.";
    }

    const formatoCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (correo.length > 120 || !formatoCorreo.test(correo)) {
      errors.email = "Ingresa un correo electrónico válido de máximo 120 caracteres.";
    }
    if (!confirmarCorreo || confirmarCorreo !== correo) {
      errors.confirmEmail = "Los correos electrónicos deben coincidir.";
    }
    if (contrasena.length < 8 || contrasena.length > 128) {
      errors.password = "La contraseña debe tener entre 8 y 128 caracteres.";
    }
    if (!confirmarContrasena || confirmarContrasena !== contrasena) {
      errors.confirmPassword = "Las contraseñas deben coincidir.";
    }

    const phoneDigits = telefono.replace(/\D/g, "");
    const secondaryPhoneDigits = telefonoSecundario.replace(/\D/g, "");
    if (
      !/^[+\d()\s-]{7,20}$/.test(telefono) ||
      phoneDigits.length < 7
    ) {
      errors.phone = "Ingresa un teléfono válido con al menos 7 dígitos.";
    }
    if (
      telefonoSecundario &&
      (!/^[+\d()\s-]{7,20}$/.test(telefonoSecundario) ||
        secondaryPhoneDigits.length < 7)
    ) {
      errors.secondaryPhone = "Ingresa un teléfono secundario válido con al menos 7 dígitos.";
    }
    if (!departamento || departamento.length > 30) {
      errors.department = "Selecciona un departamento válido.";
    }
    if (!ciudad || ciudad.length > 30) {
      errors.city = "Selecciona un municipio o ciudad válido.";
    }
    if (direccion.length < 5 || direccion.length > 40) {
      errors.address = "Ingresa una dirección de 5 a 40 caracteres.";
    }
    if (codigoPostal.length > 20) {
      errors.postalCode = "El código postal no puede superar 20 caracteres.";
    }
    if (req.body?.acceptedTerms !== true) {
      errors.acceptedTerms = "Debes confirmar la aceptación de los términos y la política de datos.";
    }

    if (Object.keys(errors).length) {
      return res.status(400).json({
        ok: false,
        message: "Revisa los datos del cliente antes de guardarlos.",
        errors,
      });
    }

    const [roleRows] = await pool.query(
      "SELECT id_rol FROM rol WHERE nombre_rol = 'Cliente' AND estado = 'ACTIVO' LIMIT 1",
    );
    if (!roleRows.length) {
      return res.status(500).json({ ok: false, message: "No se encontró el rol de cliente activo." });
    }

    const passwordHash = await bcrypt.hash(contrasena, 12);
    await ensureCustomerPostalCodeSchema();

    const [correoExistente] = await pool.query(
      "SELECT id_usuario FROM usuario WHERE correo = ? LIMIT 1",
      [correo],
    );
    if (correoExistente.length) {
      return res.status(409).json({
        ok: false,
        message: "Ya existe un usuario registrado con este correo.",
        errors: { email: "Ya existe un usuario registrado con este correo." },
      });
    }
    const [documentoExistente] = await pool.query(
      "SELECT id_usuario FROM usuario WHERE num_doc = ? LIMIT 1",
      [numeroDocumento],
    );
    if (documentoExistente.length) {
      return res.status(409).json({
        ok: false,
        message: "Ya existe un usuario registrado con este número de documento.",
        errors: { documentNumber: "El número de documento ya está registrado." },
      });
    }

    const [result] = await pool.query(
      `INSERT INTO usuario
         (id_rol, nombre, apellido, tipo_doc, num_doc, fecha_nacimiento,
          telefono, telefono_secundario, departamento, ciudad, direccion,
          codigo_postal, correo, contrasena_hash, estado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        roleRows[0].id_rol,
        nombre,
        apellido,
          tipoDocumento,
        numeroDocumento,
        nacimiento,
        telefono,
        telefonoSecundario || null,
        departamento,
        ciudad,
        direccion,
        codigoPostal || null,
        correo,
        passwordHash,
      ],
    );

    return res.status(201).json({
      ok: true,
      message: "Cliente registrado exitosamente.",
      clientId: result.insertId,
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        message: "Ya existe un usuario registrado con este correo.",
        errors: { email: "Ya existe un usuario registrado con este correo." },
      });
    }
    console.error("Error al crear cliente:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo registrar el cliente." });
  }
});

app.put("/api/admin/usuarios/:id", requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const firstName = String(req.body?.firstName || "").normalize("NFC").trim().replace(/\s+/g, " ");
  const lastName = String(req.body?.lastName || "").normalize("NFC").trim().replace(/\s+/g, " ");
  const phone = String(req.body?.phone || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const department = String(req.body?.department || "").trim();
  const city = String(req.body?.city || "").trim();
  const address = String(req.body?.address || "").trim();
  const roleId = Number(req.body?.roleId);
  const personNamePattern = /^[\p{L}][\p{L}\s'-]{1,29}$/u;

  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ ok: false, message: "ID de usuario inválido." });
  }
  if (!personNamePattern.test(firstName) || !personNamePattern.test(lastName)) {
    const errors = {};
    if (!personNamePattern.test(firstName)) {
      errors.firstName = "Ingresa un nombre válido de 2 a 30 letras.";
    }
    if (!personNamePattern.test(lastName)) {
      errors.lastName = "Ingresa un apellido válido de 2 a 30 letras.";
    }
    return res.status(400).json({
      ok: false,
      message: "Ingresa un nombre y apellido válidos.",
      errors,
    });
  }
  const phoneDigits = phone.replace(/\D/g, "");
  if (
    !/^[0-9+\-\s()]{7,20}$/.test(phone) ||
    phoneDigits.length < 7 ||
    phoneDigits.length > 15
  ) {
    return res.status(400).json({
      ok: false,
      message: "Teléfono inválido.",
      errors: { phone: "Ingresa un teléfono válido con 7 a 15 dígitos." },
    });
  }
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({
      ok: false,
      message: "Correo inválido.",
      errors: { email: "Ingresa un correo electrónico válido (máximo 120 caracteres)." },
    });
  }
  if (!department || department.length > 30 || city.length > 30 || address.length > 40) {
    const errors = {};
    if (!department || department.length > 30) errors.department = "El departamento es obligatorio y debe tener máximo 30 caracteres.";
    if (city.length > 30) errors.city = "La ciudad no puede superar 30 caracteres.";
    if (address.length > 40) errors.address = "La dirección no puede superar 40 caracteres.";
    return res.status(400).json({
      ok: false,
      message: "Revisa los datos de ubicación del usuario.",
      errors,
    });
  }
  if (!Number.isSafeInteger(roleId) || roleId < 1) {
    return res.status(400).json({
      ok: false,
      message: "Selecciona un rol válido.",
      errors: { roleId: "Selecciona un rol válido." },
    });
  }

  try {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
      await connection.beginTransaction();
      transactionStarted = true;

      const [adminRoleRows] = await connection.query(
        "SELECT id_rol FROM rol WHERE nombre_rol = 'Administrador' FOR UPDATE",
      );
      const adminRoleId = Number(adminRoleRows[0]?.id_rol);
      const [userRows] = await connection.query(
        "SELECT id_rol, estado FROM usuario WHERE id_usuario = ? FOR UPDATE",
        [userId],
      );
      if (!userRows.length) {
        await connection.rollback();
        transactionStarted = false;
        return res.status(404).json({ ok: false, message: "El usuario no existe." });
      }
      const currentRoleId = Number(userRows[0].id_rol);
      const changingRole = currentRoleId !== roleId;
      if (userId === req.userId && changingRole) {
        await connection.rollback();
        transactionStarted = false;
        return res.status(409).json({
          ok: false,
          message: "No puedes cambiar el rol de tu propia cuenta.",
        });
      }

      const [roleRows] = await connection.query(
        "SELECT id_rol FROM rol WHERE id_rol = ? AND estado = 'ACTIVO'",
        [roleId],
      );
      if (!roleRows.length) {
        await connection.rollback();
        transactionStarted = false;
        return res.status(400).json({
          ok: false,
          message: "El rol seleccionado no está disponible.",
          errors: { roleId: "El rol seleccionado ya no está disponible." },
        });
      }

      if (
        changingRole &&
        currentRoleId === adminRoleId &&
        userRows[0].estado === "ACTIVO"
      ) {
        const [adminCountRows] = await connection.query(
          "SELECT COUNT(*) AS total FROM usuario WHERE id_rol = ? AND estado = 'ACTIVO'",
          [adminRoleId],
        );
        if (Number(adminCountRows[0]?.total) <= 1) {
          await connection.rollback();
          transactionStarted = false;
          return res.status(409).json({
            ok: false,
            message: "No puedes cambiar el rol del único administrador activo.",
          });
        }
      }

      await connection.query(
        `UPDATE usuario
         SET nombre = ?, apellido = ?, telefono = ?, correo = ?,
             departamento = ?, ciudad = ?, direccion = ?, id_rol = ?
         WHERE id_usuario = ?`,
        [
          firstName,
          lastName,
          phone,
          email,
          department,
          city || null,
          address || null,
          roleId,
          userId,
        ],
      );
      await connection.commit();
      transactionStarted = false;
      if (changingRole) {
        invalidarSesionesUsuario(userId);
      }
      return res.json({ ok: true, message: "Datos del usuario actualizados correctamente." });
    } finally {
      try {
        if (transactionStarted) await connection.rollback();
      } finally {
        connection.release();
      }
    }
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        message: "El correo ya está registrado por otro usuario.",
        errors: { email: "Este correo ya está registrado por otro usuario." },
      });
    }
    console.error("Error al actualizar usuario:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar el usuario." });
  }
});

app.patch("/api/admin/usuarios/:id/estado", requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const status = String(req.body?.status || "");
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ ok: false, message: "ID de usuario inválido." });
  }
  if (!["ACTIVO", "INACTIVO"].includes(status)) {
    return res.status(400).json({ ok: false, message: "Estado de usuario inválido." });
  }
  if (userId === req.userId && status === "INACTIVO") {
    return res.status(409).json({ ok: false, message: "No puedes suspender tu propia cuenta." });
  }

  try {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
      await connection.beginTransaction();
      transactionStarted = true;

      const [adminRoleRows] = await connection.query(
        "SELECT id_rol FROM rol WHERE nombre_rol = 'Administrador' FOR UPDATE",
      );
      const adminRoleId = Number(adminRoleRows[0]?.id_rol);
      const [userRows] = await connection.query(
        "SELECT id_rol, estado FROM usuario WHERE id_usuario = ? FOR UPDATE",
        [userId],
      );
      if (!userRows.length) {
        await connection.rollback();
        transactionStarted = false;
        return res.status(404).json({ ok: false, message: "El usuario no existe." });
      }

      if (
        status === "INACTIVO" &&
        Number(userRows[0].id_rol) === adminRoleId &&
        userRows[0].estado === "ACTIVO"
      ) {
        const [adminCountRows] = await connection.query(
          "SELECT COUNT(*) AS total FROM usuario WHERE id_rol = ? AND estado = 'ACTIVO'",
          [adminRoleId],
        );
        if (Number(adminCountRows[0]?.total) <= 1) {
          await connection.rollback();
          transactionStarted = false;
          return res.status(409).json({
            ok: false,
            message: "No puedes suspender al único administrador activo.",
          });
        }
      }

      await connection.query(
        "UPDATE usuario SET estado = ? WHERE id_usuario = ?",
        [status, userId],
      );
      await connection.commit();
      transactionStarted = false;
      if (status === "INACTIVO") {
        invalidarSesionesUsuario(userId);
      }
      return res.json({
        ok: true,
        message: status === "INACTIVO" ? "Usuario suspendido correctamente." : "Usuario reactivado correctamente.",
      });
    } finally {
      try {
        if (transactionStarted) await connection.rollback();
      } finally {
        connection.release();
      }
    }
  } catch (error) {
    console.error("Error al cambiar el estado del usuario:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo cambiar el estado del usuario." });
  }
});

// ---------- GARANTÍAS ----------

app.patch(
  "/api/admin/warranty-requests/:id/status",
  requireAdmin,
  async (req, res) => {
    const requestId = Number(req.params.id);
    const status = String(req.body?.status || "");
    const allowedStatuses = [
      "RECIBIDA",
      "EN_REVISION",
      "APROBADA",
      "RECHAZADA",
      "CERRADA",
    ];

    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
      return res.status(400).json({
        ok: false,
        message: "La solicitud de garantía seleccionada no es válida.",
      });
    }
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        ok: false,
        message: "Selecciona un estado válido para la solicitud.",
      });
    }

    try {
      await ensureWarrantyRequestSchema();
      const [existingRows] = await pool.query(
        `SELECT id_solicitud
         FROM solicitud_garantia
         WHERE id_solicitud = ?`,
        [requestId],
      );
      if (!existingRows.length) {
        return res.status(404).json({
          ok: false,
          message: "No encontramos la solicitud de garantía.",
        });
      }

      await pool.query(
        `UPDATE solicitud_garantia
         SET estado = ?
         WHERE id_solicitud = ?`,
        [status, requestId],
      );

      return res.json({
        ok: true,
        message: "El estado de la solicitud se actualizó correctamente.",
        request: { id: requestId, status },
      });
    } catch (error) {
      console.error("Error actualizando solicitud de garantía:", error.message);
      return res.status(500).json({
        ok: false,
        message: "No se pudo actualizar el estado de la solicitud.",
      });
    }
  },
);

// ---------- MANTENIMIENTOS ----------

async function crearOrdenServicioAdmin(req, res, nombreTipoServicio, prefijo) {
  const equipment = String(req.body?.equipment || "").trim();
  const equipmentType = String(req.body?.equipmentType || "");
  const brand = String(req.body?.brand || "").trim();
  const serialNumber = String(req.body?.serialNumber || "").trim();
  const serviceDescription = String(req.body?.serviceDescription || "").trim();
  const diagnosis = String(req.body?.diagnosis || "").trim();
  const clientId = Number(req.body?.clientId);
  const technicianId = Number(req.body?.technicianId);
  const cost = Number(req.body?.cost);
  const validEquipmentTypes = ["Portatil", "Torre", "Consola", "Control", "All in one"];
  const errors = {};

  if (equipment.length < 3 || equipment.length > 100) {
    errors.equipment = "El equipo debe tener entre 3 y 100 caracteres.";
  }
  if (!validEquipmentTypes.includes(equipmentType)) {
    errors.equipmentType = "Selecciona un tipo de equipo válido.";
  }
  if (brand.length < 1 || brand.length > 20) {
    errors.brand = "La marca es obligatoria y debe tener máximo 20 caracteres.";
  }
  if (serialNumber.length > 40) {
    errors.serialNumber = "El número de serie no puede superar 40 caracteres.";
  }
  if (serviceDescription.length < 3 || serviceDescription.length > 100) {
    errors.serviceDescription = "El detalle debe tener entre 3 y 100 caracteres.";
  }
  if (diagnosis.length > 100) {
    errors.diagnosis = "El diagnóstico no puede superar 100 caracteres.";
  }
  if (!Number.isSafeInteger(clientId) || clientId <= 0) {
    errors.clientId = "Selecciona un cliente válido.";
  }
  if (!Number.isSafeInteger(technicianId) || technicianId <= 0) {
    errors.technicianId = "Selecciona un técnico válido.";
  }
  if (!Number.isSafeInteger(cost) || cost <= 0 || cost > 99999999) {
    errors.cost = "Ingresa un costo entero entre 1 y 99.999.999.";
  }
  if (Object.keys(errors).length) {
    return res.status(400).json({
      ok: false,
      message: "Revisa los datos del equipo, cliente, técnico, detalle y presupuesto.",
      errors,
    });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [clientRows] = await connection.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Cliente'
       LIMIT 1`,
      [clientId],
    );
    if (!clientRows.length) {
      await connection.rollback();
      return res.status(404).json({
        ok: false,
        message: "No se encontró el cliente seleccionado.",
        errors: { clientId: "El cliente seleccionado no está activo o ya no existe." },
      });
    }

    const [technicianRows] = await connection.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Trabajador'
       LIMIT 1`,
      [technicianId],
    );
    if (!technicianRows.length) {
      await connection.rollback();
      return res.status(404).json({
        ok: false,
        message: "No se encontró el técnico seleccionado.",
        errors: { technicianId: "El técnico seleccionado no está activo o ya no existe." },
      });
    }

    const [serviceTypeRows] = await connection.query(
      "SELECT id_tipo_servicio FROM tipo_servicio WHERE nombre = ? AND estado = 'ACTIVO' LIMIT 1",
      [nombreTipoServicio],
    );
    if (!serviceTypeRows.length) {
      await connection.rollback();
      return res.status(409).json({ ok: false, message: "El tipo de servicio no está disponible." });
    }

    const serial = serialNumber || `SN-${prefijo}-${crypto.randomBytes(10).toString("hex").toUpperCase()}`;
    let existingEquipmentRows = [];
    if (serialNumber) {
      [existingEquipmentRows] = await connection.query(
        "SELECT id_equipo, id_usuario FROM equipo WHERE numero_serial = ? LIMIT 1",
        [serial],
      );
    }
    let equipmentId;
    if (existingEquipmentRows.length) {
      if (Number(existingEquipmentRows[0].id_usuario) !== clientId) {
        await connection.rollback();
        return res.status(409).json({
          ok: false,
          message: "El número de serie pertenece a otro cliente.",
          errors: { serialNumber: "Este número de serie ya está asociado a otro cliente." },
        });
      }
      equipmentId = existingEquipmentRows[0].id_equipo;
      await connection.query(
        `UPDATE equipo SET tipo = ?, marca = ?, descripcion = ?, estado = 'ACTIVO'
         WHERE id_equipo = ?`,
        [equipmentType, brand, equipment, equipmentId],
      );
    } else {
      const [branchRows] = await connection.query(
        "SELECT id_sucursal FROM sucursal WHERE estado = 'ACTIVO' ORDER BY id_sucursal LIMIT 1",
      );
      if (!branchRows.length) {
        await connection.rollback();
        return res.status(409).json({
          ok: false,
          message: "No hay una sucursal activa para registrar el equipo.",
        });
      }
      const [equipmentResult] = await connection.query(
        `INSERT INTO equipo
           (id_usuario, id_sucursal, tipo, marca, numero_serial, descripcion, estado)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVO')`,
        [clientId, branchRows[0].id_sucursal, equipmentType, brand, serial, equipment],
      );
      equipmentId = equipmentResult.insertId;
    }

    const [serviceResult] = await connection.query(
      `INSERT INTO servicio
         (nombre, descripcion, id_usuario, id_encargado, id_tipo_servicio, id_equipo, estado)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDIENTE')`,
      [
        `${nombreTipoServicio}: ${equipment}`.substring(0, 100),
        serviceDescription,
        clientId,
        technicianId,
        serviceTypeRows[0].id_tipo_servicio,
        equipmentId,
      ],
    );
    await connection.query(
      `INSERT INTO detalle_servicio
         (id_servicio, id_producto, descripcion, cantidad, precio_unitario, estado)
       VALUES (?, NULL, ?, 1, ?, 'PENDIENTE')`,
      [serviceResult.insertId, diagnosis || "Pendiente de diagnóstico", cost],
    );
    await connection.commit();

    return res.status(201).json({
      ok: true,
      message: `${nombreTipoServicio} registrado correctamente.`,
      order: {
        id: serviceResult.insertId,
        ticket: `${prefijo}-${serviceResult.insertId}`,
        equipment,
        serviceDescription,
        diagnosis: diagnosis || "Pendiente de diagnóstico",
        cost,
      },
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error al revertir el registro del servicio:", rollbackError.message);
      }
    }
    console.error(`Error al registrar ${nombreTipoServicio}:`, error.message);
    return res.status(500).json({ ok: false, message: `No se pudo registrar ${nombreTipoServicio.toLowerCase()}.` });
  } finally {
    connection?.release();
  }
}

app.post("/api/admin/mantenimientos", (req, res) =>
  crearOrdenServicioAdmin(req, res, "Mantenimiento preventivo", "MNT"),
);

// ---------- REPARACIONES ----------

app.post("/api/admin/reparaciones", (req, res) =>
  crearOrdenServicioAdmin(req, res, "Reparacion", "REP"),
);

async function actualizarEstadoServicioAdmin(req, res, nombreTipoServicio) {
  const serviceId = Number(req.params.id);
  const status = String(req.body?.status || "");
  const validStatuses = ["PENDIENTE", "EN PROCESO", "COMPLETO", "CANCELADO"];
  if (
    !Number.isSafeInteger(serviceId) ||
    serviceId <= 0 ||
    !validStatuses.includes(status)
  ) {
    return res.status(400).json({ ok: false, message: "El estado solicitado no es válido." });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [serviceRows] = await connection.query(
      `SELECT s.id_servicio
       FROM servicio s
       INNER JOIN tipo_servicio ts ON ts.id_tipo_servicio = s.id_tipo_servicio
       WHERE s.id_servicio = ? AND ts.nombre = ?
       FOR UPDATE`,
      [serviceId, nombreTipoServicio],
    );
    if (!serviceRows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: "No se encontró la orden solicitada." });
    }

    await connection.query(
      "UPDATE servicio SET estado = ? WHERE id_servicio = ?",
      [status, serviceId],
    );
    await connection.query(
      "UPDATE detalle_servicio SET estado = ? WHERE id_servicio = ?",
      [status, serviceId],
    );
    await connection.commit();
    return res.json({ ok: true, message: "Estado de la orden actualizado." });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo el cambio de estado:", rollbackError.message);
      }
    }
    console.error("Error al actualizar el estado de la orden:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar el estado de la orden." });
  } finally {
    connection?.release();
  }
}

app.patch(
  "/api/admin/mantenimientos/:id/estado",
  requireAdmin,
  (req, res) => actualizarEstadoServicioAdmin(req, res, "Mantenimiento preventivo"),
);
app.patch(
  "/api/admin/reparaciones/:id/estado",
  requireAdmin,
  (req, res) => actualizarEstadoServicioAdmin(req, res, "Reparacion"),
);

async function actualizarOrdenServicioAdmin(req, res, nombreTipoServicio) {
  const serviceId = Number(req.params.id);
  const serviceDescription = String(req.body?.serviceDescription || "").trim();
  const diagnosis = String(req.body?.diagnosis || "").trim();
  const technicianId = Number(req.body?.technicianId);
  const cost = Number(req.body?.cost);
  const status = String(req.body?.status || "");
  const validStatuses = ["PENDIENTE", "EN PROCESO", "COMPLETO", "CANCELADO"];
  if (!Number.isSafeInteger(serviceId) || serviceId <= 0) {
    return res.status(400).json({ ok: false, message: "El número de la orden no es válido." });
  }
  if (serviceDescription.length < 3 || serviceDescription.length > 100) {
    return res.status(400).json({
      ok: false,
      message: "La descripción del trabajo debe tener entre 3 y 100 caracteres.",
    });
  }
  if (diagnosis.length < 1 || diagnosis.length > 100) {
    return res.status(400).json({
      ok: false,
      message: "El diagnóstico u observación debe tener entre 1 y 100 caracteres.",
    });
  }
  if (!Number.isSafeInteger(technicianId) || technicianId <= 0) {
    return res.status(400).json({ ok: false, message: "Selecciona un técnico responsable." });
  }
  if (!Number.isFinite(cost) || cost < 0 || cost > 99999999.99) {
    return res.status(400).json({
      ok: false,
      message: "El precio total debe ser un número entre 0 y 99.999.999,99.",
    });
  }
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ ok: false, message: "Selecciona un estado válido para la orden." });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [serviceRows] = await connection.query(
      `SELECT s.id_servicio
       FROM servicio s
       INNER JOIN tipo_servicio ts ON ts.id_tipo_servicio = s.id_tipo_servicio
       WHERE s.id_servicio = ? AND ts.nombre = ?
       FOR UPDATE`,
      [serviceId, nombreTipoServicio],
    );
    if (!serviceRows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: "No se encontró la orden solicitada." });
    }

    const [technicianRows] = await connection.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Trabajador'
       LIMIT 1`,
      [technicianId],
    );
    if (!technicianRows.length) {
      await connection.rollback();
      return res.status(400).json({ ok: false, message: "Selecciona un técnico activo registrado." });
    }

    const [detailRows] = await connection.query(
      `SELECT id_detalle_servicio, id_producto, cantidad, subtotal
       FROM detalle_servicio
       WHERE id_servicio = ?
       ORDER BY id_detalle_servicio
       FOR UPDATE`,
      [serviceId],
    );
    const primaryLaborRow = detailRows.find((row) => row.id_producto === null);
    const fixedCost = detailRows.reduce((total, row) => {
      return row.id_detalle_servicio === primaryLaborRow?.id_detalle_servicio
        ? total
        : total + Number(row.subtotal || 0);
    }, 0);
    const laborCost = Number((cost - fixedCost).toFixed(6));
    if (laborCost < 0) {
      await connection.rollback();
      return res.status(400).json({
        ok: false,
        message: "El precio no puede ser menor al valor de los repuestos registrados.",
      });
    }

    await connection.query(
      `UPDATE servicio
       SET descripcion = ?, id_encargado = ?, estado = ?
       WHERE id_servicio = ?`,
      [serviceDescription, technicianId, status, serviceId],
    );

    if (primaryLaborRow) {
      await connection.query(
        `UPDATE detalle_servicio
         SET descripcion = ?, cantidad = 1, precio_unitario = ?, estado = ?
         WHERE id_detalle_servicio = ?`,
        [diagnosis, laborCost, status, primaryLaborRow.id_detalle_servicio],
      );
    } else {
      await connection.query(
        `INSERT INTO detalle_servicio
           (id_servicio, id_producto, descripcion, cantidad, precio_unitario, estado)
         VALUES (?, NULL, ?, 1, ?, ?)`,
        [serviceId, diagnosis, laborCost, status],
      );
    }
    await connection.query(
      "UPDATE detalle_servicio SET estado = ? WHERE id_servicio = ?",
      [status, serviceId],
    );
    await connection.commit();
    return res.json({ ok: true, message: "Orden actualizada correctamente." });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo la edición de la orden:", rollbackError.message);
      }
    }
    console.error("Error al editar la orden:", error.message);
    const mensajesError = {
      ER_DATA_TOO_LONG: "Uno de los datos supera la longitud permitida.",
      ER_TRUNCATED_WRONG_VALUE: "Uno de los datos tiene un formato que la base de datos no acepta.",
      ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: "Uno de los datos tiene un formato que la base de datos no acepta.",
      ER_NO_REFERENCED_ROW_2: "El técnico seleccionado ya no existe o no está disponible.",
      ER_LOCK_DEADLOCK: "La orden está siendo modificada en este momento. Intenta nuevamente.",
      ER_LOCK_WAIT_TIMEOUT: "La orden está tardando en actualizarse. Intenta nuevamente.",
      ER_BAD_NULL_ERROR: "Falta un dato obligatorio para guardar la orden.",
      ER_DUP_ENTRY: "Hay un dato duplicado que impide guardar la orden.",
    };
    const detalle = mensajesError[error.code] ||
      (typeof error.message === "string" ? error.message.replace(/\s+/g, " ").trim().slice(0, 240) : "");
    return res.status(500).json({
      ok: false,
      message: detalle
        ? `No se pudo actualizar la orden. Motivo: ${detalle}`
        : "No se pudo actualizar la orden por un error interno. Intenta nuevamente.",
    });
  } finally {
    connection?.release();
  }
}

app.patch("/api/admin/mantenimientos/:id", requireAdmin, (req, res) =>
  actualizarOrdenServicioAdmin(req, res, "Mantenimiento preventivo"),
);
app.patch("/api/admin/reparaciones/:id", requireAdmin, (req, res) =>
  actualizarOrdenServicioAdmin(req, res, "Reparacion"),
);

app.patch("/api/admin/appointments/:id", requireAdmin, async (req, res) => {
  const appointmentId = Number(req.params.id);
  const equipment = String(req.body?.equipment || "").trim();
  const description = String(req.body?.description || "").trim();
  const phone = String(req.body?.phone || "").trim();
  const appointmentDate = String(req.body?.appointmentDate || "").trim();
  const requestedTechnicianId = req.body?.technicianId;
  const technicianId =
    requestedTechnicianId === null || requestedTechnicianId === ""
      ? null
      : Number(requestedTechnicianId);
  const requestedPrice = req.body?.price;
  const price =
    requestedPrice === null || requestedPrice === ""
      ? null
      : Number(requestedPrice);
  const status = String(req.body?.status || "");
  const dateValue = new Date(`${appointmentDate}T00:00:00Z`);
  const validStatuses = [
    "SOLICITUD RECIBIDA",
    "CONFIRMADA",
    "EN PROCESO",
    "COMPLETADA",
    "CANCELADA",
  ];

  if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) {
    return res.status(400).json({ ok: false, message: "El identificador de la cita no es válido." });
  }

  const validationErrors = {};
  if (equipment.length < 2 || equipment.length > 100) {
    validationErrors.equipment = "El equipo debe tener entre 2 y 100 caracteres.";
  }
  if (description.length < 10 || description.length > 1000) {
    validationErrors.description = "La descripción debe tener entre 10 y 1000 caracteres.";
  }
  if (!/^\d{10}$/.test(phone)) {
    validationErrors.phone = "El teléfono debe contener exactamente 10 dígitos.";
  }
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) ||
    Number.isNaN(dateValue.getTime()) ||
    dateValue.toISOString().slice(0, 10) !== appointmentDate
  ) {
    validationErrors.appointmentDate = "Selecciona una fecha válida para la cita.";
  }
  if (
    technicianId !== null &&
    (!Number.isSafeInteger(technicianId) || technicianId <= 0)
  ) {
    validationErrors.technicianId = "Selecciona un técnico válido o deja la cita sin asignar.";
  }
  if (
    price !== null &&
    (!Number.isFinite(price) || price < 0 || price > 999999999999.99)
  ) {
    validationErrors.price = "El precio debe estar entre 0 y 999.999.999.999,99.";
  }
  if (!validStatuses.includes(status)) {
    validationErrors.status = "Selecciona un estado válido.";
  }
  if (Object.keys(validationErrors).length) {
    return res.status(400).json({
      ok: false,
      message: "Corrige los campos marcados para guardar la cita.",
      errors: validationErrors,
    });
  }

  try {
    const [appointmentRows] = await pool.query(
      "SELECT id_cita FROM cita WHERE id_cita = ?",
      [appointmentId],
    );
    if (!appointmentRows.length) {
      return res.status(404).json({ ok: false, message: "No se encontró la cita solicitada." });
    }

    if (technicianId !== null) {
      const [technicianRows] = await pool.query(
        `SELECT u.id_usuario
         FROM usuario u
         INNER JOIN rol r ON r.id_rol = u.id_rol
         WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Trabajador'
         LIMIT 1`,
        [technicianId],
      );
      if (!technicianRows.length) {
        return res.status(400).json({
          ok: false,
          message: "Corrige el técnico seleccionado para guardar la cita.",
          errors: {
            technicianId: "El técnico seleccionado no está activo o no está registrado.",
          },
        });
      }
    }

    await pool.query(
      `UPDATE cita
       SET equipo = ?, descripcion = ?, telefono = ?, fecha = ?,
           id_tecnico = ?, precio = ?, estado = ?
       WHERE id_cita = ?`,
      [
        equipment,
        description,
        phone,
        appointmentDate,
        technicianId,
        price,
        status,
        appointmentId,
      ],
    );
    return res.json({ ok: true, message: "Cita actualizada correctamente." });
  } catch (error) {
    console.error("Error al editar la cita:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar la cita." });
  }
});

app.patch("/api/admin/appointments/:id/status", requireAdmin, async (req, res) => {
  const appointmentId = Number(req.params.id);
  const status = String(req.body?.status || "");
  const validStatuses = [
    "SOLICITUD RECIBIDA",
    "CONFIRMADA",
    "EN PROCESO",
    "COMPLETADA",
    "CANCELADA",
  ];
  if (
    !Number.isSafeInteger(appointmentId) ||
    appointmentId <= 0 ||
    !validStatuses.includes(status)
  ) {
    return res.status(400).json({ ok: false, message: "El estado solicitado no es válido." });
  }

  try {
    const [appointmentRows] = await pool.query(
      "SELECT id_cita FROM cita WHERE id_cita = ?",
      [appointmentId],
    );
    if (!appointmentRows.length) {
      return res.status(404).json({ ok: false, message: "No se encontró la cita solicitada." });
    }

    await pool.query(
      "UPDATE cita SET estado = ? WHERE id_cita = ?",
      [status, appointmentId],
    );
    return res.json({ ok: true, message: "Estado de la cita actualizado." });
  } catch (error) {
    console.error("Error al actualizar el estado de la cita:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo actualizar el estado de la cita." });
  }
});

app.patch("/api/admin/appointments/:id/technician", requireAdmin, async (req, res) => {
  const appointmentId = Number(req.params.id);
  const requestedTechnicianId = req.body?.technicianId;
  const technicianId =
    requestedTechnicianId === null || requestedTechnicianId === ""
      ? null
      : Number(requestedTechnicianId);
  if (
    !Number.isSafeInteger(appointmentId) ||
    appointmentId <= 0 ||
    (technicianId !== null &&
      (!Number.isSafeInteger(technicianId) || technicianId <= 0))
  ) {
    return res.status(400).json({ ok: false, message: "El técnico o la cita no son válidos." });
  }

  try {
    const [appointmentRows] = await pool.query(
      "SELECT id_cita FROM cita WHERE id_cita = ?",
      [appointmentId],
    );
    if (!appointmentRows.length) {
      return res.status(404).json({ ok: false, message: "No se encontró la cita solicitada." });
    }

    if (technicianId !== null) {
      const [technicianRows] = await pool.query(
        `SELECT u.id_usuario
         FROM usuario u
         INNER JOIN rol r ON r.id_rol = u.id_rol
         WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Trabajador'
         LIMIT 1`,
        [technicianId],
      );
      if (!technicianRows.length) {
        return res.status(400).json({
          ok: false,
          message: "Selecciona un técnico activo registrado.",
        });
      }
    }

    await pool.query(
      "UPDATE cita SET id_tecnico = ? WHERE id_cita = ?",
      [technicianId, appointmentId],
    );
    return res.json({ ok: true, message: "Técnico asignado a la cita." });
  } catch (error) {
    console.error("Error al asignar técnico a la cita:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo asignar el técnico a la cita." });
  }
});

// ---------- DESCUENTOS / PROMOCIONES ----------
app.get("/api/promotions", async (req, res) => {
  try {
    await ensurePromotionCodeSchema();
    const [rows] = await pool.query(
      `SELECT
         COALESCE(pr.codigo, CONCAT('PROM-', pr.id_promocion)) AS code,
         pr.descripcion AS description,
         ROUND(((p.precio - pr.precio) / NULLIF(p.precio, 0)) * 100) AS percent,
         DATE_FORMAT(pr.fecha_fin, '%Y-%m-%d') AS expires
       FROM promocion pr
       INNER JOIN producto p ON p.id_producto = pr.id_producto
       INNER JOIN categoria c ON c.id_categoria = p.id_categoria
       INNER JOIN marca m ON m.id_marca = p.id_marca
       WHERE pr.estado = 'ACTIVO'
         AND p.estado = 'ACTIVO'
         AND c.estado = 'ACTIVO'
         AND m.estado = 'ACTIVO'
         AND pr.fecha_inicio <= NOW()
         AND pr.fecha_fin >= NOW()
       ORDER BY pr.fecha_fin ASC`
    );
    return res.json({
      ok: true,
      checkoutDiscounts: true,
      promotions: rows || [],
    });
  } catch (error) {
    console.error("Error consultando promociones:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron consultar los descuentos disponibles.",
    });
  }
});

app.post("/api/admin/descuentos", requireAdmin, async (req, res) => {
  try {
    await ensurePromotionCodeSchema();
    const { code, percent, limit: useLimit, desc, startDate, endDate } = req.body;
    const percentValue = Number(percent);
    const codeValue = String(code || "").trim().toUpperCase();
    const descriptionValue = String(desc || "").trim();
    const errors = {};

    if (!/^[A-Z0-9_-]{3,30}$/.test(codeValue)) {
      errors.code = "El código debe tener 3 a 30 caracteres: letras, números, guion o guion bajo.";
    }
    if (!Number.isInteger(percentValue) || percentValue < 1 || percentValue > 99) {
      errors.percent = "El porcentaje debe ser un entero entre 1 y 99.";
    }
    if (descriptionValue.length < 3 || descriptionValue.length > 150) {
      errors.desc = "La descripción debe tener entre 3 y 150 caracteres.";
    }
    let fechaInicio = startDate ? normalizeMysqlDate(startDate) : null;
    let fechaFin = endDate ? normalizeMysqlDate(endDate) : null;
    if (fechaInicio && !/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/.test(String(fechaInicio))) {
      errors.startDate = "La fecha de inicio no es válida.";
    }
    if (fechaFin && !/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/.test(String(fechaFin))) {
      errors.endDate = "La fecha de fin no es válida.";
    }
    if (fechaInicio && fechaFin && String(fechaFin).slice(0, 10) <= String(fechaInicio).slice(0, 10)) {
      errors.endDate = "La fecha de fin debe ser posterior a la fecha de inicio.";
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({
        ok: false,
        message: "Revisa los datos obligatorios del descuento.",
        errors,
      });
    }

    const [duplicateCode] = await pool.query(
      "SELECT id_promocion FROM promocion WHERE codigo = ? LIMIT 1",
      [codeValue],
    );
    if (duplicateCode.length) {
      return res.status(409).json({
        ok: false,
        message: "Ya existe un descuento con ese código.",
        errors: { code: "Este código ya está registrado." },
      });
    }

    // Obtener primer producto activo para asociar la promoción
    const [prodRows] = await pool.query(
      "SELECT id_producto, precio FROM producto WHERE estado = 'ACTIVO' ORDER BY id_producto LIMIT 1",
    );
    if (!prodRows.length) {
      return res.status(400).json({
        ok: false,
        message: "No hay productos activos para asociar el descuento.",
      });
    }

    const productId = prodRows[0].id_producto;
    const originalPrice = Number(prodRows[0].precio);
    const discountedPrice = originalPrice * (1 - percentValue / 100);

    // Obtener admin (encargado)
    const [adminRows] = await pool.query(
      `SELECT u.id_usuario FROM usuario u INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE r.nombre_rol = 'Administrador' AND u.estado = 'ACTIVO' LIMIT 1`,
    );
    const adminId = adminRows.length > 0 ? adminRows[0].id_usuario : 3;

    const now = new Date();
    if (!fechaInicio) fechaInicio = now;
    if (!fechaFin) {
      fechaFin = new Date(now);
      fechaFin.setMonth(fechaFin.getMonth() + 3);
    }

    const [result] = await pool.query(
      `INSERT INTO promocion (id_producto, id_encargado, codigo, precio, descripcion, fecha_inicio, fecha_fin, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        productId,
        adminId,
        codeValue,
        discountedPrice,
        descriptionValue.substring(0, 150),
        now,
        fechaFin,
      ],
    );

    const fechaFinTexto = fechaFin instanceof Date
      ? `${fechaFin.getDate().toString().padStart(2, "0")}/${(fechaFin.getMonth() + 1).toString().padStart(2, "0")}/${fechaFin.getFullYear()}`
      : String(fechaFin).slice(0, 10).split("-").reverse().join("/");
    return res.status(201).json({
      ok: true,
      message: "Cupón de descuento creado.",
      discount: {
        code: codeValue,
        desc: descriptionValue,
        percent: `${percentValue}%`,
        expires: fechaFinTexto,
        uses: `0 / ${useLimit || 100}`,
        status: "Activo",
      },
    });
  } catch (error) {
    console.error("Error al crear descuento:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo crear el descuento." });
  }
});

app.put("/api/admin/descuentos/:id", requireAdmin, async (req, res) => {
  try {
    await ensurePromotionCodeSchema();
    const discountId = Number(req.params.id);
    if (!Number.isSafeInteger(discountId) || discountId <= 0) {
      return res.status(400).json({ ok: false, message: "ID de descuento inválido." });
    }

    const codeValue = String(req.body?.code || "").trim().toUpperCase();
    const percentValue = Number(req.body?.percent);
    const descriptionValue = String(req.body?.desc || "").trim();
    const startDateValue = req.body?.startDate ? normalizeMysqlDate(req.body.startDate) : null;
    const endDateValue = req.body?.endDate ? normalizeMysqlDate(req.body.endDate) : null;
    const errors = {};

    if (!/^[A-Z0-9_-]{3,30}$/.test(codeValue)) {
      errors.code = "El código debe tener 3 a 30 caracteres: letras, números, guion o guion bajo.";
    }
    if (!Number.isInteger(percentValue) || percentValue < 1 || percentValue > 99) {
      errors.percent = "El porcentaje debe ser un entero entre 1 y 99.";
    }
    if (descriptionValue.length < 3 || descriptionValue.length > 150) {
      errors.desc = "La descripción debe tener entre 3 y 150 caracteres.";
    }
    if (startDateValue && !/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(String(startDateValue))) {
      errors.startDate = "La fecha de inicio no es válida.";
    }
    if (endDateValue && !/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(String(endDateValue))) {
      errors.endDate = "La fecha de fin no es válida.";
    }
    if (startDateValue && endDateValue && String(endDateValue).slice(0, 10) <= String(startDateValue).slice(0, 10)) {
      errors.endDate = "La fecha de fin debe ser posterior a la fecha de inicio.";
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({
        ok: false,
        message: "Revisa los datos del descuento.",
        errors,
      });
    }

    const [existing] = await pool.query(
      `SELECT pr.id_promocion, pr.id_producto, p.precio,
              pr.fecha_inicio, pr.fecha_fin
       FROM promocion pr
       INNER JOIN producto p ON p.id_producto = pr.id_producto
       WHERE pr.id_promocion = ? LIMIT 1`,
      [discountId],
    );
    if (!existing.length) {
      return res.status(404).json({ ok: false, message: "El descuento no existe." });
    }

    const [duplicateCode] = await pool.query(
      "SELECT id_promocion FROM promocion WHERE codigo = ? AND id_promocion <> ? LIMIT 1",
      [codeValue, discountId],
    );
    if (duplicateCode.length) {
      return res.status(409).json({
        ok: false,
        message: "Ya existe otro descuento con ese código.",
        errors: { code: "Este código ya está registrado." },
      });
    }

    const originalPrice = Number(existing[0].precio);
    const discountedPrice = originalPrice * (1 - percentValue / 100);
    const fechaInicioUpdate = startDateValue || existing[0].fecha_inicio;
    const fechaFinUpdate = endDateValue || existing[0].fecha_fin;
    await pool.query(
      "UPDATE promocion SET codigo = ?, precio = ?, descripcion = ?, fecha_inicio = ?, fecha_fin = ? WHERE id_promocion = ?",
      [
        codeValue,
        discountedPrice,
        descriptionValue.substring(0, 150),
        fechaInicioUpdate,
        fechaFinUpdate,
        discountId,
      ],
    );

    return res.json({
      ok: true,
      message: "Código y datos del descuento actualizados.",
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        ok: false,
        message: "Ya existe un descuento con ese código.",
        errors: { code: "Este código ya está registrado." },
      });
    }
    console.error("Error al editar descuento:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo editar el descuento." });
  }
});

// ---------- RESEÑAS DE PRODUCTOS ----------

// Devuelve el id del usuario si la petición trae una sesión válida; si no, null.
function obtenerUsuarioSesionOpcional(req) {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  const session = token ? sessions.get(token) : null;
  if (!session || session.expiresAt <= Date.now()) return null;
  return session.userId;
}

function parsearIdProductoResena(req, res) {
  const productId = Number(req.params.id);
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    res.status(400).json({ ok: false, message: "El producto solicitado no es válido." });
    return null;
  }
  return productId;
}

async function consultarResenasProducto(productId, userId) {
  await ensureReviewStatusSchema();
  // Las suspendidas solo las ve su autor (para que sepa por qué no aparece).
  const [rows] = await pool.query(
    `SELECT r.id_resenas AS id,
            r.id_usuario AS userId,
            u.nombre,
            u.apellido,
            r.calificacion AS rating,
            r.comentario AS comment,
            r.compra_verificada AS verified,
            r.estado AS status,
            DATE_FORMAT(r.fecha_creacion, '%Y-%m-%d') AS date
     FROM resenas r
     INNER JOIN usuario u ON u.id_usuario = r.id_usuario
     WHERE r.id_producto = ?
       AND (r.estado = 'ACTIVO' OR r.id_usuario = ?)
     ORDER BY r.fecha_creacion DESC, r.id_resenas DESC`,
    [productId, userId ?? 0],
  );

  const reviews = rows.map((row) => ({
    id: row.id,
    // Solo nombre e inicial del apellido para no exponer datos personales.
    author: `${String(row.nombre || "Cliente").trim()} ${String(row.apellido || "").trim().charAt(0)}${row.apellido ? "." : ""}`.trim(),
    rating: Number(row.rating),
    comment: row.comment || "",
    verified: Boolean(row.verified),
    date: row.date,
    mine: userId !== null && row.userId === userId,
    suspended: row.status === "SUSPENDIDO",
  }));
  const activeReviews = reviews.filter((review) => !review.suspended);
  const count = activeReviews.length;
  const average = count
    ? Math.round((activeReviews.reduce((sum, review) => sum + review.rating, 0) / count) * 10) / 10
    : 0;

  return { count, average, reviews };
}

app.get("/api/productos/:id/resenas", async (req, res) => {
  const productId = parsearIdProductoResena(req, res);
  if (productId === null) return;

  try {
    const data = await consultarResenasProducto(productId, obtenerUsuarioSesionOpcional(req));
    return res.json({ ok: true, ...data });
  } catch (error) {
    console.error("Error al consultar reseñas:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudieron cargar las reseñas." });
  }
});

// Crea o actualiza la reseña del usuario en sesión (una por usuario y producto).
app.put("/api/productos/:id/resenas", requireUserSession, async (req, res) => {
  const productId = parsearIdProductoResena(req, res);
  if (productId === null) return;

  const rating = Number(req.body?.rating);
  const comment = String(req.body?.comment || "").trim();
  const errors = {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    errors.rating = "Selecciona una calificación de 1 a 5 estrellas.";
  }
  if (comment.length < 5 || comment.length > 300) {
    errors.comment = "El comentario debe tener entre 5 y 300 caracteres.";
  }
  if (Object.keys(errors).length) {
    return res.status(400).json({ ok: false, message: "Revisa los datos de tu reseña.", errors });
  }

  try {
    const [products] = await pool.query(
      "SELECT id_producto FROM producto WHERE id_producto = ? AND estado = 'ACTIVO'",
      [productId],
    );
    if (!products.length) {
      return res
        .status(404)
        .json({ ok: false, message: "El producto no existe o no está disponible." });
    }

    const [purchases] = await pool.query(
      `SELECT 1
       FROM venta v
       INNER JOIN detalle_venta dv ON dv.id_venta = v.id_venta
       WHERE v.id_usuario = ? AND dv.id_producto = ? AND v.estado = 'PAGADA'
       LIMIT 1`,
      [req.userId, productId],
    );
    const verified = purchases.length > 0;

    const [result] = await pool.query(
      `INSERT INTO resenas (id_usuario, id_producto, calificacion, comentario, compra_verificada)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         calificacion = VALUES(calificacion),
         comentario = VALUES(comentario),
         compra_verificada = VALUES(compra_verificada),
         fecha_creacion = CURRENT_TIMESTAMP`,
      [req.userId, productId, rating, comment, verified],
    );

    const data = await consultarResenasProducto(productId, req.userId);
    // affectedRows: 1 = insertada, 2 = actualizada. Editar no reactiva una reseña suspendida.
    const updated = result.affectedRows === 2;
    const ownSuspended = data.reviews.some((review) => review.mine && review.suspended);
    return res.status(updated ? 200 : 201).json({
      ok: true,
      message: ownSuspended
        ? "Tu reseña se guardó, pero sigue suspendida por moderación y no es pública."
        : updated
          ? "Tu reseña se actualizó."
          : "¡Gracias! Tu reseña fue publicada.",
      ...data,
    });
  } catch (error) {
    console.error("Error al guardar reseña:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo guardar tu reseña." });
  }
});

// Moderación: el admin suspende o reactiva una reseña (no se eliminan).
app.patch("/api/admin/resenas/:id/estado", requireAdmin, async (req, res) => {
  const reviewId = Number(req.params.id);
  const status = String(req.body?.status || "");
  if (!Number.isSafeInteger(reviewId) || reviewId <= 0) {
    return res.status(400).json({ ok: false, message: "ID de reseña inválido." });
  }
  if (!["ACTIVO", "SUSPENDIDO"].includes(status)) {
    return res.status(400).json({ ok: false, message: "Estado de reseña inválido." });
  }

  try {
    await ensureReviewStatusSchema();
    const [result] = await pool.query(
      "UPDATE resenas SET estado = ? WHERE id_resenas = ?",
      [status, reviewId],
    );
    if (!result.affectedRows) {
      return res.status(404).json({ ok: false, message: "Reseña no encontrada." });
    }
    return res.json({
      ok: true,
      message: status === "SUSPENDIDO" ? "Reseña suspendida." : "Reseña reactivada.",
    });
  } catch (error) {
    console.error("Error cambiando estado de la reseña:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo cambiar el estado de la reseña." });
  }
});

// ---------- PEDIDOS / VENTAS ----------

app.post("/api/admin/pedidos", requireAdmin, async (req, res) => {
  let connection;
  try {
    const clientId = Number(req.body?.clientId);
    const totalVal = Number(req.body?.total);
    if (!Number.isSafeInteger(clientId) || clientId <= 0) {
      return res.status(400).json({
        ok: false,
        message: "Selecciona un cliente válido para el pedido.",
        errors: { clientId: "Selecciona un cliente válido." },
      });
    }
    if (
      !Number.isFinite(totalVal) ||
      totalVal < 1000 ||
      totalVal > 99999999.999999 ||
      totalVal % 500 !== 0
    ) {
      return res.status(400).json({
        ok: false,
        message: "Ingresa un total desde $1.000, en incrementos de $500.",
        errors: { total: "El total debe ser desde $1.000 y avanzar en incrementos de $500." },
      });
    }

    await ensureWarrantyRequestSchema();
    await ensureWarrantyDetailIndexes();
    await ensureProductUnitSchema();
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [userRows] = await connection.query(
      `SELECT u.id_usuario
       FROM usuario u
       INNER JOIN rol r ON r.id_rol = u.id_rol
       WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.nombre_rol = 'Cliente'
       LIMIT 1`,
      [clientId],
    );
    if (!userRows.length) {
      await connection.rollback();
      return res.status(400).json({
        ok: false,
        message: "El cliente seleccionado no está activo o no existe.",
        errors: { clientId: "Selecciona un cliente activo." },
      });
    }

    const [prodRows] = await connection.query(
      "SELECT id_producto, precio FROM producto WHERE estado = 'ACTIVO' ORDER BY id_producto LIMIT 1"
    );
    if (!prodRows.length) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        message: "No hay productos activos para registrar el pedido.",
      });
    }

    const [resultVenta] = await connection.query(
      `INSERT INTO venta (id_usuario, id_empleado, id_sucursal, fecha, metodo_pago, tipo_venta, ciudad, direccion_entrega, estado)
       VALUES (?, 5, 1, NOW(), 'EFECTIVO', 'SUCURSAL', 'Sogamoso', 'Tienda WiiU', 'PAGADA')`,
      [clientId]
    );
    const ventaId = resultVenta.insertId;

    const [detailResult] = await connection.query(
      `INSERT INTO detalle_venta (id_venta, id_producto, cantidad, precio_unitario, subtotal, notas)
       VALUES (?, ?, 1, ?, ?, 'Venta manual desde panel')`,
      [ventaId, prodRows[0].id_producto, totalVal, totalVal]
    );
    // Es el registro de una venta ya entregada en tienda, no un pedido al proveedor.
    await connection.query(
      `INSERT INTO unidad_producto (id_detalle_venta, id_producto, estado, fecha_entrega)
       VALUES (?, ?, 'ENTREGADO', NOW())`,
      [detailResult.insertId, prodRows[0].id_producto],
    );
    await insertAutomaticWarrantyCoverage(connection, detailResult.insertId);
    await connection.commit();

    return res.status(201).json({
      ok: true,
      message: "Pedido registrado en la base de datos.",
      orderId: ventaId,
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Error revirtiendo pedido manual:", rollbackError.message);
      }
    }
    console.error("Error al crear pedido:", error.message);
    return res.status(500).json({ ok: false, message: "No se pudo registrar el pedido." });
  } finally {
    connection?.release();
  }
});

app.patch(
  "/api/admin/garantias/:id/estado",
  requireAdmin,
  async (req, res) => {
    const warrantyId = Number(req.params.id);
    const requestedStatus = String(req.body?.status || "").toUpperCase();
    const description = String(req.body?.description || "").trim();
    if (!Number.isInteger(warrantyId) || warrantyId <= 0) {
      return res.status(400).json({ ok: false, message: "ID de garantía inválido." });
    }
    if (
      !["RECIBIDA", "EN_REVISION", "APROBADA", "RECHAZADA", "CERRADA"].includes(
        requestedStatus,
      )
    ) {
      return res.status(400).json({
        ok: false,
        message: "Selecciona un estado válido para el seguimiento de la garantía.",
      });
    }
    if (description.length < 3 || description.length > 500) {
      return res.status(400).json({
        ok: false,
        message: "La descripción debe tener entre 3 y 500 caracteres.",
      });
    }

    try {
      await ensureAutomaticWarrantyCoverage();
      const [warranties] = await pool.query(
        `SELECT estado_seguimiento,
                DATE(fecha_fin) >= CURRENT_DATE() AS canChangeStatus
         FROM garantia
         WHERE id_garantia = ?`,
        [warrantyId],
      );
      if (!warranties.length) {
        return res.status(404).json({
          ok: false,
          message: "La garantía no existe.",
        });
      }

      const warranty = warranties[0];
      if (Number(warranty.canChangeStatus) !== 1) {
        return res.status(409).json({
          ok: false,
          message: "No se puede cambiar el estado de una garantía vencida.",
        });
      }
      const currentStatus = warranty.estado_seguimiento;
      if (requestedStatus === currentStatus) {
        return res.status(409).json({
          ok: false,
          message: "La garantía ya tiene ese estado.",
        });
      }

      const [result] = await pool.query(
        `UPDATE garantia
         SET estado_seguimiento = ?, descripcion_seguimiento = ?
         WHERE id_garantia = ?
           AND estado_seguimiento = ?
           AND fecha_fin >= CURRENT_DATE()`,
        [requestedStatus, description, warrantyId, currentStatus],
      );
      if (!result.affectedRows) {
        return res.status(409).json({
          ok: false,
          message: "La garantía cambió de estado. Actualiza la tabla e inténtalo de nuevo.",
        });
      }

      return res.json({
        ok: true,
        message: "Estado de seguimiento actualizado correctamente.",
      });
    } catch (error) {
      console.error("Error actualizando estado de garantía:", error.message);
      return res.status(500).json({
        ok: false,
        message: "No se pudo actualizar el estado de la garantía.",
      });
    }
  },
);

// ---------- ELIMINACIONES GENÉRICAS DEL PANEL ----------

app.delete("/api/admin/backups/:filename", requireAdmin, async (req, res) => {
  const filename = req.params.filename;
  if (!isSafeBackupFilename(filename)) {
    return res.status(400).json({ ok: false, message: "Nombre de respaldo inválido." });
  }
  try {
    await ensureBackupTable();
    let deletedLocally = false;
    try {
      await fs.unlink(path.join(BACKUP_DIR, filename));
      deletedLocally = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const [result] = await pool.query(
      `DELETE FROM ${quoteIdentifier(BACKUP_TABLE)} WHERE nombre_archivo = ?`,
      [filename],
    );
    if (!deletedLocally && !result.affectedRows) {
      return res.status(404).json({ ok: false, message: "El respaldo no existe." });
    }
    return res.json({ ok: true, message: "Respaldo eliminado correctamente." });
  } catch (error) {
    console.error("Error eliminando respaldo:", error);
    return res.status(500).json({ ok: false, message: "No se pudo eliminar el respaldo." });
  }
});

app.delete("/api/admin/:recurso/:id", requireAdmin, async (req, res) => {
  const { recurso, id } = req.params;
  try {
    const numId = Number(id);

    if (isNaN(numId)) {
      return res.status(400).json({ ok: false, message: "ID inválido." });
    }
    if (recurso === "pedidos" && (!Number.isSafeInteger(numId) || numId <= 0)) {
      return res.status(400).json({ ok: false, message: "ID de venta inválido." });
    }

    if (recurso === "garantias") {
      return res.status(405).json({
        ok: false,
        message: "Las garantías no se eliminan; suspende la cobertura.",
      });
    } else if (recurso === "mantenimientos" || recurso === "reparaciones") {
      await pool.query("UPDATE servicio SET estado = 'CANCELADO' WHERE id_servicio = ?", [numId]);
    } else if (recurso === "descuentos") {
      await pool.query("UPDATE promocion SET estado = 'INACTIVO' WHERE id_promocion = ?", [numId]);
    } else if (recurso === "clientes") {
      if (numId === req.userId) {
        return res.status(409).json({ ok: false, message: "No puedes suspender tu propia cuenta." });
      }
      const [userRows] = await pool.query(
        "SELECT id_usuario FROM usuario WHERE id_usuario = ?",
        [numId],
      );
      if (!userRows.length) {
        return res.status(404).json({ ok: false, message: "El usuario no existe." });
      }
      await pool.query("UPDATE usuario SET estado = 'INACTIVO' WHERE id_usuario = ?", [numId]);
      invalidarSesionesUsuario(numId);
    } else if (recurso === "pedidos") {
      const [saleRows] = await pool.query(
        "SELECT estado FROM venta WHERE id_venta = ? LIMIT 1",
        [numId],
      );
      if (!saleRows.length) {
        return res.status(404).json({ ok: false, message: "No se encontró la venta solicitada." });
      }
      if (saleRows[0].estado === "ANULADA") {
        return res.status(409).json({ ok: false, message: "La venta ya está anulada." });
      }
      await pool.query("UPDATE venta SET estado = 'ANULADA' WHERE id_venta = ?", [numId]);
      await ensureProductUnitSchema();
      await pool.query(
        `UPDATE unidad_producto u
         INNER JOIN detalle_venta dv ON dv.id_detalle_venta = u.id_detalle_venta
         SET u.estado = 'ANULADO'
         WHERE dv.id_venta = ?`,
        [numId],
      );
    } else if (recurso === "resenas") {
      return res.status(405).json({
        ok: false,
        message: "Las reseñas no se eliminan; suspéndelas desde el panel.",
      });
    } else if (recurso === "productos") {
      await pool.query("UPDATE producto SET estado = 'INACTIVO' WHERE id_producto = ?", [numId]);
    }

    return res.json({
      ok: true,
      message: recurso === "clientes"
        ? "Usuario suspendido correctamente."
        : recurso === "pedidos"
          ? "Venta anulada correctamente."
          : "Registro eliminado de la base de datos.",
    });
  } catch (error) {
    console.error("Error al eliminar registro:", error.message);
    return res.status(500).json({
      ok: false,
      message: recurso === "pedidos"
        ? "No se pudo anular la venta."
        : "No se pudo eliminar el registro.",
    });
  }
});

// Helper to get user role
function obtenerRol(userId) {
  return pool.query(
    `SELECT r.nombre_rol
     FROM usuario u
     INNER JOIN rol r ON r.id_rol = u.id_rol
     WHERE u.id_usuario = ? AND u.estado = 'ACTIVO' AND r.estado = 'ACTIVO'`,
    [userId]
  );
}

async function requireEmployee(req, res, next) {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  const session = token ? sessions.get(token) : null;
  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return res.status(401).json({
      ok: false,
      message: "La sesión del empleado no es válida o venció.",
    });
  }

  try {
    const [rows] = await obtenerRol(session.userId);
    if (rows[0]?.nombre_rol !== "Trabajador") {
      return res.status(403).json({
        ok: false,
        message: "Esta operación está disponible solo para empleados.",
      });
    }

    req.userId = session.userId;
    req.sessionToken = token;
    req.userRol = "Trabajador";
    return next();
  } catch (error) {
    console.error("Error verificando rol de empleado:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo verificar el acceso del empleado.",
    });
  }
}

app.get("/api/admin/backups", requireAdmin, async (req, res) => {
  try {
    await ensureBackupDir();
    await ensureBackupTable();
    const entries = await fs.readdir(BACKUP_DIR, { withFileTypes: true });
    const backupsByName = new Map();
    const [databaseRows] = await pool.query(
      `SELECT id_backup, nombre_archivo, peso, fecha_creacion,
              contenido IS NOT NULL AS has_content
       FROM ${quoteIdentifier(BACKUP_TABLE)}
       ORDER BY id_backup DESC`,
    );
    for (const row of databaseRows) {
      if (!isSafeBackupFilename(row.nombre_archivo) || backupsByName.has(row.nombre_archivo)) continue;
      const createdAt = new Date(row.fecha_creacion);
      backupsByName.set(row.nombre_archivo, {
        id: row.id_backup,
        filename: row.nombre_archivo,
        size: Number(row.peso),
        createdAt: Number.isNaN(createdAt.getTime())
          ? String(row.fecha_creacion || "")
          : createdAt.toISOString(),
        storedLocally: false,
        storedInDatabase: Boolean(row.has_content),
      });
    }

    for (const entry of entries) {
      if (!entry.isFile() || !isSafeBackupFilename(entry.name)) continue;
      const filePath = path.join(BACKUP_DIR, entry.name);
      const stats = await fs.stat(filePath);
      let backupRecord = backupsByName.get(entry.name);
      if (!backupRecord || !backupRecord.storedInDatabase) {
        const content = await fs.readFile(filePath, "utf8");
        let backupCreatedAt = stats.birthtime.toISOString();
        let validBackup = false;
        try {
          const parsedBackup = JSON.parse(content, deserializeBackupValue);
          validateBackup(parsedBackup);
          if (
            typeof parsedBackup.createdAt === "string" &&
            !Number.isNaN(new Date(parsedBackup.createdAt).getTime())
          ) {
            backupCreatedAt = parsedBackup.createdAt;
          }
          validBackup = true;
        } catch (validationError) {
          if (!(validationError instanceof SyntaxError) && validationError.statusCode !== 400) {
            throw validationError;
          }
          console.warn("No se pudo sincronizar un respaldo local con MySQL:", entry.name, validationError.message);
        }

        if (validBackup) {
          const createdAtSql = new Date(backupCreatedAt).toISOString().slice(0, 19).replace("T", " ");
          if (backupRecord) {
            await pool.query(
              `UPDATE ${quoteIdentifier(BACKUP_TABLE)}
               SET ruta_almacenamiento = ?, peso = ?, fecha_creacion = ?,
                   tipo = 'COMPLETO', estado = 'EXITOSO', contenido = ?
               WHERE id_backup = ?`,
              [filePath, stats.size, createdAtSql, content, backupRecord.id],
            );
          } else {
            const [result] = await pool.query(
              `INSERT INTO ${quoteIdentifier(BACKUP_TABLE)}
                 (id_encargado, nombre_archivo, ruta_almacenamiento, peso, fecha_creacion, tipo, estado, contenido)
               VALUES (?, ?, ?, ?, ?, 'COMPLETO', 'EXITOSO', ?)`,
              [req.userId, entry.name, filePath, stats.size, createdAtSql, content],
            );
            backupRecord = {
              id: result.insertId,
              filename: entry.name,
              size: stats.size,
              createdAt: backupCreatedAt,
              storedInDatabase: true,
            };
            backupsByName.set(entry.name, backupRecord);
          }
        }
        if (!backupRecord) {
          backupRecord = {
            filename: entry.name,
            size: stats.size,
            createdAt: backupCreatedAt,
            storedInDatabase: false,
          };
          backupsByName.set(entry.name, backupRecord);
        }
        backupRecord.storedInDatabase = validBackup;
        backupRecord.createdAt = backupCreatedAt;
      }
      backupRecord.storedLocally = true;
      backupRecord.size = stats.size;
    }
    const backups = Array.from(backupsByName.values()).filter(
      (backup) => backup.storedInDatabase || backup.storedLocally,
    );
    backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return res.json({ ok: true, backups });
  } catch (error) {
    console.error("Error listando respaldos:", error);
    return res.status(500).json({ ok: false, message: "No se pudieron listar los respaldos." });
  }
});

app.post("/api/admin/backups", requireAdmin, async (req, res) => {
  try {
    const backup = await createConsistentBackup("backup_wiiu", req.userId);
    return res.status(201).json({
      ok: true,
      message: "Copia de seguridad creada correctamente.",
      backup: {
        filename: backup.filename,
        size: backup.size,
        createdAt: backup.createdAt,
      },
    });
  } catch (error) {
    console.error("Error creando respaldo:", error);
    return res.status(500).json({ ok: false, message: "No se pudo crear el respaldo." });
  }
});

app.get("/api/admin/backups/:filename/download", requireAdmin, async (req, res) => {
  const filename = req.params.filename;
  if (!isSafeBackupFilename(filename)) {
    return res.status(400).json({ ok: false, message: "Nombre de respaldo inválido." });
  }
  try {
    const content = await readBackupContent(filename);
    return res.type("application/json").attachment(filename).send(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      return res.status(404).json({ ok: false, message: "El respaldo no existe." });
    }
    console.error("Error descargando respaldo:", error);
    return res.status(500).json({ ok: false, message: "No se pudo descargar el respaldo." });
  }
});

// Solo una restauración a la vez: dos en paralelo se pisarían las tablas.
let restoreInProgress = false;

app.post("/api/admin/backups/:filename/restore", requireAdmin, async (req, res) => {
  const filename = req.params.filename;
  if (!isSafeBackupFilename(filename)) {
    return res.status(400).json({ ok: false, message: "Nombre de respaldo inválido." });
  }
  if (restoreInProgress) {
    return res.status(409).json({
      ok: false,
      message: "Ya hay una restauración en curso. Espera a que termine.",
    });
  }
  restoreInProgress = true;

  let connection;
  let recoveryBackup;
  try {
    const rawBackup = await readBackupContent(filename);
    const backup = JSON.parse(rawBackup, deserializeBackupValue);
    validateBackup(backup);
    recoveryBackup = await createConsistentBackup("backup_pre_restore", req.userId);
    connection = await pool.getConnection();
    try {
      await applyBackup(connection, backup);
    } catch (restoreError) {
      let recovered = false;
      try {
        const recoveryTableNames = new Set(
          recoveryBackup.backup.tables.map((table) => table.name),
        );
        await connection.query("SET FOREIGN_KEY_CHECKS = 0");
        try {
          for (const table of backup.tables) {
            if (
              table.name !== BACKUP_TABLE &&
              !recoveryTableNames.has(table.name)
            ) {
              await connection.query(`DROP TABLE IF EXISTS ${quoteIdentifier(table.name)}`);
            }
          }
        } finally {
          await connection.query("SET FOREIGN_KEY_CHECKS = 1");
        }
        await applyBackup(connection, recoveryBackup.backup);
        recovered = true;
      } catch (recoveryError) {
        console.error("Error recuperando la base de datos tras fallar la restauración:", recoveryError);
      }
      const message = recovered
        ? `La restauración falló y se recuperó el estado anterior. El respaldo preventivo quedó guardado como ${recoveryBackup.filename}.`
        : `La restauración falló. El respaldo preventivo quedó guardado como ${recoveryBackup.filename}; la recuperación automática no se completó.`;
      return res.status(500).json({
        ok: false,
        message,
        details: restoreError.message,
        recoveryBackup: recoveryBackup.filename,
        rollbackRestored: recovered,
      });
    }

    return res.json({
      ok: true,
      message: `Copia de seguridad restaurada correctamente. Respaldo preventivo: ${recoveryBackup.filename}.`,
      recoveryBackup: recoveryBackup.filename,
    });
  } catch (error) {
    console.error("Error restaurando respaldo:", error);
    if (error.code === "ENOENT") {
      return res.status(404).json({ ok: false, message: "El respaldo no existe." });
    }
    if (error instanceof SyntaxError) {
      return res.status(400).json({
        ok: false,
        message: "El archivo de respaldo no es válido.",
      });
    }
    return res.status(error.statusCode || 500).json({
      ok: false,
      message: error.statusCode === 400
        ? error.message
        : "No se pudo restaurar el respaldo.",
      details: error.message,
    });
  } finally {
    if (connection) connection.release();
    restoreInProgress = false;
  }
});

// Middleware to ensure the user is an administrator
async function requireAdmin(req, res, next) {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  const session = token ? sessions.get(token) : null;
  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return res.status(401).json({
      ok: false,
      message: "La sesión del administrador no es válida o venció.",
    });
  }

  try {
    const [rows] = await obtenerRol(session.userId);
    const rol = rows[0]?.nombre_rol;
    if (rol !== "Administrador") {
      return res.status(403).json({
        ok: false,
        message: "Esta operación está disponible solo para administradores.",
      });
    }

    req.userId = session.userId;
    req.sessionToken = token;
    req.userRol = rol;
    return next();
  } catch (error) {
    console.error("Error verificando rol de administrador:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo verificar el acceso del administrador.",
    });
  }
}

app.get("/api/admin/delivery-units", requireAdmin, async (req, res) => {
  try {
    await ensureAutomaticWarrantyCoverage();
    const [units] = await pool.query(
      `SELECT
         un.id_unidad AS id,
         v.id_venta AS saleId,
         CONCAT('VTA-', v.id_venta) AS ticket,
         p.nombre AS product,
         p.requiere_serial = 1 AS requiresSerial,
         un.numero_serie AS serial,
         un.estado AS status,
         CONCAT(cl.nombre, ' ', cl.apellido) AS client,
         COALESCE(v.telefono, cl.telefono) AS phone,
         v.tipo_venta AS deliveryType,
         v.fecha AS soldAt,
         un.fecha_pedido AS orderedAt,
         un.fecha_recepcion AS receivedAt,
         un.fecha_entrega AS deliveredAt,
         CONCAT('OC-', dco.id_compra) AS supplierOrder
       FROM unidad_producto un
       INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = un.id_producto
       INNER JOIN usuario cl ON cl.id_usuario = v.id_usuario
       LEFT JOIN detalle_compra dco ON dco.id_detalle_compra = un.id_detalle_compra
       WHERE v.estado = 'PAGADA'
         AND (
           un.estado IN ('PENDIENTE', 'PEDIDO', 'RECIBIDO')
           OR (
             un.estado = 'ENTREGADO'
             AND un.id_empleado_entrega IS NOT NULL
             AND un.fecha_entrega >= NOW() - INTERVAL 7 DAY
           )
         )
       ORDER BY v.fecha DESC, un.id_unidad`,
    );
    return res.json({
      ok: true,
      units: units.map((unit) => ({
        ...unit,
        requiresSerial: Boolean(unit.requiresSerial),
      })),
    });
  } catch (error) {
    console.error("Error cargando unidades para confirmación de pagos:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudieron cargar los pedidos y entregas.",
    });
  }
});

app.patch("/api/admin/delivery-units/:id", requireAdmin, async (req, res) => {
  const unitId = Number(req.params.id);
  const action = String(req.body?.action || "");
  const serial = normalizeSerialNumber(req.body?.serial);
  const allowedFrom = {
    order: ["PENDIENTE"],
    receive: ["PENDIENTE", "PEDIDO"],
    deliver: ["RECIBIDO"],
  };

  if (!Number.isSafeInteger(unitId) || unitId <= 0 || !Object.hasOwn(allowedFrom, action)) {
    return res.status(400).json({ ok: false, message: "La acción solicitada no es válida." });
  }
  if (serial && !SERIAL_NUMBER_PATTERN.test(serial)) {
    return res.status(400).json({
      ok: false,
      code: "SERIAL_INVALIDO",
      message: "El número de serie debe tener entre 3 y 60 letras, números o guiones.",
    });
  }

  let connection;
  try {
    await ensureAutomaticWarrantyCoverage();
    connection = await pool.getConnection();
    const branch = await obtenerSucursalPrincipal(connection);
    if (!branch) {
      return res.status(409).json({ ok: false, message: MENSAJE_SIN_TIENDA_ACTIVA });
    }

    await connection.beginTransaction();
    const [unitRows] = await connection.query(
      `SELECT
         un.id_unidad AS id,
         un.id_detalle_venta AS detailId,
         un.estado AS status,
         un.numero_serie AS serial,
         p.requiere_serial = 1 AS requiresSerial,
         p.nombre AS product
       FROM unidad_producto un
       INNER JOIN detalle_venta dv ON dv.id_detalle_venta = un.id_detalle_venta
       INNER JOIN venta v ON v.id_venta = dv.id_venta
       INNER JOIN producto p ON p.id_producto = un.id_producto
       WHERE un.id_unidad = ? AND v.estado = 'PAGADA'
       FOR UPDATE`,
      [unitId],
    );
    const unit = unitRows[0];
    if (!unit) {
      await revertirTransaccionEmpleado(connection);
      return res.status(404).json({ ok: false, message: "No se encontró esa unidad." });
    }
    if (!allowedFrom[action].includes(unit.status)) {
      await revertirTransaccionEmpleado(connection);
      return res.status(409).json({
        ok: false,
        code: "ESTADO_CAMBIADO",
        message: "Esta unidad ya cambió de estado. Actualiza el tablero.",
      });
    }

    const requiresSerial = Boolean(unit.requiresSerial);
    if (action === "order") {
      await connection.query(
        "UPDATE unidad_producto SET estado = 'PEDIDO', fecha_pedido = NOW() WHERE id_unidad = ?",
        [unitId],
      );
    } else if (action === "receive") {
      if (requiresSerial && !serial) {
        await revertirTransaccionEmpleado(connection);
        return res.status(400).json({
          ok: false,
          code: "SERIAL_REQUERIDO",
          message: `Escanea el número de serie de ${unit.product}.`,
        });
      }
      await connection.query(
        `UPDATE unidad_producto
         SET estado = 'RECIBIDO',
             numero_serie = ?,
             fecha_pedido = COALESCE(fecha_pedido, NOW()),
             fecha_recepcion = NOW(),
             id_empleado_recepcion = ?
         WHERE id_unidad = ?`,
        [serial || null, req.userId, unitId],
      );
    } else {
      if (unit.serial && serial !== unit.serial) {
        await revertirTransaccionEmpleado(connection);
        return res.status(409).json({
          ok: false,
          code: "SERIAL_NO_COINCIDE",
          message: serial
            ? "Ese serial no corresponde a esta unidad. Revisa que sea la caja correcta."
            : "Escanea el serial de la caja para confirmar que es la unidad correcta.",
        });
      }
      if (!unit.serial && requiresSerial && !serial) {
        await revertirTransaccionEmpleado(connection);
        return res.status(400).json({
          ok: false,
          code: "SERIAL_REQUERIDO",
          message: `Escanea el número de serie de ${unit.product} antes de entregarlo.`,
        });
      }
      await connection.query(
        `UPDATE unidad_producto
         SET estado = 'ENTREGADO',
             numero_serie = COALESCE(numero_serie, ?),
             fecha_entrega = NOW(),
             id_empleado_entrega = ?
         WHERE id_unidad = ?`,
        [serial || null, req.userId, unitId],
      );
      await insertAutomaticWarrantyCoverage(connection, unit.detailId);
    }

    await connection.commit();
    const messages = {
      order: `${unit.product} quedó marcado como pedido al proveedor.`,
      receive: `${unit.product} quedó registrado en tienda.`,
      deliver: `${unit.product} entregado.`,
    };
    return res.json({ ok: true, message: messages[action] });
  } catch (error) {
    if (connection) await revertirTransaccionEmpleado(connection);
    console.error("Error actualizando unidad desde administrador:", error.message);
    return res.status(500).json({
      ok: false,
      message: "No se pudo actualizar la unidad.",
    });
  } finally {
    if (connection) connection.release();
  }
});

// Iniciar el servidor después de registrar todas las rutas.
app.listen(PORT, () => {
  console.log(`Servidor Express corriendo en http://localhost:${PORT}`);
});