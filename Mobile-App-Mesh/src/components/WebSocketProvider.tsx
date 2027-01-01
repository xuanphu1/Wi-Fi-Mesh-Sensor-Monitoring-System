import React, { createContext, useContext, useEffect, useRef } from 'react';

import { WS_RETRY_MS } from '@/constants/mesh';
import { parseTelemetryObject, parseUartRx } from '@/services/meshParser';
import { buildSyncTimePayload, decodeMsbinPacketBuffer } from '@/services/msbinDecoder';
import { useMeshStore } from '@/store/useMeshStore';
import { useThresholdStore } from '@/store/useThresholdStore';
import { useToastStore } from '@/store/useToastStore';
import type { ParsedMeshPacket } from '@/types/mesh';

type WebSocketContextValue = {
  sendMessage: (payload: Record<string, unknown> | string) => boolean;
};

const WebSocketContext = createContext<WebSocketContextValue>({
  sendMessage: () => false,
});

export function useWebSocketClient() {
  return useContext(WebSocketContext);
}

export const WebSocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const wsRef = useRef<WebSocket | null>(null);
  const lastAlerted = useRef<Record<string, number>>({});
  const burstUiThrottleRef = useRef<Record<string, number>>({});

  const configLoaded = useMeshStore((s) => s.configLoaded);
  const wsUrl = useMeshStore((s) => s.wsUrl);
  const connectionMode = useMeshStore((s) => s.connectionMode);
  const connectionRevision = useMeshStore((s) => s.connectionRevision);

  const checkAndEmitThresholdAlerts = (parsed: ParsedMeshPacket) => {
    const thresholds = useThresholdStore.getState().thresholds;
    parsed.ports.forEach((port) => {
      port.readings.forEach((reading) => {
        const key = `${parsed.mac}_${port.sensorName}_${reading.key}`;
        const th = thresholds[key];
        if (!th || !th.enabled || !th.notify) return;

        const val = reading.value;
        const cMin = parseFloat(th.critMin);
        const cMax = parseFloat(th.critMax);
        if ((Number.isFinite(cMin) && val < cMin) || (Number.isFinite(cMax) && val > cMax)) {
          const now = Date.now();
          const lastAlert = lastAlerted.current[key] || 0;
          if (now - lastAlert > 10000) {
            useToastStore.getState().showToast(
              'Critical Threshold Exceeded',
              `Node: ${parsed.mac}\nSensor: ${port.sensorName} - ${reading.label}\nValue: ${val}${reading.unit} outside [${cMin}, ${cMax}]`,
              'error'
            );
            lastAlerted.current[key] = now;
          }
        }
      });
    });
  };

  useEffect(() => {
    const timeoutInterval = setInterval(() => {
      useMeshStore.getState().checkTimeouts();
    }, 2000);
    return () => clearInterval(timeoutInterval);
  }, []);

  useEffect(() => {
    if (!configLoaded || !wsUrl) {
      return undefined;
    }

    let cancelled = false;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
    let activeWs: WebSocket | null = null;

    const sendRaw = (payload: Record<string, unknown> | string): boolean => {
      const sock = wsRef.current;
      if (!sock || sock.readyState !== WebSocket.OPEN) {
        return false;
      }
      try {
        sock.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
        return true;
      } catch (err) {
        console.warn('[WS] send failed:', err);
        return false;
      }
    };

    const handleParsedTelemetry = (parsed: ParsedMeshPacket | null, byteLen: number) => {
      if (!parsed) return;
      useMeshStore.getState().ingestPacket(parsed, byteLen);
      checkAndEmitThresholdAlerts(parsed);
    };

    const handleBinaryArrayBuffer = (buf: ArrayBuffer) => {
      const decodedList = decodeMsbinPacketBuffer(buf);
      if (decodedList.length === 0) return;

      const store = useMeshStore.getState();
      for (const item of decodedList) {
        if (item.kind === 'telemetry') {
          const parsed = parseTelemetryObject(item.payload);
          handleParsedTelemetry(parsed, item.byteLength);
        } else if (item.kind === 'node_status') {
          store.ingestNodeStatus(item.payload, item.byteLength);
        } else if (item.kind === 'root_status') {
          store.ingestRootStatus(item.payload, item.byteLength);
        } else if (item.kind === 'burst') {
          const mac = item.payload.mac;
          const now = Date.now();
          const lastUpd = burstUiThrottleRef.current[mac] || 0;
          // Throttle 10-25 pkt/s high-rate bursts for smooth mobile UI rendering
          if (now - lastUpd >= 350) {
            burstUiThrottleRef.current[mac] = now;
            store.ingestBurst(item.payload, item.byteLength);
          }
        }
      }
    };

    const handleTextMessage = (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;
      const data = JSON.parse(trimmed);
      if (!data || typeof data !== 'object') return;

      const store = useMeshStore.getState();

      // Mode 3 (Direct Gateway AP): reply to ESP32 Gateway time sync request immediately
      if (
        data.type === 'sync_time' &&
        (data.action === 'get_time' || data.clientType === 'esp32')
      ) {
        if (connectionMode === 'gateway_ap') {
          const reply = buildSyncTimePayload(new Date());
          sendRaw(reply);
          store.pushEvent('info', `Đồng bộ giờ cho Gateway AP: ${reply.datetime}`);
        }
        return;
      }

      if (data.type === 'register') {
        store.ingestGatewayRegister(data);
        store.pushEvent(
          'info',
          `Gateway đăng ký: ${data.gw_id || data.mac || 'ESP32'} (fw ${data.firmware_ver || '?'})`
        );
        return;
      }

      if (data.type === 'welcome') {
        store.applyWelcome(data);
        return;
      }

      if (data.type === 'gateway_status') {
        store.ingestGateway(data);
        return;
      }

      if (data.type === 'gateway_disconnected') {
        store.ingestGatewayDisconnected(data);
        return;
      }

      if (data.type === 'gateways_deleted' && Array.isArray(data.gw_ids)) {
        store.ingestGatewaysDeleted(data.gw_ids);
        return;
      }

      if (data.type === 'root_status') {
        store.ingestRootStatus(data, trimmed.length);
        return;
      }

      if (data.type === 'node_status') {
        store.ingestNodeStatus(data, trimmed.length);
        return;
      }

      if (data.type === 'server_metrics') {
        store.ingestServerMetrics(data);
        return;
      }

      if (data.type === 'packetloss_update' && data.data) {
        store.ingestPacketLoss(data.data);
        return;
      }

      if (data.type === 'burst' && (data.mac || data.M)) {
        const mac = String(data.mac || data.M).trim().toUpperCase();
        const now = Date.now();
        const lastUpd = burstUiThrottleRef.current[mac] || 0;
        if (now - lastUpd >= 350) {
          burstUiThrottleRef.current[mac] = now;
          store.ingestBurst(data, trimmed.length);
        }
        return;
      }

      if (data.type === 'sd_resp') {
        store.ingestSdResp(data);
        return;
      }

      if (data.type === 'node_power_status') {
        store.ingestNodePowerStatus(data);
        return;
      }

      if (data.type === 'node_actuator_status') {
        store.ingestNodeActuatorStatus(data);
        return;
      }

      if (data.type === 'node_freq_status') {
        store.ingestNodeFreqStatus(data);
        return;
      }

      if (data.type === 'sensor_catalog_update' && Array.isArray(data.catalog)) {
        store.ingestSensorCatalog(data.catalog);
        return;
      }

      if (data.type === 'sd_capacity_alert') {
        const target = data.scope === 'node' ? `Node ${data.mac}` : `Gateway ${data.gw_id || ''}`;
        useToastStore
          .getState()
          .showToast(
            'Cảnh báo dung lượng thẻ SD',
            `${target} đã dùng ${data.used_pct ?? '>=80'}% (Ring-buffer đang hoạt động)`,
            'warning'
          );
        return;
      }

      if (data.type === 'uart_rx' && data.payload) {
        const parsed =
          typeof data.payload === 'string'
            ? parseUartRx(data.payload)
            : parseTelemetryObject(data.payload);
        handleParsedTelemetry(parsed, data.len || trimmed.length);
        return;
      }

      // Direct telemetry JSON forwarded by server.js (decoded from MSBIN v2 / v4)
      if ((data.M || data.i) && Array.isArray(data.p)) {
        const parsed = parseTelemetryObject(data);
        handleParsedTelemetry(parsed, trimmed.length);
      }
    };

    const connect = () => {
      if (cancelled) return;
      useMeshStore.getState().setWsStatus('Connecting', null);
      console.log(`[WS] Connecting (${connectionMode}) -> ${wsUrl}`);

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
      } catch (err: any) {
        const msg = err?.message || 'Cannot create WebSocket';
        useMeshStore.getState().setWsStatus('Disconnected', msg);
        reconnectTimeout = setTimeout(connect, WS_RETRY_MS);
        return;
      }

      activeWs = ws;
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled || wsRef.current !== ws) return;
        console.log(`[WS] Connected (${connectionMode}) -> ${wsUrl}`);
        useMeshStore.getState().setWsStatus('Connected', null);
        useMeshStore.getState().setWsSender(sendRaw);
        useMeshStore
          .getState()
          .pushEvent('info', `Đã kết nối (${connectionMode}): ${wsUrl}`);

        // In Mode 3 (Direct Gateway AP), proactively sync phone time once on open
        if (connectionMode === 'gateway_ap') {
          sendRaw(buildSyncTimePayload(new Date()));
        }
      };

      ws.onmessage = (event) => {
        if (cancelled || wsRef.current !== ws) return;
        try {
          const payload = event.data;
          if (typeof payload === 'string') {
            handleTextMessage(payload);
          } else if (payload instanceof ArrayBuffer) {
            handleBinaryArrayBuffer(payload);
          } else if (ArrayBuffer.isView(payload)) {
            const viewBytes = new Uint8Array(
              payload.buffer,
              payload.byteOffset,
              payload.byteLength
            );
            const copy = new Uint8Array(viewBytes.byteLength);
            copy.set(viewBytes);
            handleBinaryArrayBuffer(copy.buffer);
          } else if (typeof Blob !== 'undefined' && payload instanceof Blob) {
            payload
              .arrayBuffer()
              .then((ab) => {
                if (!cancelled && wsRef.current === ws) {
                  handleBinaryArrayBuffer(ab);
                }
              })
              .catch(() => {});
          }
        } catch (e) {
          console.warn('[WS] message handle error:', e);
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          useMeshStore.getState().setWsSender(null);
        }
        if (cancelled) return;
        useMeshStore.getState().setWsStatus('Disconnected');
        reconnectTimeout = setTimeout(connect, WS_RETRY_MS);
      };

      ws.onerror = () => {
        if (cancelled || wsRef.current !== ws) return;
        const hint =
          connectionMode === 'gateway_ap'
            ? 'Không kết nối được Gateway AP (192.168.4.1). Kiểm tra Wi-Fi AP & tắt tạm 4G.'
            : `Lỗi kết nối tới ${wsUrl}`;
        useMeshStore.getState().setWsStatus('Disconnected', hint);
        try {
          ws.close();
        } catch {}
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
      }
      useMeshStore.getState().setWsSender(null);
      if (activeWs) {
        activeWs.onopen = null;
        activeWs.onmessage = null;
        activeWs.onclose = null;
        activeWs.onerror = null;
        try {
          activeWs.close();
        } catch {}
      }
      if (wsRef.current === activeWs) {
        wsRef.current = null;
      }
    };
  }, [configLoaded, wsUrl, connectionMode, connectionRevision]);

  return (
    <WebSocketContext.Provider
      value={{
        sendMessage: (payload) => useMeshStore.getState().sendWsMessage(payload),
      }}
    >
      {children}
    </WebSocketContext.Provider>
  );
};
