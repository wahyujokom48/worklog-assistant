# Panduan Deploy 24/7 ke Netlify + Google Cloud Console (OAuth2)

Proyek ini sudah dimigrasi ke arsitektur **Netlify Functions + Postgres + Telegram Webhook 24/7 + Hybrid Gemini AI + Google Cloud API (Sheets & Drive)**.

---

## 1. Siapkan Google Cloud Console (Gmail Pribadi — OAuth2)

1. Buka [Google Cloud Console](https://console.cloud.google.com/) → buat project baru (mis. `worklog-assistant`).
2. Masuk **APIs & Services → Library**, lalu aktifkan 2 API berikut:
   - **Google Sheets API**
   - **Google Drive API**
3. Masuk **APIs & Services → OAuth consent screen**:
   - Pilih **External** → isi nama aplikasi & email Anda.
   - Di bagian **Test users**, tambahkan alamat email Gmail Anda (wajib jika status masih *Testing*).
4. Masuk **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized redirect URIs**: tambahkan
     `https://<domain-netlify-anda>.netlify.app/api/google/oauth-callback`
   - Salin **Client ID** dan **Client Secret**.
5. Buat 1 Google Spreadsheet baru di [sheets.new](https://sheets.new), salin **Spreadsheet ID** dari URL (`docs.google.com/spreadsheets/d/<ID_INI>/edit`).

---

## 2. Deploy ke Netlify & Atur Environment Variables

1. Push repo ini ke GitHub, lalu hubungkan ke **Netlify** (*Add new site → Import from Git*).
2. Karena proyek sudah memakai `@netlify/database` + migrasi di `netlify/database/migrations/20261208080000_init_worklog.sql`, Netlify Database akan otomatis mem-provision Postgres dan menjalankan migrasi saat deploy.
   - *(Opsional jika ingin pakai Supabase / Neon Postgres: cukup set env var `DATABASE_URL`.)*
3. Di **Netlify Dashboard → Project configuration → Environment variables**, tambahkan:

| Key | Wajib? | Keterangan |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Wajib | Token dari `@BotFather` |
| `TELEGRAM_WEBHOOK_SECRET` | Disarankan | String acak 24–32 karakter untuk keamanan webhook |
| `GEMINI_API_KEY` | Disarankan | API Key gratis dari [Google AI Studio](https://aistudio.google.com/) |
| `GEMINI_MODEL` | Opsional | Default `gemini-3.5-flash-lite` |
| `GOOGLE_CLIENT_ID` | Wajib (sync Google) | OAuth Client ID dari langkah 1 |
| `GOOGLE_CLIENT_SECRET` | Wajib (sync Google) | OAuth Client Secret dari langkah 1 |
| `GOOGLE_SPREADSHEET_ID` | Wajib (sync Google) | ID Google Spreadsheet |
| `GOOGLE_DRIVE_FOLDER_ID` | Opsional | ID Folder Drive root (jika kosong, otomatis membuat folder `Laporan_Kerja`) |
| `DASHBOARD_PASSWORD` | Disarankan | Password login Web Dashboard |
| `SESSION_SECRET` | Disarankan | String acak 32 karakter untuk tanda tangan cookie login |
| `TIMEZONE` | Opsional | Default `Asia/Jakarta` |

4. Trigger **Redeploy** setelah mengisi Environment Variables.

---

## 3. Aktivasi 1-Klik di Web Dashboard

1. Buka `https://<domain-netlify-anda>.netlify.app` → login dengan `DASHBOARD_PASSWORD`.
2. Buka tab **Bot, AI & Cloud**:
   - Klik **Hubungkan Google Drive & Sheets** → login akun Gmail Anda → izinkan akses. Refresh Token otomatis tersimpan.
   - Klik **Test Koneksi** untuk memastikan header tab `Laporan Harian` & `Daftar Tugas` otomatis terbuat.
   - Klik **Aktifkan Webhook 24/7** untuk mendaftarkan URL webhook Telegram secara otomatis.
   - Coba ketik kalimat bebas di **Uji Deteksi Pesan Bot** atau langsung chat ke Bot Telegram Anda!
