import { STATUS_FLOW, STATUS_LABEL } from "../utils/geo";

export default function StatusTracker({ status }) {
  if (status === "rejected") return <span className="badge bad">Rejected</span>;
  const idx = STATUS_FLOW.indexOf(status);
  return (
    <div className="tracker">
      {STATUS_FLOW.map((s, i) => (
        <div key={s} className={`step ${i <= idx ? "done" : ""}`}>
          <span className="dot" />
          <small>{STATUS_LABEL[s]}</small>
        </div>
      ))}
    </div>
  );
}
