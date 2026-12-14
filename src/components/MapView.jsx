import { useEffect } from "react";
import { MapContainer, TileLayer, Marker, Popup, Polyline, Circle, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import icon from "leaflet/dist/images/marker-icon.png";
import icon2x from "leaflet/dist/images/marker-icon-2x.png";
import shadow from "leaflet/dist/images/marker-shadow.png";
import { DEFAULT_ZONES, SERVICE_RADIUS_KM, TRICHY_CENTER } from "../utils/geo";

L.Icon.Default.mergeOptions({ iconUrl: icon, iconRetinaUrl: icon2x, shadowUrl: shadow });

const blueCustomerSvg = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#fff" stroke-width="2.2"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6 8-6s8 2 8 6"/></svg>`;
const greenMechSvg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2.2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`;

const blueCustomerIcon = L.divIcon({
  className: "",
  html: `<div class="pin pin-blue">${blueCustomerSvg}</div>`,
  iconSize: [38, 38],
  iconAnchor: [19, 19],
});

const greenMechanicIcon = L.divIcon({
  className: "",
  html: `<div class="pin pin-green">${greenMechSvg}</div>`,
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

const busyMechanicIcon = L.divIcon({
  className: "",
  html: `<div class="pin pin-orange">${greenMechSvg}</div>`,
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

function Recenter({ center }) {
  const map = useMap();
  useEffect(() => {
    if (center?.lat && center?.lng) {
      map.setView([center.lat, center.lng], map.getZoom());
    }
  }, [center?.lat, center?.lng, map]);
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

export default function MapView({
  me,
  gpsLoc,
  meIconType = "customer",
  mechanics = [],
  zones = DEFAULT_ZONES,
  searchRadiusKm,
  selectedId,
  onSelect,
  onBookNow,
  onMyLocation,
  recenterTarget,
  route,
  onPickLocation,
  height = 430,
}) {
  const activeZones = (zones && zones.length ? zones : DEFAULT_ZONES).filter((z) => z.active !== false);
  const center = me || gpsLoc || TRICHY_CENTER;
  const selfIcon = meIconType === "mechanic" ? greenMechanicIcon : blueCustomerIcon;

  return (
    <div className="map-wrap">
      <MapContainer center={[center.lat, center.lng]} zoom={13} style={{ height }} scrollWheelZoom>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {activeZones.map((z) => (
          <Circle
            key={z.id || z.name}
            center={[Number(z.lat), Number(z.lng)]}
            radius={Number(z.radiusKm || SERVICE_RADIUS_KM) * 1000}
            pathOptions={{ color: "#2563eb", fillColor: "#2563eb", fillOpacity: 0.04, dashArray: "6 6" }}
          />
        ))}

        {searchRadiusKm && (me || gpsLoc) && (
          <Circle
            center={[(me || gpsLoc).lat, (me || gpsLoc).lng]}
            radius={Number(searchRadiusKm) * 1000}
            pathOptions={{ color: "#16a34a", fillColor: "#16a34a", fillOpacity: 0.05 }}
          />
        )}

        {onPickLocation && <ClickPicker onPick={onPickLocation} />}
        {recenterTarget && <Recenter center={recenterTarget} />}

        {gpsLoc && meIconType === "customer" && (!me || Math.abs(gpsLoc.lat - me.lat) > 0.0002 || Math.abs(gpsLoc.lng - me.lng) > 0.0002) && (
          <Marker position={[gpsLoc.lat, gpsLoc.lng]} icon={blueCustomerIcon}>
            <Popup><b>Your Current Location</b></Popup>
          </Marker>
        )}

        {me && (
          <Marker
            position={[me.lat, me.lng]}
            icon={selfIcon}
            draggable={Boolean(onPickLocation)}
            eventHandlers={onPickLocation ? {
              dragend: (e) => {
                const ll = e.target.getLatLng();
                onPickLocation({ lat: ll.lat, lng: ll.lng });
              },
            } : undefined}
          >
            <Popup>
              <b>{meIconType === "mechanic" ? "Your Mechanic GPS Location" : "Your Current Location"}</b>
              {onPickLocation && <><br /><small>Drag pin or click map to adjust service location.</small></>}
            </Popup>
          </Marker>
        )}

        {mechanics.filter((m) => m.location?.lat && m.location?.lng).map((m) => {
          const isCustomerPin = Boolean(m.isCustomer);
          const isBusy = Boolean(m.isBusy || m.currentBookingId);
          const markerIcon = isCustomerPin
            ? blueCustomerIcon
            : isBusy
              ? busyMechanicIcon
              : greenMechanicIcon;
          const cats = m.serviceCategories || m.services || [];
          const online = m.isOnline ?? m.available;
          const photo = m.profileImage || m.photoURL;
          return (
            <Marker
              key={m.id}
              position={[m.location.lat, m.location.lng]}
              icon={markerIcon}
              eventHandlers={{ click: () => onSelect?.(m.id) }}
            >
              <Popup>
                <div style={{ minWidth: 190 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                    {photo && <img src={photo} alt="" style={{ width: 28, height: 28, borderRadius: "50%", objectFit: "cover" }} />}
                    <b>{m.name}</b>
                  </div>
                  {!isCustomerPin && (
                    <>
                      <div><b>Shop:</b> {m.shopName || m.shopAddress || "Trichy Service Shop"}</div>
                      <div><b>Status:</b> {online ? (isBusy ? "Online · Busy" : "Online · Available") : "Offline"}</div>
                      <div><b>Services:</b> {cats.join(", ") || "General"}</div>
                      {m.ratingCount > 0 && <div><b>Rating:</b> ★ {Number(m.ratingAvg).toFixed(1)} ({m.ratingCount})</div>}
                      {m.distance != null && <div><b>Distance:</b> {Number(m.distance).toFixed(1)} km</div>}
                      {m.etaMins != null && <div><b>Est. Arrival:</b> ~{m.etaMins} mins</div>}
                      {onBookNow && online && !isBusy && (
                        <button
                          className="btn"
                          style={{ marginTop: 8, padding: "5px 12px", fontSize: "0.78rem", width: "100%" }}
                          onClick={() => onBookNow(m.id)}
                        >
                          {selectedId === m.id ? "Selected ✓ — Book Now" : "Book Now"}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </Popup>
            </Marker>
          );
        })}

        {route && <Polyline positions={route.path} pathOptions={{ color: "#2563eb", weight: 5 }} />}
      </MapContainer>
      {onMyLocation && (
        <button type="button" className="my-loc-btn" onClick={onMyLocation}>
          📍 My Location
        </button>
      )}
    </div>
  );
}
