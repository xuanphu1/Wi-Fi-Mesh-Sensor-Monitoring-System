import { ParsedMeshPacket, MeshPort, SensorReading } from '../types/mesh';

export function parseTelemetryObject(data: Record<string, any>): ParsedMeshPacket | null {
  if (!data || typeof data !== 'object') return null;
  const mac = String(data.M || data.mac || data.i || '').trim().toUpperCase();
  if (!mac) return null;

  const ports: MeshPort[] = [];
  if (Array.isArray(data.p)) {
    data.p.forEach((portData: number[]) => {
      if (Array.isArray(portData) && portData.length >= 2) {
        const wirePort = Number(portData[0]);
        const sensorType = Number(portData[1]);
        const readings: SensorReading[] = [];
        let sensorName = 'Unknown';

        if (sensorType === 0 && portData.length >= 5) {
          sensorName = 'BME280';
          readings.push({ index: 0, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[2] });
          readings.push({ index: 1, key: 'pressure_hPa', label: 'Pressure', unit: 'hPa', value: portData[3] });
          readings.push({ index: 2, key: 'humidity_RH', label: 'Humidity', unit: '%', value: portData[4] });
        } else if (sensorType === 1 && portData.length >= 4) {
          sensorName = 'MH-Z14A';
          readings.push({ index: 0, key: 'co2_ppm', label: 'CO2', unit: 'ppm', value: portData[2] });
          readings.push({ index: 1, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[3] });
        } else if (sensorType === 2 && portData.length >= 5) {
          sensorName = 'PMS7003';
          readings.push({ index: 0, key: 'pm1_0_ugm3', label: 'PM1.0', unit: 'ug/m3', value: portData[2] });
          readings.push({ index: 1, key: 'pm2_5_ugm3', label: 'PM2.5', unit: 'ug/m3', value: portData[3] });
          readings.push({ index: 2, key: 'pm10_ugm3', label: 'PM10', unit: 'ug/m3', value: portData[4] });
        } else if (sensorType === 3 && portData.length >= 4) {
          sensorName = 'DHT22';
          readings.push({ index: 0, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[2] });
          readings.push({ index: 1, key: 'humidity_RH', label: 'Humidity', unit: '%', value: portData[3] });
        } else if (sensorType === 4 && portData.length >= 4) {
          sensorName = 'AHT10';
          readings.push({ index: 0, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[2] });
          readings.push({ index: 1, key: 'humidity_RH', label: 'Humidity', unit: '%', value: portData[3] });
        } else if (sensorType === 5 && portData.length >= 4) {
          sensorName = 'DHT11';
          readings.push({ index: 0, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[2] });
          readings.push({ index: 1, key: 'humidity_RH', label: 'Humidity', unit: '%', value: portData[3] });
        } else if (sensorType === 6 && portData.length >= 4) {
          sensorName = 'HTU21D';
          readings.push({ index: 0, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[2] });
          readings.push({ index: 1, key: 'humidity_RH', label: 'Humidity', unit: '%', value: portData[3] });
        } else if (sensorType === 7 && portData.length >= 7) {
          sensorName = 'MPU9250';
          readings.push({ index: 0, key: 'accel_x', label: 'Accel X', unit: 'g', value: portData[2] });
          readings.push({ index: 1, key: 'accel_y', label: 'Accel Y', unit: 'g', value: portData[3] });
          readings.push({ index: 2, key: 'accel_z', label: 'Accel Z', unit: 'g', value: portData[4] });
          readings.push({ index: 3, key: 'gyro_mag', label: 'Gyro Mag', unit: 'dps', value: portData[5] });
          readings.push({ index: 4, key: 'temp_C', label: 'Temperature', unit: '°C', value: portData[6] });
        } else {
          sensorName = `Sensor_T${sensorType}`;
          for (let i = 2; i < portData.length; i++) {
            readings.push({ index: i - 2, key: `val_${i}`, label: `Value ${i - 1}`, unit: '', value: portData[i] });
          }
        }

        ports.push({
          wirePort,
          sensorType,
          sensorName,
          rateHz: Number.isFinite(Number(data.rateHz)) && Number(data.rateHz) > 0 ? Number(data.rateHz) : undefined,
          readings,
        });
      }
    });
  }

  const rawRtc = typeof data.t === 'string' && data.t ? data.t : '';
  return {
    schemaVersion: Number(data.v || 0),
    meshLevel: Number(data.n || 0),
    mac,
    gwId: typeof data.gw_id === 'string' && data.gw_id ? data.gw_id : undefined,
    meshId: typeof data.mesh_id === 'string' && data.mesh_id ? data.mesh_id : undefined,
    rtcIso: rawRtc,
    firmwareVersion: typeof data.ver === 'string' && data.ver ? data.ver : '',
    runtimeErrors: Array.isArray(data.err) ? data.err.map(String) : [],
    batteryPercent: Number.isFinite(Number(data.b)) ? Number(data.b) : undefined,
    isCharging: data.c != null ? Boolean(data.c) : undefined,
    rateHz: Number.isFinite(Number(data.rateHz)) && Number(data.rateHz) > 0 ? Number(data.rateHz) : undefined,
    ports,
    raw: data,
  };
}

export function parseUartRx(payloadStr: string): ParsedMeshPacket | null {
  try {
    const data = JSON.parse(payloadStr);
    return parseTelemetryObject(data);
  } catch (e) {
    console.warn('Failed to parse uart_rx payload', e);
    return null;
  }
}
