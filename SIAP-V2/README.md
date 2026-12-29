# SIAP V2.0 Cloud Edition — Release Candidate 1
SMAN 1 Batudaa Pantai · GitHub Private + Vercel + Supabase PostgreSQL

**Paket uji penerimaan.** Tidak berisi database asli, akun asli, token, password, sertifikat privat, atau kunci. Jangan masukkan data murid asli sampai vendor disetujui sekolah, penilaian privasi/keamanan selesai, dan uji deploy, beban, backup serta pemulihan berhasil. V1.0 Solare tetap terpisah; tidak ada sinkronisasi dua database. Jangan matikan V1 sebelum keputusan perpindahan resmi.

## 1. Perbedaan dengan V1
- Vercel menjalankan UI statis dan satu fungsi API Node.js. Tidak ada SQLite lokal, tunnel, IP allowlist, atau server selalu menyala.
- Supabase PostgreSQL: skema privat `siap_v2`, SQL berparameter, role runtime terbatas, tidak diekspos lewat Supabase Data API. Jangan menambahkan skema ini ke Exposed schemas. Tidak menggunakan service-role key atau database owner saat runtime.
- Mempertahankan login username/password scrypt dan TOTP MFA SIAP; **bukan Supabase Auth**. Sesi, throttle, undangan dan aktivasi tersimpan di database; token sesi/undangan disimpan dalam bentuk hash. Seed MFA dienkripsi dengan AES-GCM. MFA wajib untuk semua akun. Akses wali kelas tetap terbatas.
- Transaksi dengan advisory lock per permintaan untuk menjaga urutan scan, koreksi, peminjaman, reset MFA, dan throttle pada lebih dari satu instans fungsi. Beban live perlu diuji; lock serial dapat menjadi bottleneck.
- QR V2 baru (`SIAP2-`/`SIAPB2-`). Cetak ulang kartu hanya untuk pengujian. Migrasi data/kartu V1 harus direncanakan terpisah, jangan mengimpor database asli ke RC.
- Foto/logo/tanda tangan, jika dipakai untuk uji, dikompresi hingga maksimum 70 KB biner per gambar. Media masih disimpan di PostgreSQL privat, bukan Storage publik. Kapasitas bisa dipantau di menu Backup.
- CSV maksimum 1.000 baris per file, dikirim per 50 baris (kelompok terpisah; bila sebagian gagal, ulangi file dan duplikat dilewati).
- Backup manual terenkripsi di komputer tepercaya; belum ada jadwal backup otomatis atau failover otomatis. Daftar besar/rekap perlu diuji terhadap batas durasi/payload Vercel. 
- Free tier tidak menjamin uptime. Supabase Free dapat paused jika proyek kurang aktif selama seminggu, dan 500 MB adalah batas database. Verifikasi syarat penggunaan paket Vercel/Supabase untuk sekolah. Rencanakan servis berbayar atau fallback lokal jika terjadi gangguan.

## 2. Prasyarat
- Pengelola resmi sekolah menggunakan akun GitHub, Vercel dan Supabase yang disetujui sekolah; jangan berbagi password atau kunci dengan ChatGPT. Gunakan project terpisah khusus data fiktif, repository private, dan akses tim yang terbatas.
- Windows PowerShell dan Node.js 22 LTS (`node -v`, `npm -v`).
- Ekstrak ZIP ke direktori kerja baru, contoh `C:\SIAP-V2`. Jangan ekstrak atau menimpa C:\SIAP atau file Solare.
- Pastikan folder kerja berisi package.json, vercel.json, api/, lib/, public/, supabase/, scripts/, tests/. File .gitignore juga harus ikut.
- Simpan rahasia hanya di komputer administrasi yang tepercaya, folder privat di luar repo dan lokasi cloud sync publik.

## 3. GitHub dan Vercel
1. Buat repository **Private** dengan nama misalnya `siap-v2-cloud`. Upload isi folder hasil ekstrak, bukan ZIP. Jangan unggah node_modules, berkas kredensial, database, foto, backup, atau CSV asli.
2. Vercel: Add New > Project > Import repository tersebut. Framework Preset: Other, Node.js 22.x, root directory folder yang memuat package.json. Konfigurasi build dan public sudah tersedia.
3. Deploy pertama dapat gagal mengakses API karena database belum disiapkan; halaman statis login boleh tampil. Catat origin produksi https dari proyek (tanpa path dan tanpa slash di akhir), misalnya `https://siap-v2-cloud-xxxx.vercel.app`. Belum perlu custom domain atau Cloudflare Tunnel.
4. Jangan berikan environment variables produksi kepada deployment Preview dari branch yang tidak tepercaya. Gunakan proyek/database terpisah untuk setiap uji/staging.

## 4. Supabase
1. Buat project **khusus baru** misalnya siap-v2-uji; pilih region terdekat, jika tersedia Singapore. Pilih password database unik, simpan privat; jangan bagikan. Pastikan status database Ready.
2. Pada Connect pilih **Session pooler** port **5432**, salin connection string template. User biasanya postgres.<project-ref>. Jangan memilih Direct connection IPv6 atau Transaction pooler saat setup.
3. Pada Database Settings unduh SSL root certificate dari dashboard Supabase. Simpan sebagai misalnya `C:\SIAP-V2-PRIVATE\supabase-ca.crt`. Jangan menonaktifkan verifikasi TLS.
4. JANGAN menjalankan schema.sql manual jika hendak memakai script setup; script mengerjakan semuanya satu kali dan menolak menimpa schema yang sudah ada.

## 5. Setup database menggunakan PowerShell (satu kali)
Jalankan dari folder yang berisi package.json. Perintah berikut membuat folder privat di luar repo, menginstal dependency, lalu meminta konfigurasi dari pengelola. Jika folder sudah ada, pastikan ACL dan kepemilikannya aman. Jangan screenshot terminal dengan credential.

```powershell
cd C:\SIAP-V2
npm ci
npm run build
npm test

$private = "C:\SIAP-V2-PRIVATE"
New-Item -ItemType Directory -Path $private -Force | Out-Null
$env:SIAP_ORIGIN = Read-Host "Origin HTTPS produksi Vercel (tanpa /)"
$template = Read-Host "Session pooler URL template dari Connect (biarkan [YOUR-PASSWORD])"
$secure = Read-Host "Password database Supabase" -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $encoded = [uri]::EscapeDataString([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))
  $env:SIAP_OWNER_DATABASE_URL = $template.Replace('[YOUR-PASSWORD]', $encoded)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  Remove-Variable encoded,secure,ptr -ErrorAction SilentlyContinue
}
$ca = Read-Host "Path absolut SSL root certificate dari Supabase"
$env:SIAP_DB_CA_BASE64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($ca))

npm run setup -- "$private\runtime.private.json"
```

Hanya lanjut jika tampil SETUP BERHASIL dan KONEKSI RUNTIME BERHASIL. Jangan mengulang setup bila skema sudah tercipta. Script membuat skema, role login `siap_runtime` dengan password acak, akun admin khusus V2 dan seed TOTP baru. File runtime.private.json di luar repo berisi empat variabel untuk Vercel dan akses admin. Buka pada komputer privat:

```powershell
notepad.exe "$private\runtime.private.json"
```

File memuat password & kunci; jangan unggah, kirim, atau tangkap layar. Windows chmod tidak menjamin ACL privat: pengelola harus memastikan folder hanya dapat dibaca akun administrasi resmi. Jika setup berhasil tetapi uji koneksi runtime gagal, periksa detail pooler/CA/role; jangan menghapus project atau mengganti kunci secara acak.

## 6. Hubungkan Vercel
Vercel > proyek SIAP V2 > Settings > Environment Variables. Masukkan **empat variabel** dari file runtime.private.json untuk Production saja:
- SIAP_DATABASE_URL (runtime role, port 6543; bukan postgres owner)
- SIAP_DB_CA_BASE64
- SIAP_MFA_KEY
- SIAP_ORIGIN (origin HTTPS persis)

Jangan menaruh admin password/seed, SIAP_OWNER_DATABASE_URL, backup passphrase di Vercel atau GitHub. Redeploy pada Deployments. Buka origin persis yang telah ditetapkan. Cek `/api/health`: hasil yang diharapkan {"ok":true,"version":"2.0.0-rc.1","database":"ready","mode":"acceptance"}. Endpoint tidak mengeluarkan data murid. Jika 403 pada domain alias, gunakan domain origin yang diatur; perubahan domain membutuhkan update SIAP_ORIGIN dan redeploy.

## 7. Login dan uji penerimaan
Pada aplikasi authenticator di perangkat resmi pengelola, tambahkan akun Time-based, masukkan authenticatorSetupKey dari private file. Masuk dengan username admin-siap-v2, password acak dari file tersebut, dan OTP terbaru; satu OTP hanya dapat digunakan sekali. Jaga akses utama dan cadangan terenkripsi. 
- Pastikan Wi-Fi dan hotspot HP dapat membuka halaman login. Tanpa akun atau MFA yang benar data tidak bisa diakses. Jangan mengaktifkan Cloudflare mTLS pada domain baru jika akses HP resmi memang diperlukan; domain Solare tidak diubah.
- Buat rombel fiktif dan 2 murid fiktif, cetak QR, scan datang/pulang dari dua perangkat resmi (akun berbeda), uji duplicate scan, koreksi dan rekap. Uji kamera dan scanner USB.
- Buat 3 buku fiktif dan verifikasi kartu, pinjam, kembalikan, uji duplikat.
- Manajemen pengguna: buat akun tiap peran; aktifkan melalui kode undangan + TOTP. Uji wali kelas tidak bisa melihat kelas lain, petugas presensi tidak bisa mengelola akun, pengguna tidak bisa bypass API tanpa autentikasi.
- Uji logout dan sesi kedaluwarsa, pergantian deployment, uji backup dan restore ke project khusus baru. Periksa kapasitas saat data bertambah.
- Uji performa di jam datang/pulang bersama beberapa petugas sekolah, dan uji ekspor laporan/perpus besar; jangan pakai data asli.
- Tes internet mati/DB unavailable. Tampilkan catatan manual sementara; pemulihan tidak otomatis.
- V1.0 pada Solare tetap terpasang. Untuk penggunaan asli, pengelola perlu rencana cutover satu basis data utama, migrasi resmi data dan token/kartu, backup harian dan SOP saat layanan berhenti.

## 8. Backup terenkripsi (dijalankan di komputer tepercaya)
Pastikan owner URL session pooler, CA dan key MFA V2 sudah tersedia pada environment PowerShell lokal. Gunakan file runtime.private.json privat untuk mendapatkan SIAP_MFA_KEY. Set passphrase yang unik minimal 20 karakter secara privat (jangan share, jangan simpan di repo; gunakan password manager/lokasi aman).
```powershell
$cfg = Get-Content -LiteralPath "$private\runtime.private.json" -Raw | ConvertFrom-Json
$env:SIAP_MFA_KEY = $cfg.SIAP_MFA_KEY
$secret = Read-Host "Frasa sandi backup" -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try { $env:SIAP_BACKUP_PASSPHRASE = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); Remove-Variable secret,ptr }
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
npm run backup -- "$private\backup-$stamp.siapv2"
Remove-Item Env:SIAP_BACKUP_PASSPHRASE
```
Snapshot mencakup tabel operasional, hash password, data MFA terenkripsi dan kunci MFA di dalam wadah AES-256-GCM + scrypt. Tidak mencakup sesi/aktivasi pending. File diverifikasi sebelum disimpan. Jangan simpan passphrase bersama backup. Jadwalkan secara resmi setelah uji berhasil. Alat RC membatasi JSON mentah 250 MB dan memerlukan RAM cukup; untuk ukuran lebih besar pengelola membutuhkan pg_dump terenkripsi yang sudah diuji. 
Pemulihan: buat project Supabase **baru terisolasi** dan lakukan setup awal, jangan deploy atau login sebelum restore. Atur SIAP_OWNER_DATABASE_URL dan CA milik project pemulihan. Isi SIAP_BACKUP_PASSPHRASE secara privat. Jalankan:
```powershell
npm run restore -- "C:\SIAP-V2-PRIVATE\backup-YYYYMMDD-HHMMSS.siapv2" "C:\SIAP-V2-PRIVATE\recovery-key.private.json" --isolated-new-project
```
Script menolak project yang sudah mempunyai data. Setelah PEMULIHAN TERISOLASI BERHASIL, ganti hanya SIAP_MFA_KEY pada konfigurasi deployment pemulihan dengan nilai file recovery-key.private.json. Gunakan URL database runtime baru dan origin baru; login memakai admin/password dan authenticator backup. Semua pengguna perlu login ulang. Jangan gunakan file key output bila restore gagal. Uji jumlah data dan fungsi sebelum cutover resmi.
Hapus credential dari env PowerShell setelah pekerjaan:
```powershell
Remove-Item Env:SIAP_OWNER_DATABASE_URL,Env:SIAP_DB_CA_BASE64,Env:SIAP_MFA_KEY,Env:SIAP_BACKUP_PASSPHRASE,Env:SIAP_ORIGIN -ErrorAction SilentlyContinue
Remove-Variable cfg,template -ErrorAction SilentlyContinue
```

## 9. Hasil uji kandidat lokal
`npm test` menggunakan PostgreSQL tertanam PGlite (bukan SQLite/mock SQL). Lihat HASIL_UJI.txt. Ini bukan uji cloud nyata. Koneksi ke pooler Supabase/Vercel, TLS, penggunaan kamera dari HP, kapasitas dan durasi di cloud, serta kebijakan sekolah memerlukan uji penerimaan.
CAPACITY_TEST.json memuat simulasi 1.000 murid dan 220.000 presensi tanpa foto. Tidak menyatakan penggunaan pasti Supabase.

Referensi dokumentasi:
- https://supabase.com/pricing
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/guides/database/psql
- https://vercel.com/docs/functions/runtimes/node-js
- https://vercel.com/docs/plans/hobby
