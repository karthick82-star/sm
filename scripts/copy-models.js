// Copies the face-api.js model weights we use into public/models after npm install.
import fs from "fs";
import path from "path";
const src = path.resolve("node_modules/@vladmandic/face-api/model");
const dst = path.resolve("public/models");
const keep = ["tiny_face_detector", "face_landmark_68_model", "face_recognition"];
if (!fs.existsSync(src)) { console.warn("face-api models not found, skipping"); process.exit(0); }
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) {
  if (keep.some((k) => f.startsWith(k)) && !f.includes("tiny_face_detector_model-weights_manifest.json.bak")) {
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
}
console.log("face-api models copied to public/models");
