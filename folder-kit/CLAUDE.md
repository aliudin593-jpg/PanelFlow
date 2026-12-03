# PanelFlow (folder kerja Dicky)

Folder ini membuat video narasi komik. Tidak ada API key: **Claude di chat** menulis naskah,
**VoiceStudio** (aplikasi lokal) membuat suara, **ffmpeg** membuat video. Aplikasi `app\PanelFlow.exe`
hanya untuk memotong halaman jadi panel.

## Susunan folder
```
Panels\<Kategori>\<Judul>\<Chapter>\Potongan\01.png 02.png ...  potongan panel, urutan = nama file
Panels\<Kategori>\<Judul>\<Chapter>\Asli\page-01.png ...       halaman asli panjang (untuk membaca balon yang terpotong)
Teks\<Kategori>\<Judul>\<Chapter>\01.txt ...            narasi per panel, nama sama dengan panelnya
Teks\<Kategori>\<Judul>\_codex.txt                      ingatan cerita per judul (nama tokoh dll.)
Audio\<Kategori>\<Judul>\<Chapter>\01.wav ...           suara dari VoiceStudio (dibuat skrip)
Video\                                                  hasil video
Musik\                                                  (opsional) musik latar, file pertama dipakai
tools\                                                  skrip + config.json (suara, resolusi, subtitle)
_belajar-potong\                                        data belajar gaya potong (dipakai aplikasi)
```

## "buat naskah <Kategori>/<Judul>/<Chapter>"
Hemat token: baca tiap gambar sekali, jangan baca chapter lama (pakai codex).
1. Baca `Teks\<Kategori>\<Judul>\_codex.txt` kalau ada (ringkasan + daftar nama).
2. Baca halaman asli di `Panels\...\<Chapter>\Asli\` kalau ada: dari sini dialog lengkap terbaca, termasuk balon
   yang tidak ikut terpotong. Lalu lihat panel di `Panels\...\<Chapter>\` untuk tahu panel mana memuat adegan apa.
   Tanpa halaman asli, tulis dari panelnya saja.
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
**Suara:** jangan tanya Dicky soal suara. Tiap judul punya suara sendiri yang dia pilih lewat dropdown
"Suara narasi" di aplikasi; tersimpan di `tools\suara-judul.json` (`"Kategori/Judul": "<id suara>"`).
`panelflow.cmd video/audio` otomatis memakai suara judul itu (kalau belum ada: `voiceStudio.voice` di
config.json). Pakai `--voice <id>` hanya kalau Dicky menyebut suara lain di chat; suara itu lalu jadi
suara terakhir judul tersebut.
Jalankan dari folder ini (Remote Control):
```
tools\panelflow.cmd status                                   cek panel/teks/audio tiap chapter
tools\panelflow.cmd voices                                   daftar suara VoiceStudio
tools\panelflow.cmd video "Manhwa/Judul/Chapter 1"           1 chapter
tools\panelflow.cmd video "Manhwa/Judul/Chapter 1" "Manhwa/Judul/Chapter 2"   gabung
tools\panelflow.cmd video "Manhwa/Judul" --from 1 --to 10    gabung chapter ke-1 s/d ke-10
   opsi: --out "nama"  --no-subs  --no-cards  --no-motion  --portrait  --voice <id>
```
Skrip membuka VoiceStudio sendiri bila belum jalan, membuat audio yang belum ada (cache), lalu merender:
latar blur dari gambar itu sendiri + warna sinematik + vignette, panel di tengah dengan bayangan dan bingkai,
gerakan zoom/geser bergantian, transisi bervariasi, kartu judul tiap chapter saat digabung, musik dari `Musik\`.
Pengaturan (suara, resolusi, subtitle, volume musik) ada di `tools\config.json`.
