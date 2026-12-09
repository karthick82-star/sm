import { MapContainer, TileLayer, Marker, Popup, Polyline, Circle, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import icon from "leaflet/dist/images/marker-icon.png";
import icon2x from "leaflet/dist/images/marker-icon-2x.png";
import shadow from "leaflet/dist/images/marker-shadow.png";
import { SERVICE_CENTER, SERVICE_RADIUS_KM } from "../utils/geo";

L.Icon.Default.mergeOptions({ iconUrl: icon, iconRetinaUrl: icon2x, shadowUrl: shadow });

const orangeIcon = L.divIcon({
  className: "",
  html: '<div class="pin pin-orange">🔧</div>',
  iconSize: [34, 34], iconAnchor: [17, 17],
});
const demoIcon = L.divIcon({
  className: "",
  html: '<div class="pin pin-demo">DEMO</div>',
  iconSize: [36, 36], iconAnchor: [18, 18],
});
const meIcon = L.divIcon({
  className: "", html: '<div class="pin pin-navy">●</div>', iconSize: [34, 34], iconAnchor: [17, 17],
});

function Recenter({ center }) {
  const map = useMap();
  if (center) map.setView([center.lat, center.lng], map.getZoom());
  return null;
}

function ClickPicker({ onPick }) {
  useMapEvents({
    click(e) {
      if (onPick) onPick({ lat: e.latlng.lat, lng: e.latlng.lng });
    },
  });
  return null;
}

export default function MapView({ me, mechanics = [], selectedId, onSelect, route, onPickLocation, height = 420 }) {
  const center = me || SERVICE_CENTER;
  return (
    <MapContainer center={[center.lat, center.lng]} zoom={13} style={{ height }} scrollWheelZoom>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <Circle
        center={[SERVICE_CENTER.lat, SERVICE_CENTER.lng]}
        radius={SERVICE_RADIUS_KM * 1000}
        pathOptions={{ color: "#ff7a00", fillColor: "#ff7a00", fillOpacity: 0.06, dashArray: "6 6" }}
      />
      <Marker position={[SERVICE_CENTER.lat, SERVICE_CENTER.lng]}>
        <Popup><b>{SERVICE_CENTER.name}</b><br />Service Area ({SERVICE_RADIUS_KM} km radius)</Popup>
      </Marker>
      {onPickLocation && <ClickPicker onPick={onPickLocation} />}
      {me && <Recenter center={me} />}
      {me && (
        <Marker position={[me.lat, me.lng]} icon={meIcon}>
          <Popup>You are here</Popup>
        </Marker>
      )}
      {mechanics.filter((m) => m.location).map((m) => (
        <Marker
          key={m.id}
          position={[m.location.lat, m.location.lng]}
          icon={m.isDemo ? demoIcon : orangeIcon}
          eventHandlers={{ click: () => onSelect?.(m.id) }}
        >
          <Popup>
            <b>{m.name}</b> {m.isDemo && <span className="badge">DEMO</span>}
            {m.ratingCount ? ` ★${m.ratingAvg.toFixed(1)}` : ""}<br />
            {m.serviceLabel || (m.services || []).join(", ")}<br />
            {m.city || m.shopAddress || "Service Area"} · {m.available ? "Available" : "Offline"}<br />
            {m.distance != null && <>{m.distance.toFixed(1)} km away<br /></>}
            {onSelect && (
              <button className="btn" style={{ marginTop: 6, padding: "4px 10px", fontSize: "0.75rem" }} onClick={() => onSelect(m.id)}>
                {selectedId === m.id ? "Selected ✓" : "Select Mechanic"}
              </button>
            )}
          </Popup>
        </Marker>
      ))}
      {route && <Polyline positions={route.path} pathOptions={{ color: "#ff7a00", weight: 5 }} />}
    </MapContainer>
  );
}
