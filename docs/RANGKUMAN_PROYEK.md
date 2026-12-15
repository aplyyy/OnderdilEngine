# Rangkuman Proyek OnderdilEngine

Disusun dari pembacaan kode sumber pada commit `b5aea39` (15 Desember 2026). Temuan awal berasal dari analisis statis. Perbaikan di bagian 9 diuji secara lokal. Deployment tidak diperiksa.

## 1. Ringkasan

OnderdilEngine adalah aplikasi web kasir (POS) dan antrean servis untuk bengkel mobil (mitra: Bengkel Anugrah Motor, Kuningan). Proyek ini merupakan Tugas Besar mata kuliah Cyber Security oleh Apliy Tridiansyah Rosdiana (20240810111, TINFC-2024-01), dosen pengampu Fitra Nugraha, S.Kom., M.Kom.

## 2. Teknologi

| Bagian | Yang dipakai |
|---|---|
| Framework | Next.js 16.4.6 (App Router), React 19.3, TypeScript |
| Styling | Tailwind CSS 4, ikon `lucide-react` |
| Database | SQLite (`prisma/dev.db`) lewat Prisma 6.19.3 |
| Autentikasi | `bcryptjs` (hash password), `jose` (JWT HS256) |
| Skrip dokumen | `docx`, `puppeteer-core` (membuat laporan DOCX/PDF) |

`zod` dipakai untuk memvalidasi pembayaran di `/api/transactions`.

## 3. Struktur Folder

```
prisma/            schema.prisma, seed.ts, dev.db
src/middleware.ts  cek sesi, hak akses, security headers
src/lib/           auth.ts, jwt-secret.ts, prisma.ts, rate-limit.ts, security.ts
src/app/           halaman dan API
src/components/    DashboardLayout.tsx (sidebar dan header)
scripts/           generate-docx.mjs, generate-pdf.mjs
```

## 4. Halaman

| Rute | Fungsi |
|---|---|
| `/` | Company profile bengkel (publik) |
| `/login` | Login staf, ada tombol isi akun demo |
| `/kasir` | POS: keranjang, tagih servis selesai, daftar servis baru, nota |
| `/mekanik` | Papan status servis, catatan teknis, pemilihan part |
| `/spareparts` | Kelola stok suku cadang |
| `/laporan` | Rekap omzet dan ekspor CSV |
| `/laporan-print` | Laporan tugas versi siap cetak |

## 5. API

| Endpoint | Metode | Akses menurut kode |
|---|---|---|
| `/api/auth/login` | POST | Publik, dibatasi 5 percobaan per menit per IP |
| `/api/auth/logout`, `/me` | POST, GET | Berdasarkan cookie |
| `/api/spareparts` | GET | Semua role yang login |
| | POST, PUT | ADMIN, KASIR |
| | DELETE | ADMIN |
| `/api/service-orders` | GET, POST, PUT | Semua role yang login |
| `/api/transactions` | GET | Semua role yang login |
| | POST | ADMIN, KASIR |
| `/api/reports` | GET (`?format=csv`) | ADMIN, KASIR |
| `/api/security-logs` | GET | ADMIN |
| `/api/test-security` | POST | **Tanpa login** |

## 6. Model Data

| Model | Isi | Relasi |
|---|---|---|
| `User` | Akun staf, role `ADMIN`/`KASIR`/`MEKANIK` | Ke servis, transaksi, log |
| `Sparepart` | SKU, harga modal dan jual, stok, stok minimum | Ke item servis |
| `ServiceOrder` | Kendaraan, pelanggan, keluhan, status, ongkos jasa | Punya banyak item, maksimal satu transaksi |
| `ServiceOrderItem` | Part yang dipakai, jumlah, harga saat itu | Ke servis dan sparepart |
| `Transaction` | Nomor faktur, total, diskon, bayar, kembalian | Ke servis dan kasir |
| `SecurityLog` | Kejadian keamanan, IP, user agent | Ke user |

## 7. Alur Utama

1. Kasir mendaftarkan kendaraan. Status tiket `MENUNGGU`.
2. Mekanik mengubah status menjadi `PENGERJAAN`, lalu `SELESAI`, serta mencatat part dan catatan.
3. Kasir memilih tiket `SELESAI` dan memproses pembayaran.
4. Server menghitung total, mengurangi stok, membuat faktur, dan mengubah status menjadi `LUNAS`.

## 8. Pengamanan yang Sudah Ada

- Password disimpan sebagai hash bcrypt (cost 10).
- Sesi JWT berlaku 8 jam di cookie `HttpOnly`, `SameSite=Lax`, dan `Secure` pada mode produksi.
- Query memakai Prisma, sehingga input tidak digabung ke SQL mentah.
- Input teks servis dan sparepart di-encode, dan React meng-escape saat render.
- Header `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, CSP, dan HSTS (produksi).
- Rate limit login di memori server.
- Pencatatan login, rate limit, dan transaksi ke `SecurityLog`.
- File `.env` diabaikan Git.

## 9. Temuan Keamanan

### Sudah diperbaiki (15 Desember 2026)

Diuji di server produksi lokal dengan database SQLite.

1. **Login.** Password singkat `admin`, `kasir`, `mekanik` kini ditolak, dan pembuatan otomatis akun default dihapus. Database baru harus diisi dengan `npx prisma db seed`.
2. **JWT secret.** Nilai cadangan di kode dihapus (`src/lib/jwt-secret.ts`). `JWT_SECRET` wajib diisi minimal 32 karakter, termasuk di hosting.
3. **Validasi transaksi.** Input diperiksa dengan `zod`: jumlah harus bilangan bulat positif, nilai uang tidak boleh negatif, diskon tidak boleh melebihi subtotal, dan part ganda digabung.

Nilai `serviceFee` pada `/api/service-orders` belum divalidasi.

## Temuan yang Belum Diperbaiki

### Tinggi

4. **Hak akses terlalu longgar.** Mekanik bisa membaca seluruh transaksi, melihat harga modal, dan mengubah tiket menjadi `LUNAS` atau mengganti ongkos jasa lewat API.
5. **Stok bisa salah saat transaksi bersamaan.** Stok baru dihitung sebelum `$transaction`, sehingga dua pembayaran bisa saling menimpa.
6. **Database di Vercel.** `schema.prisma` menulis `url = "file:./dev.db"` secara langsung, jadi pengalihan `DATABASE_URL` ke `/tmp` di `src/lib/prisma.ts` tidak berpengaruh. Penulisan data di Vercel kemungkinan gagal.
7. **`prisma/dev.db` ikut di-commit**, termasuk isi datanya pada saat commit.

### Sedang

8. Encoding dilakukan saat menyimpan, lalu React meng-escape lagi. Karakter seperti `&` dapat tampil sebagai `&amp;`, dan bertambah setiap kali data disimpan ulang.
9. CSV tidak menangani tanda kutip atau formula (CSV injection).
10. CSP masih memakai `'unsafe-inline'` dan `'unsafe-eval'`.
11. Rate limit bergantung pada header `x-forwarded-for` dan hilang saat server restart.
12. Logout hanya menghapus cookie. Token yang sudah disalin tetap berlaku sampai kedaluwarsa.

## 10. Perbedaan Dokumen dan Kode

Cocokkan bagian ini sebelum laporan dikumpulkan.

| Klaim di README atau laporan | Kenyataan di kode |
|---|---|
| Ada halaman `/security-test` | Halaman tidak ada, hanya API `/api/test-security` |
| Panel audit log keamanan | Hanya API `/api/security-logs`, tanpa halaman |
| Stok berkurang saat mekanik memasang part | Stok hanya berkurang saat pembayaran di kasir |
| Password minimal 8 karakter divalidasi Zod pada form registrasi | Form registrasi dan validasi Zod tidak ada |
| Next.js 15 (README) | Next.js 16.4.6 |
| PostgreSQL di `.env.example` | Schema memakai SQLite |

Sebagian hasil di `/api/test-security` juga bersifat tetap: skenario `headers` selalu `PASSED`, dan skenario `idor` hanya menghitung dari nama role tanpa memanggil endpoint. Jangan dipakai sebagai satu-satunya bukti pengujian.

## 11. Menjalankan Secara Lokal

```powershell
npm install
```

```powershell
npx prisma db push
```

```powershell
npx prisma db seed
```

```powershell
npm run dev
```

Buka `http://localhost:3000`. Buat file `.env` dari `.env.example` dan isi `JWT_SECRET` dengan nilai acak.
