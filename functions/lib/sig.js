const crypto = require("crypto");

const hmacHex = (secret, body) => crypto.createHmac("sha256", secret).update(body).digest("hex");

// constant-time compare of two hex strings (false on any length/type mismatch)
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

module.exports = { hmacHex, safeEqual };
