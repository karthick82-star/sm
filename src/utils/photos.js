import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { storage } from "../firebase";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_RAW_BYTES = 5 * 1024 * 1024;

async function compressImage(file, maxDim = 800) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Image compression failed"))), "image/jpeg", 0.78)
  );
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read image"));
    reader.readAsDataURL(blob);
  });
}

export async function prepareBookingPhoto(file, bookingFolder = "drafts") {
  if (!file) throw new Error("No file selected.");
  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error("Only JPG, PNG, and WEBP images are allowed.");
  }
  if (file.size > MAX_RAW_BYTES) {
    throw new Error("Image must be smaller than 5 MB.");
  }
  const blob = await compressImage(file);
  if (storage) {
    try {
      const key = `bookings/${bookingFolder}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
      const r = ref(storage, key);
      await uploadBytes(r, blob, { contentType: "image/jpeg" });
      return await getDownloadURL(r);
    } catch {
      // Fallback if Firebase Storage bucket or CORS is not enabled
    }
  }
  return blobToDataUrl(blob);
}
