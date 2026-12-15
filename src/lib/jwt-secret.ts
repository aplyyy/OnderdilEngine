// Dipakai oleh middleware dan API. Sengaja tanpa nilai cadangan: kunci yang
// tertulis di repositori bisa dipakai siapa saja untuk memalsukan token ADMIN.
export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;

  if (!secret || secret.length < 32 || secret.startsWith("ganti_dengan")) {
    throw new Error("JWT_SECRET wajib diisi dengan nilai acak minimal 32 karakter.");
  }

  return new TextEncoder().encode(secret);
}
