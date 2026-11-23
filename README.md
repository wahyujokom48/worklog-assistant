# WorkLog & Evidence Assistant 🚀
### Solusi Otomatis Pencatatan Tugas, Pengingat Deadline, dan Kompilasi Bukti Dukung Harian

Aplikasi ini dirancang khusus untuk memecahkan 2 masalah utama:
1. **Lupa dengan aktivitas & deadline pekerjaan**: Pencatatan tugas detail (kapan diterima, batas waktu penyelesaian) dilengkapi **push notifikasi pengingat ke HP** (briefing pagi, peringatan H-2 jam deadline, dan rekap sore).
2. **Kerepotan mengumpulkan bukti dukung saat membuat laporan harian**: Anda cukup mengirim foto/dokumen kegiatan langsung dari HP via Telegram. Sistem otomatis mengompilasi semua file ke dalam folder harian (`data/storage/YYYY-MM-DD/`), mencatat uraian kerja, dan menghasilkan **teks rekap siap salin (1-click copy)** serta berkas **Excel (.xlsx)** dan **ZIP**.

---

## 🛠️ Fitur Utama

- 👥 **Dukungan Multi-User (Tim Kantor Bersama)**:
  - Setiap rekan kerja cukup membuka bot Telegram dan klik `/start` untuk langsung terdaftar otomatis.
  - File bukti dukung otomatis dipisahkan per pegawai: baik di Google Drive (`Laporan_Kerja/<Nama_Pegawai>/YYYY-MM-DD/`) maupun di folder laptop (`data/storage/<Nama_Pegawai>/YYYY-MM-DD/`).
  - Rekap e-Kinerja dan berkas ZIP/Excel bisa difilter per pegawai atau semua pegawai (Admin).
  - Notifikasi briefing pagi dan pengingat deadline dikirimkan langsung ke Telegram masing-masing pegawai sesuai tugasnya.
- 📱 **Integrasi Bot Telegram Penuh**:
  - Kirim foto dokumen/kegiatan langsung dari kamera HP dengan caption uraian kegiatan.
  - Perintah cepat: `/tugas`, `/agenda`, `/lapor`, `/selesai`, dan `/rekap`.
  - Notifikasi instan langsung muncul di layar ponsel Anda tanpa biaya SMS atau biaya langganan.
- 💻 **Modern Web Dashboard**:
  - Tampilan visual antarmuka bersih, cepat, dan responsif (Tailwind CSS & Lucide Icons).
  - Navigasi tanggal kalender untuk melihat riwayat hari-hari sebelumnya.
  - **1-Click Copy Rekap Teks**: Pilihan format e-Kinerja ASN/swasta, format ringkas chat, dan format tabel.
  - **Ekspor Excel Otomatis**: Lembar kerja rapi dengan tabel berformat resmi.
  - **Download ZIP**: Mengunduh seluruh foto & dokumen bukti dukung hari tersebut dalam 1 arsip ZIP.
  - **Buka Folder di Laptop**: Buka langsung folder penyimpanan di Windows Explorer dengan satu tombol.
- ⏰ **Sistem Pengingat Cerdas (Secukupnya)**:
  - **Pukul 08:00**: Briefing agenda dan tugas prioritas hari ini.
  - **H-2 Jam Deadline**: Peringatan otomatis jika ada tugas yang batas waktunya segera habis.
  - **Pukul 17:00**: Pengingat rekapitulasi kerja harian sebelum pulang kantor.
- ☁️ **Integrasi Google Sheets & Google Drive (Otomatis & Backup)**:
  - Setiap aktivitas & tugas baru otomatis tercatat ke baris **Google Sheets**.
  - Setiap foto dan dokumen bukti dukung otomatis terunggah ke folder `Laporan_Kerja/YYYY-MM-DD/` di **Google Drive pribadi Anda**.
  - Tautan file Google Drive langsung tertaut di baris Google Sheets yang bersangkutan.

---

## 🚀 Cara Menjalankan Aplikasi di Laptop (Lokal)

### Langkah Cepat (Windows):
Cukup **klik ganda (double-click)** pada file:
```text
run.bat
```
File ini akan otomatis:
1. Menyiapkan environment Python.
2. Membuka browser ke `http://localhost:8000`.
3. Menjalankan server lokal dan bot Telegram.

---

## 📲 Cara Menghubungkan ke Bot Telegram Anda (Hanya 2 Menit)

1. Buka aplikasi **Telegram** di ponsel atau laptop Anda.
2. Cari akun **@BotFather** (akun resmi Telegram dengan centang biru).
3. Ketik perintah: `/newbot`
4. Masukkan nama tampilan bot Anda (contoh: *Laporan Kerja Harian*).
5. Masukkan username bot berakhiran `bot` (contoh: *kerja_budi_bot*).
6. BotFather akan memberikan **HTTP API Token** (contoh: `7123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ`).
7. Buka Web Dashboard di `http://localhost:8000`, klik tab **Bot Telegram**:
   - Tempelkan token tersebut di kolom **Token Bot Telegram**.
   - Klik **Simpan Pengaturan**.
8. Buka bot baru Anda di Telegram, lalu tekan tombol **START** (atau ketik `/start`).
9. Selesai! Bot Telegram dan Web Dashboard kini terhubung secara *real-time*.

---

## 📊 Cara Menghubungkan Google Sheets & Google Drive (Otomatis & Backup)

Sistem ini menggunakan Google Apps Script Webhook sehingga **100% gratis, aman, dan langsung menyimpan ke Google Drive pribadi Anda**:

1. Buka [sheets.new](https://sheets.new) di browser Anda untuk membuat Google Spreadsheet baru (Beri nama misal: *Rekap Kerja Harian 2026*).
2. Di menu atas Google Sheets, klik **Ekstensi (Extensions)** > **Apps Script**.
3. Di Web Dashboard (`http://localhost:8000`), buka tab **Bot & Google Cloud**, lalu klik tombol **"Panduan 1 Menit & Script Siap Pakai"**.
4. Klik **Salin Kode Script**, lalu tempelkan (*paste*) ke editor Apps Script Google.
5. Klik ikon **Simpan (Save)** (Ctrl + S).
6. Di pojok kanan atas Apps Script, klik tombol biru **Deploy** > **Deployment baru (New deployment)**:
   - Pilih jenis: **Aplikasi Web (Web app)**.
   - Siapa yang memiliki akses (Who has access): Pilih **Siapa saja (Anyone)**.
   - Klik **Deploy** dan berikan izin akses ke akun Google Anda.
7. Salin **URL Aplikasi Web** yang muncul (berakhiran `/exec`).
8. Tempelkan URL tersebut ke kolom **URL Webhook Google Apps Script** di Web Dashboard, lalu klik **Simpan Pengaturan**.
9. Selesai! Sekarang:
   - Setiap tugas & aktivitas akan otomatis dicatat ke tab *Laporan Harian* dan *Daftar Tugas* di Google Sheets Anda.
   - Setiap foto/dokumen bukti dukung yang dikirim via Telegram atau Web akan otomatis diunggah ke folder `Laporan_Kerja/YYYY-MM-DD` di Google Drive Anda, dan tautan Drive-nya langsung terpasang di baris spreadsheet!

---

## 📖 Panduan Penggunaan Harian

### 1. Mencatat Tugas & Batas Waktu (Deadline)
- **Via Bot Telegram**:
  ```text
  /tugas Verifikasi SPJ Keuangan Q3 | besok 15:00 | Tinggi | Bu Kabid
  ```
- **Via Web Dashboard**:
  - Klik tab **Tugas & Deadline** > Klik **Tugas Baru**.
  - Isi judul, tanggal diterima, batas waktu, dan prioritas.

### 2. Mencatat Kegiatan Pagi & Kirim Bukti Dukung Menyusul (Siang/Sore)
Sistem sangat fleksibel: Anda bisa menuliskan laporan kegiatan di pagi hari lebih dulu, lalu mengunggah fotonya belakangan.

**Langkah 1: Catat Kegiatan di Pagi Hari**
- **Via Telegram**:
  `	ext
  /lapor 08:30-10:00 | Rapat Koordinasi Anggaran | Notulensi & Draft Kebijakan | Bu Kabid
  `
  Bot akan membalas konfirmasi beserta nomor ID kegiatan, misal: (ID: #5).
- **Via Web Dashboard**:
  Isi formulir *Catat Kerja Harian* di dashboard.

**Langkah 2: Kirim Bukti Dukung Menyusul (Siang / Sore Hari)**
Saat berkas foto atau dokumen bukti sudah ada, Anda bisa menautkannya dengan cara yang sangat praktis:
- **Cara 1 (Paling Cepat)**: Balas (*reply*) pesan konfirmasi kegiatan pagi tadi dengan melampirkan foto/file bukti.
- **Cara 2 (Via Caption #ID)**: Ambil foto dari kamera HP, lalu beri caption dengan nomor ID-nya, contoh: #5 atau #5 Foto suasana rapat.
- **Cara 3 (Tombol Pilihan Otomatis)**: Cukup kirim foto tanpa caption. Bot otomatis menampilkan tombol pilihan kegiatan hari ini; cukup tekan tombol kegiatan yang sesuai untuk langsung menggabungkannya.
- **Cara 4 (Via Web Dashboard)**: Pada daftar aktivitas hari ini, klik tombol hijau **+ Unggah Bukti Susulan** pada kegiatan yang bersangkutan.
- **Cek Daftar Kegiatan Hari Ini**: Ketik /kegiatan di Telegram untuk melihat nomor ID semua kegiatan Anda hari ini.

### 3. Mengambil Rekap Laporan Harian (Siap Salin 1-Tap)
- **Via Telegram**:
  - Ketik /rekap (atau /rekap kemarin untuk riwayat kemarin).
  - Bot menyajikan teks rekap dalam kotak khusus yang bisa langsung **disalin hanya dengan 1 kali sentuhan (*1-tap to copy*)**.
  - Dilengkapi tombol interaktif untuk mengganti format secara instan: **[📋 e-Kinerja]**, **[📝 Ringkas]**, dan **[📊 Tabel]**, serta navigasi tanggal **[📅 Hari Ini]** dan **[⏪ Kemarin]**.
- **Via Web Dashboard**:
  - Klik tombol **Salin Rekap Teks**.
  - Pilih format yang diinginkan (**Format e-Kinerja Lengkap** atau **Format Ringkas**).
  - Klik **Salin Semua Teks**, lalu tempel (*Ctrl + V*) ke form laporan kantor Anda.
  - Anda juga bisa menekan tombol **Unduh ZIP** jika kantor meminta unggah arsip bukti dukung.

---

## ☁️ Menjalankan di Server Online Gratis (Render / Railway)

Aplikasi ini sudah dilengkapi file konfigurasi `Dockerfile` dan `render.yaml`.

### Cara Deploy ke Render.com (Gratis):
1. Unggah folder proyek ini ke repositori **GitHub** pribadi Anda.
2. Buka [render.com](https://render.com) dan hubungkan akun GitHub Anda.
3. Buat **New Web Service**, pilih repositori `worklog-assistant`.
4. Render akan mendeteksi file konfigurasi Python secara otomatis.
5. Pada menu **Environment Variables**, tambahkan:
   - `TELEGRAM_BOT_TOKEN`: Token bot Anda dari BotFather
   - `TELEGRAM_CHAT_ID`: ID chat Telegram Anda
6. Klik **Deploy**! Aplikasi Anda kini aktif di internet 24 jam.


---

## 🖥️ Menjalankan di VPS Gratis (Oracle Cloud / AWS / GCP / Ubuntu Linux)

Aplikasi ini sudah siap dijalankan 24/7 di VPS Linux menggunakan Docker atau Systemd:

### Opsi A: Menggunakan Docker Compose (Sangat Mudah & Praktis)
1. Pasang Docker di VPS Anda (jika belum):
   \\ash
   curl -fsSL https://get.docker.com | sh
   \2. Clone repository dan siapkan file konfigurasi:
   \\ash
   git clone https://github.com/<username-anda>/<nama-repo>.git
   cd <nama-repo>
   cp .env.example .env
   nano .env  # Isi TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID
   \3. Jalankan aplikasi di latar belakang:
   \\ash
   docker compose up -d
   \4. Aplikasi otomatis berjalan 24/7 di port 8000, dan seluruh database/file foto tersimpan aman di folder \data/\.

### Opsi B: Menggunakan Systemd Service (Tanpa Docker)
1. Pasang Python venv:
   \\ash
   sudo apt update && sudo apt install -y python3-pip python3-venv git
   python3 -m venv venv
   source venv/bin/activate
   pip install -r requirements.txt
   cp .env.example .env
   nano .env
   \2. Buat file service otomatis (\sudo nano /etc/systemd/system/worklog.service\):
   \\ini
   [Unit]
   Description=WorkLog Assistant Service
   After=network.target

   [Service]
   User=ubuntu
   WorkingDirectory=/home/ubuntu/<nama-folder-proyek>
   ExecStart=/home/ubuntu/<nama-folder-proyek>/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
   Restart=always

   [Install]
   WantedBy=multi-user.target
   \3. Aktifkan dan jalankan:
   \\ash
   sudo systemctl daemon-reload
   sudo systemctl enable worklog
   sudo systemctl start worklog
   \