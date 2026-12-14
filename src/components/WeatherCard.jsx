const WEATHER_ICONS = {
  Sunny: "☀️",
  Normal: "☀️",
  Cloudy: "☁️",
  Rainy: "🌧️",
  "Heavy Rain": "⛈️",
  Thunderstorm: "⛈️",
  "Severe Weather": "🌪️",
};

export default function WeatherCard({ weather, onRefresh, busy = false }) {
  if (!weather) {
    return (
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="row">
          <b>Live Weather (Open-Meteo · Asia/Kolkata)</b>
          <span className="muted">Detecting location weather…</span>
        </div>
      </div>
    );
  }

  const icon = WEATHER_ICONS[weather.weatherCondition] || "🌤️";
  const surcharge = Number(weather.surcharge || 0);
  const updatedStr = weather.updatedAtIso
    ? new Date(weather.updatedAtIso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })
    : "Just now";

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row">
        <span>
          <b style={{ fontSize: "1.05rem" }}>{icon} {weather.weatherCondition}</b>{" "}
          {weather.demoMode && <span className="demo-pill">DEMO WEATHER</span>}
          {weather.fallback && <span className="badge warn">Fallback</span>}
        </span>
        <div className="actions" style={{ marginTop: 0 }}>
          <span className={`badge ${surcharge >= 150 ? "bad" : surcharge > 0 ? "warn" : "ok"}`}>
            {surcharge > 0 ? `+₹${surcharge} Weather Charge` : "₹0 Normal Weather"}
          </span>
          {onRefresh && (
            <button type="button" className="btn ghost" style={{ padding: "4px 10px", fontSize: "0.75rem" }} disabled={busy} onClick={onRefresh}>
              {busy ? "…" : "Refresh"}
            </button>
          )}
        </div>
      </div>
      <p className="muted" style={{ margin: "6px 0 4px" }}>
        Temp: <b>{Number(weather.temperature ?? 0).toFixed(1)}°C</b> ·
        Humidity: <b>{Number(weather.humidity ?? 0).toFixed(0)}%</b> ·
        Rain: <b>{Number(weather.rainfall ?? 0).toFixed(1)} mm</b> ·
        Wind: <b>{Number(weather.windSpeed ?? 0).toFixed(1)} km/h</b> ·
        Updated: <b>{updatedStr} IST</b>
      </p>
      <small className="muted">{weather.reason}</small>
    </div>
  );
}
