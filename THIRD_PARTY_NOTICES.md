# Third-party notices

The MITNC-1.0 terms in LICENSE apply only to MedoMusic's own original
material. Third-party code and derivatives retain their applicable licenses.
The current MedoMusic sound engine is covered by the project license.
Archived sources and previous builds retain their original notices.

## Runtime dependencies

Music metadata is read with [music-metadata](https://github.com/Borewit/music-metadata)
(MIT, see `node_modules/music-metadata/LICENSE.txt`). QRC decoding uses
[qrc-decoder](https://github.com/apoint123/qrc-decoder) (MIT, see
`node_modules/qrc-decoder/LICENSE`). Electron and Chromium retain their
bundled license files alongside the application executable.

## Artwork and fonts

MedoMusic uses the following Microsoft Groove assets from the
project's `Groove/` directory. They are excluded from MedoMusic's MITNC-1.0
license and remain subject to their original terms.

- `Assets/MissingAlbumArt.jpg` supplies the default cover for tracks without artwork.
- `Assets/AppList.targetsize-256_altform-lightunplated.png` is converted to
  `build/icon.ico` for the application, tray and installer.
- `Resources/Fonts/SegMVR2.ttf` supplies fallback icon glyphs after Segoe MDL2 Assets.

## Koffi

Windows 10 desktop glass uses [Koffi](https://koffi.dev/) 3.3.2 to call the
Windows composition API from the main process. Koffi is MIT licensed;
the license is included in `src/licenses/Koffi-MIT.txt`.

## Lyricify Lyrics Helper

MedoMusic's lyric timeline and compatibility design was informed by
[WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper),
licensed under the Apache License 2.0.

MedoMusic currently uses its own JavaScript implementation for embedded lyrics
and same-basename LRC sidecar files. No Lyricify binary is bundled.

The desktop lyrics island is inspired by Lyricify's Dynamic Lyrics Island
concept. That attributed interface concept is used under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) and this
adapted component is offered under the same terms.

## LRCLIB

When the user enables online lyric completion, MedoMusic queries the public
[LRCLIB](https://lrclib.net/) API using the track title, artist, album and
duration. Manual selections take priority. With word timing enabled, automatic lookup can upgrade local lyrics when the network result provides more precise timing.

## OpenCC traditional-to-simplified table

`src/zh-convert.js` contains a single-character Traditional-to-Simplified
Chinese map derived from OpenCC's `data/dictionary/TSCharacters.txt`
(only one-to-one single-character entries are kept).

- Project: [BYVoid/OpenCC](https://github.com/BYVoid/OpenCC)
- Source data: `data/dictionary/TSCharacters.txt`
- License: [Apache License 2.0](src/licenses/Apache-2.0.txt)
- Copyright: Copyright (c) 2010-2023 Carbo Kuo and contributors

## Offline TTML parser

`src/ttml.js` independently implements a TTML reader whose feature scope
(background vocals, translations, transliterations, agent alignment) was
informed by [WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)
(Apache License 2.0). No Lyricify source code is copied, and no Lyricify binary
is bundled.

## xmldom

The Node-side TTML reader uses [@xmldom/xmldom](https://github.com/xmldom/xmldom)
0.8.15 under the MIT license. Its copyright and license are included in
`node_modules/@xmldom/xmldom/LICENSE`. Browser rendering uses the built-in
`DOMParser` with the same namespace-aware parser logic.
