const path = require("path");
const sqlite3 = require("sqlite3");
const { open } = require("sqlite");

function looksLikeMeshUdpJson(o) {
  return (
    o &&
    typeof o === "object" &&
    typeof o.v === "number" &&
    typeof o.n === "number" &&
    (typeof o.i === "string" || typeof o.M === "string") &&
    Array.isArray(o.p)
  );
}

function createSqliteStore({ dbPath, sensorValueFieldNames, sensorTypeName }) {
  let db = null;
  let connectingPromise = null;
  const resolvedPath = path.isAbsolute(dbPath || "")
    ? dbPath
    : path.join(__dirname, dbPath || "mesh-data.sqlite");

  async function connect() {
    if (db) return db;
    if (connectingPromise) return connectingPromise;

    connectingPromise = (async () => {
      const database = await open({
        filename: resolvedPath,
        driver: sqlite3.Database,
      });

      // Enable Write-Ahead Logging + NORMAL sync for high-throughput non-blocking writes
      await database.exec(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;"
      );

      await database.exec(`
        CREATE TABLE IF NOT EXISTS Data (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mac TEXT NOT NULL,
          deviceTime TEXT,
          serverTime TEXT NOT NULL,
          meshLevel INTEGER,
          schemaVersion INTEGER,
          packetLoss REAL,
          port INTEGER,
          sensorType INTEGER,
          sensorName TEXT,
          field TEXT NOT NULL,
          value REAL NOT NULL,
          nodeTimeValid INTEGER,
          sourceIp TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_data_time ON Data(serverTime DESC);
        CREATE INDEX IF NOT EXISTS idx_data_time_mac_sensor ON Data(serverTime DESC, mac, sensorName);
        CREATE INDEX IF NOT EXISTS idx_data_mac_field_time ON Data(mac, field, serverTime);

        CREATE TABLE IF NOT EXISTS Firmwares (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          targetType TEXT NOT NULL,
          version TEXT NOT NULL,
          filename TEXT NOT NULL UNIQUE,
          originalName TEXT,
          fileSize INTEGER NOT NULL,
          checksum TEXT,
          bin BLOB,
          channel TEXT DEFAULT 'stable',
          notes TEXT,
          uploadedAt TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_firmwares_type ON Firmwares(targetType, uploadedAt DESC);

        CREATE TABLE IF NOT EXISTS OtaJobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          jobId TEXT NOT NULL UNIQUE,
          targetType TEXT NOT NULL,
          targetDetail TEXT,
          targetMac TEXT,
          version TEXT NOT NULL,
          firmwareUrl TEXT NOT NULL,
          fileSize INTEGER,
          checksum TEXT,
          status TEXT NOT NULL,
          progress INTEGER DEFAULT 0,
          summary TEXT,
          errorMsg TEXT,
          startedAt TEXT NOT NULL,
          completedAt TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_otajobs_time ON OtaJobs(startedAt DESC);

        CREATE TABLE IF NOT EXISTS Gateways (
          gw_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          location TEXT DEFAULT '',
          latitude REAL DEFAULT NULL,
          longitude REAL DEFAULT NULL,
          root_mac TEXT DEFAULT '',
          mesh_id TEXT DEFAULT '',
          ip TEXT DEFAULT '',
          status TEXT DEFAULT 'online',
          last_seen TEXT NOT NULL,
          node_count INTEGER DEFAULT 0,
          notes TEXT DEFAULT '',
          root_status_json TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_gateways_status ON Gateways(status, last_seen DESC);

        CREATE TABLE IF NOT EXISTS MeshNetworks (
          mesh_id TEXT PRIMARY KEY,
          gw_id TEXT NOT NULL,
          name TEXT NOT NULL,
          channel INTEGER DEFAULT 1,
          node_count INTEGER DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS NodesMeta (
          mac TEXT PRIMARY KEY,
          name TEXT DEFAULT '',
          location TEXT DEFAULT '',
          latitude REAL DEFAULT NULL,
          longitude REAL DEFAULT NULL,
          notes TEXT DEFAULT '',
          firmware_ver TEXT DEFAULT '',
          battery_pct REAL DEFAULT NULL,
          is_charging INTEGER DEFAULT NULL,
          runtime_errors TEXT DEFAULT '[]',
          last_mesh_level INTEGER DEFAULT NULL,
          last_schema_version INTEGER DEFAULT 1,
          last_gw_id TEXT DEFAULT 'gw-default',
          last_mesh_id TEXT DEFAULT 'mesh-default',
          last_packet_loss REAL DEFAULT NULL,
          last_seen TEXT DEFAULT '',
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS HighRateBatches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mac TEXT NOT NULL,
          seq INTEGER,
          t0Ms INTEGER,
          serverTime TEXT NOT NULL,
          rateHz INTEGER,
          port INTEGER,
          scale INTEGER,
          sampleCount INTEGER NOT NULL,
          minVal REAL,
          maxVal REAL,
          avgVal REAL,
          samplesJson TEXT NOT NULL,
          sourceIp TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_hr_mac_time ON HighRateBatches(mac, serverTime DESC);

        CREATE TABLE IF NOT EXISTS SensorCatalog (
          sensor_type INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          display_name TEXT NOT NULL,
          read_freq_hz REAL DEFAULT 1.0,
          fields_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS NodeSensors (
          mac TEXT NOT NULL,
          sensorName TEXT NOT NULL,
          lastSeen TEXT NOT NULL,
          sampleCount INTEGER DEFAULT 1,
          PRIMARY KEY (mac, sensorName)
        );
        CREATE INDEX IF NOT EXISTS idx_node_sensors_mac_time
          ON NodeSensors(mac, lastSeen DESC);

        CREATE TABLE IF NOT EXISTS GatewayConnectionEvents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          gw_id TEXT NOT NULL,
          mesh_id TEXT DEFAULT 'mesh-default',
          mac TEXT DEFAULT '',
          event_type TEXT NOT NULL,
          start_time TEXT DEFAULT '',
          end_time TEXT DEFAULT '',
          duration_s INTEGER DEFAULT 0,
          reason TEXT DEFAULT '',
          buffered_frames INTEGER DEFAULT 0,
          ws_reconnect_count INTEGER DEFAULT 0,
          source_ip TEXT DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gw_conn_events_time
          ON GatewayConnectionEvents(gw_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS GatewayMetricsHistory (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          gw_id TEXT NOT NULL,
          mesh_id TEXT DEFAULT 'mesh-default',
          mac TEXT DEFAULT '',
          wifi_ssid TEXT DEFAULT '',
          wifi_rssi REAL DEFAULT NULL,
          sta_ip TEXT DEFAULT '',
          ws_reconnect_count INTEGER DEFAULT 0,
          sd_ready INTEGER DEFAULT 0,
          sd_used_pct REAL DEFAULT 0,
          sd_replaying INTEGER DEFAULT 0,
          outage_count INTEGER DEFAULT 0,
          cpu_load_percent REAL DEFAULT NULL,
          ram_used_percent REAL DEFAULT NULL,
          battery_percent REAL DEFAULT NULL,
          battery_voltage_v REAL DEFAULT NULL,
          uptime_s INTEGER DEFAULT NULL,
          server_time TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gw_metrics_time
          ON GatewayMetricsHistory(gw_id, server_time DESC);
      `);

      // Auto-migrate tables if created with older schema versions
      try {
        const fwTableInfo = await database.all("PRAGMA table_info(Firmwares)");
        const hasBin = fwTableInfo.some((col) => col.name === "bin");
        if (!hasBin && fwTableInfo.length > 0) {
          await database.run("ALTER TABLE Firmwares ADD COLUMN bin BLOB");
          console.log("[db] Auto-migrated: Added 'bin' BLOB column to Firmwares table in SQLite");
        }

        const otaTableInfo = await database.all("PRAGMA table_info(OtaJobs)");
        const hasTargetDetail = otaTableInfo.some((col) => col.name === "targetDetail");
        if (!hasTargetDetail && otaTableInfo.length > 0) {
          await database.run("ALTER TABLE OtaJobs ADD COLUMN targetDetail TEXT");
          await database.run("UPDATE OtaJobs SET targetDetail = targetMac WHERE targetDetail IS NULL");
          console.log("[db] Auto-migrated: Added 'targetDetail' column to OtaJobs table in SQLite");
        }

        // Migrate Gateways table for latitude, longitude, and root_status_json
        const gwTableInfo = await database.all("PRAGMA table_info(Gateways)");
        const hasLat = gwTableInfo.some((col) => col.name === "latitude");
        if (!hasLat && gwTableInfo.length > 0) {
          await database.run("ALTER TABLE Gateways ADD COLUMN latitude REAL DEFAULT NULL");
          await database.run("ALTER TABLE Gateways ADD COLUMN longitude REAL DEFAULT NULL");
          console.log("[db] Auto-migrated: Added 'latitude' and 'longitude' columns to Gateways table");
        }
        const hasRootStatus = gwTableInfo.some((col) => col.name === "root_status_json");
        if (!hasRootStatus && gwTableInfo.length > 0) {
          await database.run("ALTER TABLE Gateways ADD COLUMN root_status_json TEXT DEFAULT ''");
          console.log("[db] Auto-migrated: Added 'root_status_json' column to Gateways table");
        }
        const hasStatusJson = gwTableInfo.some((col) => col.name === "status_json");
        if (!hasStatusJson && gwTableInfo.length > 0) {
          await database.run("ALTER TABLE Gateways ADD COLUMN status_json TEXT DEFAULT ''");
          console.log("[db] Auto-migrated: Added 'status_json' column to Gateways table");
        }

        // Migrate Data table for Multi-Gateway support (gw_id, mesh_id)
        const dataTableInfo = await database.all("PRAGMA table_info(Data)");
        const hasGwId = dataTableInfo.some((col) => col.name === "gw_id");
        if (!hasGwId && dataTableInfo.length > 0) {
          await database.run("ALTER TABLE Data ADD COLUMN gw_id TEXT DEFAULT 'gw-default'");
          await database.run("ALTER TABLE Data ADD COLUMN mesh_id TEXT DEFAULT 'mesh-default'");
          await database.run("CREATE INDEX IF NOT EXISTS idx_data_gw_mesh ON Data(gw_id, mesh_id, serverTime DESC)");
          console.log("[db] Auto-migrated: Added 'gw_id' and 'mesh_id' columns to Data table");
        }

        // Migrate NodesMeta table for latest telemetry snapshot fields (ver, b, c, err, meshLevel, gw_id)
        const nmTableInfo = await database.all("PRAGMA table_info(NodesMeta)");
        if (nmTableInfo.length > 0) {
          const nmCols = new Set(nmTableInfo.map((col) => col.name));
          const migrations = [
            ["firmware_ver", "TEXT DEFAULT ''"],
            ["battery_pct", "REAL DEFAULT NULL"],
            ["is_charging", "INTEGER DEFAULT NULL"],
            ["runtime_errors", "TEXT DEFAULT '[]'"],
            ["last_mesh_level", "INTEGER DEFAULT NULL"],
            ["last_schema_version", "INTEGER DEFAULT 1"],
            ["last_gw_id", "TEXT DEFAULT 'gw-default'"],
            ["last_mesh_id", "TEXT DEFAULT 'mesh-default'"],
            ["last_packet_loss", "REAL DEFAULT NULL"],
            ["last_seen", "TEXT DEFAULT ''"],
          ];
          for (const [colName, colDef] of migrations) {
            if (!nmCols.has(colName)) {
              await database.run(`ALTER TABLE NodesMeta ADD COLUMN ${colName} ${colDef}`);
            }
          }
        }

        // One-time backfill of NodeSensors lookup table from existing Data rows (makes /api/history/meta <1ms)
        try {
          const nsCnt = await database.get("SELECT COUNT(*) as c FROM NodeSensors");
          if (!nsCnt || Number(nsCnt.c) === 0) {
            await database.run(`
              INSERT OR IGNORE INTO NodeSensors (mac, sensorName, lastSeen, sampleCount)
              SELECT UPPER(TRIM(mac)), sensorName, MAX(serverTime), COUNT(*)
              FROM Data
              WHERE mac IS NOT NULL AND TRIM(mac) != ''
                AND sensorName IS NOT NULL AND sensorName != '' AND sensorName != 'Gateway'
              GROUP BY UPPER(TRIM(mac)), sensorName
            `);
            console.log("[db] Backfilled NodeSensors per-node sensor registry from Data");
          }
        } catch (e) {
          console.warn("[db] NodeSensors backfill warning:", e.message);
        }

        // Purge legacy gateway status rows from Data table so they are not treated as mesh nodes
        try {
          const purgeRes = await database.run("DELETE FROM Data WHERE meshLevel < 0 OR sensorName = 'Gateway'");
          if (purgeRes && purgeRes.changes > 0) {
            console.log(`[db] Auto-cleaned: Purged ${purgeRes.changes} legacy gateway status rows from Data table`);
          }
        } catch (e) {
          console.warn("[db] Clean legacy gateway status rows warning:", e.message);
        }
      } catch (e) {
        console.warn("[db] Migration check warning:", e.message);
      }

      db = database;
      return database;
    })();

    try {
      return await connectingPromise;
    } finally {
      connectingPromise = null;
    }
  }

  async function ensureConnected() {
    if (!db) {
      await connect();
    }
    return db;
  }

  function isValidDeviceRtc(isoText) {
    if (typeof isoText !== "string") return false;
    const trimmed = isoText.trim();
    if (!trimmed || trimmed.startsWith("1970") || trimmed.startsWith("2000")) return false;
    const ms = new Date(trimmed).getTime();
    return Number.isFinite(ms) && ms >= 1577836800000; // >= 2020-01-01
  }

  function deriveGwIdFromMac(macStr) {
    if (typeof macStr !== "string") return "gw-default";
    const hex = macStr.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    if (hex.length >= 6) {
      return `GW-${hex.slice(-6)}`;
    }
    return "gw-default";
  }

  function normalizeRuntimeErrors(errField) {
    if (!Array.isArray(errField)) return [];
    return errField
      .map((e) => String(e).trim())
      .filter((e) => /^0x[0-9a-fA-F]{1,4}$/.test(e))
      .map((e) => {
        const hex = e.slice(2).toUpperCase();
        const padded = hex.length <= 2 ? hex.padStart(2, "0") : hex.padStart(4, "0");
        return `0x${padded}`;
      });
  }

  function buildMeshRows(pkt, sourceIp, receivedAt) {
    if (!looksLikeMeshUdpJson(pkt)) return [];
    const serverTime = receivedAt.toISOString();
    const deviceTime = pkt && typeof pkt.t === "string" ? pkt.t.trim() : null;
    const nodeTimeValid = isValidDeviceRtc(deviceTime) ? 1 : 0;
    const meshLevel = Number(pkt.n);
    const schemaVersion = Number(pkt.v);
    const packetLossRaw = pkt.packetloss ?? pkt.packetLoss;
    const packetLoss =
      packetLossRaw !== undefined && packetLossRaw !== null && packetLossRaw !== ""
        ? Number(packetLossRaw)
        : null;
    const mac = String(pkt.M || pkt.i || "").trim();
    if (!mac || mac === "0.0.0.0") return [];

    const gwObj = pkt.gateway || {};
    const gw_id = String(pkt.gw_id || pkt.gwId || gwObj.gw_id || gwObj.id || "gw-default");
    const mesh_id = String(pkt.mesh_id || pkt.meshId || gwObj.mesh_id || "mesh-default");

    const rows = [];

    pkt.p.forEach((row) => {
      if (!Array.isArray(row) || row.length < 3) return;
      const port = Number(row[0]);
      const sensorType = Number(row[1]);
      const sensorName = sensorTypeName(sensorType);
      const values = row.slice(2);
      const labels = sensorValueFieldNames[sensorType] || [];
      values.forEach((cell, idx) => {
        const value = Number(cell);
        if (!Number.isFinite(value)) return;
        const field = labels[idx] || `v${idx}`;
        rows.push({
          mac,
          gw_id,
          mesh_id,
          deviceTime,
          serverTime,
          meshLevel,
          schemaVersion,
          packetLoss: Number.isFinite(packetLoss) ? packetLoss : null,
          port,
          sensorType,
          sensorName,
          field,
          value,
          nodeTimeValid,
          sourceIp,
        });
      });
    });

    const batteryRaw = pkt.b;
    const batteryPct =
      batteryRaw !== undefined && batteryRaw !== null && batteryRaw !== ""
        ? Number(batteryRaw)
        : NaN;
    if (Number.isFinite(batteryPct) && batteryPct >= 0 && batteryPct <= 100) {
      rows.push({
        mac,
        gw_id,
        mesh_id,
        deviceTime,
        serverTime,
        meshLevel,
        schemaVersion,
        packetLoss: Number.isFinite(packetLoss) ? packetLoss : null,
        port: 0,
        sensorType: -1,
        sensorName: "System",
        field: "battery_pct",
        value: batteryPct,
        nodeTimeValid,
        sourceIp,
      });
    }

    if (Number.isFinite(packetLoss)) {
      rows.push({
        mac,
        gw_id,
        mesh_id,
        deviceTime,
        serverTime,
        meshLevel,
        schemaVersion,
        packetLoss,
        port: 0,
        sensorType: -1,
        sensorName: "System",
        field: "packetloss",
        value: packetLoss,
        nodeTimeValid,
        sourceIp,
      });
    }

    return rows;
  }

  async function upsertNodeTelemetrySnapshot(activeDb, pkt, receivedAt) {
    const mac = String(pkt.M || pkt.i || "").trim();
    if (!mac || mac === "0.0.0.0") return;

    const nowIso = receivedAt.toISOString();
    const gwObj = pkt.gateway || {};
    const gwId = String(pkt.gw_id || pkt.gwId || gwObj.gw_id || gwObj.id || "gw-default");
    const meshId = String(pkt.mesh_id || pkt.meshId || gwObj.mesh_id || "mesh-default");
    const meshLevel = Number.isFinite(Number(pkt.n)) ? Number(pkt.n) : null;
    const schemaVersion = Number.isFinite(Number(pkt.v)) ? Number(pkt.v) : 1;
    const firmwareVer = typeof pkt.ver === "string" && pkt.ver.trim() ? pkt.ver.trim() : null;
    const batteryPct =
      pkt.b !== undefined && pkt.b !== null && Number.isFinite(Number(pkt.b))
        ? Number(pkt.b)
        : null;
    const isCharging =
      pkt.c !== undefined && pkt.c !== null && Number.isFinite(Number(pkt.c))
        ? (Number(pkt.c) ? 1 : 0)
        : null;
    const runtimeErrors = Array.isArray(pkt.err)
      ? JSON.stringify(normalizeRuntimeErrors(pkt.err))
      : null;
    const packetLossRaw = pkt.packetloss ?? pkt.packetLoss;
    const packetLoss =
      packetLossRaw !== undefined && packetLossRaw !== null && packetLossRaw !== "" && Number.isFinite(Number(packetLossRaw))
        ? Number(packetLossRaw)
        : null;

    const existing = await activeDb.get("SELECT mac FROM NodesMeta WHERE mac = ?", [mac]);
    if (existing) {
      const updates = ["last_seen = ?", "updated_at = ?"];
      const params = [nowIso, nowIso];
      if (meshLevel !== null && !pkt._packetLossOnly) {
        updates.push("last_mesh_level = ?");
        params.push(meshLevel);
      }
      if (schemaVersion !== null) {
        updates.push("last_schema_version = ?");
        params.push(schemaVersion);
      }
      if (gwId && (!pkt._packetLossOnly || gwId !== "gw-default")) {
        updates.push("last_gw_id = ?");
        params.push(gwId);
      }
      if (meshId && (!pkt._packetLossOnly || meshId !== "mesh-default")) {
        updates.push("last_mesh_id = ?");
        params.push(meshId);
      }
      if (firmwareVer !== null) {
        updates.push("firmware_ver = ?");
        params.push(firmwareVer);
      }
      if (batteryPct !== null) {
        updates.push("battery_pct = ?");
        params.push(batteryPct);
      }
      if (isCharging !== null) {
        updates.push("is_charging = ?");
        params.push(isCharging);
      }
      if (runtimeErrors !== null) {
        updates.push("runtime_errors = ?");
        params.push(runtimeErrors);
      }
      if (packetLoss !== null) {
        updates.push("last_packet_loss = ?");
        params.push(packetLoss);
      }
      params.push(mac);
      await activeDb.run(`UPDATE NodesMeta SET ${updates.join(", ")} WHERE mac = ?`, params);
    } else {
      await activeDb.run(
        `INSERT INTO NodesMeta (
          mac, name, location, latitude, longitude, notes,
          firmware_ver, battery_pct, is_charging, runtime_errors,
          last_mesh_level, last_schema_version, last_gw_id, last_mesh_id,
          last_packet_loss, last_seen, updated_at
        ) VALUES (?, ?, '', NULL, NULL, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          mac,
          "",
          firmwareVer || "",
          batteryPct,
          isCharging,
          runtimeErrors || "[]",
          meshLevel,
          schemaVersion,
          gwId,
          meshId,
          packetLoss,
          nowIso,
          nowIso,
        ]
      );
    }
  }

  const nodeSensorLastTouchMs = new Map();
  const NODE_SENSOR_TOUCH_THROTTLE_MS = 10000;

  async function recordNodeSensors(activeDb, mac, sensorNames, seenIso) {
    const macNorm = String(mac || "").trim().toUpperCase();
    if (!macNorm || macNorm === "0.0.0.0" || !Array.isArray(sensorNames) || sensorNames.length === 0) return;
    const nowMs = Date.now();
    const toWrite = [];
    for (const rawName of sensorNames) {
      const sName = String(rawName || "").trim();
      if (!sName || sName === "Gateway") continue;
      const cacheKey = `${macNorm}|${sName}`;
      const lastMs = nodeSensorLastTouchMs.get(cacheKey) || 0;
      if (nowMs - lastMs >= NODE_SENSOR_TOUCH_THROTTLE_MS) {
        nodeSensorLastTouchMs.set(cacheKey, nowMs);
        toWrite.push(sName);
      }
    }
    if (toWrite.length === 0) return;
    for (const sName of toWrite) {
      try {
        await activeDb.run(
          `INSERT INTO NodeSensors (mac, sensorName, lastSeen, sampleCount)
           VALUES (?, ?, ?, 1)
           ON CONFLICT(mac, sensorName) DO UPDATE SET
             lastSeen = excluded.lastSeen,
             sampleCount = NodeSensors.sampleCount + 1`,
          [macNorm, sName, seenIso]
        );
      } catch (_) {}
    }
  }

  async function persistMeshPacket(pkt, sourceIp, receivedAt = new Date()) {
    const activeDb = await ensureConnected();
    if (!looksLikeMeshUdpJson(pkt)) return 0;

    try {
      await upsertNodeTelemetrySnapshot(activeDb, pkt, receivedAt);
    } catch (e) {
      console.warn("[sqlite] upsertNodeTelemetrySnapshot warning:", e.message);
    }

    const rows = buildMeshRows(pkt, sourceIp, receivedAt);
    if (rows.length > 0) {
      const placeholders = rows.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      const values = [];
      rows.forEach((r) => {
        values.push(
          r.mac,
          r.gw_id,
          r.mesh_id,
          r.deviceTime,
          r.serverTime,
          r.meshLevel,
          r.schemaVersion,
          r.packetLoss,
          r.port,
          r.sensorType,
          r.sensorName,
          r.field,
          r.value,
          r.nodeTimeValid,
          r.sourceIp
        );
      });

      const query = `
        INSERT INTO Data (
          mac, gw_id, mesh_id, deviceTime, serverTime, meshLevel, 
          schemaVersion, packetLoss, port, sensorType, sensorName, 
          field, value, nodeTimeValid, sourceIp
        ) VALUES ${placeholders}
      `;

      try {
        await activeDb.run(query, values);
        const macSeen = rows[0]?.mac;
        const distinctSensors = Array.from(new Set(rows.map((r) => r.sensorName).filter(Boolean)));
        await recordNodeSensors(activeDb, macSeen, distinctSensors, receivedAt.toISOString());
      } catch (err) {
        console.error("[sqlite] insert failed:", err.message);
        return 0;
      }
    }

    // Auto-register / update Gateway in Gateways table
    if (!pkt._packetLossOnly) {
      try {
        const gwObj = pkt.gateway || {};
        const gwId = String(pkt.gw_id || pkt.gwId || gwObj.gw_id || gwObj.id || "gw-default");
        const gwName = String(pkt.gw_name || gwObj.name || gwObj.gw_name || (gwId === "gw-default" ? "Gateway 1 - Primary Station" : gwId));
        const location = String(pkt.location || gwObj.location || (gwId === "gw-default" ? "Primary Zone" : ""));
        const levelNum = Number(pkt.n);
        const isRootLevel = levelNum === 0 || levelNum === 1;
        const rootMac = String(pkt.root_mac || gwObj.root_mac || (isRootLevel ? pkt.M || pkt.i : ""));
        const meshId = String(pkt.mesh_id || pkt.meshId || gwObj.mesh_id || "mesh-default");

        await upsertGateway({
          gw_id: gwId,
          name: gwName,
          location,
          root_mac: rootMac,
          mesh_id: meshId,
          ip: sourceIp,
          status: "online",
          last_seen: receivedAt.toISOString(),
        });
      } catch (e) {
        // Non-blocking
      }
    }

    return rows.length;
  }

  const lastGatewayMetricsWriteMs = new Map();
  const GW_METRICS_HISTORY_INTERVAL_MS = 30000;

  async function persistGatewayStatus(pkt, sourceIp, receivedAt = new Date()) {
    if (!pkt || pkt.type !== "gateway_status") return 0;
    const serverTime = receivedAt.toISOString();
    const rootMac = String(pkt.mac || pkt.sta_mac || "").trim();
    const gw_id = String(pkt.gw_id || pkt.gwId || deriveGwIdFromMac(rootMac)).trim() || "gw-default";
    const mesh_id = String(pkt.mesh_id || pkt.meshId || "mesh-default").trim() || "mesh-default";
    const gwName = String(pkt.name || pkt.gw_name || (gw_id === "gw-default" ? "Gateway 1 - Primary Station" : gw_id));
    const location = String(pkt.location || (gw_id === "gw-default" ? "Primary Zone" : ""));
    const staIp = String(pkt.sta_ip || sourceIp || "");

    const toNum = (v) => (v !== undefined && v !== null && Number.isFinite(Number(v)) ? Number(v) : null);
    const statusSnapshot = {
      wifi_ssid: String(pkt.wifi_ssid || ""),
      wifi_rssi: toNum(pkt.wifi_rssi),
      sta_ip: staIp,
      sta_gateway: String(pkt.sta_gateway || ""),
      ws_connected: pkt.ws_connected !== undefined ? Boolean(pkt.ws_connected) : true,
      ws_reconnect_count: toNum(pkt.ws_reconnect_count) ?? 0,
      time_synced: pkt.time_synced !== undefined ? Boolean(pkt.time_synced) : null,
      sd_ready: pkt.sd_ready !== undefined ? Boolean(pkt.sd_ready) : null,
      sd_total_mb: toNum(pkt.sd_total_mb),
      sd_free_mb: toNum(pkt.sd_free_mb),
      sd_used_pct: toNum(pkt.sd_used_pct),
      sd_replaying: pkt.sd_replaying !== undefined ? Boolean(pkt.sd_replaying) : false,
      sd_replayed_frames: toNum(pkt.sd_replayed_frames) ?? 0,
      outage_count: toNum(pkt.outage_count) ?? 0,
      cpu_load_percent: toNum(pkt.cpu_load_percent),
      ram_used_kb: toNum(pkt.ram_used_kb),
      ram_used_percent: toNum(pkt.ram_used_percent),
      battery_voltage_v: toNum(pkt.battery_voltage_v),
      battery_percent: toNum(pkt.battery_percent),
      power_source: String(pkt.power_source || "unknown"),
      uptime_s: toNum(pkt.uptime_s),
      rx_packet_count: toNum(pkt.rx_packet_count),
      tx_packet_count: toNum(pkt.tx_packet_count),
      firmware_ver: String(pkt.firmware_ver || ""),
      last_seen: serverTime,
    };

    try {
      await upsertGateway({
        gw_id,
        name: gwName,
        location,
        root_mac: rootMac,
        mesh_id,
        ip: staIp,
        status: "online",
        last_seen: serverTime,
      });
      const activeDb = await ensureConnected();
      await activeDb.run(
        `UPDATE Gateways SET status_json = ? WHERE gw_id = ?`,
        [JSON.stringify(statusSnapshot), gw_id]
      );

      const nowMs = receivedAt.getTime();
      const prevMs = lastGatewayMetricsWriteMs.get(gw_id) || 0;
      if (nowMs - prevMs >= GW_METRICS_HISTORY_INTERVAL_MS) {
        lastGatewayMetricsWriteMs.set(gw_id, nowMs);
        await activeDb.run(
          `INSERT INTO GatewayMetricsHistory
            (gw_id, mesh_id, mac, wifi_ssid, wifi_rssi, sta_ip, ws_reconnect_count,
             sd_ready, sd_used_pct, sd_replaying, outage_count,
             cpu_load_percent, ram_used_percent, battery_percent, battery_voltage_v, uptime_s, server_time)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            gw_id,
            mesh_id,
            rootMac,
            statusSnapshot.wifi_ssid,
            statusSnapshot.wifi_rssi,
            statusSnapshot.sta_ip,
            statusSnapshot.ws_reconnect_count,
            statusSnapshot.sd_ready ? 1 : 0,
            statusSnapshot.sd_used_pct ?? 0,
            statusSnapshot.sd_replaying ? 1 : 0,
            statusSnapshot.outage_count,
            statusSnapshot.cpu_load_percent,
            statusSnapshot.ram_used_percent,
            statusSnapshot.battery_percent,
            statusSnapshot.battery_voltage_v,
            statusSnapshot.uptime_s,
            serverTime,
          ]
        );
      }
      return 1;
    } catch (err) {
      console.error("[sqlite] persistGatewayStatus failed:", err.message);
      return 0;
    }
  }

  async function markGatewayOffline(gwId, offlineAt = new Date()) {
    const id = String(gwId || "").trim();
    if (!id) return 0;
    try {
      const activeDb = await ensureConnected();
      await activeDb.run(
        `UPDATE Gateways SET status = 'offline', last_seen = ? WHERE gw_id = ?`,
        [offlineAt.toISOString(), id]
      );
      return 1;
    } catch (err) {
      console.error("[sqlite] markGatewayOffline failed:", err.message);
      return 0;
    }
  }

  async function recordGatewayConnectionEvent({
    gw_id = "gw-default",
    mesh_id = "mesh-default",
    mac = "",
    event_type = "outage",
    start_time = "",
    end_time = "",
    duration_s = 0,
    reason = "",
    buffered_frames = 0,
    ws_reconnect_count = 0,
    source_ip = "",
    created_at = new Date().toISOString(),
  } = {}) {
    try {
      const activeDb = await ensureConnected();
      await activeDb.run(
        `INSERT INTO GatewayConnectionEvents
          (gw_id, mesh_id, mac, event_type, start_time, end_time, duration_s,
           reason, buffered_frames, ws_reconnect_count, source_ip, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(gw_id || "gw-default").trim(),
          String(mesh_id || "mesh-default").trim(),
          String(mac || "").trim(),
          String(event_type || "outage").trim(),
          String(start_time || ""),
          String(end_time || ""),
          Number.isFinite(Number(duration_s)) ? Math.max(0, Math.round(Number(duration_s))) : 0,
          String(reason || ""),
          Number.isFinite(Number(buffered_frames)) ? Math.max(0, Math.round(Number(buffered_frames))) : 0,
          Number.isFinite(Number(ws_reconnect_count)) ? Math.max(0, Math.round(Number(ws_reconnect_count))) : 0,
          String(source_ip || ""),
          created_at,
        ]
      );
      return 1;
    } catch (err) {
      console.error("[sqlite] recordGatewayConnectionEvent failed:", err.message);
      return 0;
    }
  }

  async function getGatewayConnectionEvents({ gw_id = "", limit = 100 } = {}) {
    const activeDb = await ensureConnected();
    const max = Math.max(1, Math.min(Number(limit) || 100, 1000));
    const cleanGw = String(gw_id || "").trim();
    if (cleanGw) {
      return await activeDb.all(
        `SELECT * FROM GatewayConnectionEvents WHERE gw_id = ? ORDER BY created_at DESC LIMIT ?`,
        [cleanGw, max]
      );
    }
    return await activeDb.all(
      `SELECT * FROM GatewayConnectionEvents ORDER BY created_at DESC LIMIT ?`,
      [max]
    );
  }

  async function getGatewayMetricsHistory({ gw_id = "", limit = 200 } = {}) {
    const activeDb = await ensureConnected();
    const max = Math.max(1, Math.min(Number(limit) || 200, 2000));
    const cleanGw = String(gw_id || "").trim();
    if (cleanGw) {
      return await activeDb.all(
        `SELECT * FROM GatewayMetricsHistory WHERE gw_id = ? ORDER BY server_time DESC LIMIT ?`,
        [cleanGw, max]
      );
    }
    return await activeDb.all(
      `SELECT * FROM GatewayMetricsHistory ORDER BY server_time DESC LIMIT ?`,
      [max]
    );
  }

  async function persistRootStatus(pkt, sourceIp, receivedAt = new Date()) {
    if (!pkt || pkt.type !== "root_status") return 0;
    const activeDb = await ensureConnected();
    const serverTime = receivedAt.toISOString();
    const rootMac = String(pkt.mac || pkt.M || "").trim();
    const gw_id = String(pkt.gw_id || pkt.gwId || "gw-default").trim() || "gw-default";
    const mesh_id = String(pkt.mesh_id || pkt.meshId || "mesh-default").trim() || "mesh-default";

    const normalized = {
      type: "root_status",
      gw_id,
      mesh_id,
      mac: rootMac,
      meshLevel: 1,
      ver: typeof pkt.ver === "string" && pkt.ver.trim() ? pkt.ver.trim() : "0.0.0",
      uptime_s: Number.isFinite(Number(pkt.uptime_s)) ? Number(pkt.uptime_s) : null,
      wifi_channel: Number.isFinite(Number(pkt.wifi_channel)) ? Number(pkt.wifi_channel) : null,
      connected_nodes: Number.isFinite(Number(pkt.connected_nodes)) ? Number(pkt.connected_nodes) : 0,
      rx_frames: Number.isFinite(Number(pkt.rx_frames)) ? Number(pkt.rx_frames) : 0,
      queued_frames: Number.isFinite(Number(pkt.queued_frames)) ? Number(pkt.queued_frames) : 0,
      dropped_frames: Number.isFinite(Number(pkt.dropped_frames)) ? Number(pkt.dropped_frames) : 0,
      uart_queue_used: Number.isFinite(Number(pkt.uart_queue_used)) ? Number(pkt.uart_queue_used) : 0,
      uart_queue_total: Number.isFinite(Number(pkt.uart_queue_total)) ? Number(pkt.uart_queue_total) : 0,
      free_heap_kb: Number.isFinite(Number(pkt.free_heap_kb)) ? Number(pkt.free_heap_kb) : null,
      b: pkt.b !== undefined && pkt.b !== null && Number.isFinite(Number(pkt.b)) ? Number(pkt.b) : null,
      c: pkt.c !== undefined && pkt.c !== null && Number.isFinite(Number(pkt.c)) ? (Number(pkt.c) ? 1 : 0) : null,
      err: normalizeRuntimeErrors(pkt.err),
      last_seen: serverTime,
    };

    try {
      await upsertGateway({
        gw_id,
        name: gw_id === "gw-default" ? "Gateway 1 - Primary Station" : gw_id,
        location: gw_id === "gw-default" ? "Primary Zone" : "",
        root_mac: rootMac,
        mesh_id,
        ip: sourceIp || "",
        status: "online",
        last_seen: serverTime,
      });
      await activeDb.run(
        `UPDATE Gateways SET root_status_json = ?, root_mac = COALESCE(NULLIF(?, ''), root_mac) WHERE gw_id = ?`,
        [JSON.stringify(normalized), rootMac, gw_id]
      );
      return 1;
    } catch (err) {
      console.error("[sqlite] persistRootStatus failed:", err.message);
      return 0;
    }
  }

  async function upsertGateway({ gw_id, name, location, latitude = null, longitude = null, root_mac, mesh_id, ip, status = "online", last_seen = new Date().toISOString(), notes = "" }) {
    const activeDb = await ensureConnected();
    const id = String(gw_id || "gw-default").trim();
    const cleanIp = ip && ip !== "127.0.0.1" && ip !== "0.0.0.0" ? ip : "";
    const cleanMac = root_mac && root_mac !== "gateway" ? root_mac : "";
    await activeDb.run(
      `INSERT INTO Gateways (gw_id, name, location, latitude, longitude, root_mac, mesh_id, ip, status, last_seen, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(gw_id) DO UPDATE SET
         status = excluded.status,
         last_seen = excluded.last_seen,
         ip = COALESCE(NULLIF(excluded.ip, ''), Gateways.ip),
         root_mac = COALESCE(NULLIF(excluded.root_mac, ''), Gateways.root_mac),
         mesh_id = COALESCE(NULLIF(excluded.mesh_id, ''), Gateways.mesh_id)`,
      [id, name || id, location || "", latitude, longitude, cleanMac, mesh_id || "", cleanIp || ip || "", status, last_seen, notes || ""]
    );
  }

  async function getGateways() {
    const activeDb = await ensureConnected();
    const gws = await activeDb.all("SELECT * FROM Gateways ORDER BY last_seen DESC");
    
    for (const gw of gws) {
      gw.mac = gw.root_mac || "";
      if (gw.root_status_json) {
        try {
          gw.root_status = JSON.parse(gw.root_status_json);
        } catch {
          gw.root_status = null;
        }
      } else {
        gw.root_status = null;
      }
      delete gw.root_status_json;

      if (gw.status_json) {
        try {
          gw.gateway_status = JSON.parse(gw.status_json);
        } catch {
          gw.gateway_status = null;
        }
      } else {
        gw.gateway_status = null;
      }
      delete gw.status_json;

      const countRes = await activeDb.get(
        `SELECT COUNT(*) as cnt FROM (
          SELECT DISTINCT mac FROM Data WHERE gw_id = ? AND meshLevel >= 2
          UNION
          SELECT DISTINCT mac FROM NodesMeta WHERE last_gw_id = ? AND last_mesh_level >= 2
        )`,
        [gw.gw_id, gw.gw_id]
      );
      gw.node_count = countRes ? countRes.cnt : 0;
      
      const lastSeenMs = new Date(gw.last_seen).getTime();
      if (Date.now() - lastSeenMs > 60000) {
        gw.status = "offline";
      }
    }
    
    return gws;
  }

  async function deleteGateway(gwId) {
    const activeDb = await ensureConnected();
    const id = String(gwId || "").trim();
    if (!id) return 0;
    await activeDb.run("DELETE FROM Gateways WHERE gw_id = ?", [id]);
    await activeDb.run("DELETE FROM Data WHERE gw_id = ?", [id]);
    await activeDb.run("DELETE FROM NodesMeta WHERE last_gw_id = ?", [id]);
    return 1;
  }

  async function deleteGateways(gwIds = []) {
    const activeDb = await ensureConnected();
    if (!Array.isArray(gwIds) || gwIds.length === 0) return 0;
    const placeholders = gwIds.map(() => "?").join(",");
    await activeDb.run(`DELETE FROM Gateways WHERE gw_id IN (${placeholders})`, gwIds);
    await activeDb.run(`DELETE FROM Data WHERE gw_id IN (${placeholders})`, gwIds);
    await activeDb.run(`DELETE FROM NodesMeta WHERE last_gw_id IN (${placeholders})`, gwIds);
    return gwIds.length;
  }

  async function deleteNodes(macs = []) {
    const activeDb = await ensureConnected();
    if (!Array.isArray(macs) || macs.length === 0) return 0;
    const placeholders = macs.map(() => "?").join(",");
    const res = await activeDb.run(
      `DELETE FROM Data WHERE mac IN (${placeholders}) OR sourceIp IN (${placeholders})`,
      [...macs, ...macs]
    );
    await activeDb.run(`DELETE FROM NodesMeta WHERE mac IN (${placeholders})`, macs);
    await activeDb.run(`DELETE FROM HighRateBatches WHERE mac IN (${placeholders})`, macs);
    await activeDb.run(`DELETE FROM NodeSensors WHERE mac IN (${placeholders})`, macs.map((m) => String(m || "").trim().toUpperCase()));
    console.log(`[db] deleteNodes: deleted ${res?.changes || 0} rows for ${macs.length} nodes:`, macs);
    return res?.changes || macs.length;
  }

  async function updateGatewayMeta(gw_id, { name, location, latitude, longitude, notes }) {
    const activeDb = await ensureConnected();
    const id = String(gw_id || "").trim();
    const updates = [];
    const params = [];
    if (name !== undefined) { updates.push("name = ?"); params.push(name); }
    if (location !== undefined) { updates.push("location = ?"); params.push(location); }
    if (latitude !== undefined) { updates.push("latitude = ?"); params.push(latitude !== null && latitude !== "" ? Number(latitude) : null); }
    if (longitude !== undefined) { updates.push("longitude = ?"); params.push(longitude !== null && longitude !== "" ? Number(longitude) : null); }
    if (notes !== undefined) { updates.push("notes = ?"); params.push(notes); }
    if (!updates.length) return null;
    params.push(id);
    await activeDb.run(`UPDATE Gateways SET ${updates.join(", ")} WHERE gw_id = ?`, params);
    return await activeDb.get("SELECT * FROM Gateways WHERE gw_id = ?", [id]);
  }

  async function updateNodeMeta(mac, { name, location, latitude, longitude, notes }) {
    const activeDb = await ensureConnected();
    const id = String(mac || "").trim();
    if (!id) return null;
    const nowIso = new Date().toISOString();
    const existing = await activeDb.get("SELECT * FROM NodesMeta WHERE mac = ?", [id]);
    const latVal = latitude !== undefined && latitude !== null && latitude !== "" ? Number(latitude) : null;
    const lonVal = longitude !== undefined && longitude !== null && longitude !== "" ? Number(longitude) : null;

    if (existing) {
      const updates = ["updated_at = ?"];
      const params = [nowIso];
      if (name !== undefined) { updates.push("name = ?"); params.push(name); }
      if (location !== undefined) { updates.push("location = ?"); params.push(location); }
      if (latitude !== undefined) { updates.push("latitude = ?"); params.push(latVal); }
      if (longitude !== undefined) { updates.push("longitude = ?"); params.push(lonVal); }
      if (notes !== undefined) { updates.push("notes = ?"); params.push(notes); }
      params.push(id);
      await activeDb.run(`UPDATE NodesMeta SET ${updates.join(", ")} WHERE mac = ?`, params);
    } else {
      await activeDb.run(
        `INSERT INTO NodesMeta (mac, name, location, latitude, longitude, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, name || id, location || "", latVal, lonVal, notes || "", nowIso]
      );
    }
    return await activeDb.get("SELECT * FROM NodesMeta WHERE mac = ?", [id]);
  }

  async function getNodesMeta() {
    const activeDb = await ensureConnected();
    return await activeDb.all("SELECT * FROM NodesMeta");
  }

  async function getNodeSnapshot(gw_id = null) {
    const activeDb = await ensureConnected();

    // Latest telemetry per MAC from Data (using MAX(id) to avoid arbitrary GROUP BY values)
    const latestDataRows = await activeDb.all(`
      SELECT d.mac, d.gw_id, d.mesh_id, d.serverTime as lastSeen, d.meshLevel, d.schemaVersion, d.packetLoss
      FROM Data d
      INNER JOIN (
        SELECT mac, MAX(id) as maxId
        FROM Data
        WHERE (meshLevel >= 0 OR meshLevel IS NULL) AND (sensorName != 'Gateway' OR sensorName IS NULL)
        GROUP BY mac
      ) latest ON d.id = latest.maxId
    `);

    const metaRows = await activeDb.all("SELECT * FROM NodesMeta");
    const byMac = new Map();

    for (const r of latestDataRows) {
      byMac.set(r.mac, {
        id: r.mac,
        mac: r.mac,
        gw_id: r.gw_id || "gw-default",
        mesh_id: r.mesh_id || "mesh-default",
        lastSeen: r.lastSeen || "",
        meshLevel: r.meshLevel,
        schemaVersion: r.schemaVersion,
        packetLoss: r.packetLoss,
        firmwareVersion: "",
        b: null,
        c: null,
        runtimeErrors: [],
        node_name: "",
        node_location: "",
        latitude: null,
        longitude: null,
        node_notes: "",
      });
    }

    for (const nm of metaRows) {
      const prev = byMac.get(nm.mac) || {
        id: nm.mac,
        mac: nm.mac,
        gw_id: nm.last_gw_id || "gw-default",
        mesh_id: nm.last_mesh_id || "mesh-default",
        lastSeen: nm.last_seen || nm.updated_at || "",
        meshLevel: nm.last_mesh_level,
        schemaVersion: nm.last_schema_version || 1,
        packetLoss: nm.last_packet_loss,
        firmwareVersion: "",
        b: null,
        c: null,
        runtimeErrors: [],
      };

      let parsedErrors = [];
      if (nm.runtime_errors) {
        try {
          const arr = JSON.parse(nm.runtime_errors);
          if (Array.isArray(arr)) parsedErrors = arr;
        } catch {
          parsedErrors = [];
        }
      }

      const prevTs = prev.lastSeen ? new Date(prev.lastSeen).getTime() : 0;
      const metaTs = nm.last_seen ? new Date(nm.last_seen).getTime() : 0;
      const bestLastSeen = metaTs >= prevTs && nm.last_seen ? nm.last_seen : prev.lastSeen;

      byMac.set(nm.mac, {
        ...prev,
        gw_id: (metaTs >= prevTs && nm.last_gw_id) ? nm.last_gw_id : (prev.gw_id || nm.last_gw_id || "gw-default"),
        mesh_id: (metaTs >= prevTs && nm.last_mesh_id) ? nm.last_mesh_id : (prev.mesh_id || nm.last_mesh_id || "mesh-default"),
        lastSeen: bestLastSeen,
        meshLevel: (metaTs >= prevTs && nm.last_mesh_level != null) ? nm.last_mesh_level : (prev.meshLevel ?? nm.last_mesh_level),
        schemaVersion: nm.last_schema_version ?? prev.schemaVersion ?? 1,
        packetLoss: nm.last_packet_loss != null ? nm.last_packet_loss : prev.packetLoss,
        firmwareVersion: nm.firmware_ver || prev.firmwareVersion || "",
        b: nm.battery_pct != null ? Number(nm.battery_pct) : null,
        c: nm.is_charging != null ? Number(nm.is_charging) : null,
        runtimeErrors: parsedErrors,
        node_name: nm.name || "",
        node_location: nm.location || "",
        latitude: nm.latitude ?? null,
        longitude: nm.longitude ?? null,
        node_notes: nm.notes || "",
      });
    }

    let result = Array.from(byMac.values()).filter((r) => {
      const ml = r.meshLevel != null ? Number(r.meshLevel) : null;
      // Exclude Root Coordinator nodes (level 0 or 1) from Sensor Nodes snapshot;
      // Root status lives in Gateways.root_status.
      return ml === null || ml >= 2;
    });
    if (gw_id && gw_id !== "all") {
      result = result.filter((r) => r.gw_id === gw_id);
    }
    result.sort((a, b) => a.mac.localeCompare(b.mac));

    return result.map((r) => ({
      ...r,
      lastSeen: r.lastSeen ? new Date(r.lastSeen) : new Date(0),
    }));
  }

  async function getHistoryMacs(limit = 200, gw_id = null, from = null, to = null) {
    const activeDb = await ensureConnected();
    const n = Math.max(1, Math.min(Number(limit) || 200, 2000));
    const gwFilter = typeof gw_id === "string" ? gw_id.trim() : "";
    const hasGwFilter = Boolean(gwFilter && gwFilter !== "all");

    const fromDate = from ? new Date(from) : null;
    const toDate = to ? new Date(to) : null;
    const fromIso = fromDate && Number.isFinite(fromDate.getTime()) ? fromDate.toISOString() : null;
    const toIso = toDate && Number.isFinite(toDate.getTime()) ? toDate.toISOString() : null;

    let rows = [];
    if (fromIso || toIso) {
      // Time-scoped database query: return ONLY MACs & sensors that actually have samples in [from, to]
      let query = `
        SELECT UPPER(TRIM(d.mac)) as mac, d.sensorName, MAX(d.serverTime) as lastSeen, COUNT(*) as sampleCount
        FROM Data d
        LEFT JOIN NodesMeta nm ON UPPER(nm.mac) = UPPER(TRIM(d.mac))
        WHERE COALESCE(nm.last_mesh_level, d.meshLevel, 2) >= 2
          AND d.mac IS NOT NULL AND TRIM(d.mac) != ''
          AND d.sensorName IS NOT NULL AND d.sensorName != '' AND d.sensorName != 'Gateway'
      `;
      const params = [];
      if (fromIso) {
        query += ` AND d.serverTime >= ? `;
        params.push(fromIso);
      }
      if (toIso) {
        query += ` AND d.serverTime <= ? `;
        params.push(toIso);
      }
      if (hasGwFilter) {
        query += ` AND COALESCE(NULLIF(nm.last_gw_id, ''), d.gw_id, 'gw-default') = ? `;
        params.push(gwFilter);
      }
      query += `
        GROUP BY UPPER(TRIM(d.mac)), d.sensorName
        ORDER BY lastSeen DESC
      `;
      rows = await activeDb.all(query, params);
    } else {
      let query = `
        SELECT ns.mac, ns.sensorName, ns.lastSeen, ns.sampleCount,
               COALESCE(nm.last_mesh_level, 2) as meshLevel,
               COALESCE(NULLIF(nm.last_gw_id, ''), 'gw-default') as gwId
        FROM NodeSensors ns
        LEFT JOIN NodesMeta nm ON UPPER(nm.mac) = ns.mac
        WHERE COALESCE(nm.last_mesh_level, 2) >= 2
          AND ns.sensorName != 'Gateway'
      `;
      const params = [];
      if (hasGwFilter) {
        query += ` AND COALESCE(NULLIF(nm.last_gw_id, ''), 'gw-default') = ? `;
        params.push(gwFilter);
      }
      query += ` ORDER BY ns.lastSeen DESC `;
      rows = await activeDb.all(query, params);
    }

    const byMac = new Map();
    for (const r of rows) {
      const macKey = String(r.mac || "").trim().toUpperCase();
      if (!macKey) continue;
      let entry = byMac.get(macKey);
      if (!entry) {
        entry = { mac: macKey, lastSeen: r.lastSeen, sensors: [], sensorMeta: [] };
        byMac.set(macKey, entry);
      }
      if (r.lastSeen && (!entry.lastSeen || r.lastSeen > entry.lastSeen)) {
        entry.lastSeen = r.lastSeen;
      }
      if (r.sensorName && !entry.sensors.includes(r.sensorName)) {
        entry.sensors.push(r.sensorName);
        entry.sensorMeta.push({
          name: r.sensorName,
          lastSeen: r.lastSeen,
          sampleCount: Number(r.sampleCount || 0),
        });
      }
    }

    return Array.from(byMac.values())
      .sort((a, b) => String(b.lastSeen || "").localeCompare(String(a.lastSeen || "")))
      .slice(0, n)
      .map((entry) => {
        const realSensors = entry.sensors.filter((s) => s !== "System");
        const orderedSensors = entry.sensors.includes("System")
          ? [...realSensors, "System"]
          : realSensors;
        return {
          mac: entry.mac,
          lastSeen: entry.lastSeen ? new Date(entry.lastSeen) : new Date(0),
          sensors: orderedSensors,
          sensorMeta: entry.sensorMeta,
        };
      });
  }

  async function getHistorySeries({ mac, sensorName, field, from, to, limit = 2000 }) {
    const activeDb = await ensureConnected();
    const macNorm = String(mac || "").trim();
    const sensorNameNorm = String(sensorName || "").trim();
    const fieldNorm = String(field || "").trim();
    if (!macNorm || !fieldNorm) return [];
    const max = Math.max(1, Math.min(Number(limit) || 2000, 5000));

    let query = `SELECT mac, sensorName, field, serverTime as time, value FROM Data WHERE mac = ? AND field = ?`;
    const params = [macNorm, fieldNorm];

    if (sensorNameNorm) {
      query += ` AND sensorName = ?`;
      params.push(sensorNameNorm);
    }

    if (from) {
      const d = new Date(from);
      if (Number.isFinite(d.getTime())) {
        query += ` AND serverTime >= ?`;
        params.push(d.toISOString());
      }
    }
    if (to) {
      const d = new Date(to);
      if (Number.isFinite(d.getTime())) {
        query += ` AND serverTime <= ?`;
        params.push(d.toISOString());
      }
    }

    if (from) {
      query += ` ORDER BY serverTime ASC LIMIT ?`;
      params.push(max);
      const rows = await activeDb.all(query, params);
      return rows.map(r => ({
        mac: r.mac,
        field: r.field,
        value: r.value,
        time: new Date(r.time)
      }));
    } else {
      query += ` ORDER BY serverTime DESC LIMIT ?`;
      params.push(max);
      const rows = await activeDb.all(query, params);
      rows.reverse();
      return rows.map(r => ({
        mac: r.mac,
        field: r.field,
        value: r.value,
        time: new Date(r.time)
      }));
    }

  }

  function toLocalTimeStr(isoString) {
    if (!isoString) return "";
    const d = new Date(isoString);
    if (!Number.isFinite(d.getTime())) return isoString;
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  async function getHistoryAllForMacCsv(mac, from, to, onProgress, res) {
    const activeDb = await ensureConnected();
    const macNorm = String(mac || "").trim();
    const header = "DeviceTime,ServerTime,MeshLevel,PacketLoss,Port,Sensor,Field,Value\n";
    
    if (!macNorm) {
      if (res) { res.write(header); res.end(); return; }
      return header;
    }

    let countQuery = `SELECT COUNT(*) as c FROM Data WHERE mac = ?`;
    let query = `SELECT deviceTime, serverTime, meshLevel, packetLoss, port, sensorName, field, value FROM Data WHERE mac = ?`;
    const params = [macNorm];

    if (from) {
      const d = new Date(from);
      if (Number.isFinite(d.getTime())) {
        countQuery += ` AND serverTime >= ?`;
        query += ` AND serverTime >= ?`;
        params.push(d.toISOString());
      }
    }
    if (to) {
      const d = new Date(to);
      if (Number.isFinite(d.getTime())) {
        countQuery += ` AND serverTime <= ?`;
        query += ` AND serverTime <= ?`;
        params.push(d.toISOString());
      }
    }

    const countRow = await activeDb.get(countQuery, params);
    const total = countRow ? countRow.c : 0;

    query += ` ORDER BY serverTime ASC`;

    if (res) {
      res.write(header);
    }

    let csvAccumulator = res ? null : header;
    
    if (total === 0) {
      if (res) { res.end(); return; }
      return csvAccumulator;
    }

    const limit = 5000;
    let offset = 0;

    while (offset < total) {
      const chunkQuery = query + ` LIMIT ${limit} OFFSET ${offset}`;
      const rows = await activeDb.all(chunkQuery, params);
      
      if (rows.length === 0) break;

      let chunkCsv = "";
      rows.forEach(r => {
        const dt = toLocalTimeStr(r.deviceTime);
        const st = toLocalTimeStr(r.serverTime);
        chunkCsv += `${dt},${st},${r.meshLevel || ""},${r.packetLoss || 0},${r.port || 0},${r.sensorName || ""},${r.field || ""},${r.value || 0}\n`;
      });

      if (res) {
        // Write to stream
        res.write(chunkCsv);
      } else {
        // Accumulate in memory
        csvAccumulator += chunkCsv;
      }

      offset += rows.length;
      if (onProgress) onProgress(offset, total);
    }

    if (res) {
      res.end();
      return;
    }
    return csvAccumulator;
  }

  // --- Firmware & OTA Job Methods ---

  async function saveFirmware({ targetType, version, filename, originalName, fileSize, checksum, bin, channel = "stable", notes = "" }) {
    const activeDb = await ensureConnected();
    const uploadedAt = new Date().toISOString();
    
    // Check if duplicate filename exists, replace or insert
    const existing = await activeDb.get("SELECT id FROM Firmwares WHERE filename = ?", [filename]);
    if (existing) {
      await activeDb.run(
        `UPDATE Firmwares SET targetType = ?, version = ?, originalName = ?, fileSize = ?, checksum = ?, bin = ?, channel = ?, notes = ?, uploadedAt = ? WHERE id = ?`,
        [targetType, version, originalName, fileSize, checksum, bin, channel, notes, uploadedAt, existing.id]
      );
      return { id: existing.id, targetType, version, filename, originalName, fileSize, checksum, channel, notes, uploadedAt };
    }

    const result = await activeDb.run(
      `INSERT INTO Firmwares (targetType, version, filename, originalName, fileSize, checksum, bin, channel, notes, uploadedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [targetType, version, filename, originalName, fileSize, checksum, bin, channel, notes, uploadedAt]
    );
    return { id: result.lastID, targetType, version, filename, originalName, fileSize, checksum, channel, notes, uploadedAt };
  }

  async function getFirmwares(targetType = null) {
    const activeDb = await ensureConnected();
    // Exclude 'bin' column for light & fast UI listing
    if (targetType) {
      return await activeDb.all("SELECT id, targetType, version, filename, originalName, fileSize, checksum, channel, notes, uploadedAt FROM Firmwares WHERE targetType = ? ORDER BY uploadedAt DESC", [targetType]);
    }
    return await activeDb.all("SELECT id, targetType, version, filename, originalName, fileSize, checksum, channel, notes, uploadedAt FROM Firmwares ORDER BY uploadedAt DESC");
  }

  async function getFirmwareById(id) {
    const activeDb = await ensureConnected();
    return await activeDb.get("SELECT id, targetType, version, filename, originalName, fileSize, checksum, channel, notes, uploadedAt FROM Firmwares WHERE id = ?", [id]);
  }

  async function getFirmwareByFilename(filename) {
    const activeDb = await ensureConnected();
    return await activeDb.get("SELECT id, targetType, version, filename, originalName, fileSize, checksum, channel, notes, uploadedAt FROM Firmwares WHERE filename = ? COLLATE NOCASE", [filename]);
  }

  async function getFirmwareBinary(filename) {
    const activeDb = await ensureConnected();
    const fw = await activeDb.get("SELECT id, filename, version, fileSize, checksum, bin FROM Firmwares WHERE filename = ? COLLATE NOCASE", [filename]);
    if (!fw) return null;

    // Fallback: If bin is NULL (uploaded before BLOB migration), check if file is on server disk and auto-repair
    if (!fw.bin) {
      const possiblePaths = [
        path.join(__dirname, "uploads", "firmware", filename),
        path.join(__dirname, "uploads", filename),
      ];
      for (const p of possiblePaths) {
        if (fs.existsSync(p)) {
          try {
            const buf = fs.readFileSync(p);
            await activeDb.run("UPDATE Firmwares SET bin = ? WHERE id = ?", [buf, fw.id]);
            fw.bin = buf;
            console.log(`[db] Auto-repaired firmware binary in SQLite from disk: ${filename}`);
            break;
          } catch (e) {}
        }
      }
    }
    return fw;
  }

  async function deleteFirmware(id) {
    const activeDb = await ensureConnected();
    const item = await activeDb.get("SELECT id, filename FROM Firmwares WHERE id = ?", [id]);
    if (item) {
      await activeDb.run("DELETE FROM Firmwares WHERE id = ?", [id]);
    }
    return item;
  }

  async function createOtaJob({ jobId, targetType, targetDetail, targetMac = "all", version, firmwareUrl, fileSize = 0, checksum = "", summary = "" }) {
    const activeDb = await ensureConnected();
    const startedAt = new Date().toISOString();
    const status = "Initiated";
    const progress = 0;
    const finalTargetDetail = targetDetail || targetMac || (targetType === "gateway" ? "gateway" : "all");

    await activeDb.run(
      `INSERT INTO OtaJobs (jobId, targetType, targetDetail, targetMac, version, firmwareUrl, fileSize, checksum, status, progress, summary, startedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [jobId, targetType, finalTargetDetail, finalTargetDetail, version, firmwareUrl, fileSize, checksum, status, progress, summary, startedAt]
    );

    return { jobId, targetType, targetDetail: finalTargetDetail, targetMac: finalTargetDetail, version, firmwareUrl, fileSize, checksum, status, progress, summary, startedAt };
  }

  async function updateOtaJobProgress(jobId, { status, progress, summary, errorMsg, completedAt }) {
    const activeDb = await ensureConnected();
    const updates = [];
    const params = [];

    if (status !== undefined) {
      updates.push("status = ?");
      params.push(status);
    }
    if (progress !== undefined) {
      updates.push("progress = ?");
      params.push(progress);
    }
    if (summary !== undefined) {
      updates.push("summary = ?");
      params.push(summary);
    }
    if (errorMsg !== undefined) {
      updates.push("errorMsg = ?");
      params.push(errorMsg);
    }
    if (completedAt !== undefined) {
      updates.push("completedAt = ?");
      params.push(completedAt);
    }

    if (updates.length > 0) {
      params.push(jobId);
      await activeDb.run(`UPDATE OtaJobs SET ${updates.join(", ")} WHERE jobId = ?`, params);
    }

    return await activeDb.get("SELECT * FROM OtaJobs WHERE jobId = ?", [jobId]);
  }

  async function getOtaJobs(targetType = null, limit = 50) {
    const activeDb = await ensureConnected();
    const max = Math.max(1, Math.min(Number(limit) || 50, 200));
    if (targetType) {
      return await activeDb.all("SELECT * FROM OtaJobs WHERE targetType = ? ORDER BY startedAt DESC LIMIT ?", [targetType, max]);
    }
    return await activeDb.all("SELECT * FROM OtaJobs ORDER BY startedAt DESC LIMIT ?", [max]);
  }

  const HIGH_RATE_FLUSH_INTERVAL_MS = 500;
  const HIGH_RATE_FLUSH_BATCH_SIZE = 25;
  const HIGH_RATE_QUEUE_MAX = 5000;
  const highRateQueue = [];
  let highRateFlushTimer = null;
  let highRateFlushPromise = null;

  async function flushHighRateBatches() {
    if (highRateFlushTimer) {
      clearTimeout(highRateFlushTimer);
      highRateFlushTimer = null;
    }
    if (highRateFlushPromise) {
      return highRateFlushPromise;
    }
    if (highRateQueue.length === 0) {
      return 0;
    }

    highRateFlushPromise = (async () => {
      let totalFlushed = 0;
      const activeDb = await ensureConnected();
      while (highRateQueue.length > 0) {
        const chunk = highRateQueue.splice(0, 200);
        let stmt = null;
        try {
          await activeDb.exec("BEGIN IMMEDIATE;");
          stmt = await activeDb.prepare(
            `INSERT INTO HighRateBatches
             (mac, seq, t0Ms, serverTime, rateHz, port, scale, sampleCount, minVal, maxVal, avgVal, samplesJson, sourceIp)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const row of chunk) {
            await stmt.run(
              row.mac,
              row.seq,
              row.t0Ms,
              row.serverTime,
              row.rateHz,
              row.port,
              row.scale,
              row.sampleCount,
              row.minVal,
              row.maxVal,
              row.avgVal,
              row.samplesJson,
              row.sourceIp
            );
          }
          await stmt.finalize();
          stmt = null;
          await activeDb.exec("COMMIT;");
          totalFlushed += chunk.length;
        } catch (err) {
          if (stmt) {
            try {
              await stmt.finalize();
            } catch {}
          }
          try {
            await activeDb.exec("ROLLBACK;");
          } catch {}
          throw err;
        }
      }
      return totalFlushed;
    })();

    try {
      return await highRateFlushPromise;
    } finally {
      highRateFlushPromise = null;
      if (highRateQueue.length > 0 && !highRateFlushTimer) {
        highRateFlushTimer = setTimeout(() => {
          highRateFlushTimer = null;
          flushHighRateBatches().catch((e) =>
            console.error("[db] flushHighRateBatches failed:", e.message)
          );
        }, HIGH_RATE_FLUSH_INTERVAL_MS);
        if (typeof highRateFlushTimer.unref === "function") {
          highRateFlushTimer.unref();
        }
      }
    }
  }

  function persistHighRateBatch(batch, sourceIp, receivedAt = new Date()) {
    if (!batch || !batch.mac || !Array.isArray(batch.samples) || batch.samples.length === 0) {
      return Promise.resolve();
    }
    if (highRateQueue.length >= HIGH_RATE_QUEUE_MAX) {
      highRateQueue.shift();
    }
    highRateQueue.push({
      mac: batch.mac,
      seq: Number(batch.seq) || 0,
      t0Ms: Number(batch.t0Ms) || 0,
      serverTime: receivedAt.toISOString(),
      rateHz: Number(batch.rateHz) || 1000,
      port: Number(batch.port) || 0,
      scale: Number(batch.scale) || 1,
      sampleCount: batch.samples.length,
      minVal: Number.isFinite(batch.min) ? batch.min : null,
      maxVal: Number.isFinite(batch.max) ? batch.max : null,
      avgVal: Number.isFinite(batch.avg) ? batch.avg : null,
      samplesJson: JSON.stringify(batch.samples),
      sourceIp: sourceIp || "",
    });

    // Track real high-rate sensors in NodeSensors so History filter always knows this Node has it
    if (!batch.stressTest && Number.isFinite(Number(batch.sensorType)) && Number(batch.sensorType) < 255) {
      const hrSensorName = sensorTypeName(Number(batch.sensorType));
      ensureConnected()
        .then((activeDb) => recordNodeSensors(activeDb, batch.mac, [hrSensorName], receivedAt.toISOString()))
        .catch(() => {});
    }

    if (highRateQueue.length >= HIGH_RATE_FLUSH_BATCH_SIZE) {
      return flushHighRateBatches().catch((e) =>
        console.error("[db] flushHighRateBatches failed:", e.message)
      );
    }
    if (!highRateFlushTimer) {
      highRateFlushTimer = setTimeout(() => {
        highRateFlushTimer = null;
        flushHighRateBatches().catch((e) =>
          console.error("[db] flushHighRateBatches failed:", e.message)
        );
      }, HIGH_RATE_FLUSH_INTERVAL_MS);
      if (typeof highRateFlushTimer.unref === "function") {
        highRateFlushTimer.unref();
      }
    }
    return Promise.resolve();
  }

  async function getHighRateBatches(mac = null, limit = 50) {
    await flushHighRateBatches();
    const activeDb = await ensureConnected();
    const max = Math.max(1, Math.min(Number(limit) || 50, 500));
    if (mac) {
      return await activeDb.all(
        "SELECT * FROM HighRateBatches WHERE mac = ? ORDER BY id DESC LIMIT ?",
        [mac, max]
      );
    }
    return await activeDb.all(
      "SELECT * FROM HighRateBatches ORDER BY id DESC LIMIT ?",
      [max]
    );
  }

  async function upsertSensorSchema(schema) {
    const activeDb = await ensureConnected();
    const sensorType = Number(schema?.sensor_type);
    if (!Number.isInteger(sensorType) || sensorType < 0) {
      throw new Error("Invalid sensor_type");
    }
    const displayName = String(schema.display_name || schema.name || `Sensor #${sensorType}`).trim();
    const name = String(schema.name || `SENSOR_${displayName.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`).trim();
    const readFreqHz =
      Number.isFinite(Number(schema.read_freq_hz)) && Number(schema.read_freq_hz) > 0
        ? Number(schema.read_freq_hz)
        : 1.0;
    const fields = Array.isArray(schema.fields)
      ? schema.fields.map((f, idx) => ({
          key: String(f?.key || `v${idx}`).trim() || `v${idx}`,
          label: String(f?.label || f?.key || `Value ${idx}`).trim() || `Value ${idx}`,
          unit: String(f?.unit ?? "").trim(),
        }))
      : [];
    const updatedAt = new Date().toISOString();

    await activeDb.run(
      `INSERT INTO SensorCatalog (sensor_type, name, display_name, read_freq_hz, fields_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(sensor_type) DO UPDATE SET
         name = excluded.name,
         display_name = excluded.display_name,
         read_freq_hz = excluded.read_freq_hz,
         fields_json = excluded.fields_json,
         updated_at = excluded.updated_at`,
      [sensorType, name, displayName, readFreqHz, JSON.stringify(fields), updatedAt]
    );

    return {
      sensor_type: sensorType,
      name,
      display_name: displayName,
      read_freq_hz: readFreqHz,
      fields,
      updated_at: updatedAt,
    };
  }

  async function getSensorCatalog() {
    const activeDb = await ensureConnected();
    const rows = await activeDb.all(
      "SELECT sensor_type, name, display_name, read_freq_hz, fields_json, updated_at FROM SensorCatalog ORDER BY sensor_type ASC"
    );
    return rows.map((row) => {
      let fields = [];
      try {
        const parsed = JSON.parse(row.fields_json || "[]");
        if (Array.isArray(parsed)) fields = parsed;
      } catch {
        fields = [];
      }
      return {
        sensor_type: Number(row.sensor_type),
        name: row.name,
        display_name: row.display_name,
        read_freq_hz: Number.isFinite(Number(row.read_freq_hz)) ? Number(row.read_freq_hz) : 1.0,
        fields,
        updated_at: row.updated_at || "",
      };
    });
  }

  return {
    connect,
    persistMeshPacket,
    persistGatewayStatus,
    markGatewayOffline,
    recordGatewayConnectionEvent,
    getGatewayConnectionEvents,
    getGatewayMetricsHistory,
    persistRootStatus,
    persistHighRateBatch,
    flushHighRateBatches,
    getHighRateBatches,
    upsertSensorSchema,
    getSensorCatalog,
    getNodeSnapshot,
    getHistoryMacs,
    getHistorySeries,
    getHistoryAllForMacCsv,
    isMeshPayload: looksLikeMeshUdpJson,
    getGateways,
    upsertGateway,
    updateGatewayMeta,
    deleteGateway,
    deleteGateways,
    deleteNodes,
    updateNodeMeta,
    getNodesMeta,
    saveFirmware,
    getFirmwares,
    getFirmwareById,
    getFirmwareByFilename,
    getFirmwareBinary,
    deleteFirmware,
    createOtaJob,
    updateOtaJobProgress,
    getOtaJobs,
  };
}

module.exports = {
  createSqliteStore,
};
