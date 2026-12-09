import { MapContainer, TileLayer, Marker, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import { useEffect } from "react";

const onlineIcon = L.divIcon({
  className: "",
  html: '<div class="pin pin-orange">🔧</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

const offlineIcon = L.divIcon({
  className: "",
  html: '<div class="pin pin-navy">🔧</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

const bookingIcon = L.divIcon({
  className: "",
  html: '<div class="pin" style="background:#dc2626">📍</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

function FocusMap({ center }) {
  const map = useMap();
  useEffect(() => {
    if (center) map.setView([center.lat, center.lng], 14);
  }, [center, map]);
  return null;
}

export default function AdminMap({ mechanics, bookings, focusLoc, height = 430 }) {
  const mechsWithLoc = mechanics.filter((m) => m.location?.lat && m.location?.lng);
  const activeBookings = bookings.filter(
    (b) => !["completed", "rejected"].includes(b.status) && b.customerLocation?.lat && b.customerLocation?.lng
  );
  const defaultCenter =
    focusLoc ||
    mechsWithLoc[0]?.location ||
    activeBookings[0]?.customerLocation || { lat: 10.7905, lng: 78.7047 };

  return (
    <MapContainer center={[defaultCenter.lat, defaultCenter.lng]} zoom={12} style={{ height }} scrollWheelZoom>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {focusLoc && <FocusMap center={focusLoc} />}
      {mechsWithLoc.map((m) => (
        <Marker
          key={`m-${m.id}`}
          position={[m.location.lat, m.location.lng]}
          icon={m.available ? onlineIcon : offlineIcon}
        >
          <Popup>
            <b>{m.name}</b><br />
            Status: {m.available ? "Online / Available" : "Offline"}<br />
            {m.approved ? "Approved" : "Pending approval"}
          </Popup>
        </Marker>
      ))}
      {activeBookings.map((b) => (
        <Marker
          key={`b-${b.id}`}
          position={[b.customerLocation.lat, b.customerLocation.lng]}
          icon={bookingIcon}
        >
          <Popup>
            <b>Active Request: {b.service}</b><br />
            Customer: {b.customerName}<br />
            Mechanic: {b.mechanicName}<br />
            Status: {b.status}
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}
