# PanelFlow (folder kerja Dicky)

Folder ini membuat video narasi komik. Tidak ada API key: **Claude di chat** menulis naskah,
**VoiceStudio** (aplikasi lokal) membuat suara, **ffmpeg** membuat video. Aplikasi `app\PanelFlow.exe`
hanya untuk memotong halaman jadi panel.

**Beep: MATI.** Dicky minta beep dimatikan (5 Des 2026). Jangan bunyikan beep sama sekali, baik saat bertanya
maupun saat selesai, kecuali Dicky sendiri meminta beep lagi di chat.

## Susunan folder
```
Panels\<Kategori>\<Judul>\<Chapter>\Potongan\01.png 02.png ...  potongan panel, urutan = nama file
Panels\<Kategori>\<Judul>\<Chapter>\Asli\page-01.png ...       halaman asli panjang (untuk membaca balon yang terpotong)
Teks\<Kategori>\<Judul>\<Chapter>\01.txt ...            narasi per panel, nama sama dengan panelnya
Teks\<Kategori>\<Judul>\_codex.txt                      ingatan cerita per judul (nama tokoh dll.)
Audio\<Kategori>\<Judul>\<Chapter>\01.wav ...           suara dari VoiceStudio (dibuat skrip)
Video\<Kategori>\<Judul>\<Chapter>\<Judul Chapter>.mp4    hasil video (ikut pindah bila judul dipindah)
Musik\                                                  (opsional) musik latar, file pertama dipakai
tools\                                                  skrip + config.json (suara, resolusi, subtitle)
_belajar-potong\                                        data belajar gaya potong (dipakai aplikasi)
```

Aturan potong Dicky (Gaya Saya harus mengikuti semuanya, jangan sampai dia mengulang revisi): ambil gambarnya saja, bukan balon chat; balon chat sendirian tidak diambil; kotak berhenti di garis bingkai di semua sisi (balon yang tembus bingkai tidak ikut); lewati ruang kosong dan latar polos; panel terlalu panjang dibagi; garis hitam/garis bingkai melintang di tengah potongan panjang = ganti adegan, dipisah; teks efek suara saja (mis. "WHUSH") tidak diambil. Cover/kartu kredit situs (AsuraScans, nomor chapter, TL/PR/RD/TS, Discord) dan kartu "Read at AsuraScans" TIDAK PERNAH diambil; tanda kecil "ASURASCANS.COM" yang menempel di tepi panel juga tidak ikut (kotak berhenti tepat sebelum tanda itu); strip panjang dibagi sesuai gambar (di pergantian adegan), jangan 50:50 dan jangan memotong kepala tokoh, kalau tidak ada tempat yang pas biarkan utuh; panel bergambar tidak boleh terlewat (termasuk yang gelap/pucat). Detailnya di skill learn-panel-cuts.

## "buat naskah <Kategori>/<Judul>/<Chapter>"
**Bahasa:** semua naskah dan suara HANYA Bahasa Indonesia, apa pun bahasa komiknya.
**Hemat token** (token hanya terpakai di tahap ini; suara dan render video sepenuhnya skrip, 0 token):
1. Baca `Teks\<Kategori>\<Judul>\_codex.txt` kalau ada (ringkasan + daftar nama). Jangan baca chapter lama.
2. Jalankan `tools\panelflow.cmd lembar "<Kategori>/<Judul>/<Chapter>"`: semua panel digabung jadi lembar
   bernomor (8 panel per lembar, ~2,6 ribu token per lembar). Baca lembar-lembar itu sekali, berurutan.
   JANGAN membuka panel satu per satu dan jangan membaca semua halaman `Asli\` (strip panjang = paling boros).
   Buka satu halaman `Asli\` (atau satu panel) hanya kalau sebuah balon terpotong/tidak terbaca di lembar.
   Dicky sengaja tidak memotong balon chat yang menembus bingkai, jadi sebagian dialog tidak ada di lembar. Jalankan juga
   `tools\panelflow.cmd lembar "<Kategori>/<Judul>/<Chapter>" --balon`: lembar berisi hanya bagian halaman asli DI LUAR
   kotak potongannya (balon yang ditinggalkan), murah dan terbaca. Pakai ini untuk dialognya, jangan menebak.
3. Tulis satu file `Teks\...\<Chapter>\<nama panel>.txt` per panel (mis. panel `07.png` -> `07.txt`):
   narasi Bahasa Indonesia untuk voice-over, 1-3 kalimat, menceritakan aksi dan isi percakapan (bukan menyalin
   teks komik kata per kata). Cerita nyambung antar panel. Dialog yang terpotong dari panel dimasukkan ke panel
   terdekat sesuai urutan baca. Jangan tulis nomor panel atau tanda baca aneh (dibaca VoiceStudio).
4. **Nama**: tokoh/tempat/benda yang ada di codex selalu disebut dengan namanya, jangan "bapak tua itu" atau
   "pria kurus". Tokoh baru yang disebut namanya -> tambah ke codex. Tokoh penting tanpa nama -> entri sementara
   (mis. "pria berjubah hitam"); saat namanya muncul, ganti nama entri dan simpan nama lama sebagai alias.
5. Perbarui `_codex.txt` (format di bawah): tambah/ubah entri, ringkasan maksimal 120 kata.
6. Jangan menimpa .txt yang sudah ada kecuali diminta (Dicky mungkin sudah mengeditnya).

Format `_codex.txt`:
```
# CODEX CERITA: <Judul>
[RINGKASAN]
<maks 120 kata>

[ENTRI]
Nama | jenis (tokoh/tempat/benda/kelompok/jurus) | alias, alias | ciri fisik singkat | catatan/hubungan | chapter pertama - terakhir
```

## "buat video ..." (jalan di laptop Dicky)
**Suara:** satu suara saja untuk semua judul: "Narator Indonesia (DickyAsli)" (suara Dicky sendiri, dari
`D:\Project\Claude Video\Theory of Mungkin\Suara Voice\DickyAsli\ref.wav`; bahasa Indonesia, seed tetap).
Suara SELALU dibuat dari sampel `voiceStudio.refAudio` + `refText` lewat `/generate` VoiceStudio (seed 58,
classTemperature 0.6, `"language": "id"`). Jangan pakai profil VoiceStudio (`voiceStudio.voice`), `--voice`, atau
`tools\suara-judul.json`: profil mengabaikan sampel dan menghasilkan suara acak. Kalau refAudio/refText tidak ada,
berhenti dan laporkan; jangan pakai suara cadangan. Jangan tanya Dicky soal suara.
**Standar video = Chapter 1 Barbarian** (disetujui Dicky 6 Des 2026): cukup `tools\panelflow.cmd video "<Kategori/Judul/Chapter>"`
tanpa opsi tambahan, dengan nilai `config.video` sekarang (1920x1080, 30 fps, High, transisi 0.5, gerakan, subtitle,
kartu judul, minPanelSeconds 2.5, tanpa musik). Cadangannya `tools\config.standar-chapter1.json`. Jangan ubah
`config.video` kecuali Dicky sendiri yang meminta. Naskah: `_codex.txt` judul + `NN.txt` per panel, Bahasa Indonesia saja.
Panel panjang (tinggi ≥ 1,5× lebar): ada dua cara, bergantian. (1) Digeser SELALU dari atas ke bawah (Dicky, 13 Des 2026:
TIDAK ADA geser bawah→atas dan TIDAK ADA geser ke samping; panel yang sangat lebar ditampilkan utuh tanpa geser). Panel diperbesar
sesuai panjang dan detailnya (45-100% layar), kamera menyusuri perlahan (maks ±150 px/detik), adegan PERSIS sepanjang suaranya;
kalau geseran terlalu jauh, panel dikecilkan, bukan ditahan lebih lama; muncul dengan "jump in". (2) **Panel berjajar**: 3-5 panel
berurutan dalam satu layar, berdampingan kiri→kanan sesuai urutan baca, muncul SATU PER SATU tepat saat narasinya mulai dan tidak
hilang (panel sebelumnya sedikit diredupkan); panel pertama selalu masuk dari kiri ke kanan. Dipakai untuk kira-kira 1 dari 3 panel
panjang dan sesekali untuk panel pendek (sekitar tiap 14 panel), hanya bila semuanya masih besar di layar; panel yang tingginya
> 3,5× lebar selalu digeser. Setiap panel normal ke-4 juga jump in lalu zoom + geser. Otomatis (config.video.rowEvery / longPanels /
jumpEvery / scrollSpeed), tanpa opsi (`--berjajar 0` mematikan panel berjajar).
**Gambar bersebelahan** (Dicky, 11 Des 2026): sesekali dua panel berurutan tampil bersamaan, masing-masing memenuhi setengah layar,
dan kedua narasinya diputar berurutan. Otomatis dan jarang, sekitar 2-7 kali per chapter, hanya untuk panel yang bentuknya cocok
(tanpa opsi; `--sebelah 0` mematikan, `--sebelah 5` lebih sering). Pasangan tertentu bisa ditulis di Potongan\_sebelah.txt ("07 08").
Panel yang gambarnya miring/menyamping: tulis nomornya di Potongan\_putar.txt ("80" = putar searah jarum jam, "80 kiri" = berlawanan); panel diputar lalu ditampilkan utuh.
**Suara + render = skrip, 0 token:** jalankan perintah di bawah lalu tunggu sampai selesai (satu perintah, tanpa
memantau). Selama suara/render: JANGAN kirim kabar progres, jangan membaca gambar/frame, jangan memeriksa hasil
(tidak ambil frame, tidak cek suara). Kirim satu laporan saja di akhir (lokasi, durasi, ukuran), tanpa beep, atau
laporan gagal kalau perintahnya error.
**Menggabung video:** kalau chapter-chapternya SUDAH punya video, pakai `gabung` (menyambung file jadi, tanpa render ulang,
tanpa menambah apa pun ke video; beberapa detik). Jangan render ulang hanya untuk menggabung. Video per chapter tetap utuh;
hasil gabungan ada di `Video\<Kategori>\<Judul>\00 Gabungan Chapter A-Chapter B\` (awalan "00" supaya selalu paling atas di Explorer).
**Satu video per chapter:** di folder `Video\...\<Chapter>\` hanya boleh ada satu video. Kalau render ulang,
PINDAHKAN video lama (dan audio lama chapter itu) ke `_Arsip\` dengan struktur folder yang sama sebelum render;
jangan simpan salinan "(lama)" di folder Video, dan jangan menghapus apa pun.
Jalankan dari folder ini (Remote Control):
```
tools\panelflow.cmd status                                   cek panel/teks/audio tiap chapter
tools\panelflow.cmd lembar "Manhwa/Judul/Chapter 1"          lembar panel bernomor untuk menulis naskah
tools\panelflow.cmd lembar "Manhwa/Judul/Chapter 1" --balon   hanya bagian di luar kotak potongan (dialog yang tertinggal)
tools\panelflow.cmd video "Manhwa/Judul/Chapter 1"           1 chapter
tools\panelflow.cmd gabung "Manhwa/Judul" --from 1 --to 3   SAMBUNG video chapter yang SUDAH jadi: detik, tanpa render ulang
tools\panelflow.cmd video "Manhwa/Judul" --from 1 --to 10    render ulang semua jadi satu (lambat; hanya bila chapternya belum punya video)
   opsi: --out "nama"  --no-subs  --no-cards  --no-motion  --portrait
tools\panelflow.cmd check "Manhwa/Judul"                     cek SEMUA chapter di bawahnya, 0 token (lihat di bawah)
```

**Pengecekan video (`check`), 0 token.** Setelah sekumpulan video dirender, JANGAN memeriksa satu-satu dengan membaca
gambar/frame atau mendengarkan suara: itu memakan token dan tidak perlu. Jalankan `tools\panelflow.cmd check
"Manhwa/Judul"` (atau tanpa argumen untuk semuanya, atau sampai `.../Chapter N` untuk satu chapter saja). Skrip ini
mengecek murni dari ukuran file, tanpa Claude membuka apa pun: jumlah naskah `.txt` = jumlah panel, setiap panel
berteks punya file `.wav` dan tidak kosong, hanya ada 1 file video per folder chapter, dan durasi video masuk akal
dibanding total durasi suaranya (menangkap suara yang hilang/terpotong atau jeda kosong tak sengaja). Chapter yang
`OK` tidak perlu dilihat lagi. Chapter yang `XX` baru dilihat manual (baca naskah dan panel yang disebut, bukan
semuanya) untuk tahu penyebabnya, lalu diperbaiki dan dirender ulang. Exit code bukan 0 kalau ada yang bermasalah,
jadi bisa dipanggil otomatis setelah render tanpa menunggu laporan Claude.
Skrip membuka VoiceStudio sendiri bila belum jalan, membuat audio yang belum ada (cache), lalu merender:
latar blur dari gambar itu sendiri + warna sinematik + vignette, panel di tengah dengan bayangan dan bingkai,
gerakan zoom/geser bergantian, transisi bervariasi, kartu judul tiap chapter saat digabung, musik dari `Musik\`.
Pengaturan (suara, resolusi, subtitle, volume musik) ada di `tools\config.json`.
