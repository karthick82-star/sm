import { useRef, useState } from "react";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { doc, updateDoc } from "firebase/firestore";
import { db, storage } from "../firebase";
import { useAuth } from "../AuthContext";

// Resize to 256px JPEG in the browser: small upload, and EXIF/GPS metadata is stripped.
async function resize(file, max = 256) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export default function Avatar() {
  const { profile, patchProfile } = useAuth();
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const onFile = async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    if (!f.type.startsWith("image/")) return setErr("Choose an image file");
    setBusy(true); setErr("");
    try {
      const blob = await resize(f);
      let url;
      try {
        const r = ref(storage, `avatars/${profile.id}`);
        await uploadBytes(r, blob, { contentType: "image/jpeg" });
        url = (await getDownloadURL(r)) + "&v=" + Date.now();
      } catch {
        // Fallback if Firebase Storage is not enabled/configured: store tiny 256px JPEG data URL
        url = await blobToDataUrl(blob);
      }
      await updateDoc(doc(db, "users", profile.id), { photoURL: url });
      if (profile.role === "mechanic") await updateDoc(doc(db, "mechanics", profile.id), { photoURL: url });
      patchProfile({ photoURL: url });
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  return (
    <>
      <button className="avatar" title={err || "Change profile photo"} onClick={() => input.current.click()} disabled={busy}>
        {profile.photoURL ? <img src={profile.photoURL} alt="" /> : (profile.name || "?")[0].toUpperCase()}
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={onFile} />
    </>
  );
}
