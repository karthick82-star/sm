import { useEffect, useState } from "react";
import { addDoc, collection, deleteDoc, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from "firebase/firestore";
import { db } from "../../firebase";

const VEHICLES = ["bike", "car", "auto", "truck"];

export default function CustomerGarage({ customerId }) {
  const [vehicles, setVehicles] = useState([]);
  const [records, setRecords] = useState([]);
  const [vForm, setVForm] = useState({ type: "car", brand: "", model: "", regNo: "" });
  const [mForm, setMForm] = useState({ vehicleName: "", title: "", dueDate: "" });
  const [err, setErr] = useState("");

  useEffect(() => {
    const u1 = onSnapshot(
      query(collection(db, "vehicles"), where("customerId", "==", customerId)),
      (s) => setVehicles(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (e) => setErr(e.message)
    );
    const u2 = onSnapshot(
      query(collection(db, "maintenanceRecords"), where("customerId", "==", customerId)),
      (s) => setRecords(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (e) => setErr(e.message)
    );
    return () => { u1(); u2(); };
  }, [customerId]);

  const addVehicle = async (e) => {
    e.preventDefault();
    setErr("");
    try {
      await addDoc(collection(db, "vehicles"), {
        customerId,
        ...vForm,
        regNo: vForm.regNo.toUpperCase(),
        createdAt: serverTimestamp(),
      });
      setVForm({ type: "car", brand: "", model: "", regNo: "" });
    } catch (x) { setErr(x.message); }
  };

  const addReminder = async (e) => {
    e.preventDefault();
    setErr("");
    try {
      await addDoc(collection(db, "maintenanceRecords"), {
        customerId,
        ...mForm,
        done: false,
        createdAt: serverTimestamp(),
      });
      setMForm({ vehicleName: "", title: "", dueDate: "" });
    } catch (x) { setErr(x.message); }
  };

  return (
    <div className="grid2">
      <div className="card">
        <h3>My Garage ({vehicles.length})</h3>
        <form onSubmit={addVehicle}>
          <select value={vForm.type} onChange={(e) => setVForm({ ...vForm, type: e.target.value })}>
            {VEHICLES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <input placeholder="Brand (e.g. Honda)" value={vForm.brand} onChange={(e) => setVForm({ ...vForm, brand: e.target.value })} required />
          <input placeholder="Model (e.g. City)" value={vForm.model} onChange={(e) => setVForm({ ...vForm, model: e.target.value })} required />
          <input placeholder="Registration No (e.g. TN01AB1234)" value={vForm.regNo} onChange={(e) => setVForm({ ...vForm, regNo: e.target.value })} required />
          <button className="btn" type="submit">Add Vehicle</button>
        </form>
        <div style={{ marginTop: 12 }}>
          {vehicles.length === 0 ? <p className="muted">No vehicles saved yet.</p> : vehicles.map((v) => (
            <div key={v.id} className="row booking">
              <span><b>{v.brand} {v.model}</b> <small className="muted">({v.type} · {v.regNo})</small></span>
              <button className="btn ghost" onClick={() => deleteDoc(doc(db, "vehicles", v.id)).catch((x) => setErr(x.message))}>Remove</button>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Maintenance Reminders ({records.length})</h3>
        <form onSubmit={addReminder}>
          <input placeholder="Vehicle (e.g. Honda City)" value={mForm.vehicleName} onChange={(e) => setMForm({ ...mForm, vehicleName: e.target.value })} required />
          <input placeholder="Service reminder (e.g. Oil change)" value={mForm.title} onChange={(e) => setMForm({ ...mForm, title: e.target.value })} required />
          <input type="date" value={mForm.dueDate} onChange={(e) => setMForm({ ...mForm, dueDate: e.target.value })} required />
          <button className="btn" type="submit">Add Reminder</button>
        </form>
        <div style={{ marginTop: 12 }}>
          {records.length === 0 ? <p className="muted">No maintenance reminders yet.</p> : records.map((r) => (
            <div key={r.id} className="row booking">
              <span>
                <b style={{ textDecoration: r.done ? "line-through" : "none" }}>{r.title}</b>
                <div className="muted">{r.vehicleName} · Due {r.dueDate}</div>
              </span>
              <button className="btn ghost" onClick={() => updateDoc(doc(db, "maintenanceRecords", r.id), { done: !r.done }).catch((x) => setErr(x.message))}>
                {r.done ? "Reopen" : "Done"}
              </button>
            </div>
          ))}
        </div>
        {err && <p className="error">{err}</p>}
      </div>
    </div>
  );
}
