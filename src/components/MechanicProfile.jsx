import { useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useServices } from "../utils/services";

export default function MechanicProfile({ m }) {
  const services = useServices();
  const [f, setF] = useState({
    shopName: m.shopName || "",
    experienceYears: m.experienceYears ?? "", shopAddress: m.shopAddress || "",
    bio: m.bio || "", services: m.services || [],
  });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const toggle = (id) => setF((x) => ({
    ...x, services: x.services.includes(id) ? x.services.filter((s) => s !== id) : [...x.services, id],
  }));

  const save = async () => {
    const yrs = Number(f.experienceYears);
    if (f.experienceYears === "" || !(yrs >= 0 && yrs <= 60)) return setMsg("Enter your years of experience (0–60).");
    if (f.shopAddress.trim().length < 5) return setMsg("Enter your shop / base address.");
    if (!f.services.length) return setMsg("Pick at least one service you offer.");
    if (!m.photoURL) return setMsg("Upload a profile photo first: tap the round avatar in the top bar.");
    setBusy(true); setMsg("");
    try {
      await updateDoc(doc(db, "mechanics", m.id), {
        shopName: f.shopName.trim().slice(0, 120) || f.shopAddress.trim(),
        experienceYears: yrs, shopAddress: f.shopAddress.trim(), bio: f.bio.trim().slice(0, 300),
        services: f.services, serviceCategories: f.services, profileComplete: true,
      });
      setMsg("Profile saved ✓");
    } catch (e) { setMsg(e.message); }
    setBusy(false);
  };

  return (
    <div className="facecard">
      <div className="row"><b>My profile</b>
        <span className={`badge ${m.profileComplete ? "ok" : "warn"}`}>{m.profileComplete ? "Complete" : "Incomplete"}</span></div>
      <input placeholder="Shop / Garage name" value={f.shopName} maxLength={120}
        onChange={(e) => setF({ ...f, shopName: e.target.value })} />
      <input type="number" min="0" max="60" placeholder="Years of experience" value={f.experienceYears}
        onChange={(e) => setF({ ...f, experienceYears: e.target.value })} />
      <input placeholder="Shop / base address" value={f.shopAddress} maxLength={200}
        onChange={(e) => setF({ ...f, shopAddress: e.target.value })} />
      <input placeholder="Short bio (optional)" value={f.bio} maxLength={300}
        onChange={(e) => setF({ ...f, bio: e.target.value })} />
      <div className="actions">
        {services.map((s) => (
          <label key={s.id} className="chip">
            <input type="checkbox" checked={f.services.includes(s.id)} onChange={() => toggle(s.id)} /> {s.name}
          </label>
        ))}
      </div>
      <button className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={save}>Save profile</button>
      {msg && <p className="muted">{msg}</p>}
    </div>
  );
}
