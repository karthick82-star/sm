import { useEffect, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";

// Used until an admin creates the `services` collection (Admin → Services → "Load defaults").
export const DEFAULT_SERVICES = [
  { id: "puncture", name: "Puncture", active: true },
  { id: "battery", name: "Battery", active: true },
  { id: "engine", name: "Engine", active: true },
  { id: "repair", name: "General repair", active: true },
  { id: "towing", name: "Towing", active: true },
];

export function useServices({ all = false } = {}) {
  const [list, setList] = useState(DEFAULT_SERVICES);
  useEffect(() => onSnapshot(collection(db, "services"),
    (s) => setList(s.empty ? DEFAULT_SERVICES : s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => {}), []);
  return all ? list : list.filter((s) => s.active !== false);
}
