# PanelFlow (folder kerja Dicky)

Folder ini membuat video narasi komik. Tidak ada API key: **Claude di chat** menulis naskah,
**VoiceStudio** (aplikasi lokal) membuat suara, **ffmpeg** membuat video. Aplikasi `app\PanelFlow.exe`
hanya untuk memotong halaman jadi panel.

**Beep:** setiap kali butuh keputusan/izin/jawaban Dicky (mis. "tutup PanelFlow", pilihan, persetujuan),
bunyikan beep 3x di laptop DULU, baru bertanya. Saat pekerjaan selesai: beep 3x sekali di akhir saja.
Beep: `powershell -c "1..3|%{[console]::beep(1000,300);sleep -m 150}"`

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

## "buat naskah <Kategori>/<Judul>/<Chapter>"
**Bahasa:** semua naskah dan suara HANYA Bahasa Indonesia, apa pun bahasa komiknya.
**Hemat token** (token hanya terpakai di tahap ini; suara dan render video sepenuhnya skrip, 0 token):
1. Baca `Teks\<Kategori>\<Judul>\_codex.txt` kalau ada (ringkasan + daftar nama). Jangan baca chapter lama.
2. Jalankan `tools\panelflow.cmd lembar "<Kategori>/<Judul>/<Chapter>"`: semua panel digabung jadi lembar
   bernomor (8 panel per lembar, ~2,6 ribu token per lembar). Baca lembar-lembar itu sekali, berurutan.
   JANGAN membuka panel satu per satu dan jangan membaca semua halaman `Asli\` (strip panjang = paling boros).
   Buka satu halaman `Asli\` (atau satu panel) hanya kalau sebuah balon terpotong/tidak terbaca di lembar.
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
<<<<<<< HEAD
Id-nya di `voiceStudio.voice` di config.json (`"language": "id"`). Aplikasi dan panelflow.cmd tidak punya pilihan suara lagi:
`--voice` dan `tools\suara-judul.json` diabaikan. Jangan tanya Dicky soal suara dan jangan memakai suara lain.
**Render = skrip, 0 token:** jalankan perintah di bawah lalu tunggu sampai selesai. Jangan membaca gambar/frame
dan jangan memantau keluaran berulang-ulang; cukup laporkan hasil akhirnya (lokasi, durasi, ukuran).
=======
Id-nya di `voiceStudio.voice` di config.json, dan semua judul di `tools\suara-judul.json` memakai id yang sama. Jangan tanya Dicky soal suara dan jangan memakai suara lain,
kecuali dia sendiri meminta suara lain di chat.
**Suara + render = skrip, 0 token:** jalankan perintah di bawah lalu tunggu sampai selesai (satu perintah, tanpa
memantau). Selama suara/render: JANGAN kirim kabar progres, jangan membaca gambar/frame, jangan memeriksa hasil
(tidak ambil frame, tidak cek suara). Kirim satu laporan saja di akhir (lokasi, durasi, ukuran) + beep, atau
laporan gagal kalau perintahnya error.
>>>>>>> origin/desktop-local
Jalankan dari folder ini (Remote Control):
```
tools\panelflow.cmd status                                   cek panel/teks/audio tiap chapter
tools\panelflow.cmd lembar "Manhwa/Judul/Chapter 1"          lembar panel bernomor untuk menulis naskah
tools\panelflow.cmd video "Manhwa/Judul/Chapter 1"           1 chapter
tools\panelflow.cmd video "Manhwa/Judul/Chapter 1" "Manhwa/Judul/Chapter 2"   gabung
tools\panelflow.cmd video "Manhwa/Judul" --from 1 --to 10    gabung chapter ke-1 s/d ke-10
   opsi: --out "nama"  --no-subs  --no-cards  --no-motion  --portrait
```
Skrip membuka VoiceStudio sendiri bila belum jalan, membuat audio yang belum ada (cache), lalu merender:
latar blur dari gambar itu sendiri + warna sinematik + vignette, panel di tengah dengan bayangan dan bingkai,
gerakan zoom/geser bergantian, transisi bervariasi, kartu judul tiap chapter saat digabung, musik dari `Musik\`.
Pengaturan (suara, resolusi, subtitle, volume musik) ada di `tools\config.json`.
