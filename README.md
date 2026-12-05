# PanelFlow

Ubah chapter komik jadi video naratif: **teks** (naskah dari Gemini) +
**gambar** (panel komik yang dipotong-potong) + **audio** (suara dari Gemini TTS),
digabung jadi satu video.

PanelFlow jalan dalam dua bentuk dari kode yang sama:

| | Website | Desktop (lokal) |
|---|---|---|
| Jalankan | `npm run dev` | `npm run desktop:dev` / installer `.exe` |
| Simpan project | IndexedDB di browser | Folder biasa di `Documents/PanelFlow` (lihat di bawah) |
| Ekspor video | Rekam real-time di browser (WebM) | ffmpeg lokal, MP4 H.264, lebih cepat dari real-time |
| Dataset potongan | IndexedDB | Folder tersembunyi `.belajar-potong` di folder PanelFlow |
| API key Gemini | Diketik tiap sesi | Disimpan terenkripsi (Windows) |
| Import PDF | Ya | Ya, juga offline |

Gemini (naskah, TTS, saran AI) tetap butuh internet. Memotong panel, pemotong
"Gaya Saya", menyimpan project, dan merender video jalan tanpa internet.

## Menjalankan

Butuh [Node.js](https://nodejs.org) 20 ke atas.

```bash
npm install
```

**Desktop (mode pengembangan):**

```bash
npm run desktop:dev
```

**Buat aplikasi Windows** (jalankan di Windows):

```bash
npm run desktop:folder   # folder biasa: release/win-unpacked/PanelFlow.exe
npm run desktop:build    # folder + installer PanelFlow-Setup-<versi>.exe
```

Aplikasinya berupa folder biasa (tidak dipadatkan ke satu file). Jalankan
`PanelFlow.exe` di dalamnya, atau buat shortcut ke file itu.

## Impor otomatis dari Suwayomi

Chapter yang diunduh di [Suwayomi](https://github.com/Suwayomi/Suwayomi-Server) langsung masuk ke Library:
aplikasi menyalin `<unduhan Suwayomi>\mangas\<Sumber>\<Judul>\<Chapter>\001.webp ...` (atau `<Chapter>.cbz`)
ke `Panels\<Kategori>\<Judul>\<Chapter>\Asli\page-01.webp ...`, lalu tinggal dipotong (**Muat halaman tersimpan**).

- Dicek saat aplikasi dibuka dan tiap 30 detik. Tombol **Suwayomi** di kanan atas: aktif/mati, folder unduhan,
  kategori untuk judul baru, **Impor sekarang**, dan "lewati yang sudah terunduh".
- Folder unduhan dicari otomatis di sebelah folder PanelFlow (`..\Suwayomi\data\downloads`).
- Judul yang sudah ada di Library tetap di kategorinya. Judul baru memakai ComicInfo dari Suwayomi bila menyebut
  manga/manhwa/manhua, selain itu kategori pilihanmu.
- File Suwayomi tidak diubah. Yang sudah diimpor dicatat di `.suwayomi-impor.json`, jadi chapter yang dihapus di
  PanelFlow tidak muncul lagi.

## Folder data

Semua hasil kerja disimpan sebagai file biasa di `Documents\PanelFlow`, dengan
susunan Kategori > Judul > Chapter yang sama di setiap folder:

```
Documents\PanelFlow\
  Panels\Manga\<Judul>\<Chapter>\001.png, 002.png, ...   panel yang sudah dipotong, urut
  Text\Manga\<Judul>\<Chapter>\001.txt, ...              naskah per panel
                                 _naskah.txt               naskah satu chapter
                                 _metadata.txt             judul, caption, hashtag
  Audio\Manga\<Judul>\<Chapter>\001.wav, ...             suara narasi per panel
  Pages\Manga\<Judul>\<Chapter>\page-001.png, ...        halaman komik asli
  Videos\                                                hasil ekspor video
  cut-dataset\                                           data belajar gaya potong
  project\project.json                                   indeks (urutan, pengaturan)
```

Untuk membagikan satu chapter, cukup kirim foldernya. Kalau kamu mengedit
`.txt` atau mengganti gambar panel di folder, aplikasi memakai versi itu saat
dibuka lagi. Ganti nama chapter/judul di aplikasi akan ikut memindahkan
foldernya. Di halaman chapter ada tombol **Gambar / Teks / Audio** untuk
membuka foldernya, dan **Buat Audio** untuk membuat semua suara narasi ke
folder Audio (suara yang naskahnya tidak berubah dipakai ulang).

**Website:**

```bash
npm run dev
```

## Pengaturan AI

Klik ikon ⚙️ di kanan atas (atau kartu pengaturan di sidebar) lalu pilih AI
yang menulis naskah dan metadata:

- **Claude** (bawaan): Claude Opus 5.5 atau Claude Sonnet 5.5. Buat API key di
  [platform.claude.com](https://platform.claude.com) → API Keys.
- **Gemini**: key dari [aistudio.google.com](https://aistudio.google.com) → Get API key.
- **Lainnya**: API apa saja yang kompatibel dengan OpenAI (OpenAI, OpenRouter,
  Groq, Ollama lokal, ...). Isi Base URL, API key, dan nama model yang bisa
  membaca gambar.

**Suara narasi** dibuat oleh **VoiceStudio** (aplikasi desktop, bawaan di versi
desktop) atau Gemini TTS. Untuk VoiceStudio, PanelFlow memakai API lokalnya
(Settings → VoiceStudio API, bawaan `http://127.0.0.1:3900`) dan membuka
VoiceStudio otomatis kalau belum jalan. Tombol *Cek VoiceStudio* menampilkan
daftar suara, *Tes Suara* memutar contoh. Deteksi panel AI tetap memakai Gemini. Key disimpan terenkripsi di aplikasi
desktop (di website: localStorage browser).

## Naskah dari halaman asli + Codex cerita

- Naskah dibuat dari **halaman asli**, bukan dari potongan panel. Tiap halaman dikirim sekali dengan panel kamu
  digambar sebagai kotak bernomor (P1, P2...). Balon percakapan yang terpotong atau di luar kotak tetap dibaca dan
  dimasukkan ke panel terdekat. Satu gambar per halaman, jadi lebih hemat token daripada satu gambar per panel.
- **Codex** per judul (`Text/<Kategori>/<Judul>/_codex.txt`, tombol *Codex*): nama tokoh, tempat, benda, ciri fisik
  singkat dan ringkasan cerita. Diperbarui otomatis tiap kali naskah dibuat. AI memakai nama dari codex, jadi tokoh
  yang sudah dikenal tidak disebut "bapak tua itu". Codex masuk ke system prompt yang di-cache, chapter lama tidak dibaca ulang.

## Video: gerakan, latar, dan gabung chapter

- Setiap gambar diberi gerakan kamera (zoom in/out, geser) dan transisi yang bervariasi.
- Ukuran video tetap (16:9 untuk laptop). Latarnya gambar itu sendiri, diperbesar, diburamkan, diberi warna sinematik,
  vignette dan cahaya bokeh. Panel di tengah dengan sudut membulat dan bayangan.
- **Gabung Chapter**: pilih chapter mana saja (mis. 1-10) dan jadikan satu video. Bisa ditambah kartu judul tiap chapter.
  Dirender per bagian lalu digabung tanpa render ulang, musik berjalan di sepanjang video.

## Belajar gaya potong kamu

**Dari folder gambar:** di dialog 🧠 pilih *Pilih folder...* dan beri folder berisi halaman asli dan panel hasil
potongan (mis. `Judul/Chapter 1/halaman/` + `Judul/Chapter 1/panel/`, atau satu folder dengan `page-01.jpg` dan panel).
Aplikasi mencari letak tiap panel di halamannya (offline, tanpa token) lalu melatih ulang.


Untuk awal kamu memotong panel secara manual. Setiap kali kamu menekan
**Finish** di editor potong, PanelFlow menyimpan:

- gambar halaman (sekali saja, berdasarkan hash),
- kotak-kotak potonganmu dan urutannya (urutan baca),
- kategori (Manga/Manhwa/Manhua), judul, chapter, nomor halaman,
- potongan yang ada sebelum kamu edit (saran AI, saran "Gaya Saya", atau
  potongan lama), plus berapa yang kamu pakai, geser, tambah, dan hapus.

Dari data itu aplikasi belajar meniru caramu memotong:

1. **Latih**: tombol otak (🧠) di header membuka *Belajar Gaya Potong*. Tekan
   *Latih Sekarang*. Pelatihan juga jalan otomatis setiap ada 10 halaman baru.
   Pelatih mencari pengaturan pemotong (batas gutter, ketebalan gutter minimum,
   ukuran panel minimum) yang paling mirip dengan potonganmu, lalu mempelajari
   seberapa longgar kamu memotong (margin tiap sisi) dan arah bacamu
   (kanan-ke-kiri atau kiri-ke-kanan). Kalau satu kategori sudah punya 8
   halaman atau lebih, kategori itu dapat gaya sendiri.
2. **Pakai**:
   - *Potong Gaya Saya* di halaman chapter: semua halaman dipotong otomatis
     dengan gayamu, lalu editor terbuka supaya kamu tinggal membetulkan.
   - Di editor potong, tombol *Gaya Saya* (offline) atau *AI + Contoh Saya*
     (Gemini diberi contoh halaman yang sudah kamu potong) untuk halaman yang
     sedang dibuka.
3. **Makin pintar**: setiap koreksimu terhadap saran juga tersimpan, jadi
   pelatihan berikutnya belajar dari kesalahannya. Begitu kamu membetulkan hasil
   *Gaya Saya* lalu menyimpan, aplikasi langsung belajar ulang, dan halaman yang
   kamu koreksi dihitung dua kali lebih penting. Angka *Saran tepat* di dialog
   menunjukkan seberapa mirip saran dengan hasil akhirmu.

Alat tambahan:

```bash
npm run cuts:analyze                       # ringkasan gaya potongmu
npm run cuts:export-yolo -- --out ./yolo   # dataset YOLO untuk melatih detektor
```

Kalau dataset sudah besar (ratusan halaman), ekspor YOLO bisa dipakai untuk
melatih model deteksi panel sendiri.

Untuk Claude Code ada skill `learn-panel-cuts`
(`.claude/skills/learn-panel-cuts/SKILL.md`): minta Claude "pelajari cara saya
memotong panel" dan ia akan menganalisis dataset, mencari pola kesalahan, dan
menyetel pemotong.

## Struktur

```
electron/
  main.cjs              proses utama desktop (jendela, IPC, dialog)
  preload.cjs           API window.panelflow untuk React
  lib/projectStore.cjs  simpan/muat project sebagai folder Panels/Text/Pages
  lib/audioStore.cjs    suara narasi per panel di folder Audio
  lib/cutDataset.cjs    dataset potongan, statistik, ekspor YOLO
  lib/videoRender.cjs   render MP4 dengan ffmpeg (transisi, narasi, musik)
src/
  services/cutLearning.ts   rekam potongan, pemotong XY-cut, pelatih gaya
  services/frameRenderer.ts frame video per panel (latar blur + subtitle)
  services/desktop.ts       akses aman ke API desktop (null di website)
  services/ai.ts            pilih penyedia AI (Claude / Gemini / kompatibel OpenAI)
  services/claude.ts        naskah & metadata dengan Claude
  services/openaiCompat.ts  naskah & metadata lewat API kompatibel OpenAI
  services/gemini.ts        naskah, TTS, deteksi panel, deteksi "gaya saya"
scripts/
  cut-style/            analyze & export-yolo
  test-video-render.mjs uji pipeline video
tests/
  cut-learning.selftest.html  uji pelatih gaya potong
```

## Uji

```bash
npm run lint          # cek TypeScript
npm run test:video    # render MP4 kecil dengan ffmpeg
npx vite --port 5199  # lalu buka /tests/cut-learning.selftest.html -> RESULT PASS
```
