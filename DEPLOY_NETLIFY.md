# Panduan Deploy 24/7 ke Netlify (Gratis, Tanpa Supabase/Database Tambahan)

Semua data (Laporan Harian, Daftar Tugas, Bukti Dukung, Pegawai) langsung disimpan & dibaca dari **Google Sheets**, dan semua foto/dokumen bukti langsung masuk ke **Google Drive**.

---

## 1. Siapkan Google Cloud Console (Gmail Pribadi — OAuth2)

1. Buka [Google Cloud Console](https://console.cloud.google.com/) → buat project baru (mis. `worklog-assistant`).
2. Masuk **APIs & Services → Library**, aktifkan 2 API:
   - **Google Sheets API**
   - **Google Drive API**
3. Masuk **APIs & Services → OAuth consent screen**:
   - Pilih **External** → isi nama app & email Anda.
   - Di bagian **Test users**, tambahkan alamat **email Gmail Anda**.
4. Masuk **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Tipe: **Web application**
   - **Authorized redirect URIs**:
     `https://<domain-netlify-anda>.netlify.app/api/google/oauth-callback`
   - Salin **Client ID** dan **Client Secret**.
5. Buat 1 Google Spreadsheet baru di [sheets.new](https://sheets.new), salin **Spreadsheet ID** dari URL (`docs.google.com/spreadsheets/d/<ID_INI>/edit`).

---

## 2. Deploy ke Netlify & Isi Environment Variables

1. Di **Netlify Dashboard → Project configuration → Environment variables**, tambahkan:

| Key | Wajib? | Keterangan |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Wajib | Token dari `@BotFather` |
| `TELEGRAM_WEBHOOK_SECRET` | Disarankan | String acak 24–32 karakter |
| `GEMINI_API_KEY` | Disarankan | API Key gratis dari [Google AI Studio](https://aistudio.google.com/) |
| `GOOGLE_CLIENT_ID` | Wajib | OAuth Client ID dari langkah 1 |
| `GOOGLE_CLIENT_SECRET` | Wajib | OAuth Client Secret dari langkah 1 |
| `GOOGLE_SPREADSHEET_ID` | Wajib | ID Google Spreadsheet dari langkah 1 |
| `GOOGLE_REFRESH_TOKEN` | Wajib (diisi di langkah 3) | Didapat otomatis dari tombol di Dashboard |
| `GOOGLE_DRIVE_FOLDER_ID` | Opsional | ID Folder Drive root (kosong = auto-buat `Laporan_Kerja`) |
| `DASHBOARD_PASSWORD` | Disarankan | Password login Web Dashboard |
| `SESSION_SECRET` | Disarankan | String acak 32 karakter |

2. Deploy site di Netlify (build otomatis sukses di Netlify Free plan!).

---

## 3. Hubungkan Google & Aktifkan Webhook 24/7

1. Buka URL Netlify Anda → login dengan `DASHBOARD_PASSWORD` → buka tab **Bot, AI & Cloud**.
2. Klik **Hubungkan Google Drive & Sheets** → login Gmail & izinkan akses.
3. Halaman sukses akan menampilkan **`GOOGLE_REFRESH_TOKEN`** → klik **Salin Refresh Token**, lalu tempel ke Environment Variables Netlify dengan key `GOOGLE_REFRESH_TOKEN` → **Trigger Redeploy**.
4. Kembali ke tab **Bot, AI & Cloud**:
   - Klik **Test Koneksi** → sistem otomatis membuat 5 tab di Google Sheets (`Laporan Harian`, `Daftar Tugas`, `Bukti Dukung`, `Pegawai`, `Pengaturan`).
   - Klik **Aktifkan Webhook 24/7** → bot Telegram langsung online 24/7!
