'use client';

import React, { useEffect, useRef, useState } from 'react';
import shalomAgencies from '@/lib/shipping/data/shalom-agencies.json';
import olvaAgencies from '@/lib/shipping/data/olva-agencies.json';

interface RealLeafletMapProps {
  originName: string;
  originCoords: [number, number];
  destName: string;
  destCoords: [number, number];
  isTransit: boolean;
  /**
   * Red bloqueada a la courier elegida (vista de venta): solo se renderizan las
   * agencias de esa red, desaparecen los chips de las dos couriers y el mapa se
   * enfoca en la ruta origen → destino. `null` (default) = comportamiento actual
   * sin cambios: selector completo Todas / Shalom / Olva (Centro de Mando /shipping).
   */
  lockedNetwork?: 'shalom' | 'olva' | null;
  /**
   * Muestra u oculta los controles de red (chips Todas / Shalom / Olva y el
   * sufijo «(Shalom + Olva)» del encabezado). La vista de venta lo apaga en
   * recojo en tienda: esa modalidad no lleva courier, así que no se pinta
   * NINGUNA red de courier en pantalla.
   */
  showNetworkControls?: boolean;
}

export const RealLeafletMap: React.FC<RealLeafletMapProps> = ({
  originName,
  originCoords,
  destName,
  destCoords,
  isTransit,
  lockedNetwork = null,
  showNetworkControls = true,
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);
  const layerGroupRef = useRef<any>(null);
  const routePolylineRef = useRef<any>(null);
  const originMarkerRef = useRef<any>(null);
  const destMarkerRef = useRef<any>(null);
  const gpsMarkerRef = useRef<any>(null);

  // Red inicial según la courier elegida (lockedNetwork) o «Todas» por defecto
  const lockedNet: 'ALL' | 'SHALOM' | 'OLVA' =
    lockedNetwork === 'shalom' ? 'SHALOM' : lockedNetwork === 'olva' ? 'OLVA' : 'ALL';

  const [selectedDept, setSelectedDept] = useState<string>('ALL');
  const selectedDeptRef = useRef<string>('ALL');
  const [selectedNetwork, setSelectedNetwork] = useState<'ALL' | 'SHALOM' | 'OLVA'>(lockedNet);
  const selectedNetworkRef = useRef<'ALL' | 'SHALOM' | 'OLVA'>(lockedNet);
  const [showAllAgencies, setShowAllAgencies] = useState<boolean>(true);

  // Departamentos combinados ordenados por número total de agencias
  const deptsSummary = React.useMemo(() => {
    const counts: Record<string, number> = {};
    [...shalomAgencies, ...olvaAgencies].forEach((a: any) => {
      const dept = a.department || 'OTRO';
      counts[dept] = (counts[dept] || 0) + 1;
    });
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  }, []);

  // 1. Inicializar Mapa Leaflet una sola vez
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstanceRef.current) return;

    const L = require('leaflet');
    require('leaflet/dist/leaflet.css');

    const map = L.map(mapContainerRef.current, {
      zoomControl: true,
    }).setView([-9.19, -75.015], 6);

    // Tiles oficiales Esri WorldStreetMap (CDN Global Akamai, sin bloqueos de Localhost, 100% libre)
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: '&copy; Esri &mdash; Fuentes: Esri, USGS, TomTom, OpenStreetMap',
        maxZoom: 19,
      }
    ).addTo(map);

    const layerGroup = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    layerGroupRef.current = layerGroup;

    // Renderizar agencias iniciales (respetando la red bloqueada por courier)
    renderAgencies(L, map, layerGroup, selectedDeptRef.current, selectedNetworkRef.current);

    setTimeout(() => {
      map.invalidateSize();
    }, 200);

    // Escalar marcadores proporcionalmente y cambiar a rectángulos con texto al acercar
    map.on('zoomend', () => {
      renderAgencies(L, map, layerGroup, selectedDeptRef.current, selectedNetworkRef.current);
    });

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // Función para renderizar marcadores con soporte de red dual (Shalom + Olva)
  const renderAgencies = (
    L: any,
    map: any,
    group: any,
    dept: string,
    network: 'ALL' | 'SHALOM' | 'OLVA'
  ) => {
    if (!group) return;
    group.clearLayers();

    const zoom = map ? map.getZoom() : 6;

    let targetAgencies: any[] = [];
    if (network === 'SHALOM') {
      targetAgencies = shalomAgencies.map((a) => ({ ...a, carrier: 'shalom' }));
    } else if (network === 'OLVA') {
      targetAgencies = olvaAgencies.map((a) => ({ ...a, carrier: 'olva' }));
    } else {
      targetAgencies = [
        ...shalomAgencies.map((a) => ({ ...a, carrier: 'shalom' })),
        ...olvaAgencies.map((a) => ({ ...a, carrier: 'olva' })),
      ];
    }

    const filtered = dept === 'ALL'
      ? targetAgencies
      : targetAgencies.filter((a: any) => a.department === dept);

    filtered.forEach((a: any) => {
      if (a.lat && a.lng) {
        const isOlva = a.carrier === 'olva';
        const brandColor = isOlva ? '#D97706' : '#DC2626'; // Ámbar Olva vs Rojo Shalom
        const brandBadge = isOlva ? 'OLVA' : 'SHALOM';

        if (zoom >= 12) {
          // Marcador Rectangular con bordes redondeados y texto visible al acercar (nivel distrito/calle)
          const chipHtml = `
            <div style="background:#FFFFFF; border:1.5px solid ${brandColor}; color:#111827; padding:2px 7px; border-radius:6px; font-family:Inter,sans-serif; font-size:11px; font-weight:600; box-shadow:0 2px 5px rgba(0,0,0,0.22); white-space:nowrap; display:inline-flex; align-items:center; gap:4px; cursor:pointer;">
              <span style="color:${brandColor}; font-size:11px;">${isOlva ? '🚚' : '🏢'}</span>
              <span>${a.name}</span>
            </div>
          `;
          const icon = L.divIcon({
            className: 'custom-agency-chip',
            html: chipHtml,
            iconAnchor: [40, 14],
          });
          const marker = L.marker([a.lat, a.lng], { icon });
          marker.bindPopup(`
            <div style="font-family: Inter, sans-serif; font-size: 11px; line-height: 1.4;">
              <div style="display:flex; align-items:center; gap:4px; margin-bottom:2px;">
                <span style="background:${brandColor}; color:#FFFFFF; padding:1px 5px; border-radius:3px; font-size:9px; font-weight:bold;">${brandBadge}</span>
                <strong style="color: #111827; font-size: 12px;">${a.name}</strong>
              </div>
              <div style="color: #374151;">${a.address}</div>
              <div style="color: #6B7280; font-size: 10px; margin-top: 4px;">${a.department} / ${a.province}</div>
              ${a.phone ? `<div style="color: #059669; font-weight: 600; margin-top: 2px;">Tel: ${a.phone}</div>` : ''}
              ${a.openingHours ? `<div style="color: #9CA3AF; font-size: 9px; margin-top: 2px;">Horario: ${a.openingHours}</div>` : `<div style="color: #9CA3AF; font-size: 9px; margin-top: 2px;">Horario: no informado por la courier</div>`}
            </div>
          `);
          group.addLayer(marker);
        } else {
          // Marcador Proporcional según el nivel de Zoom
          const radius = zoom >= 11 ? 8 : zoom >= 9 ? 6.5 : zoom >= 7 ? 5 : 4;
          const marker = L.circleMarker([a.lat, a.lng], {
            radius: radius,
            fillColor: brandColor,
            color: '#FFFFFF',
            weight: 1.5,
            opacity: 1,
            fillOpacity: 0.9,
          });

          marker.bindPopup(`
            <div style="font-family: Inter, sans-serif; font-size: 11px; line-height: 1.4;">
              <div style="display:flex; align-items:center; gap:4px; margin-bottom:2px;">
                <span style="background:${brandColor}; color:#FFFFFF; padding:1px 5px; border-radius:3px; font-size:9px; font-weight:bold;">${brandBadge}</span>
                <strong style="color: #111827; font-size: 12px;">${a.name}</strong>
              </div>
              <div style="color: #374151;">${a.address}</div>
              <div style="color: #6B7280; font-size: 10px; margin-top: 4px;">${a.department} / ${a.province}</div>
              ${a.phone ? `<div style="color: #059669; font-weight: 600; margin-top: 2px;">Tel: ${a.phone}</div>` : ''}
            </div>
          `);

          group.addLayer(marker);
        }
      }
    });
  };

  // 2. Reaccionar a cambios de filtro de departamento y de red de transportista
  const handleDeptChange = (dept: string) => {
    setSelectedDept(dept);
    selectedDeptRef.current = dept;
    updateView();
  };

  const handleNetworkChange = (network: 'ALL' | 'SHALOM' | 'OLVA') => {
    setSelectedNetwork(network);
    selectedNetworkRef.current = network;
    updateView();
  };

  // Enfocar el mapa en la ruta origen → destino (courier elegida)
  const fitRoute = () => {
    const map = mapInstanceRef.current;
    if (!map || !originCoords || !destCoords) return;
    const pts = [...originCoords, ...destCoords];
    if (pts.some((v) => typeof v !== 'number' || Number.isNaN(v))) return;
    map.fitBounds([originCoords, destCoords], { padding: [50, 50] });
  };

  const updateView = () => {
    const L = require('leaflet');
    const map = mapInstanceRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    renderAgencies(L, map, group, selectedDeptRef.current, selectedNetworkRef.current);

    if (selectedDeptRef.current !== 'ALL') {
      const base: any[] =
        lockedNetwork === 'shalom'
          ? shalomAgencies
          : lockedNetwork === 'olva'
            ? olvaAgencies
            : [...shalomAgencies, ...olvaAgencies];
      const deptAgencies = base.filter((a: any) => a.department === selectedDeptRef.current);
      if (deptAgencies.length > 0) {
        const lats = deptAgencies.map((a: any) => a.lat).filter(Boolean);
        const lngs = deptAgencies.map((a: any) => a.lng).filter(Boolean);
        const minLat = Math.min(...lats), maxLat = Math.max(...lats);
        const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
        map.fitBounds([[minLat, minLng], [maxLat, maxLng]], { padding: [40, 40] });
      }
    } else if (lockedNetwork) {
      // Courier elegida: el mapa se mantiene enfocado en la ruta origen → destino
      fitRoute();
    } else {
      map.setView([-9.19, -75.015], 6);
    }
  };

  // Sincroniza la red visible cuando cambia la courier elegida en la vista de venta
  useEffect(() => {
    const net =
      lockedNetwork === 'shalom' ? 'SHALOM' : lockedNetwork === 'olva' ? 'OLVA' : 'ALL';
    if (net === selectedNetworkRef.current) return;
    setSelectedNetwork(net);
    selectedNetworkRef.current = net;
    updateView();
  }, [lockedNetwork]);

  // 3. Reaccionar a cambios en la orden activa con Badges Rectangulares
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const L = require('leaflet');

    // Limpiar marcadores anteriores
    if (originMarkerRef.current) map.removeLayer(originMarkerRef.current);
    if (destMarkerRef.current) map.removeLayer(destMarkerRef.current);
    if (routePolylineRef.current) map.removeLayer(routePolylineRef.current);
    if (gpsMarkerRef.current) map.removeLayer(gpsMarkerRef.current);

    // Badges Rectangulares con Bordes y Texto
    const originIcon = L.divIcon({
      className: 'custom-hub-rect',
      html: `
        <div style="background:#072C2C; border:2px solid #00D4AA; color:#FFFFFF; padding:4px 10px; border-radius:6px; font-family:Inter,sans-serif; font-size:11px; font-weight:bold; box-shadow:0 3px 8px rgba(0,0,0,0.4); white-space:nowrap; display:inline-flex; align-items:center; gap:5px;">
          <span style="color:#00D4AA;">🏭</span>
          <span>${originName}</span>
        </div>
      `,
      iconAnchor: [50, 16],
    });

    const destIcon = L.divIcon({
      className: 'custom-dest-rect',
      html: `
        <div style="background:#10B981; border:2px solid #FFFFFF; color:#FFFFFF; padding:4px 10px; border-radius:6px; font-family:Inter,sans-serif; font-size:11px; font-weight:bold; box-shadow:0 3px 8px rgba(0,0,0,0.4); white-space:nowrap; display:inline-flex; align-items:center; gap:5px;">
          <span>🏢</span>
          <span>${destName}</span>
        </div>
      `,
      iconAnchor: [50, 16],
    });

    // Validar coordenadas antes de trazar ruta
    if (
      !originCoords ||
      !destCoords ||
      isNaN(originCoords[0]) ||
      isNaN(originCoords[1]) ||
      isNaN(destCoords[0]) ||
      isNaN(destCoords[1])
    ) {
      return;
    }

    // Asegurar tamaño del contenedor
    map.invalidateSize();

    originMarkerRef.current = L.marker(originCoords, { icon: originIcon, zIndexOffset: 1000 }).addTo(map)
      .bindPopup(`<strong>Origen: ${originName}</strong><br/>Centro de Despacho FUSE APPAREL`);

    destMarkerRef.current = L.marker(destCoords, { icon: destIcon, zIndexOffset: 1000 }).addTo(map)
      .bindPopup(`<strong>Destino: ${destName}</strong><br/>${lockedNetwork === 'shalom' ? 'Sucursal Shalom destino' : 'Punto de entrega destino'}`);

    routePolylineRef.current = L.polyline([originCoords, destCoords], {
      color: '#072C2C',
      weight: 4,
      dashArray: '8, 8',
      opacity: 0.9,
    }).addTo(map);

    if (isTransit) {
      const midLat = (originCoords[0] + destCoords[0]) / 2;
      const midLng = (originCoords[1] + destCoords[1]) / 2;

      const gpsIcon = L.divIcon({
        className: 'custom-gps-marker',
        html: `
          <div style="background:#2563EB; border:2px solid #FFFFFF; color:#FFFFFF; padding:3px 8px; border-radius:12px; font-family:'JetBrains Mono',monospace; font-size:10px; font-weight:bold; box-shadow:0 0 0 4px rgba(37,99,235,0.35); white-space:nowrap; display:inline-flex; align-items:center; gap:4px;">
            <span class="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
            <span>GPS LIVE</span>
          </div>
        `,
        iconAnchor: [35, 12],
      });

      gpsMarkerRef.current = L.marker([midLat, midLng], { icon: gpsIcon }).addTo(map)
        .bindPopup(`<strong>GPS Live: En Ruta</strong><br/>Carga en movimiento hacia ${destName}`);
    }

    map.fitBounds(routePolylineRef.current.getBounds(), { padding: [50, 50] });
  }, [
    originCoords?.[0],
    originCoords?.[1],
    destCoords?.[0],
    destCoords?.[1],
    originName,
    destName,
    isTransit,
    lockedNetwork,
  ]);

  const toggleAgencies = (checked: boolean) => {
    setShowAllAgencies(checked);
    const map = mapInstanceRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    if (checked) {
      map.addLayer(group);
    } else {
      map.removeLayer(group);
    }
  };

  return (
    <div className="bg-white border border-op-border rounded-lg p-3.5 flex flex-col shadow-xs flex-1 min-h-[460px]">
      {/* Encabezado en dos líneas: encabezado + ruta (línea 1) y controles
          alineados a la derecha (línea 2) — envuelve sin desbordes a cualquier ancho */}
      <div
        data-testid="map-header"
        className="pb-2 mb-2 border-b border-neutral-100 shrink-0 flex flex-col gap-2"
      >
        <div className="min-w-0">
          <span className="block text-[11px] uppercase tracking-wider text-op-muted font-semibold">
            Red logística nacional
            {lockedNetwork
              ? ` · ${lockedNetwork === 'olva' ? 'Olva Courier' : 'Shalom Pro'}`
              : showNetworkControls
                ? ' (Shalom + Olva)'
                : ''}
          </span>
          <span className="block text-[13px] text-neutral-700 mt-1 leading-snug break-words">
            {originName} → {destName}
          </span>
        </div>

        {/* Línea 2: solo los controles relevantes, alineados a la derecha */}
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-xs">
          {/* Red de courier: chip de solo lectura con la courier elegida, o el
              selector completo Todas / Shalom / Olva (Centro de Mando) */}
          {lockedNetwork ? (
            <span
              data-testid="locked-network-chip"
              className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] font-semibold ${
                lockedNetwork === 'olva'
                  ? 'border-amber-300 bg-amber-50 text-amber-800'
                  : 'border-red-300 bg-red-50 text-red-800'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${
                  lockedNetwork === 'olva' ? 'bg-amber-500' : 'bg-red-600'
                }`}
              />
              {lockedNetwork === 'olva' ? 'Olva Courier' : 'Shalom Pro'} · red única
            </span>
          ) : showNetworkControls ? (
          <div className="inline-flex rounded border border-neutral-300 p-0.5 bg-neutral-100 text-[11px]">
            <button
              onClick={() => handleNetworkChange('ALL')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedNetwork === 'ALL' ? 'bg-white text-black shadow-2xs font-bold' : 'text-neutral-600'
              }`}
            >
              Todas (968)
            </button>
            <button
              onClick={() => handleNetworkChange('SHALOM')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedNetwork === 'SHALOM' ? 'bg-red-600 text-white font-bold' : 'text-neutral-600'
              }`}
            >
              Shalom (556)
            </button>
            <button
              onClick={() => handleNetworkChange('OLVA')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedNetwork === 'OLVA' ? 'bg-amber-500 text-white font-bold' : 'text-neutral-600'
              }`}
            >
              Olva (412)
            </button>
          </div>
          ) : null}

          <div className="flex items-center gap-1.5">
            <span className="text-neutral-500">Región:</span>
            <select
              value={selectedDept}
              onChange={(e) => handleDeptChange(e.target.value)}
              className="border border-neutral-300 rounded px-2 py-1 text-xs bg-white focus:border-black"
            >
              <option value="ALL">Todo el Perú</option>
              {deptsSummary.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-1.5 text-neutral-700 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={showAllAgencies}
              onChange={(e) => toggleAgencies(e.target.checked)}
              className="rounded text-op-teal"
            />
            <span>Ver Agencias</span>
          </label>
        </div>
      </div>

      {/* Contenedor Leaflet */}
      <div className="flex-1 relative rounded-lg border border-neutral-200 overflow-hidden min-h-[400px]">
        <div ref={mapContainerRef} id="realLeafletMap" className="w-full h-full min-h-[400px]" />
      </div>
    </div>
  );
};
